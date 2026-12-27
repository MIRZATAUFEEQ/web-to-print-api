import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { ApiErrorBody } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import type { CatalogProductDetail } from "../src/modules/catalog/catalog.types";
import { processAndUploadArtwork } from "../src/modules/designer/artwork-upload.service";
import { fitPlaceholderText } from "../src/modules/designer/fitting.service";
import {
  createCheckoutOrder,
  handleStripeWebhook,
  type CheckoutStripeClient,
} from "../src/modules/orders/orders.service";
import { validateAndFitCsvBatch } from "../src/modules/production/csv-merge.service";
import type { GeneratePrintFilesResult } from "../src/modules/production/production.types";
import { invalidateOrderItemProofOnEdit } from "../src/modules/proofs/proofs.service";
import type { OrderProofsOverview } from "../src/modules/proofs/proofs.types";

const TEST_TIMEOUT_MS = 180_000;

function extractErrorCode(body: unknown): string {
  return (body as ApiErrorBody).error.code;
}

describe("PRD §16 Edge-Case Verification Suite (Step 9.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_qa_edge_cases");

  const runId = crypto.randomUUID().slice(0, 8);
  const custEmail = `qa-cust-${runId}@example.com`;
  const custPassword = `QaCust!${runId}99`;
  const admEmail = `qa-adm-${runId}@example.com`;
  const admPassword = `QaAdm!${runId}99`;
  const webhookSecret = `whsec_qa_${runId}`;

  const createdUserIds = new Set<string>();
  const createdOrgIds = new Set<string>();
  const createdOrderIds = new Set<string>();
  const createdEventIds = new Set<string>();
  const createdProofPaths = new Set<string>();
  const createdProductionPaths = new Set<string>();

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

      for (const r of proofsRes.data ?? []) {
        if (typeof r.proof_file_path === "string" && r.proof_file_path) {
          createdProofPaths.add(r.proof_file_path);
        }
      }
      for (const r of prodRes.data ?? []) {
        if (typeof r.storage_path === "string" && r.storage_path) {
          createdProductionPaths.add(r.storage_path);
        }
      }

      await adminClient.from("production_files").delete().in("order_id", orderIds);
      await adminClient.from("proof_approval_logs").delete().in("order_id", orderIds);
      await adminClient.from("notification_logs").delete().in("order_id", orderIds);
      await adminClient.from("orders").delete().in("id", orderIds);
    }

    if (createdProofPaths.size > 0) {
      await adminClient.storage
        .from(env.SUPABASE_BUCKET_PROOFS)
        .remove(Array.from(createdProofPaths));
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

    for (const uid of createdUserIds) {
      await adminClient.auth.admin.deleteUser(uid);
    }
    if (createdOrgIds.size > 0) {
      await adminClient
        .from("organizations")
        .delete()
        .in("id", Array.from(createdOrgIds));
    }
  }, TEST_TIMEOUT_MS);

  it(
    "rejects negative and zero quantities plus out-of-range dimensions on live pricing endpoint",
    async () => {
      const [zeroQtyRes, negativeQtyRes, hugeDimRes] = await Promise.all([
        request(app).post("/api/v1/pricing/calculate").send({
          product_slug: "custom-die-cut-vinyl-labels",
          width_mm: 100,
          height_mm: 100,
          orientation: "square",
          material_key: "gloss_white_vinyl",
          finishing_keys: [],
          quantity: 0,
        }),
        request(app).post("/api/v1/pricing/calculate").send({
          product_slug: "custom-die-cut-vinyl-labels",
          width_mm: 100,
          height_mm: 100,
          orientation: "square",
          material_key: "gloss_white_vinyl",
          finishing_keys: [],
          quantity: -5,
        }),
        request(app).post("/api/v1/pricing/calculate").send({
          product_slug: "custom-die-cut-vinyl-labels",
          width_mm: 99999,
          height_mm: 100,
          orientation: "landscape",
          material_key: "gloss_white_vinyl",
          finishing_keys: [],
          quantity: 10,
        }),
      ]);

      expect(zeroQtyRes.status).toBe(400);
      expect(extractErrorCode(zeroQtyRes.body)).toBe("VALIDATION_ERROR");
      expect(negativeQtyRes.status).toBe(400);
      expect(extractErrorCode(negativeQtyRes.body)).toBe("VALIDATION_ERROR");
      expect(hugeDimRes.status).toBe(400);
      expect(extractErrorCode(hugeDimRes.body)).toBe("PRICING_CONFIGURATION_INVALID");
    },
    TEST_TIMEOUT_MS
  );

  it("rejects CSV batches with missing required placeholder columns or exceeding ordered row count", () => {
    const requiredBibPlaceholder = {
      id: "ph-bib",
      key: "bib_number",
      label: "Bib Number",
      field_type: "variable_text" as const,
      x_mm: 15,
      y_mm: 15,
      width_mm: 120,
      height_mm: 40,
      rotation_deg: 0,
      shrink_to_fit: true,
      min_font_size_pt: 12,
      max_font_size_pt: 48,
      tracking_min_em: -0.04,
      tracking_max_em: 0.08,
      max_lines: 1,
      align: "center" as const,
      font_family: "Space Grotesk",
      default_color: "#141413",
      required: true,
    };

    try {
      validateAndFitCsvBatch({
        csvContent: "wrong_header_one,wrong_header_two\n101,Alex\n",
        placeholders: [requiredBibPlaceholder],
        maxRowCount: 50,
      });
      throw new Error("Expected CSV_MISSING_HEADERS");
    } catch (err) {
      expect((err as { code?: string; statusCode?: number }).code).toBe(
        "CSV_MISSING_HEADERS"
      );
      expect((err as { statusCode?: number }).statusCode).toBe(400);
    }

    try {
      validateAndFitCsvBatch({
        csvContent: "bib_number\n1\n2\n3\n",
        placeholders: [requiredBibPlaceholder],
        maxRowCount: 2,
      });
      throw new Error("Expected CSV_ROW_COUNT_EXCEEDED");
    } catch (err) {
      expect((err as { code?: string; statusCode?: number }).code).toBe(
        "CSV_ROW_COUNT_EXCEEDED"
      );
      expect((err as { statusCode?: number }).statusCode).toBe(400);
    }
  });

  it("rejects empty files, corrupt PNG magic bytes, zero-dimension PNG IHDR, and spoofed PDFs", async () => {
    await expect(
      processAndUploadArtwork("user-qa", {
        originalname: "empty.png",
        mimetype: "image/png",
        buffer: Buffer.alloc(0),
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_ARTWORK_FILE" });

    // Truncated PNG header (< 24 bytes / missing PNG magic)
    await expect(
      processAndUploadArtwork("user-qa", {
        originalname: "corrupt.png",
        mimetype: "image/png",
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]),
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_ARTWORK_FILE" });

    // Valid PNG magic + IHDR chunk header but 0x0 dimensions
    const zeroDimPng = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(zeroDimPng, 0);
    Buffer.from("IHDR", "ascii").copy(zeroDimPng, 12);
    await expect(
      processAndUploadArtwork("user-qa", {
        originalname: "zero.png",
        mimetype: "image/png",
        buffer: zeroDimPng,
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_ARTWORK_FILE" });

    // Spoofed .pdf text lacking %PDF- header
    await expect(
      processAndUploadArtwork("user-qa", {
        originalname: "spoof.pdf",
        mimetype: "application/pdf",
        buffer: Buffer.from("NOT_A_REAL_PDF_PAYLOAD", "utf8"),
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_ARTWORK_FILE" });
  });

  it("clamps overflow text precisely at min_font_size_pt and tightest tracking_min_em", () => {
    const narrowBoxResult = fitPlaceholderText({
      text: "EXTREMELY LONG EVENT PARTICIPANT NAME EXCEEDING PRINTABLE BOUNDS",
      width_mm: 24,
      height_mm: 10,
      font_family: "Space Grotesk",
      shrink_to_fit: true,
      min_font_size_pt: 8,
      max_font_size_pt: 28,
      tracking_min_em: -0.05,
      tracking_max_em: 0.1,
      max_lines: 1,
    });

    expect(narrowBoxResult.fits).toBe(false);
    expect(narrowBoxResult.resolved_font_size_pt).toBe(8);
    expect(narrowBoxResult.resolved_tracking_em).toBe(-0.05);
  });

  it(
    "re-locks admin production file downloads (409 PROOF_NOT_APPROVED) when an approved proof is invalidated by post-approval edits",
    async () => {
      const [custSignup, admSignup, stampRes] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: custEmail,
          password: custPassword,
          full_name: "QA Customer",
          organization_name: `QA Org ${runId}`,
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: admEmail,
          password: admPassword,
          full_name: "QA Admin",
          organization_name: `QA Adm Org ${runId}`,
        }),
        request(app).get("/api/v1/products/self-inking-business-logo-stamps"),
      ]);

      expect(custSignup.status).toBe(201);
      expect(admSignup.status).toBe(201);
      expect(stampRes.status).toBe(200);

      const custAuth = custSignup.body as AuthSessionResponse;
      const admAuth = admSignup.body as AuthSessionResponse;
      createdUserIds.add(custAuth.user.id);
      createdUserIds.add(admAuth.user.id);
      createdOrgIds.add(custAuth.organization.id);
      createdOrgIds.add(admAuth.organization.id);

      await adminClient
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", admAuth.user.id);

      const admLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: admEmail, password: admPassword });
      expect(admLogin.status).toBe(200);
      const admToken = (admLogin.body as AuthSessionResponse).session.access_token;

      const stampProd = (stampRes.body as { product: CatalogProductDetail }).product;
      const mockStripe: CheckoutStripeClient = {
        checkout: {
          sessions: {
            create: (params) =>
              Promise.resolve({
                id: `cs_qa_${params.client_reference_id ?? runId}`,
                url: `https://checkout.stripe.com/c/pay/${runId}`,
              }),
          },
        },
      };

      const custUser = {
        id: custAuth.user.id,
        email: custEmail,
        role: "customer" as const,
        organization_id: custAuth.organization.id,
        full_name: "QA Customer",
        phone: null,
        org_role: "owner" as const,
        access_token: custAuth.session.access_token,
      };

      const co = await createCheckoutOrder(
        custUser,
        {
          product_id: stampProd.id,
          configuration: {
            width_mm: stampProd.default_width_mm,
            height_mm: stampProd.default_height_mm,
            orientation: "landscape",
            material_key: stampProd.materials[0]?.key ?? "laser_polymer_die",
            finishing_keys: [],
            quantity: 10,
          },
          idempotency_key: `qa-edge-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      createdOrderIds.add(co.orderId);

      const evtId = `evt_qa_${runId}`;
      createdEventIds.add(evtId);
      const payload = JSON.stringify({
        id: evtId,
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: co.stripeSessionId,
            object: "checkout.session",
            payment_intent: `pi_qa_${runId}`,
            payment_status: "paid",
            metadata: { order_id: co.orderId, order_number: co.orderNumber },
          },
        },
      });
      const sig = stripeHelper.webhooks.generateTestHeaderString({
        payload,
        secret: webhookSecret,
      });
      await handleStripeWebhook(Buffer.from(payload, "utf8"), sig, { webhookSecret });

      const proofsRes = await request(app)
        .get(`/api/v1/orders/${co.orderId}/proofs`)
        .set("Authorization", `Bearer ${custAuth.session.access_token}`);
      expect(proofsRes.status).toBe(200);
      const overview = (proofsRes.body as { data: OrderProofsOverview }).data;
      const v1Id = overview.proofs[0]?.id ?? "";
      const itemId = overview.items[0]?.id ?? "";
      expect(v1Id).toBeTruthy();
      expect(itemId).toBeTruthy();

      // Approve v1 -> generate print file -> verify download works (200)
      const approveRes = await request(app)
        .post(`/api/v1/orders/${co.orderId}/proofs/${v1Id}/approve`)
        .set("Authorization", `Bearer ${custAuth.session.access_token}`)
        .send({ confirmed: true });
      expect(approveRes.status).toBe(200);

      const genRes = await request(app)
        .post(`/api/v1/admin/orders/${co.orderId}/generate-print-files`)
        .set("Authorization", `Bearer ${admToken}`);
      expect(genRes.status).toBe(201);
      const fileId =
        (genRes.body as { data: GeneratePrintFilesResult }).data.files[0]?.id ?? "";
      expect(fileId).toBeTruthy();

      const dlOk = await request(app)
        .get(`/api/v1/admin/orders/${co.orderId}/files/${fileId}/download`)
        .set("Authorization", `Bearer ${admToken}`);
      expect(dlOk.status).toBe(200);

      // Post-approval edit creates v2 pending_review -> admin download MUST immediately lock (409)!
      await invalidateOrderItemProofOnEdit({
        orderId: co.orderId,
        orderItemId: itemId,
        actorUserId: custUser.id,
        actorEmail: custUser.email,
        reason: "Post-approval layout adjustment",
      });

      const dlLocked = await request(app)
        .get(`/api/v1/admin/orders/${co.orderId}/files/${fileId}/download`)
        .set("Authorization", `Bearer ${admToken}`);
      expect(dlLocked.status).toBe(409);
      expect(extractErrorCode(dlLocked.body)).toBe("PROOF_NOT_APPROVED");
    },
    TEST_TIMEOUT_MS
  );
});
