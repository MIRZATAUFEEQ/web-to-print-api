import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { ApiErrorBody, DesignerDocument } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import type { CatalogProductDetail } from "../src/modules/catalog/catalog.types";
import type { SavedDesignView } from "../src/modules/designer/designer.types";
import {
  createCheckoutOrder,
  handleStripeWebhook,
  type CheckoutStripeClient,
} from "../src/modules/orders/orders.service";
import {
  sanitizeCsvCell,
  validateAndFitCsvBatch,
} from "../src/modules/production/csv-merge.service";
import {
  buildProductionStoragePath,
  computeSha256Hex,
} from "../src/modules/production/print-engine.service";
import type {
  CsvRowValidationError,
  CsvUploadResult,
  GeneratePrintFilesResult,
} from "../src/modules/production/production.types";
import type { OrderProofsOverview } from "../src/modules/proofs/proofs.types";

const TEST_TIMEOUT_MS = 240_000;

describe("Server-Side Print Engine & CSV Variable-Data Merge (Step 6.2)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_print_csv_webhook");

  const runId = crypto.randomUUID().slice(0, 8);
  const customerEmail = `print-cust-${runId}@example.com`;
  const customerPassword = `PrintCust!${runId}99`;
  const adminEmail = `print-admin-${runId}@example.com`;
  const adminPassword = `PrintAdm!${runId}99`;
  const webhookSecret = `whsec_print_csv_${runId}`;

  const createdUserIds = new Set<string>();
  const createdOrgIds = new Set<string>();
  const createdOrderIds = new Set<string>();
  const createdDesignIds = new Set<string>();
  const createdEventIds = new Set<string>();
  const createdProofPaths = new Set<string>();
  const createdArtworkPaths = new Set<string>();
  const createdProductionPaths = new Set<string>();

  let customerId = "";
  let customerOrgId = "";
  let customerToken = "";
  let adminToken = "";

  let stampOrderId = "";
  let stampV1Id = "";
  let stampProduct!: CatalogProductDetail;

  let raceOrderId = "";
  let raceOrderItemId = "";
  let raceOrderNumber = "";
  let raceV1Id = "";
  let raceV2Id = "";
  let raceProduct!: CatalogProductDetail;
  let raceDesignDoc!: DesignerDocument;

  afterAll(async () => {
    const orderIds = Array.from(createdOrderIds);
    if (orderIds.length > 0) {
      const [proofsRes, prodRes] = await Promise.all([
        adminClient
          .from("proof_versions")
          .select("proof_file_path")
          .in("order_id", orderIds),
        adminClient
          .from("production_files")
          .select("storage_path")
          .in("order_id", orderIds),
      ]);

      for (const row of proofsRes.data ?? []) {
        if (typeof row.proof_file_path === "string" && row.proof_file_path) {
          createdProofPaths.add(row.proof_file_path);
        }
      }
      for (const row of prodRes.data ?? []) {
        if (typeof row.storage_path === "string" && row.storage_path) {
          createdProductionPaths.add(row.storage_path);
        }
      }

      await adminClient.from("production_files").delete().in("order_id", orderIds);
      await adminClient.from("proof_approval_logs").delete().in("order_id", orderIds);
      await adminClient.from("notification_logs").delete().in("order_id", orderIds);
    }

    if (createdProofPaths.size > 0) {
      await adminClient.storage
        .from(env.SUPABASE_BUCKET_PROOFS)
        .remove(Array.from(createdProofPaths));
    }
    if (createdArtworkPaths.size > 0) {
      await adminClient.storage
        .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
        .remove(Array.from(createdArtworkPaths));
    }
    if (createdProductionPaths.size > 0) {
      await adminClient.storage
        .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
        .remove(Array.from(createdProductionPaths));
    }

    if (createdEventIds.size > 0) {
      await adminClient
        .from("payment_events")
        .delete()
        .in("stripe_event_id", Array.from(createdEventIds));
    }

    if (orderIds.length > 0) {
      await adminClient.from("orders").delete().in("id", orderIds);
    }
    if (createdDesignIds.size > 0) {
      await adminClient
        .from("saved_designs")
        .delete()
        .in("id", Array.from(createdDesignIds));
    }

    const userIds = Array.from(createdUserIds);
    if (userIds.length > 0) {
      await adminClient.from("orders").delete().in("customer_id", userIds);
      await adminClient.from("saved_designs").delete().in("customer_id", userIds);

      const { data: memberships } = await adminClient
        .from("organization_members")
        .select("organization_id")
        .in("user_id", userIds);

      for (const row of memberships ?? []) {
        if (typeof row.organization_id === "string") {
          createdOrgIds.add(row.organization_id);
        }
      }
      for (const uid of userIds) {
        await adminClient.auth.admin.deleteUser(uid);
      }
    }

    if (createdOrgIds.size > 0) {
      await adminClient
        .from("organizations")
        .delete()
        .in("id", Array.from(createdOrgIds));
    }
  }, TEST_TIMEOUT_MS);

  it("verifies pure CSV formula sanitization and canonical OrderID_ProductType_Date_Output paths", () => {
    const formulaPayloads = [
      "=CMD|'/C calc'!A0",
      "+SUM(A1:A5)",
      "-10+CMD",
      "@SUM(1,2)",
      "\t=HYPERLINK(\"http://evil\")",
    ];

    for (const payload of formulaPayloads) {
      const sanitized = sanitizeCsvCell(payload);
      expect(sanitized.wasSanitized).toBe(true);
      expect(sanitized.value).not.toMatch(/^[\t\r]*[=+\-@]/);
    }

    const safeCell = sanitizeCsvCell("ALEXANDER MONTGOMERY");
    expect(safeCell).toEqual({ value: "ALEXANDER MONTGOMERY", wasSanitized: false });

    const { storagePath, fileName } = buildProductionStoragePath({
      orderNumber: "ORD-20261203-AA11BB",
      divisionSlug: "race_event_numbers",
      dateCompact: "20261203",
      outputLabel: "row0007_print",
      ext: "pdf",
    });

    expect(fileName).toBe("ORD-20261203-AA11BB_race_event_numbers_20261203_row0007_print.pdf");
    expect(storagePath).toBe(
      "orders/ORD-20261203-AA11BB/ORD-20261203-AA11BB_race_event_numbers_20261203_row0007_print.pdf"
    );
  });

  it(
    "sets up customer, admin, paid Stamp order (600 DPI / 0 mm bleed) and paid Race Number order",
    async () => {
      const [custSignup, adminSignup, stampRes, raceRes] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: customerEmail,
          password: customerPassword,
          full_name: "Print Engine Customer",
          organization_name: `Print Engine Org ${runId}`,
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: adminEmail,
          password: adminPassword,
          full_name: "Print Engine Admin",
          organization_name: `Print Admin Org ${runId}`,
        }),
        request(app).get("/api/v1/products/self-inking-business-logo-stamps"),
        request(app).get("/api/v1/products/tyvek-race-bib-numbers"),
      ]);

      expect(custSignup.status).toBe(201);
      expect(adminSignup.status).toBe(201);
      expect(stampRes.status).toBe(200);
      expect(raceRes.status).toBe(200);

      const custAuth = custSignup.body as AuthSessionResponse;
      const adminAuth = adminSignup.body as AuthSessionResponse;
      customerId = custAuth.user.id;
      customerOrgId = custAuth.organization.id;
      customerToken = custAuth.session.access_token;

      createdUserIds.add(custAuth.user.id);
      createdUserIds.add(adminAuth.user.id);
      createdOrgIds.add(custAuth.organization.id);
      createdOrgIds.add(adminAuth.organization.id);

      // Promote ephemeral test admin in DB and log back in cleanly.
      const { error: promoteErr } = await adminClient
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", adminAuth.user.id);
      expect(promoteErr).toBeNull();

      const adminLoginRes = await request(app).post("/api/v1/auth/login").send({
        email: adminEmail,
        password: adminPassword,
      });
      expect(adminLoginRes.status).toBe(200);
      adminToken = (adminLoginRes.body as AuthSessionResponse).session.access_token;

      stampProduct = (stampRes.body as { product: CatalogProductDetail }).product;
      raceProduct = (raceRes.body as { product: CatalogProductDetail }).product;

      const stampTemplate = stampProduct.templates[0];
      const raceTemplate = raceProduct.templates[0];
      expect(stampTemplate).toBeDefined();
      expect(raceTemplate).toBeDefined();
      if (!stampTemplate || !raceTemplate) {
        throw new Error("Expected seeded templates for stamp and race products");
      }

      const stampDoc: DesignerDocument = {
        version: 1,
        product_id: stampProduct.id,
        template_id: stampTemplate.id,
        width_mm: stampProduct.default_width_mm,
        height_mm: stampProduct.default_height_mm,
        bleed_mm: stampProduct.division.default_bleed_mm,
        safe_margin_mm: stampProduct.division.default_safe_margin_mm,
        elements: stampTemplate.placeholders
          .filter((p) => p.field_type !== "logo")
          .map((p) => ({
            id: `el-${p.key}`,
            type: p.field_type,
            placeholder_key: p.key,
            x_mm: p.x_mm,
            y_mm: p.y_mm,
            width_mm: p.width_mm,
            height_mm: p.height_mm,
            rotation_deg: p.rotation_deg,
            text: p.key === "company_title" ? "DIGITAL HEROES PRESS" : "UNIT 4 · LONDON",
            font_family: p.font_family,
            font_size_pt: p.max_font_size_pt,
            color: p.default_color,
            align: p.align,
          })),
      };

      raceDesignDoc = {
        version: 1,
        product_id: raceProduct.id,
        template_id: raceTemplate.id,
        width_mm: raceProduct.default_width_mm,
        height_mm: raceProduct.default_height_mm,
        bleed_mm: raceProduct.division.default_bleed_mm,
        safe_margin_mm: raceProduct.division.default_safe_margin_mm,
        elements: raceTemplate.placeholders
          .filter((p) => p.field_type !== "logo")
          .map((p) => ({
            id: `el-${p.key}`,
            type: p.field_type,
            placeholder_key: p.key,
            x_mm: p.x_mm,
            y_mm: p.y_mm,
            width_mm: p.width_mm,
            height_mm: p.height_mm,
            rotation_deg: p.rotation_deg,
            text:
              p.key === "bib_number"
                ? "1001"
                : p.key === "runner_name"
                  ? "RUNNER TEMPLATE"
                  : "NORTHERN TRAIL SERIES",
            font_family: p.font_family,
            font_size_pt: p.max_font_size_pt,
            color: p.default_color,
            align: p.align,
          })),
      };

      const [saveStampRes, saveRaceRes] = await Promise.all([
        request(app)
          .post("/api/v1/designs")
          .set("Authorization", `Bearer ${customerToken}`)
          .send({
            product_id: stampProduct.id,
            template_id: stampTemplate.id,
            name: "Monochrome Return Stamp",
            configuration: {
              width_mm: stampProduct.default_width_mm,
              height_mm: stampProduct.default_height_mm,
              orientation: "landscape",
              material_key: stampProduct.materials[0]?.key ?? "laser_polymer_die",
              finishing_keys: [],
              quantity: 10,
            },
            design_json: stampDoc,
          }),
        request(app)
          .post("/api/v1/designs")
          .set("Authorization", `Bearer ${customerToken}`)
          .send({
            product_id: raceProduct.id,
            template_id: raceTemplate.id,
            name: "Race Bib Batch 10",
            configuration: {
              width_mm: raceProduct.default_width_mm,
              height_mm: raceProduct.default_height_mm,
              orientation: "landscape",
              material_key: raceProduct.materials[0]?.key ?? "tyvek_105gsm",
              finishing_keys: [],
              quantity: 10,
            },
            design_json: raceDesignDoc,
          }),
      ]);

      expect(saveStampRes.status).toBe(201);
      expect(saveRaceRes.status).toBe(201);

      const stampDesignId = (saveStampRes.body as { data: SavedDesignView }).data.id;
      const raceDesignId = (saveRaceRes.body as { data: SavedDesignView }).data.id;
      createdDesignIds.add(stampDesignId);
      createdDesignIds.add(raceDesignId);

      const mockStripe: CheckoutStripeClient = {
        checkout: {
          sessions: {
            create: (params) =>
              Promise.resolve({
                id: `cs_test_${params.client_reference_id ?? runId}`,
                url: `https://checkout.stripe.com/c/pay/${params.client_reference_id ?? runId}`,
              }),
          },
        },
      };

      const custUser = {
        id: customerId,
        email: customerEmail,
        role: "customer" as const,
        organization_id: customerOrgId,
        full_name: "Print Engine Customer",
        phone: null,
        org_role: "owner" as const,
        access_token: customerToken,
      };

      const stampCheckout = await createCheckoutOrder(
        custUser,
        {
          product_id: stampProduct.id,
          saved_design_id: stampDesignId,
          configuration: {
            width_mm: stampProduct.default_width_mm,
            height_mm: stampProduct.default_height_mm,
            orientation: "landscape",
            material_key: stampProduct.materials[0]?.key ?? "laser_polymer_die",
            finishing_keys: [],
            quantity: 10,
          },
          idempotency_key: `stamp-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      stampOrderId = stampCheckout.orderId;
      createdOrderIds.add(stampOrderId);

      const raceCheckout = await createCheckoutOrder(
        custUser,
        {
          product_id: raceProduct.id,
          saved_design_id: raceDesignId,
          configuration: {
            width_mm: raceProduct.default_width_mm,
            height_mm: raceProduct.default_height_mm,
            orientation: "landscape",
            material_key: raceProduct.materials[0]?.key ?? "tyvek_105gsm",
            finishing_keys: [],
            quantity: 10,
          },
          idempotency_key: `race-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      raceOrderId = raceCheckout.orderId;
      raceOrderNumber = raceCheckout.orderNumber;
      createdOrderIds.add(raceOrderId);

      // Process verified Stripe webhooks for both orders -> creates v1 proofs.
      for (const co of [stampCheckout, raceCheckout]) {
        const eventId = `evt_${co.orderId.slice(0, 8)}_${runId}`;
        createdEventIds.add(eventId);
        const payload = JSON.stringify({
          id: eventId,
          object: "event",
          type: "checkout.session.completed",
          data: {
            object: {
              id: co.stripeSessionId,
              object: "checkout.session",
              payment_intent: `pi_${co.orderId.slice(0, 8)}`,
              payment_status: "paid",
              metadata: {
                order_id: co.orderId,
                order_number: co.orderNumber,
              },
            },
          },
        });
        const sig = stripeHelper.webhooks.generateTestHeaderString({
          payload,
          secret: webhookSecret,
        });
        await handleStripeWebhook(Buffer.from(payload, "utf8"), sig, { webhookSecret });
      }

      const [stampProofsRes, raceProofsRes] = await Promise.all([
        request(app)
          .get(`/api/v1/orders/${stampOrderId}/proofs`)
          .set("Authorization", `Bearer ${customerToken}`),
        request(app)
          .get(`/api/v1/orders/${raceOrderId}/proofs`)
          .set("Authorization", `Bearer ${customerToken}`),
      ]);

      expect(stampProofsRes.status).toBe(200);
      expect(raceProofsRes.status).toBe(200);

      const stampOverview = (stampProofsRes.body as { data: OrderProofsOverview }).data;
      const raceOverview = (raceProofsRes.body as { data: OrderProofsOverview }).data;

      stampV1Id = stampOverview.proofs[0]?.id ?? "";
      raceV1Id = raceOverview.proofs[0]?.id ?? "";
      raceOrderItemId = raceOverview.items[0]?.id ?? "";
      expect(stampV1Id).toBeTruthy();
      expect(raceV1Id).toBeTruthy();
      expect(raceOrderItemId).toBeTruthy();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "blocks unapproved generation with 409, blocks customer trigger with 403, and generates 600 DPI / 0 mm bleed Stamp PDF + PNG after approval",
    async () => {
      // Customer cannot call admin print generator -> 403.
      const custAttempt = await request(app)
        .post(`/api/v1/admin/orders/${stampOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${customerToken}`);
      expect(custAttempt.status).toBe(403);

      // Admin cannot bypass proof approval gate on unapproved Stamp v1 -> 409 PROOF_NOT_APPROVED.
      const unapprovedAttempt = await request(app)
        .post(`/api/v1/admin/orders/${stampOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(unapprovedAttempt.status).toBe(409);
      expect((unapprovedAttempt.body as ApiErrorBody).error.code).toBe(
        "PROOF_NOT_APPROVED"
      );

      // Customer approves Stamp v1 proof.
      const approveStamp = await request(app)
        .post(`/api/v1/orders/${stampOrderId}/proofs/${stampV1Id}/approve`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ confirmed: true });
      expect(approveStamp.status).toBe(200);

      // Admin generates Stamp production PDF + PNG at 600 DPI, 0 mm bleed.
      const genRes = await request(app)
        .post(`/api/v1/admin/orders/${stampOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(genRes.status).toBe(201);

      const genData = (genRes.body as { data: GeneratePrintFilesResult }).data;
      expect(genData.generated_count).toBe(2);

      const pdfFile = genData.files.find((f) => f.file_type === "pdf");
      const pngFile = genData.files.find((f) => f.file_type === "png");
      expect(pdfFile).toBeDefined();
      expect(pngFile).toBeDefined();
      if (!pdfFile || !pngFile) {
        throw new Error("Expected both PDF and PNG production files for Stamp order");
      }

      createdProductionPaths.add(pdfFile.storage_path);
      createdProductionPaths.add(pngFile.storage_path);

      expect(pdfFile.dpi).toBe(600);
      expect(pdfFile.bleed_mm).toBe(0);
      expect(pngFile.dpi).toBe(600);
      expect(pngFile.bleed_mm).toBe(0);
      expect(pdfFile.storage_path).toMatch(
        new RegExp(`^orders/${genData.order_number}/${genData.order_number}_stamps_\\d{8}_print\\.pdf$`)
      );
      expect(pngFile.storage_path).toMatch(
        new RegExp(`^orders/${genData.order_number}/${genData.order_number}_stamps_\\d{8}_print\\.png$`)
      );

      // Download generated PDF & PNG from private production-files bucket and verify SHA-256 + PNG 600 DPI width.
      const [pdfDl, pngDl] = await Promise.all([
        adminClient.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .download(pdfFile.storage_path),
        adminClient.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .download(pngFile.storage_path),
      ]);

      expect(pdfDl.error).toBeNull();
      expect(pngDl.error).toBeNull();
      if (!pdfDl.data || !pngDl.data) {
        throw new Error("Failed downloading generated Stamp assets");
      }

      const pdfBytes = Buffer.from(await pdfDl.data.arrayBuffer());
      const pngBytes = Buffer.from(await pngDl.data.arrayBuffer());

      expect(pdfBytes.subarray(0, 5).toString("utf8")).toBe("%PDF-");
      expect(computeSha256Hex(pdfBytes)).toBe(pdfFile.checksum_sha256);
      expect(computeSha256Hex(pngBytes)).toBe(pngFile.checksum_sha256);

      // PNG IHDR pixel width at 600 DPI with 0mm bleed: Math.round((58 / 25.4) * 600) === 1370px
      const expectedStampWidthPx = Math.round(
        (stampProduct.default_width_mm / 25.4) * 600
      );
      const actualPngWidthPx = pngBytes.readUInt32BE(16);
      expect(actualPngWidthPx).toBe(expectedStampWidthPx);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "reports exact 1-based row errors on invalid CSV rows, attaches sanitized 10-row CSV creating v2 proof, and generates 10 row PDF+PNGs + ZIP after v2 approval",
    async () => {
      // 1) Upload CSV with invalid rows (row 2 missing required bib_number, row 4 huge overflow runner_name)
      const invalidCsv = [
        "bib_number,runner_name",
        "101,JANE DOE",
        ",MISSING BIB NUMBER",
        "=CMD|'/C calc'!A0,SAFE RUNNER",
        `104,${"OVERFLOW RUNNER NAME SEGMENT ".repeat(6)}`,
      ].join("\n");

      const invalidUploadRes = await request(app)
        .post(`/api/v1/orders/${raceOrderId}/items/${raceOrderItemId}/csv`)
        .set("Authorization", `Bearer ${customerToken}`)
        .attach("file", Buffer.from(invalidCsv, "utf8"), {
          filename: "invalid-batch.csv",
          contentType: "text/csv",
        });

      expect(invalidUploadRes.status).toBe(422);
      const invalidBody = invalidUploadRes.body as ApiErrorBody & {
        error: {
          details: {
            total_rows: number;
            valid_row_count: number;
            invalid_row_count: number;
            sanitized_cells_count: number;
            errors: CsvRowValidationError[];
          };
        };
      };
      expect(invalidBody.error.code).toBe("CSV_VALIDATION_FAILED");
      expect(invalidBody.error.details.total_rows).toBe(4);
      expect(invalidBody.error.details.valid_row_count).toBe(2);
      expect(invalidBody.error.details.invalid_row_count).toBe(2);
      expect(invalidBody.error.details.sanitized_cells_count).toBe(1);

      const errorRowNumbers = invalidBody.error.details.errors.map((e) => e.row_number);
      expect(errorRowNumbers).toContain(2);
      expect(errorRowNumbers).toContain(4);
      expect(invalidBody.error.details.errors.find((e) => e.row_number === 2)?.code).toBe(
        "REQUIRED_VALUE_MISSING"
      );
      expect(invalidBody.error.details.errors.find((e) => e.row_number === 4)?.code).toBe(
        "TEXT_OVERFLOW"
      );

      // Verify formula payload on row 3 was neutralized cleanly in pure validator too.
      const templatePlaceholders = raceProduct.templates[0]?.placeholders ?? [];
      const pureValidation = validateAndFitCsvBatch({
        csvContent: invalidCsv,
        placeholders: templatePlaceholders.filter((p) => p.field_type === "variable_text"),
        maxRowCount: 10,
      });
      expect(pureValidation.valid_rows[1]?.values["bib_number"]).toBe(
        "'=CMD|'/C calc'!A0"
      );

      // 2) Upload valid 10-row CSV with formula trigger in Row 3 and long runner name in Row 7.
      const longRow7Name = "ALEXANDER MAXIMILIAN CHRISTOPHER-MONTGOMERY";
      const valid10Csv = [
        "bib_number,runner_name",
        "1001,ALICE WALKER",
        "1002,BENJAMIN CARTER",
        "=1003,CLAIRE BENNETT",
        "1004,DAVID SINGH",
        "1005,EMMA WATSON",
        "1006,FRANCIS LOPEZ",
        `1007,${longRow7Name}`,
        "1008,HANNAH O'CONNOR",
        "1009,ISAAC PATEL",
        "1010,JULIA KOWALSKI",
      ].join("\n");

      const validUploadRes = await request(app)
        .post(`/api/v1/orders/${raceOrderId}/items/${raceOrderItemId}/csv`)
        .set("Authorization", `Bearer ${customerToken}`)
        .attach("file", Buffer.from(valid10Csv, "utf8"), {
          filename: "race-10-rows.csv",
          contentType: "text/csv",
        });

      expect(validUploadRes.status).toBe(201);
      const csvUploadData = (validUploadRes.body as { data: CsvUploadResult }).data;
      createdArtworkPaths.add(csvUploadData.csv_upload_path);
      createdProofPaths.add(csvUploadData.proof_revision.proof.proof_file_path);

      expect(csvUploadData.valid_row_count).toBe(10);
      expect(csvUploadData.invalid_row_count).toBe(0);
      expect(csvUploadData.sanitized_cells_count).toBe(1);
      expect(csvUploadData.sample_preview_rows).toHaveLength(3);
      expect(csvUploadData.proof_revision.proof.version_number).toBe(2);
      expect(csvUploadData.proof_revision.proof.status).toBe("pending_review");
      expect(csvUploadData.proof_revision.ready_for_production).toBe(false);
      raceV2Id = csvUploadData.proof_revision.proof.id;

      // Confirm v1 is now superseded and v2 contains sample fitted rows before approval.
      const proofsOverviewRes = await request(app)
        .get(`/api/v1/orders/${raceOrderId}/proofs`)
        .set("Authorization", `Bearer ${customerToken}`);
      expect(proofsOverviewRes.status).toBe(200);
      const proofsOverview = (proofsOverviewRes.body as { data: OrderProofsOverview }).data;
      expect(proofsOverview.proofs.find((p) => p.id === raceV1Id)?.status).toBe(
        "superseded"
      );
      expect(proofsOverview.order.ready_for_production).toBe(false);

      // Gate must block printing while CSV proof v2 is unapproved -> 409 PROOF_NOT_APPROVED.
      const blockedRaceGen = await request(app)
        .post(`/api/v1/admin/orders/${raceOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(blockedRaceGen.status).toBe(409);

      // Confirm stored sanitized CSV neutralized `=1003` -> `'=1003` and fitted Row 7 below 28pt without clipping.
      const row7Fit = validateAndFitCsvBatch({
        csvContent: valid10Csv,
        placeholders: templatePlaceholders.filter((p) => p.field_type === "variable_text"),
        maxRowCount: 10,
      }).valid_rows.find((r) => r.row_number === 7)?.fitted_fields["runner_name"];
      expect(row7Fit).toBeDefined();
      expect(row7Fit?.fits).toBe(true);
      expect(row7Fit?.resolved_font_size_pt).toBeLessThan(28);
      expect(row7Fit?.resolved_font_size_pt).toBeGreaterThanOrEqual(12);

      // Approve v2 proof -> admin generates 10 row PDFs + 10 row PNGs + 1 batch ZIP.
      const approveV2 = await request(app)
        .post(`/api/v1/orders/${raceOrderId}/proofs/${raceV2Id}/approve`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ confirmed: true });
      expect(approveV2.status).toBe(200);

      const raceGenRes = await request(app)
        .post(`/api/v1/admin/orders/${raceOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(raceGenRes.status).toBe(201);

      const raceGenData = (raceGenRes.body as { data: GeneratePrintFilesResult }).data;
      // 10 row PDFs + 10 row PNGs + 1 ZIP = 21 files.
      expect(raceGenData.generated_count).toBe(21);

      const pdfs = raceGenData.files.filter((f) => f.file_type === "pdf");
      const pngs = raceGenData.files.filter((f) => f.file_type === "png");
      const zips = raceGenData.files.filter((f) => f.file_type === "csv_batch_zip");
      expect(pdfs).toHaveLength(10);
      expect(pngs).toHaveLength(10);
      expect(zips).toHaveLength(1);

      for (const file of raceGenData.files) {
        createdProductionPaths.add(file.storage_path);
        expect(file.checksum_sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(file.dpi).toBe(300);
        expect(file.bleed_mm).toBe(3);
      }

      const row1Pdf = pdfs.find((f) => f.row_index === 1);
      const row10Pdf = pdfs.find((f) => f.row_index === 10);
      const batchZip = zips[0];
      expect(row1Pdf?.storage_path).toMatch(
        new RegExp(
          `^orders/${raceOrderNumber}/${raceOrderNumber}_race_event_numbers_\\d{8}_row0001_print\\.pdf$`
        )
      );
      expect(row10Pdf?.storage_path).toMatch(
        new RegExp(
          `^orders/${raceOrderNumber}/${raceOrderNumber}_race_event_numbers_\\d{8}_row0010_print\\.pdf$`
        )
      );
      expect(batchZip?.storage_path).toMatch(
        new RegExp(
          `^orders/${raceOrderNumber}/${raceOrderNumber}_race_event_numbers_\\d{8}_batch\\.zip$`
        )
      );

      if (!row1Pdf || !pngs[0] || !batchZip) {
        throw new Error("Expected row0001 PDF/PNG and batch ZIP");
      }

      // Download Row 1 PNG + batch ZIP and verify 300 DPI + bleed pixel width and valid PK ZIP signature.
      const [row1PngDl, zipDl] = await Promise.all([
        adminClient.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .download(pngs[0].storage_path),
        adminClient.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .download(batchZip.storage_path),
      ]);
      expect(row1PngDl.error).toBeNull();
      expect(zipDl.error).toBeNull();
      if (!row1PngDl.data || !zipDl.data) {
        throw new Error("Failed downloading CSV row PNG or batch ZIP");
      }

      const row1PngBytes = Buffer.from(await row1PngDl.data.arrayBuffer());
      const zipBytes = Buffer.from(await zipDl.data.arrayBuffer());
      expect(computeSha256Hex(row1PngBytes)).toBe(pngs[0].checksum_sha256);
      expect(computeSha256Hex(zipBytes)).toBe(batchZip.checksum_sha256);
      // PK\x03\x04 local file header signature
      expect(zipBytes.subarray(0, 2).toString("utf8")).toBe("PK");

      // Race bib: 210mm + 2*3mm bleed = 216mm @ 300 DPI => 2551px
      const expectedRaceWidthPx = Math.round(
        ((raceProduct.default_width_mm + 2 * 3) / 25.4) * 300
      );
      expect(row1PngBytes.readUInt32BE(16)).toBe(expectedRaceWidthPx);

      // Verify customer endpoints still exclude production_files completely.
      const invoiceRes = await request(app)
        .get(`/api/v1/orders/${raceOrderId}/invoice`)
        .set("Authorization", `Bearer ${customerToken}`);
      expect(invoiceRes.status).toBe(200);
      expect(JSON.stringify(invoiceRes.body)).not.toContain("production_files");
      expect(JSON.stringify(invoiceRes.body)).not.toContain("_batch.zip");
    },
    TEST_TIMEOUT_MS
  );
});
