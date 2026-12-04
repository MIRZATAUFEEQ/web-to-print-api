import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type {
  ApiErrorBody,
  DesignerDocument,
  PricingBreakdown,
} from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import type { CatalogProductDetail } from "../src/modules/catalog/catalog.types";
import type {
  CustomerDashboardSummary,
  CustomerOrderDetail,
  CustomerOrdersListResponse,
  ReorderOrderResult,
} from "../src/modules/customer/customer.types";
import type { SavedDesignView } from "../src/modules/designer/designer.types";
import { handleStripeWebhook } from "../src/modules/orders/orders.service";
import type {
  CheckoutOrderResult,
  OrderInvoiceView,
} from "../src/modules/orders/orders.types";
import type { OrderProofsOverview } from "../src/modules/proofs/proofs.types";

const TEST_TIMEOUT_MS = 180_000;

function assertZeroProductionFileExposure(
  payload: unknown,
  secretMarkers: readonly string[]
): void {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain("production_files");
  expect(serialized).not.toContain("production-files");
  for (const marker of secretMarkers) {
    if (marker) {
      expect(serialized).not.toContain(marker);
    }
  }
}

describe("Customer Dashboard Aggregation, Isolation & One-Click Reorder (Step 7.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_customer_isolation");

  const runId = crypto.randomUUID().slice(0, 8);
  const customerAEmail = `cust-a-${runId}@example.com`;
  const customerAPassword = `CustPassA!${runId}99`;
  const customerBEmail = `cust-b-${runId}@example.com`;
  const customerBPassword = `CustPassB!${runId}99`;
  const webhookSecret = `whsec_customer_iso_${runId}`;

  const createdUserIds = new Set<string>();
  const createdOrgIds = new Set<string>();
  const createdOrderIds = new Set<string>();
  const createdDesignIds = new Set<string>();
  const createdEventIds = new Set<string>();
  const createdProofPaths = new Set<string>();

  let customerAId = "";
  let customerAOrgId = "";
  let customerAToken = "";
  let customerBId = "";
  let customerBToken = "";

  let productId = "";
  let templateId = "";
  let baseWidthMm = 210;
  let baseHeightMm = 148;
  let baseMaterialKey = "tyvek_105gsm";
  let baseFinishingKeys: string[] = [];

  let designAId = "";
  let designBId = "";
  let designDocA!: DesignerDocument;
  let designDocB!: DesignerDocument;

  let orderAId = "";
  let orderAItemId = "";
  let orderAProofV1Id = "";
  let orderBId = "";
  let reorderedOrderId = "";
  let repricedTierOrderId = "";

  let pricingQty50!: PricingBreakdown;
  let pricingQty100!: PricingBreakdown;

  const plantedProdStoragePath = `orders/ORD-ISO-${runId}/ORD-ISO-${runId}_race_event_numbers_20261203_print.pdf`;
  const plantedProdFileName = `ORD-ISO-${runId}_race_event_numbers_20261203_print.pdf`;
  const plantedProdChecksum = crypto
    .createHash("sha256")
    .update(`isolated-${runId}`)
    .digest("hex");

  const secretMarkers = [
    plantedProdStoragePath,
    plantedProdFileName,
    plantedProdChecksum,
  ];

  async function processPaidWebhookForOrder(params: {
    orderId: string;
    orderNumber: string;
    invoiceNumber: string;
    stripeSessionId: string;
    customerId: string;
    totalGross: number;
    currency: string;
  }) {
    const eventId = `evt_cust_${crypto.randomUUID().slice(0, 12)}`;
    createdEventIds.add(eventId);

    const eventPayload = {
      id: eventId,
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: params.stripeSessionId,
          object: "checkout.session",
          payment_status: "paid",
          payment_intent: `pi_cust_${crypto.randomUUID().slice(0, 10)}`,
          amount_total: Math.round(params.totalGross * 100),
          currency: params.currency.toLowerCase(),
          client_reference_id: params.orderId,
          metadata: {
            order_id: params.orderId,
            order_number: params.orderNumber,
            invoice_number: params.invoiceNumber,
            customer_id: params.customerId,
          },
        },
      },
    };

    const rawBody = Buffer.from(JSON.stringify(eventPayload), "utf8");
    const signature = stripeHelper.webhooks.generateTestHeaderString({
      payload: rawBody.toString("utf8"),
      secret: webhookSecret,
    });

    return handleStripeWebhook(rawBody, signature, { webhookSecret });
  }

  afterAll(async () => {
    const orderIds = Array.from(createdOrderIds);
    if (orderIds.length > 0) {
      const { data: proofs } = await adminClient
        .from("proof_versions")
        .select("proof_file_path")
        .in("order_id", orderIds);

      for (const row of proofs ?? []) {
        if (typeof row.proof_file_path === "string" && row.proof_file_path) {
          createdProofPaths.add(row.proof_file_path);
        }
      }

      await adminClient.from("production_files").delete().in("order_id", orderIds);
      await adminClient.from("proof_approval_logs").delete().in("order_id", orderIds);
      await adminClient.from("notification_logs").delete().in("order_id", orderIds);
    }

    const proofPaths = Array.from(createdProofPaths);
    if (proofPaths.length > 0) {
      await adminClient.storage.from(env.SUPABASE_BUCKET_PROOFS).remove(proofPaths);
    }

    const eventIds = Array.from(createdEventIds);
    if (eventIds.length > 0) {
      await adminClient
        .from("payment_events")
        .delete()
        .in("stripe_event_id", eventIds);
    }

    if (orderIds.length > 0) {
      await adminClient.from("orders").delete().in("id", orderIds);
    }

    const designIds = Array.from(createdDesignIds);
    if (designIds.length > 0) {
      await adminClient.from("saved_designs").delete().in("id", designIds);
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

      for (const userId of userIds) {
        await adminClient.auth.admin.deleteUser(userId);
      }
    }

    const orgIds = Array.from(createdOrgIds);
    if (orgIds.length > 0) {
      await adminClient.from("organizations").delete().in("id", orgIds);
    }
  }, TEST_TIMEOUT_MS);

  it(
    "registers ephemeral customers A & B, computes pricing benchmarks, and saves isolated designs",
    async () => {
      const productRes = await request(app).get(
        "/api/v1/products/tyvek-race-bib-numbers"
      );
      expect(productRes.status).toBe(200);

      const signupA = await request(app).post("/api/v1/auth/signup").send({
        email: customerAEmail,
        password: customerAPassword,
        full_name: "Customer Isolation A",
        organization_name: `Org A ${runId}`,
      });
      expect(signupA.status, JSON.stringify(signupA.body)).toBe(201);

      const signupB = await request(app).post("/api/v1/auth/signup").send({
        email: customerBEmail,
        password: customerBPassword,
        full_name: "Customer Isolation B",
        organization_name: `Org B ${runId}`,
      });
      expect(signupB.status, JSON.stringify(signupB.body)).toBe(201);

      const authA = signupA.body as AuthSessionResponse;
      const authB = signupB.body as AuthSessionResponse;
      customerAId = authA.user.id;
      customerAOrgId = authA.organization.id;
      customerAToken = authA.session.access_token;
      customerBId = authB.user.id;
      customerBToken = authB.session.access_token;

      createdUserIds.add(customerAId);
      createdUserIds.add(customerBId);
      createdOrgIds.add(customerAOrgId);
      createdOrgIds.add(authB.organization.id);

      const product = (productRes.body as { product: CatalogProductDetail }).product;
      productId = product.id;
      baseWidthMm = product.default_width_mm;
      baseHeightMm = product.default_height_mm;
      baseMaterialKey = product.materials[0]?.key ?? "tyvek_105gsm";
      baseFinishingKeys = product.finishing_options[0]?.key
        ? [product.finishing_options[0].key]
        : [];

      const template = product.templates[0];
      expect(template).toBeDefined();
      if (!template) {
        throw new Error("Expected seeded template for tyvek-race-bib-numbers");
      }
      templateId = template.id;

      const buildDesign = (labelText: string): DesignerDocument => ({
        version: 1,
        product_id: productId,
        template_id: templateId,
        width_mm: baseWidthMm,
        height_mm: baseHeightMm,
        bleed_mm: product.division.default_bleed_mm,
        safe_margin_mm: product.division.default_safe_margin_mm,
        elements: template.placeholders
          .filter((p) => p.field_type !== "logo")
          .map((p) => ({
            id: `el-${p.key}`,
            type: p.field_type === "variable_text" ? "variable_text" : "text",
            placeholder_key: p.key,
            x_mm: p.x_mm,
            y_mm: p.y_mm,
            width_mm: p.width_mm,
            height_mm: p.height_mm,
            rotation_deg: p.rotation_deg,
            text: labelText,
            font_family: p.font_family,
            font_size_pt: p.max_font_size_pt,
            color: p.default_color,
            align: p.align,
          })),
      });

      designDocA = buildDesign(`ALICE-${runId}`);
      designDocB = buildDesign(`BOB-${runId}`);

      const price50Res = await request(app).post("/api/v1/pricing/calculate").send({
        product_id: productId,
        width_mm: baseWidthMm,
        height_mm: baseHeightMm,
        orientation: "landscape",
        material_key: baseMaterialKey,
        finishing_keys: baseFinishingKeys,
        quantity: 50,
      });
      expect(price50Res.status).toBe(200);

      const price100Res = await request(app).post("/api/v1/pricing/calculate").send({
        product_id: productId,
        width_mm: baseWidthMm,
        height_mm: baseHeightMm,
        orientation: "landscape",
        material_key: baseMaterialKey,
        finishing_keys: baseFinishingKeys,
        quantity: 100,
      });
      expect(price100Res.status).toBe(200);

      pricingQty50 = (price50Res.body as { pricing: PricingBreakdown }).pricing;
      pricingQty100 = (price100Res.body as { pricing: PricingBreakdown }).pricing;
      expect(pricingQty100.discount_percent).toBeGreaterThan(
        pricingQty50.discount_percent
      );

      const saveARes = await request(app)
        .post("/api/v1/designs")
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          product_id: productId,
          template_id: templateId,
          name: `Customer A Design ${runId}`,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 50,
          },
          design_json: designDocA,
        });
      expect(saveARes.status, JSON.stringify(saveARes.body)).toBe(201);

      const saveBRes = await request(app)
        .post("/api/v1/designs")
        .set("Authorization", `Bearer ${customerBToken}`)
        .send({
          product_id: productId,
          template_id: templateId,
          name: `Customer B Private Design ${runId}`,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 50,
          },
          design_json: designDocB,
        });
      expect(saveBRes.status, JSON.stringify(saveBRes.body)).toBe(201);

      designAId = (saveARes.body as { data: SavedDesignView }).data.id;
      designBId = (saveBRes.body as { data: SavedDesignView }).data.id;
      createdDesignIds.add(designAId);
      createdDesignIds.add(designBId);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "checks out orders A & B, processes paid Stripe webhooks creating v1 proofs, and plants production_files",
    async () => {
      expect(customerAToken).not.toBe("");
      expect(designAId).not.toBe("");

      const checkoutA = await request(app)
        .post("/api/v1/orders/checkout")
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          product_id: productId,
          saved_design_id: designAId,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 50,
          },
          design_json: designDocA,
        });
      expect(checkoutA.status, JSON.stringify(checkoutA.body)).toBe(201);

      const checkoutB = await request(app)
        .post("/api/v1/orders/checkout")
        .set("Authorization", `Bearer ${customerBToken}`)
        .send({
          product_id: productId,
          saved_design_id: designBId,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 50,
          },
          design_json: designDocB,
        });
      expect(checkoutB.status, JSON.stringify(checkoutB.body)).toBe(201);

      const resA = (checkoutA.body as { data: CheckoutOrderResult }).data;
      const resB = (checkoutB.body as { data: CheckoutOrderResult }).data;
      orderAId = resA.orderId;
      orderBId = resB.orderId;
      createdOrderIds.add(orderAId);
      createdOrderIds.add(orderBId);

      const hookA = await processPaidWebhookForOrder({
        orderId: resA.orderId,
        orderNumber: resA.orderNumber,
        invoiceNumber: resA.invoiceNumber,
        stripeSessionId: resA.stripeSessionId,
        customerId: customerAId,
        totalGross: resA.pricing.total_gross,
        currency: resA.pricing.currency,
      });
      expect(hookA.paymentStatus).toBe("paid");

      const hookB = await processPaidWebhookForOrder({
        orderId: resB.orderId,
        orderNumber: resB.orderNumber,
        invoiceNumber: resB.invoiceNumber,
        stripeSessionId: resB.stripeSessionId,
        customerId: customerBId,
        totalGross: resB.pricing.total_gross,
        currency: resB.pricing.currency,
      });
      expect(hookB.paymentStatus).toBe("paid");

      const { data: orderAItems } = await adminClient
        .from("order_items")
        .select("id")
        .eq("order_id", orderAId)
        .returns<Array<{ id: string }>>();

      orderAItemId = orderAItems?.[0]?.id ?? "";
      orderAProofV1Id = hookA.initialProofIds?.[0] ?? "";
      expect(orderAItemId).not.toBe("");
      expect(orderAProofV1Id).not.toBe("");

      // Simulate an existing production_files row on Order A to guarantee customer endpoints NEVER leak it.
      const { error: prodInsertError } = await adminClient
        .from("production_files")
        .insert({
          order_id: orderAId,
          order_item_id: orderAItemId,
          proof_version_id: orderAProofV1Id,
          file_type: "pdf",
          storage_path: plantedProdStoragePath,
          file_name: plantedProdFileName,
          checksum_sha256: plantedProdChecksum,
          dpi: 300,
          bleed_mm: 3,
        });

      expect(prodInsertError).toBeNull();
    },
    TEST_TIMEOUT_MS
  );

  it(
    "blocks anonymous visitors (401) and validates invalid UUID params (400)",
    async () => {
      expect(orderAId).not.toBe("");

      const dashAnon = await request(app).get("/api/v1/customer/dashboard");
      const listAnon = await request(app).get("/api/v1/customer/orders");
      const detailAnon = await request(app).get(`/api/v1/customer/orders/${orderAId}`);
      const reorderAnon = await request(app)
        .post(`/api/v1/orders/${orderAId}/reorder`)
        .send({});
      const badUuid = await request(app)
        .get("/api/v1/customer/orders/not-a-uuid")
        .set("Authorization", `Bearer ${customerAToken}`);

      expect(dashAnon.status).toBe(401);
      expect(listAnon.status).toBe(401);
      expect(detailAnon.status).toBe(401);
      expect(reorderAnon.status).toBe(401);
      expect(badUuid.status).toBe(400);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "returns all 6 PRD §10 modules in customer dashboard & order views while strictly excluding production_files",
    async () => {
      expect(orderAId).not.toBe("");

      const dashRes = await request(app)
        .get("/api/v1/customer/dashboard")
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(dashRes.status, JSON.stringify(dashRes.body)).toBe(200);

      const ordersRes = await request(app)
        .get("/api/v1/customer/orders?stage=proof")
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(ordersRes.status, JSON.stringify(ordersRes.body)).toBe(200);

      const detailRes = await request(app)
        .get(`/api/v1/customer/orders/${orderAId}`)
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(detailRes.status, JSON.stringify(detailRes.body)).toBe(200);

      const proofsRes = await request(app)
        .get(`/api/v1/orders/${orderAId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(proofsRes.status, JSON.stringify(proofsRes.body)).toBe(200);

      const invoiceRes = await request(app)
        .get(`/api/v1/orders/${orderAId}/invoice`)
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(invoiceRes.status, JSON.stringify(invoiceRes.body)).toBe(200);

      const dashboard = (dashRes.body as { data: CustomerDashboardSummary }).data;
      const ordersList = (ordersRes.body as { data: CustomerOrdersListResponse }).data;
      const orderDetail = (detailRes.body as { data: CustomerOrderDetail }).data;
      const proofsOverview = (proofsRes.body as { data: OrderProofsOverview }).data;
      const invoice = (invoiceRes.body as { data: OrderInvoiceView }).data;

      // Module 1: Account & profile
      expect(dashboard.account.user.id).toBe(customerAId);
      expect(dashboard.account.user.email).toBe(customerAEmail);
      expect(dashboard.account.organization.id).toBe(customerAOrgId);

      // Module 2: Active proofs awaiting review with short-lived signed preview URL
      expect(dashboard.stats.active_proofs_needing_review).toBeGreaterThanOrEqual(1);
      const proofCard = dashboard.active_proofs.find((p) => p.order_id === orderAId);
      expect(proofCard).toBeDefined();
      expect(proofCard?.version_number).toBe(1);
      expect(proofCard?.status).toBe("pending_review");
      expect(proofCard?.signed_preview_url).toMatch(/^https?:\/\//);
      expect(proofCard?.signed_preview_url).toContain("token=");

      // Module 3 & 4: Order history & reorderable orders
      expect(dashboard.stats.total_orders).toBeGreaterThanOrEqual(1);
      expect(dashboard.stats.reorderable_orders_count).toBeGreaterThanOrEqual(1);
      expect(ordersList.orders.some((o) => o.id === orderAId)).toBe(true);
      expect(ordersList.orders.every((o) => o.id !== orderBId)).toBe(true);

      const orderSummary = ordersList.orders.find((o) => o.id === orderAId);
      expect(orderSummary?.stage).toBe("proof");
      expect(orderSummary?.payment_status).toBe("paid");
      expect(orderSummary?.can_reorder).toBe(true);
      expect(orderSummary?.invoice_url).toBe(`/api/v1/orders/${orderAId}/invoice`);
      expect(orderSummary?.latest_proof_signed_url).toContain("token=");

      // Module 5: Saved designs & configuration specs
      expect(dashboard.stats.saved_designs_count).toBeGreaterThanOrEqual(1);
      expect(dashboard.saved_designs.some((d) => d.id === designAId)).toBe(true);
      expect(dashboard.saved_designs.every((d) => d.id !== designBId)).toBe(true);

      // Module 6: Invoices / receipts
      expect(dashboard.stats.paid_invoices_count).toBeGreaterThanOrEqual(1);
      expect(dashboard.recent_invoices.some((inv) => inv.order_id === orderAId)).toBe(
        true
      );

      // Detailed order view
      expect(orderDetail.id).toBe(orderAId);
      expect(orderDetail.items.length).toBe(1);
      expect(orderDetail.items[0]?.saved_design_id).toBe(designAId);
      expect(orderDetail.proofs.length).toBeGreaterThanOrEqual(1);

      // Hard exclusion: ZERO production_files data in any customer response!
      assertZeroProductionFileExposure(dashboard, secretMarkers);
      assertZeroProductionFileExposure(ordersList, secretMarkers);
      assertZeroProductionFileExposure(orderDetail, secretMarkers);
      assertZeroProductionFileExposure(proofsOverview, secretMarkers);
      assertZeroProductionFileExposure(invoice, secretMarkers);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "enforces strict customer-to-customer isolation across dashboard, orders, proofs, invoices, designs, and reorder (403)",
    async () => {
      expect(orderBId).not.toBe("");
      expect(designBId).not.toBe("");

      const aReadsOrderB = await request(app)
        .get(`/api/v1/customer/orders/${orderBId}`)
        .set("Authorization", `Bearer ${customerAToken}`);
      const aReordersOrderB = await request(app)
        .post(`/api/v1/orders/${orderBId}/reorder`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({});
      const aReadsProofsB = await request(app)
        .get(`/api/v1/orders/${orderBId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`);
      const aReadsInvoiceB = await request(app)
        .get(`/api/v1/orders/${orderBId}/invoice`)
        .set("Authorization", `Bearer ${customerAToken}`);
      const aReadsDesignB = await request(app)
        .get(`/api/v1/designs/${designBId}`)
        .set("Authorization", `Bearer ${customerAToken}`);
      const bDashboardRes = await request(app)
        .get("/api/v1/customer/dashboard")
        .set("Authorization", `Bearer ${customerBToken}`);
      const bOrdersRes = await request(app)
        .get("/api/v1/customer/orders")
        .set("Authorization", `Bearer ${customerBToken}`);

      expect(aReadsOrderB.status).toBe(403);
      expect((aReadsOrderB.body as ApiErrorBody).error.code).toBe("FORBIDDEN");
      expect(aReordersOrderB.status).toBe(403);
      expect((aReordersOrderB.body as ApiErrorBody).error.code).toBe("FORBIDDEN");
      expect(aReadsProofsB.status).toBe(403);
      expect(aReadsInvoiceB.status).toBe(403);
      expect(aReadsDesignB.status).toBe(403);

      expect(bDashboardRes.status).toBe(200);
      expect(bOrdersRes.status).toBe(200);

      const dashB = (bDashboardRes.body as { data: CustomerDashboardSummary }).data;
      const ordersB = (bOrdersRes.body as { data: CustomerOrdersListResponse }).data;

      expect(dashB.recent_orders.every((o) => o.id !== orderAId)).toBe(true);
      expect(dashB.active_proofs.every((p) => p.order_id !== orderAId)).toBe(true);
      expect(dashB.saved_designs.every((d) => d.id !== designAId)).toBe(true);
      expect(dashB.recent_invoices.every((inv) => inv.order_id !== orderAId)).toBe(true);
      expect(ordersB.orders.every((o) => o.id !== orderAId)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "executes 1-click reorder cloning artwork/config with live authoritative server repricing (ignoring stale historical price) and volume tier updates",
    async () => {
      expect(orderAId).not.toBe("");

      // Simulate stale historical order pricing on source Order A (e.g. old £999.99 pricing before catalog rate update)
      const { error: stalePriceError } = await adminClient
        .from("orders")
        .update({ subtotal_net: 833.33, vat_amount: 166.66, total_gross: 999.99 })
        .eq("id", orderAId);
      expect(stalePriceError).toBeNull();

      // 1) Pure 1-click reorder with empty body `{}`
      const reorderRes = await request(app)
        .post(`/api/v1/orders/${orderAId}/reorder`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({});

      expect(reorderRes.status, JSON.stringify(reorderRes.body)).toBe(201);
      const reordered = (reorderRes.body as { data: ReorderOrderResult }).data;
      reorderedOrderId = reordered.orderId;
      createdOrderIds.add(reorderedOrderId);

      expect(reordered.orderId).not.toBe(orderAId);
      expect(reordered.checkoutUrl).toContain(reordered.orderId);
      expect(reordered.reorderedFromOrderId).toBe(orderAId);
      expect(reordered.stage).toBe("quote");
      expect(reordered.paymentStatus).toBe("unpaid");

      // Authoritative pricing MUST match current pricing engine for qty 50, NOT stale £999.99!
      expect(reordered.pricing.total_gross).not.toBe(999.99);
      expect(reordered.pricing.total_gross).toBe(pricingQty50.total_gross);
      expect(reordered.pricing.unit_price_net).toBe(pricingQty50.unit_price_net);
      expect(reordered.pricing.discount_percent).toBe(pricingQty50.discount_percent);
      expect(reordered.items.length).toBe(1);
      expect(reordered.items[0]?.saved_design_id).toBe(designAId);
      expect(reordered.items[0]?.quantity).toBe(50);

      assertZeroProductionFileExposure(reordered, secretMarkers);

      // 2) Reorder with optional quantity bump (50 -> 100 units unlocks higher volume tier!)
      const tierReorderRes = await request(app)
        .post(`/api/v1/orders/${orderAId}/reorder`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ quantity: 100 });

      expect(tierReorderRes.status, JSON.stringify(tierReorderRes.body)).toBe(201);
      const repriced = (tierReorderRes.body as { data: ReorderOrderResult }).data;
      repricedTierOrderId = repriced.orderId;
      createdOrderIds.add(repricedTierOrderId);

      expect(repriced.reorderedFromOrderId).toBe(orderAId);
      expect(repriced.pricing.quantity).toBe(100);
      expect(repriced.pricing.discount_percent).toBe(pricingQty100.discount_percent);
      expect(repriced.pricing.total_gross).toBe(pricingQty100.total_gross);

      // 3) Paying reordered quote transitions cleanly to 'proof' with initial v1 proof (no production_files leak)
      const hookReorder = await processPaidWebhookForOrder({
        orderId: reordered.orderId,
        orderNumber: reordered.orderNumber,
        invoiceNumber: reordered.invoiceNumber,
        stripeSessionId: reordered.stripeSessionId,
        customerId: customerAId,
        totalGross: reordered.pricing.total_gross,
        currency: reordered.pricing.currency,
      });

      expect(hookReorder.paymentStatus).toBe("paid");
      expect(hookReorder.stage).toBe("proof");
      expect(hookReorder.initialProofIds?.length).toBe(1);
    },
    TEST_TIMEOUT_MS
  );
});
