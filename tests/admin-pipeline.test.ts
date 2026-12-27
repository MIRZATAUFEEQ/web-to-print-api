import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { ApiErrorBody, DesignerDocument } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type {
  AdminAnalyticsReport,
  AdminArchiveResult,
  AdminOrderDetail,
  AdminOrdersListResponse,
  AdminProductionFileDownloadView,
  AdminStageUpdateResult,
  AdminUserSummary,
  AdminUsersListResponse,
  XeroExportResult,
} from "../src/modules/admin/admin.types";
import { LocalXeroExportAdapter } from "../src/modules/admin/xero-export.service";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import type { CatalogProductDetail } from "../src/modules/catalog/catalog.types";
import type { SavedDesignView } from "../src/modules/designer/designer.types";
import {
  createCheckoutOrder,
  handleStripeWebhook,
  type CheckoutStripeClient,
} from "../src/modules/orders/orders.service";
import type { OrderDbRow, OrderItemDbRow } from "../src/modules/orders/orders.types";
import { evaluatePipelineStageTransition } from "../src/modules/production/pipeline-state-machine";
import type { GeneratePrintFilesResult } from "../src/modules/production/production.types";
import type { OrderProofsOverview } from "../src/modules/proofs/proofs.types";

const TEST_TIMEOUT_MS = 240_000;

function extractAppErrorCode(body: unknown): string {
  return (body as ApiErrorBody).error.code;
}

function getExpectationErrorCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

describe("Admin Production Pipeline, Analytics, File Downloads & Xero Export (Step 8.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_admin_pipeline_webhook");

  const runId = crypto.randomUUID().slice(0, 8);
  const customerEmail = `adm-cust-${runId}@example.com`;
  const customerPassword = `AdmCust!${runId}99`;
  const adminEmail = `adm-ops-${runId}@example.com`;
  const adminPassword = `AdmOps!${runId}99`;
  const webhookSecret = `whsec_admin_pipe_${runId}`;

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
  let adminId = "";
  let adminToken = "";

  let stampProduct!: CatalogProductDetail;
  let raceProduct!: CatalogProductDetail;
  let labelProduct!: CatalogProductDetail;

  let paidOrderId = "";
  let paidOrderNumber = "";
  let paidOrderV1Id = "";
  let paidOrderTotalGross = 0;

  let unpaidOrderId = "";
  let unpaidOrderNumber = "";

  let refundedOrderId = "";
  let refundedOrderNumber = "";
  let refundedOrderTotalGross = 0;

  let generatedPrintFileId = "";

  let testWindowStart = "";
  let testWindowEnd = "";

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

  it("enforces centralized pipeline state machine rules and hard proof approval guards", () => {
    expect(
      evaluatePipelineStageTransition({
        currentStage: "quote",
        targetStage: "order",
        paymentStatus: "paid",
        itemCount: 1,
        proofCount: 0,
        readyForProduction: false,
        productionFileCount: 0,
        isArchived: false,
      })
    ).toEqual({
      allowed: true,
      previousStage: "quote",
      nextStage: "order",
    });

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "quote",
          targetStage: "order",
          paymentStatus: "unpaid",
          itemCount: 1,
          proofCount: 0,
          readyForProduction: false,
          productionFileCount: 0,
          isArchived: false,
        })
      )
    ).toBe("PAYMENT_REQUIRED");

    expect(
      evaluatePipelineStageTransition({
        currentStage: "proof",
        targetStage: "production",
        paymentStatus: "paid",
        itemCount: 1,
        proofCount: 1,
        readyForProduction: true,
        productionFileCount: 0,
        isArchived: false,
      })
    ).toEqual({
      allowed: true,
      previousStage: "proof",
      nextStage: "production",
    });

    expect(
      evaluatePipelineStageTransition({
        currentStage: "production",
        targetStage: "completed",
        paymentStatus: "paid",
        itemCount: 1,
        proofCount: 1,
        readyForProduction: true,
        productionFileCount: 2,
        isArchived: false,
      })
    ).toEqual({
      allowed: true,
      previousStage: "production",
      nextStage: "completed",
    });

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "proof",
          targetStage: "production",
          paymentStatus: "paid",
          itemCount: 1,
          proofCount: 1,
          readyForProduction: false,
          productionFileCount: 0,
          isArchived: false,
        })
      )
    ).toBe("PROOF_NOT_APPROVED");

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "order",
          targetStage: "production",
          paymentStatus: "paid",
          itemCount: 1,
          proofCount: 1,
          readyForProduction: true,
          productionFileCount: 0,
          isArchived: false,
        })
      )
    ).toBe("INVALID_STAGE_TRANSITION");

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "proof",
          targetStage: "production",
          paymentStatus: "unpaid",
          itemCount: 1,
          proofCount: 1,
          readyForProduction: true,
          productionFileCount: 0,
          isArchived: false,
        })
      )
    ).toBe("PAYMENT_REQUIRED");

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "production",
          targetStage: "completed",
          paymentStatus: "paid",
          itemCount: 1,
          proofCount: 1,
          readyForProduction: true,
          productionFileCount: 0,
          isArchived: false,
        })
      )
    ).toBe("PRINT_FILES_REQUIRED");

    expect(
      getExpectationErrorCode(() =>
        evaluatePipelineStageTransition({
          currentStage: "completed",
          targetStage: "production",
          paymentStatus: "paid",
          itemCount: 1,
          proofCount: 1,
          readyForProduction: true,
          productionFileCount: 1,
          isArchived: true,
        })
      )
    ).toBe("ORDER_ARCHIVED");
  });

  it("produces RFC-4180 CSV with formula neutralization and exact Xero accounting totals", () => {
    const adapter = new LocalXeroExportAdapter();

    const makeOrderRow = (
      id: string,
      orderNumber: string,
      paymentStatus: OrderDbRow["payment_status"],
      subtotalNet: number,
      vatAmount: number,
      totalGross: number,
      contactName: string
    ): OrderDbRow => ({
      id,
      order_number: orderNumber,
      invoice_number: `INV-${orderNumber}`,
      customer_id: "00000000-0000-4000-8000-000000000010",
      organization_id: "00000000-0000-4000-8000-000000000020",
      stage: "completed",
      payment_status: paymentStatus,
      stripe_session_id: "cs_unit",
      stripe_payment_intent_id: "pi_unit",
      currency: "GBP",
      subtotal_net: subtotalNet,
      discount_total: 0,
      vat_rate: 20,
      vat_amount: vatAmount,
      total_gross: totalGross,
      xero_payload: {
        InvoiceDate: "2026-12-05",
        ContactName: contactName,
        EmailAddress: "buyer@example.com",
        LineItems: [
          {
            Description: "Precision Print Job",
            Quantity: 10,
            UnitAmountNet: subtotalNet / 10,
            DiscountPercent: 0,
            LineAmountNet: subtotalNet,
            AccountCode: "200",
            TaxType: "OUTPUT2",
            TaxAmount: vatAmount,
            LineTotalGross: totalGross,
          },
        ],
      },
      xero_sync_status: "pending",
      reordered_from_order_id: null,
      is_archived: false,
      created_at: "2026-12-05T10:00:00.000Z",
      updated_at: "2026-12-05T10:00:00.000Z",
    });

    const dummyItem = (orderId: string): OrderItemDbRow => ({
      id: "00000000-0000-4000-8000-000000000030",
      order_id: orderId,
      product_id: "00000000-0000-4000-8000-000000000040",
      saved_design_id: null,
      division_slug: "stamps",
      product_name: "Precision Stamp",
      configuration: {},
      quantity: 10,
      unit_price_net: 3.33,
      discount_percent: 0,
      line_total_net: 33.33,
      line_vat: 6.67,
      line_total_gross: 40,
      xero_account_code: "200",
      xero_tax_type: "OUTPUT2",
      has_csv_variable_data: false,
      csv_upload_path: null,
      csv_row_count: null,
    });

    const exportResult = adapter.buildExport([
      {
        order: makeOrderRow(
          "00000000-0000-4000-8000-000000000001",
          "ORD-X1",
          "paid",
          33.33,
          6.67,
          40.0,
          "=SUM(A1:A5) Dangerous Org"
        ),
        items: [dummyItem("00000000-0000-4000-8000-000000000001")],
        contactName: "=SUM(A1:A5) Dangerous Org",
        contactEmail: "buyer@example.com",
      },
      {
        order: makeOrderRow(
          "00000000-0000-4000-8000-000000000002",
          "ORD-X2",
          "refunded",
          10.0,
          2.0,
          12.0,
          "+CMD|'calc'"
        ),
        items: [dummyItem("00000000-0000-4000-8000-000000000002")],
        contactName: "+CMD|'calc'",
        contactEmail: "refund@example.com",
      },
      {
        order: makeOrderRow(
          "00000000-0000-4000-8000-000000000003",
          "ORD-X3-UNPAID",
          "unpaid",
          99.0,
          19.8,
          118.8,
          "Unpaid Buyer"
        ),
        items: [dummyItem("00000000-0000-4000-8000-000000000003")],
        contactName: "Unpaid Buyer",
        contactEmail: "unpaid@example.com",
      },
    ]);

    expect(exportResult.invoice_count).toBe(2);
    expect(exportResult.row_count).toBe(2);
    expect(exportResult.totals.paid_gross_total).toBe(40);
    expect(exportResult.totals.refunded_gross_total).toBe(12);
    expect(exportResult.totals.net_settled_gross).toBe(28);

    const csvText = adapter.formatCsv(exportResult);
    expect(csvText).toContain("'=SUM(A1:A5) Dangerous Org");
    expect(csvText).toContain("'+CMD|'calc'");
    expect(csvText).not.toContain("ORD-X3-UNPAID");
    expect(csvText.trim().split(/\r?\n/).length).toBe(3);
  });

  it(
    "sets up test customer, admin, paid Stamp order, unpaid Race order, and refunded Label order",
    async () => {
      const [custSignup, adminSignup, stampRes, raceRes, labelRes] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: customerEmail,
          password: customerPassword,
          full_name: "Pipeline Test Customer",
          organization_name: `Pipeline Org ${runId}`,
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: adminEmail,
          password: adminPassword,
          full_name: "Pipeline Ops Admin",
          organization_name: `Pipeline Admin Org ${runId}`,
        }),
        request(app).get("/api/v1/products/self-inking-business-logo-stamps"),
        request(app).get("/api/v1/products/tyvek-race-bib-numbers"),
        request(app).get("/api/v1/products/custom-die-cut-vinyl-labels"),
      ]);

      expect(custSignup.status).toBe(201);
      expect(adminSignup.status).toBe(201);
      expect(stampRes.status).toBe(200);
      expect(raceRes.status).toBe(200);
      expect(labelRes.status).toBe(200);

      const custAuth = custSignup.body as AuthSessionResponse;
      const adminAuth = adminSignup.body as AuthSessionResponse;
      customerId = custAuth.user.id;
      customerOrgId = custAuth.organization.id;
      customerToken = custAuth.session.access_token;
      adminId = adminAuth.user.id;

      createdUserIds.add(customerId);
      createdUserIds.add(adminId);
      createdOrgIds.add(custAuth.organization.id);
      createdOrgIds.add(adminAuth.organization.id);

      const { error: promoteErr } = await adminClient
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", adminId);
      expect(promoteErr).toBeNull();

      const adminLoginRes = await request(app).post("/api/v1/auth/login").send({
        email: adminEmail,
        password: adminPassword,
      });
      expect(adminLoginRes.status).toBe(200);
      adminToken = (adminLoginRes.body as AuthSessionResponse).session.access_token;

      stampProduct = (stampRes.body as { product: CatalogProductDetail }).product;
      raceProduct = (raceRes.body as { product: CatalogProductDetail }).product;
      labelProduct = (labelRes.body as { product: CatalogProductDetail }).product;

      const stampTemplate = stampProduct.templates[0];
      expect(stampTemplate).toBeDefined();
      if (!stampTemplate) {
        throw new Error("Expected stamp template");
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
            text: p.key === "company_title" ? "ADMIN PIPELINE PRESS" : "LONDON E1",
            font_family: p.font_family,
            font_size_pt: p.max_font_size_pt,
            color: p.default_color,
            align: p.align,
          })),
      };

      const saveStampRes = await request(app)
        .post("/api/v1/designs")
        .set("Authorization", `Bearer ${customerToken}`)
        .send({
          product_id: stampProduct.id,
          template_id: stampTemplate.id,
          name: "Admin Test Stamp",
          configuration: {
            width_mm: stampProduct.default_width_mm,
            height_mm: stampProduct.default_height_mm,
            orientation: "landscape",
            material_key: stampProduct.materials[0]?.key ?? "laser_polymer_die",
            finishing_keys: [],
            quantity: 10,
          },
          design_json: stampDoc,
        });
      expect(saveStampRes.status).toBe(201);
      const stampDesignId = (saveStampRes.body as { data: SavedDesignView }).data.id;
      createdDesignIds.add(stampDesignId);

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
        full_name: "Pipeline Test Customer",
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
          idempotency_key: `adm-stamp-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      paidOrderId = stampCheckout.orderId;
      paidOrderNumber = stampCheckout.orderNumber;
      paidOrderTotalGross = stampCheckout.pricing.total_gross;
      createdOrderIds.add(paidOrderId);

      const raceCheckout = await createCheckoutOrder(
        custUser,
        {
          product_id: raceProduct.id,
          configuration: {
            width_mm: raceProduct.default_width_mm,
            height_mm: raceProduct.default_height_mm,
            orientation: "landscape",
            material_key: raceProduct.materials[0]?.key ?? "tyvek_105gsm",
            finishing_keys: [],
            quantity: 50,
          },
          idempotency_key: `adm-race-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      unpaidOrderId = raceCheckout.orderId;
      unpaidOrderNumber = raceCheckout.orderNumber;
      createdOrderIds.add(unpaidOrderId);

      const labelCheckout = await createCheckoutOrder(
        custUser,
        {
          product_id: labelProduct.id,
          configuration: {
            width_mm: labelProduct.default_width_mm,
            height_mm: labelProduct.default_height_mm,
            orientation: "square",
            material_key: labelProduct.materials[0]?.key ?? "matte_vinyl",
            finishing_keys: [],
            quantity: 100,
          },
          idempotency_key: `adm-label-${runId}`,
        },
        { stripeClient: mockStripe }
      );
      refundedOrderId = labelCheckout.orderId;
      refundedOrderNumber = labelCheckout.orderNumber;
      refundedOrderTotalGross = labelCheckout.pricing.total_gross;
      createdOrderIds.add(refundedOrderId);

      for (const co of [stampCheckout, labelCheckout]) {
        const eventId = `evt_adm_${co.orderId.slice(0, 8)}_${runId}`;
        createdEventIds.add(eventId);
        const payload = JSON.stringify({
          id: eventId,
          object: "event",
          type: "checkout.session.completed",
          data: {
            object: {
              id: co.stripeSessionId,
              object: "checkout.session",
              payment_intent: `pi_adm_${co.orderId.slice(0, 8)}`,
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

      const { error: refundErr } = await adminClient
        .from("orders")
        .update({ payment_status: "refunded" })
        .eq("id", refundedOrderId);
      expect(refundErr).toBeNull();

      const stampProofsRes = await request(app)
        .get(`/api/v1/orders/${paidOrderId}/proofs`)
        .set("Authorization", `Bearer ${customerToken}`);
      expect(stampProofsRes.status).toBe(200);
      paidOrderV1Id =
        (stampProofsRes.body as { data: OrderProofsOverview }).data.proofs[0]?.id ?? "";
      expect(paidOrderV1Id).toBeTruthy();

      const { data: createdOrderTimestamps, error: tsErr } = await adminClient
        .from("orders")
        .select("created_at")
        .in("id", [paidOrderId, unpaidOrderId, refundedOrderId]);
      expect(tsErr).toBeNull();
      const tsMillis = (createdOrderTimestamps ?? []).map((row) =>
        new Date(String(row.created_at)).getTime()
      );
      expect(tsMillis.length).toBe(3);
      testWindowStart = new Date(Math.min(...tsMillis) - 500).toISOString();
      testWindowEnd = new Date(Math.max(...tsMillis) + 500).toISOString();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "blocks anonymous (401) and non-admin customer (403) access across all /api/v1/admin pipeline endpoints",
    async () => {
      const dummyFileId = "00000000-0000-4000-8000-000000000099";
      const endpoints: Array<{
        method: "get" | "patch" | "post";
        path: string;
        body?: Record<string, unknown>;
      }> = [
        { method: "get", path: "/api/v1/admin/orders" },
        { method: "get", path: `/api/v1/admin/orders/${paidOrderId}` },
        {
          method: "patch",
          path: `/api/v1/admin/orders/${paidOrderId}/stage`,
          body: { stage: "production" },
        },
        {
          method: "post",
          path: `/api/v1/admin/orders/${paidOrderId}/archive`,
          body: { archived: true },
        },
        {
          method: "get",
          path: `/api/v1/admin/orders/${paidOrderId}/files/${dummyFileId}/download`,
        },
        { method: "get", path: "/api/v1/admin/analytics" },
        { method: "get", path: "/api/v1/admin/users" },
        {
          method: "patch",
          path: `/api/v1/admin/users/${customerId}/role`,
          body: { role: "admin" },
        },
        { method: "get", path: "/api/v1/admin/export/xero" },
      ];

      const calls = endpoints.flatMap((ep) => {
        const anonClientReq = request(app);
        const custClientReq = request(app);
        const anonReq = anonClientReq[ep.method](ep.path);
        const custReq = custClientReq[ep.method](ep.path).set(
          "Authorization",
          `Bearer ${customerToken}`
        );
        return [
          ep.body ? anonReq.send(ep.body) : anonReq,
          ep.body ? custReq.send(ep.body) : custReq,
        ];
      });

      const responses = await Promise.all(calls);
      for (let i = 0; i < responses.length; i += 2) {
        expect(responses[i]?.status).toBe(401);
        expect(responses[i + 1]?.status).toBe(403);
        expect(extractAppErrorCode(responses[i + 1]?.body)).toBe("FORBIDDEN");
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    "filters searchable /api/v1/admin/orders and enforces strict approval gate, print download, stage emails, and archive",
    async () => {
      const searchByOrderNum = await request(app)
        .get(`/api/v1/admin/orders?customer=${encodeURIComponent(paidOrderNumber)}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(searchByOrderNum.status).toBe(200);
      const listData = (searchByOrderNum.body as { data: AdminOrdersListResponse }).data;
      expect(listData.orders.length).toBe(1);
      expect(listData.orders[0]?.id).toBe(paidOrderId);
      expect(listData.orders[0]?.ready_for_production).toBe(false);

      const searchByDivisionAndPaid = await request(app)
        .get(
          `/api/v1/admin/orders?division=stamps&payment_status=paid&customer=${encodeURIComponent(runId)}`
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(searchByDivisionAndPaid.status).toBe(200);
      const stampOrders = (searchByDivisionAndPaid.body as { data: AdminOrdersListResponse })
        .data.orders;
      expect(stampOrders.some((o) => o.id === paidOrderId)).toBe(true);
      expect(stampOrders.some((o) => o.id === unpaidOrderId)).toBe(false);

      // Unapproved proof -> production MUST fail with 409 PROOF_NOT_APPROVED.
      const unapprovedAdvance = await request(app)
        .patch(`/api/v1/admin/orders/${paidOrderId}/stage`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ stage: "production" });
      expect(unapprovedAdvance.status).toBe(409);
      expect(extractAppErrorCode(unapprovedAdvance.body)).toBe("PROOF_NOT_APPROVED");

      // Customer approves v1 proof.
      const approveRes = await request(app)
        .post(`/api/v1/orders/${paidOrderId}/proofs/${paidOrderV1Id}/approve`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ confirmed: true });
      expect(approveRes.status).toBe(200);

      // Order detail now exposes ready_for_production = true and verified approval audit log.
      const detailBeforeProd = await request(app)
        .get(`/api/v1/admin/orders/${paidOrderId}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(detailBeforeProd.status).toBe(200);
      const detailBody = (detailBeforeProd.body as { data: AdminOrderDetail }).data;
      expect(detailBody.approval_gate.ready_for_production).toBe(true);
      expect(detailBody.approval_gate.items[0]?.approved_log_id).toBeTruthy();

      // Cannot archive non-completed order -> 409 ORDER_NOT_COMPLETED.
      const earlyArchive = await request(app)
        .post(`/api/v1/admin/orders/${paidOrderId}/archive`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ archived: true });
      expect(earlyArchive.status).toBe(409);
      expect(extractAppErrorCode(earlyArchive.body)).toBe("ORDER_NOT_COMPLETED");

      // Admin advances proof -> production -> 200.
      const advanceProd = await request(app)
        .patch(`/api/v1/admin/orders/${paidOrderId}/stage`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ stage: "production", note: "Sending to polymer laser queue" });
      expect(advanceProd.status).toBe(200);
      const advanceProdBody = (advanceProd.body as { data: AdminStageUpdateResult }).data;
      expect(advanceProdBody.previous_stage).toBe("proof");
      expect(advanceProdBody.stage).toBe("production");
      expect(advanceProdBody.ready_for_production).toBe(true);

      // Advancing production -> completed before print files exist fails with 409 PRINT_FILES_REQUIRED.
      const prematureComplete = await request(app)
        .patch(`/api/v1/admin/orders/${paidOrderId}/stage`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ stage: "completed" });
      expect(prematureComplete.status).toBe(409);
      expect(extractAppErrorCode(prematureComplete.body)).toBe("PRINT_FILES_REQUIRED");

      // Admin generates authoritative print-ready files for paidOrderId.
      const genRes = await request(app)
        .post(`/api/v1/admin/orders/${paidOrderId}/generate-print-files`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(genRes.status).toBe(201);
      const genData = (genRes.body as { data: GeneratePrintFilesResult }).data;
      generatedPrintFileId = genData.files[0]?.id ?? "";
      expect(generatedPrintFileId).toBeTruthy();

      // Admin order dossier lists production_files with signed download URLs (<= 300s).
      const detailWithFiles = await request(app)
        .get(`/api/v1/admin/orders/${paidOrderId}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(detailWithFiles.status).toBe(200);
      const filesDetail = (detailWithFiles.body as { data: AdminOrderDetail }).data;
      expect(filesDetail.production_files.length).toBeGreaterThanOrEqual(1);
      expect(filesDetail.production_files[0]?.signed_download_url).toBeTruthy();

      // Dedicated download endpoint enforces gate & returns <= 300s signed URL.
      const downloadRes = await request(app)
        .get(`/api/v1/admin/orders/${paidOrderId}/files/${generatedPrintFileId}/download`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(downloadRes.status).toBe(200);
      const downloadData = (downloadRes.body as { data: AdminProductionFileDownloadView })
        .data;
      expect(downloadData.file_id).toBe(generatedPrintFileId);
      expect(downloadData.expires_in_seconds).toBeLessThanOrEqual(300);
      expect(downloadData.download_url).toMatch(/^https?:\/\//);
      expect(downloadData.checksum_sha256).toMatch(/^[a-f0-9]{64}$/);

      // Admin advances production -> completed -> logs both status_changed & order_completed emails.
      const completeRes = await request(app)
        .patch(`/api/v1/admin/orders/${paidOrderId}/stage`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ stage: "completed", note: "Dispatched via Royal Mail Tracked" });
      expect(completeRes.status).toBe(200);
      expect((completeRes.body as { data: AdminStageUpdateResult }).data.stage).toBe(
        "completed"
      );

      const { data: logs } = await adminClient
        .from("notification_logs")
        .select("template_key, status")
        .eq("order_id", paidOrderId);
      const notifTypes = new Set((logs ?? []).map((r) => String(r.template_key)));
      expect(notifTypes.has("status_changed")).toBe(true);
      expect(notifTypes.has("order_completed")).toBe(true);

      // Archive completed order and verify archived=false vs archived=true filtering.
      const archiveRes = await request(app)
        .post(`/api/v1/admin/orders/${paidOrderId}/archive`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ archived: true });
      expect(archiveRes.status).toBe(200);
      expect((archiveRes.body as { data: AdminArchiveResult }).data.is_archived).toBe(true);

      const [activeSearch, archivedSearch] = await Promise.all([
        request(app)
          .get(
            `/api/v1/admin/orders?archived=false&customer=${encodeURIComponent(paidOrderNumber)}`
          )
          .set("Authorization", `Bearer ${adminToken}`),
        request(app)
          .get(
            `/api/v1/admin/orders?archived=true&customer=${encodeURIComponent(paidOrderNumber)}`
          )
          .set("Authorization", `Bearer ${adminToken}`),
      ]);
      expect(
        (activeSearch.body as { data: AdminOrdersListResponse }).data.orders.length
      ).toBe(0);
      expect(
        (archivedSearch.body as { data: AdminOrdersListResponse }).data.orders.length
      ).toBe(1);

      const unarchiveRes = await request(app)
        .post(`/api/v1/admin/orders/${paidOrderId}/archive`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ archived: false });
      expect(unarchiveRes.status).toBe(200);
      expect((unarchiveRes.body as { data: AdminArchiveResult }).data.is_archived).toBe(
        false
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    "calculates payment-filtered analytics and exports clean Xero CSV/JSON totals excluding unpaid orders",
    async () => {
      const qs = `dateFrom=${encodeURIComponent(testWindowStart)}&dateTo=${encodeURIComponent(testWindowEnd)}`;

      const [analyticsRes, xeroJsonRes, xeroCsvRes] = await Promise.all([
        request(app)
          .get(`/api/v1/admin/analytics?${qs}`)
          .set("Authorization", `Bearer ${adminToken}`),
        request(app)
          .get(`/api/v1/admin/export/xero?${qs}&format=json&includeRefunded=false`)
          .set("Authorization", `Bearer ${adminToken}`),
        request(app)
          .get(`/api/v1/admin/export/xero?${qs}&format=csv&includeRefunded=true`)
          .set("Authorization", `Bearer ${adminToken}`),
      ]);

      expect(analyticsRes.status).toBe(200);
      const report = (analyticsRes.body as { data: AdminAnalyticsReport }).data;
      expect(report.totals.all_orders_count).toBe(3);
      expect(report.totals.paid_orders_count).toBe(1);
      expect(report.totals.unpaid_orders_count).toBe(1);
      expect(report.totals.refunded_orders_count).toBe(1);
      expect(report.totals.failed_orders_count).toBe(0);
      expect(report.revenue.recognized_gross_revenue).toBe(paidOrderTotalGross);
      expect(report.revenue.refunded_gross_total).toBe(refundedOrderTotalGross);
      expect(report.revenue.net_settled_after_refunds_gross).toBe(
        Number((paidOrderTotalGross - refundedOrderTotalGross).toFixed(2))
      );
      expect(report.division_throughput.length).toBeGreaterThanOrEqual(2);

      expect(xeroJsonRes.status).toBe(200);
      const xeroJson = (xeroJsonRes.body as { data: XeroExportResult }).data;
      expect(xeroJson.invoice_count).toBe(1);
      expect(xeroJson.totals.paid_gross_total).toBe(paidOrderTotalGross);
      expect(
        xeroJson.rows.some((row) => row.order_number === unpaidOrderNumber)
      ).toBe(false);
      expect(
        xeroJson.rows.some((row) => row.order_number === refundedOrderNumber)
      ).toBe(false);

      expect(xeroCsvRes.status).toBe(200);
      expect(xeroCsvRes.headers["content-type"]).toContain("text/csv");
      expect(xeroCsvRes.headers["content-disposition"]).toContain(
        "digital-heroes-xero-export-"
      );
      expect(xeroCsvRes.text).toContain(paidOrderNumber);
      expect(xeroCsvRes.text).toContain(refundedOrderNumber);
      expect(xeroCsvRes.text).not.toContain(unpaidOrderNumber);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "lists users, prevents admin self-demotion (409), and updates another user role cleanly",
    async () => {
      const usersRes = await request(app)
        .get(`/api/v1/admin/users?search=${encodeURIComponent(runId)}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(usersRes.status).toBe(200);
      const usersList = (usersRes.body as { data: AdminUsersListResponse }).data;
      expect(usersList.users.some((u) => u.id === customerId)).toBe(true);
      expect(usersList.users.some((u) => u.id === adminId)).toBe(true);

      const selfDemote = await request(app)
        .patch(`/api/v1/admin/users/${adminId}/role`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "customer" });
      expect(selfDemote.status).toBe(409);
      expect(extractAppErrorCode(selfDemote.body)).toBe("CANNOT_DEMOTE_SELF");

      const promoteCust = await request(app)
        .patch(`/api/v1/admin/users/${customerId}/role`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "admin" });
      expect(promoteCust.status).toBe(200);
      expect((promoteCust.body as { data: AdminUserSummary }).data.role).toBe("admin");

      const restoreCust = await request(app)
        .patch(`/api/v1/admin/users/${customerId}/role`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "customer" });
      expect(restoreCust.status).toBe(200);
      expect((restoreCust.body as { data: AdminUserSummary }).data.role).toBe("customer");
    },
    TEST_TIMEOUT_MS
  );
});
