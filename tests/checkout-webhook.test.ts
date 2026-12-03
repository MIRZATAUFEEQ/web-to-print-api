import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { ApiErrorBody, PricingBreakdown } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import type { CatalogProductDetail } from "../src/modules/catalog/catalog.types";
import type { SavedDesignView } from "../src/modules/designer/designer.types";
import {
  createCheckoutOrder,
  type CheckoutStripeClient,
} from "../src/modules/orders/orders.service";
import type {
  CheckoutOrderResult,
  OrderInvoiceView,
  StripeWebhookProcessingResult,
} from "../src/modules/orders/orders.types";

const TEST_TIMEOUT_MS = 60_000;

describe("Transactional Order Creation, Stripe Checkout, Webhooks & Emails (Step 5.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_webhook_signature_helper");

  const runId = crypto.randomUUID().slice(0, 8);
  const customerAEmail = `checkout-a-${runId}@example.com`;
  const customerAPassword = `ChkPassA!${runId}99`;
  const customerBEmail = `checkout-b-${runId}@example.com`;
  const customerBPassword = `ChkPassB!${runId}99`;

  const createdUserIds = new Set<string>();
  const createdOrgIds = new Set<string>();
  const createdOrderIds = new Set<string>();
  const createdDesignIds = new Set<string>();
  const createdEventIds = new Set<string>();
  const createdProofPaths = new Set<string>();

  let customerAId = "";
  let customerAOrgId = "";
  let customerAToken = "";
  let customerBToken = "";

  let productId = "";
  let baseWidthMm = 210;
  let baseHeightMm = 148;
  let baseMaterialKey = "tyvek_105gsm";
  let baseFinishingKeys: string[] = [];
  let savedDesignId = "";
  let authoritativePricing100: PricingBreakdown;

  let firstOrderId = "";
  let firstOrderNumber = "";
  let firstInvoiceNumber = "";
  let firstOrderSessionId = "";

  afterAll(async () => {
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

    const orderIds = Array.from(createdOrderIds);
    if (orderIds.length > 0) {
      await adminClient.from("notification_logs").delete().in("order_id", orderIds);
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
    "sets up ephemeral customers, saved design, and authoritative server pricing reference",
    async () => {
      const [signupA, signupB, productRes] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: customerAEmail,
          password: customerAPassword,
          full_name: "Checkout Customer A",
          organization_name: `Checkout Org A ${runId}`,
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: customerBEmail,
          password: customerBPassword,
          full_name: "Checkout Customer B",
          organization_name: `Checkout Org B ${runId}`,
        }),
        request(app).get("/api/v1/products/tyvek-race-bib-numbers"),
      ]);

      expect(signupA.status).toBe(201);
      expect(signupB.status).toBe(201);
      expect(productRes.status).toBe(200);

      const bodyA = signupA.body as AuthSessionResponse;
      const bodyB = signupB.body as AuthSessionResponse;
      customerAId = bodyA.user.id;
      customerAOrgId = bodyA.organization.id;
      customerAToken = bodyA.session.access_token;
      customerBToken = bodyB.session.access_token;

      createdUserIds.add(bodyA.user.id);
      createdUserIds.add(bodyB.user.id);
      createdOrgIds.add(bodyA.organization.id);
      createdOrgIds.add(bodyB.organization.id);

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
        throw new Error("Expected seeded template on tyvek-race-bib-numbers");
      }

      const [pricingRes, saveRes] = await Promise.all([
        request(app).post("/api/v1/pricing/calculate").send({
          product_id: productId,
          width_mm: baseWidthMm,
          height_mm: baseHeightMm,
          orientation: "landscape",
          material_key: baseMaterialKey,
          finishing_keys: baseFinishingKeys,
          quantity: 100,
        }),
        request(app)
          .post("/api/v1/designs")
          .set("Authorization", `Bearer ${customerAToken}`)
          .send({
            product_id: productId,
            template_id: template.id,
            name: "Checkout Race Bib Artwork",
            configuration: {
              width_mm: baseWidthMm,
              height_mm: baseHeightMm,
              orientation: "landscape",
              material_key: baseMaterialKey,
              finishing_keys: baseFinishingKeys,
              quantity: 100,
            },
            design_json: {
              version: 1,
              product_id: productId,
              template_id: template.id,
              width_mm: baseWidthMm,
              height_mm: baseHeightMm,
              bleed_mm: product.division.default_bleed_mm,
              safe_margin_mm: product.division.default_safe_margin_mm,
              elements: template.placeholders
                .filter((p) => p.field_type !== "logo")
                .map((p) => ({
                  id: `el-${p.key}`,
                  type: "variable_text" as const,
                  placeholder_key: p.key,
                  x_mm: p.x_mm,
                  y_mm: p.y_mm,
                  width_mm: p.width_mm,
                  height_mm: p.height_mm,
                  rotation_deg: p.rotation_deg,
                  text: p.key.includes("number") ? "2026" : "NORTHERN TRAIL CLUB",
                  font_family: p.font_family,
                  font_size_pt: p.max_font_size_pt,
                  color: p.default_color,
                  align: p.align,
                })),
            },
          }),
      ]);

      expect(pricingRes.status).toBe(200);
      expect(saveRes.status).toBe(201);
      authoritativePricing100 = (
        pricingRes.body as { pricing: PricingBreakdown }
      ).pricing;
      savedDesignId = (saveRes.body as { data: SavedDesignView }).data.id;
      createdDesignIds.add(savedDesignId);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "enforces auth on checkout/invoice routes and creates transactional mode='payment' Stripe session ignoring client price tampering",
    async () => {
      const [unauthCheckout, unauthInvoice] = await Promise.all([
        request(app).post("/api/v1/orders/checkout").send({ product_id: productId }),
        request(app).get(
          "/api/v1/orders/00000000-0000-4000-8000-000000000001/invoice"
        ),
      ]);
      expect(unauthCheckout.status).toBe(401);
      expect(unauthInvoice.status).toBe(401);

      // Verify Stripe SDK call contract directly with injected mock SDK client.
      const createSessionSpy = vi.fn().mockResolvedValue({
        id: `cs_test_sdk_${runId}`,
        url: "https://checkout.stripe.com/c/pay/cs_test_sdk",
      });
      const mockStripeClient: CheckoutStripeClient = {
        checkout: {
          sessions: {
            create: createSessionSpy,
          },
        },
      };

      const sdkResult = await createCheckoutOrder(
        {
          id: customerAId,
          email: customerAEmail,
          full_name: "Checkout Customer A",
          phone: null,
          role: "customer",
          organization_id: customerAOrgId,
          org_role: "owner",
          access_token: customerAToken,
        },
        {
          product_id: productId,
          saved_design_id: savedDesignId,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 100,
          },
        },
        { stripeClient: mockStripeClient }
      );
      createdOrderIds.add(sdkResult.orderId);

      expect(sdkResult.checkoutUrl).toBe(
        "https://checkout.stripe.com/c/pay/cs_test_sdk"
      );
      expect(sdkResult.pricing.total_gross).toBe(authoritativePricing100.total_gross);
      expect(createSessionSpy).toHaveBeenCalledTimes(1);

      const [sessionArgs, sessionOpts] = createSessionSpy.mock.calls[0] as [
        Stripe.Checkout.SessionCreateParams,
        Stripe.RequestOptions,
      ];
      expect(sessionArgs.mode).toBe("payment");
      expect(sessionArgs.line_items?.[0]?.price_data?.unit_amount).toBe(
        Math.round(authoritativePricing100.total_gross * 100)
      );
      expect(sessionArgs.metadata?.order_id).toBe(sdkResult.orderId);
      expect(sessionOpts.idempotencyKey).toContain(sdkResult.orderId);

      // Live HTTP POST /api/v1/orders/checkout with spoofed client prices & status fields
      const httpCheckoutRes = await request(app)
        .post("/api/v1/orders/checkout")
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          product_id: productId,
          saved_design_id: savedDesignId,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 100,
          },
          unit_price_net: 0.01,
          discount_percent: 99,
          vat_amount: 0,
          total_gross: 0.01,
          payment_status: "paid",
          stage: "production",
        });

      expect(httpCheckoutRes.status).toBe(201);
      const created = (httpCheckoutRes.body as { data: CheckoutOrderResult }).data;
      createdOrderIds.add(created.orderId);

      firstOrderId = created.orderId;
      firstOrderNumber = created.orderNumber;
      firstInvoiceNumber = created.invoiceNumber;
      firstOrderSessionId = created.stripeSessionId;

      expect(created.orderNumber).toMatch(/^ORD-\d{8}-[A-F0-9]{6}$/);
      expect(created.invoiceNumber).toMatch(/^INV-\d{8}-[A-F0-9]{6}$/);
      expect(created.stage).toBe("quote");
      expect(created.paymentStatus).toBe("unpaid");
      expect(created.pricing.total_gross).toBe(authoritativePricing100.total_gross);
      expect(created.pricing.vat_amount).toBe(authoritativePricing100.vat_amount);
      expect(created.pricing.discount_percent).toBe(
        authoritativePricing100.discount_percent
      );
      expect(created.pricing.total_gross).not.toBe(0.01);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "rejects invalid Stripe webhook signatures, processes verified payment once idempotently, creates v1 proof, keeps production_files locked, and logs emails",
    async () => {
      const secret = env.STRIPE_WEBHOOK_SECRET ?? "whsec_placeholder";
      const eventId = `evt_test_paid_${runId}`;
      const paymentIntentId = `pi_test_paid_${runId}`;
      createdEventIds.add(eventId);

      const eventPayload = JSON.stringify({
        id: eventId,
        object: "event",
        api_version: "2024-06-20",
        created: Math.floor(Date.now() / 1000),
        type: "checkout.session.completed",
        data: {
          object: {
            id: firstOrderSessionId,
            object: "checkout.session",
            payment_intent: paymentIntentId,
            payment_status: "paid",
            amount_total: Math.round(authoritativePricing100.total_gross * 100),
            currency: authoritativePricing100.currency.toLowerCase(),
            metadata: {
              order_id: firstOrderId,
              order_number: firstOrderNumber,
              invoice_number: firstInvoiceNumber,
            },
          },
        },
      });

      // Missing signature header -> 400
      const missingSigRes = await request(app)
        .post("/api/v1/webhooks/stripe")
        .set("Content-Type", "application/json")
        .send(eventPayload);
      expect(missingSigRes.status).toBe(400);
      expect((missingSigRes.body as ApiErrorBody).error.code).toBe(
        "MISSING_WEBHOOK_SIGNATURE"
      );

      // Invalid HMAC signature -> 400
      const badSigRes = await request(app)
        .post("/api/v1/webhooks/stripe")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "t=12345,v1=bad_signature_hex")
        .send(eventPayload);
      expect(badSigRes.status).toBe(400);
      expect((badSigRes.body as ApiErrorBody).error.code).toBe(
        "INVALID_WEBHOOK_SIGNATURE"
      );

      // Valid signed webhook -> 200 processed
      const validSignature = stripeHelper.webhooks.generateTestHeaderString({
        payload: eventPayload,
        secret,
      });

      const okRes = await request(app)
        .post("/api/v1/webhooks/stripe")
        .set("Content-Type", "application/json")
        .set("stripe-signature", validSignature)
        .send(eventPayload);

      expect(okRes.status).toBe(200);
      const okBody = okRes.body as StripeWebhookProcessingResult;
      expect(okBody.received).toBe(true);
      expect(okBody.duplicate).toBe(false);
      expect(okBody.orderId).toBe(firstOrderId);
      expect(okBody.paymentStatus).toBe("paid");
      expect(okBody.stage).toBe("proof");
      expect(okBody.initialProofIds).toHaveLength(1);

      // Verify order, v1 proof, ZERO production_files, and email notification_logs in DB
      const [orderRes, proofsRes, prodFilesRes, logsRes] = await Promise.all([
        adminClient
          .from("orders")
          .select("stage, payment_status, stripe_payment_intent_id, xero_payload")
          .eq("id", firstOrderId)
          .single<{
            stage: string;
            payment_status: string;
            stripe_payment_intent_id: string | null;
            xero_payload: { PaymentStatus?: string } | null;
          }>(),
        adminClient
          .from("proof_versions")
          .select("id, version_number, status, proof_file_path")
          .eq("order_id", firstOrderId)
          .returns<
            Array<{
              id: string;
              version_number: number;
              status: string;
              proof_file_path: string;
            }>
          >(),
        adminClient
          .from("production_files")
          .select("id")
          .eq("order_id", firstOrderId),
        adminClient
          .from("notification_logs")
          .select("template_key, status, recipient_email")
          .eq("order_id", firstOrderId)
          .returns<
            Array<{
              template_key: string;
              status: string;
              recipient_email: string;
            }>
          >(),
      ]);

      expect(orderRes.data?.payment_status).toBe("paid");
      expect(orderRes.data?.stage).toBe("proof");
      expect(orderRes.data?.stripe_payment_intent_id).toBe(paymentIntentId);
      expect(
        (orderRes.data?.xero_payload as { PaymentStatus?: string })?.PaymentStatus
      ).toBe("paid");

      expect(proofsRes.data).toHaveLength(1);
      const proofRow = proofsRes.data?.[0];
      expect(proofRow?.version_number).toBe(1);
      expect(proofRow?.status).toBe("pending_review");
      expect(proofRow?.proof_file_path).toMatch(
        new RegExp(`^orders/${firstOrderNumber}/${firstOrderNumber}_race_event_numbers_\\d{8}_proof_v1\\.(png|svg)$`)
      );
      if (proofRow?.proof_file_path) {
        createdProofPaths.add(proofRow.proof_file_path);
      }

      // Hard approval gate: payment NEVER creates or unlocks production_files
      expect(prodFilesRes.data ?? []).toHaveLength(0);

      const templateKeys = (logsRes.data ?? []).map((r) => r.template_key);
      expect(templateKeys).toContain("order_confirmed");
      expect(templateKeys).toContain("proof_ready");

      // Duplicate webhook replay -> 200 duplicate=true idempotent no-op
      const replayRes = await request(app)
        .post("/api/v1/webhooks/stripe")
        .set("Content-Type", "application/json")
        .set("stripe-signature", validSignature)
        .send(eventPayload);

      expect(replayRes.status).toBe(200);
      expect((replayRes.body as StripeWebhookProcessingResult).duplicate).toBe(true);

      const [proofsAfterReplay, logsAfterReplay] = await Promise.all([
        adminClient
          .from("proof_versions")
          .select("id")
          .eq("order_id", firstOrderId),
        adminClient
          .from("notification_logs")
          .select("id")
          .eq("order_id", firstOrderId),
      ]);

      expect(proofsAfterReplay.data).toHaveLength(1);
      expect(logsAfterReplay.data).toHaveLength(2);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "returns customer-scoped VAT invoice without production files and blocks Customer B with 403",
    async () => {
      const [invoiceA, invoiceB, stealDesignCheckout] = await Promise.all([
        request(app)
          .get(`/api/v1/orders/${firstOrderId}/invoice`)
          .set("Authorization", `Bearer ${customerAToken}`),
        request(app)
          .get(`/api/v1/orders/${firstOrderId}/invoice`)
          .set("Authorization", `Bearer ${customerBToken}`),
        request(app)
          .post("/api/v1/orders/checkout")
          .set("Authorization", `Bearer ${customerBToken}`)
          .send({
            product_id: productId,
            saved_design_id: savedDesignId,
          }),
      ]);

      expect(invoiceA.status).toBe(200);
      const inv = (invoiceA.body as { data: OrderInvoiceView }).data;
      expect(inv.order_id).toBe(firstOrderId);
      expect(inv.invoice_number).toBe(firstInvoiceNumber);
      expect(inv.payment_status).toBe("paid");
      expect(inv.total_gross).toBe(authoritativePricing100.total_gross);
      expect(inv.xero_payload.Type).toBe("ACCREC");
      expect(inv.xero_payload.InvoiceNumber).toBe(firstInvoiceNumber);
      expect(inv.xero_payload.LineItems).toHaveLength(1);
      expect(inv).not.toHaveProperty("production_files");

      expect(invoiceB.status).toBe(403);
      expect(stealDesignCheckout.status).toBe(403);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "handles failed payment webhooks without creating proofs and handles refund events",
    async () => {
      const secret = env.STRIPE_WEBHOOK_SECRET ?? "whsec_placeholder";

      const failedQuoteRes = await request(app)
        .post("/api/v1/orders/checkout")
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          product_id: productId,
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 25,
          },
        });
      expect(failedQuoteRes.status).toBe(201);
      const secondOrder = (failedQuoteRes.body as { data: CheckoutOrderResult })
        .data;
      createdOrderIds.add(secondOrder.orderId);

      const failEvtId = `evt_test_fail_${runId}`;
      const refundEvtId = `evt_test_refund_${runId}`;
      createdEventIds.add(failEvtId);
      createdEventIds.add(refundEvtId);

      const failPayload = JSON.stringify({
        id: failEvtId,
        object: "event",
        type: "checkout.session.expired",
        data: {
          object: {
            id: secondOrder.stripeSessionId,
            object: "checkout.session",
            metadata: { order_id: secondOrder.orderId },
          },
        },
      });

      const refundPayload = JSON.stringify({
        id: refundEvtId,
        object: "event",
        type: "charge.refunded",
        data: {
          object: {
            id: `ch_test_${runId}`,
            object: "charge",
            payment_intent: `pi_test_paid_${runId}`,
            metadata: { order_id: firstOrderId },
          },
        },
      });

      const [failRes, refundRes] = await Promise.all([
        request(app)
          .post("/api/v1/webhooks/stripe")
          .set("Content-Type", "application/json")
          .set(
            "stripe-signature",
            stripeHelper.webhooks.generateTestHeaderString({
              payload: failPayload,
              secret,
            })
          )
          .send(failPayload),
        request(app)
          .post("/api/v1/webhooks/stripe")
          .set("Content-Type", "application/json")
          .set(
            "stripe-signature",
            stripeHelper.webhooks.generateTestHeaderString({
              payload: refundPayload,
              secret,
            })
          )
          .send(refundPayload),
      ]);

      expect(failRes.status).toBe(200);
      expect((failRes.body as StripeWebhookProcessingResult).paymentStatus).toBe(
        "failed"
      );
      expect((failRes.body as StripeWebhookProcessingResult).stage).toBe("quote");

      expect(refundRes.status).toBe(200);
      expect((refundRes.body as StripeWebhookProcessingResult).paymentStatus).toBe(
        "refunded"
      );
    },
    TEST_TIMEOUT_MS
  );
});
