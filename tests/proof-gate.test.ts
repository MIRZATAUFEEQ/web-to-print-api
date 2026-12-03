import crypto from "node:crypto";
import Stripe from "stripe";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import type { ApiErrorBody, DesignerDocument } from "../src/contracts/domain";
import { AppError } from "../src/lib/errors";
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
  assertProofApproved,
  getOrderApprovalGateStatus,
} from "../src/modules/production/approval-gate";
import { invalidateOrderItemProofOnEdit } from "../src/modules/proofs/proofs.service";
import type {
  OrderProofsOverview,
  ProofMutationResult,
} from "../src/modules/proofs/proofs.types";

const TEST_TIMEOUT_MS = 120_000;

describe("Proof Versioning, Audit Logs & Hard Approval Gate (Step 6.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();
  const stripeHelper = new Stripe("sk_test_proof_gate_webhook");

  const runId = crypto.randomUUID().slice(0, 8);
  const customerAEmail = `proof-a-${runId}@example.com`;
  const customerAPassword = `PrfPassA!${runId}99`;
  const customerBEmail = `proof-b-${runId}@example.com`;
  const customerBPassword = `PrfPassB!${runId}99`;
  const webhookSecret = `whsec_proof_gate_${runId}`;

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
  let templateId = "";
  let savedDesignId = "";
  let designDoc!: DesignerDocument;
  let baseWidthMm = 210;
  let baseHeightMm = 148;
  let baseMaterialKey = "tyvek_105gsm";
  let baseFinishingKeys: string[] = [];

  let orderId = "";
  let orderItemId = "";
  let proofV1Id = "";
  let proofV2Id = "";
  let proofV3Id = "";
  let proofV4Id = "";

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

      // Delete immutable audit logs BEFORE deleting proof_versions / orders (ON DELETE RESTRICT).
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
    "sets up paid order with initial v1 proof and locks approval gate by default",
    async () => {
      const [signupA, signupB, productRes] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: customerAEmail,
          password: customerAPassword,
          full_name: "Proof Customer A",
          organization_name: `Proof Org A ${runId}`,
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: customerBEmail,
          password: customerBPassword,
          full_name: "Proof Customer B",
          organization_name: `Proof Org B ${runId}`,
        }),
        request(app).get("/api/v1/products/tyvek-race-bib-numbers"),
      ]);

      expect(signupA.status).toBe(201);
      expect(signupB.status).toBe(201);
      expect(productRes.status).toBe(200);

      const authA = signupA.body as AuthSessionResponse;
      const authB = signupB.body as AuthSessionResponse;
      customerAId = authA.user.id;
      customerAOrgId = authA.organization.id;
      customerAToken = authA.session.access_token;
      customerBToken = authB.session.access_token;

      createdUserIds.add(authA.user.id);
      createdUserIds.add(authB.user.id);
      createdOrgIds.add(authA.organization.id);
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

      designDoc = {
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
            type: "variable_text" as const,
            placeholder_key: p.key,
            x_mm: p.x_mm,
            y_mm: p.y_mm,
            width_mm: p.width_mm,
            height_mm: p.height_mm,
            rotation_deg: p.rotation_deg,
            text: p.key.includes("number") ? "1042" : "VALLEY TRAIL MARATHON",
            font_family: p.font_family,
            font_size_pt: p.max_font_size_pt,
            color: p.default_color,
            align: p.align,
          })),
      };

      const saveRes = await request(app)
        .post("/api/v1/designs")
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          product_id: productId,
          template_id: templateId,
          name: "Race Bib Proof Test",
          configuration: {
            width_mm: baseWidthMm,
            height_mm: baseHeightMm,
            orientation: "landscape",
            material_key: baseMaterialKey,
            finishing_keys: baseFinishingKeys,
            quantity: 100,
          },
          design_json: designDoc,
        });

      expect(saveRes.status).toBe(201);
      savedDesignId = (saveRes.body as { data: SavedDesignView }).data.id;
      createdDesignIds.add(savedDesignId);

      const mockStripe: CheckoutStripeClient = {
        checkout: {
          sessions: {
            create: () =>
              Promise.resolve({
                id: `cs_test_proof_${runId}`,
                url: `https://checkout.stripe.com/c/pay/cs_test_proof_${runId}`,
              }),
          },
        },
      };

      const checkoutResult = await createCheckoutOrder(
        {
          id: customerAId,
          email: customerAEmail,
          role: "customer",
          organization_id: customerAOrgId,
          full_name: "Proof Customer A",
          phone: null,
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
          idempotency_key: `proof-gate-${runId}`,
        },
        { stripeClient: mockStripe }
      );

      orderId = checkoutResult.orderId;
      createdOrderIds.add(orderId);

      // Before payment verification, approval gate must block with 409 PROOF_NOT_APPROVED.
      await expect(assertProofApproved(orderId)).rejects.toMatchObject({
        statusCode: 409,
        code: "PROOF_NOT_APPROVED",
      });

      const eventId = `evt_proof_${runId}`;
      createdEventIds.add(eventId);
      const rawWebhookPayload = JSON.stringify({
        id: eventId,
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: checkoutResult.stripeSessionId,
            object: "checkout.session",
            payment_intent: `pi_proof_${runId}`,
            payment_status: "paid",
            metadata: {
              order_id: orderId,
              order_number: checkoutResult.orderNumber,
            },
          },
        },
      });
      const signatureHeader = stripeHelper.webhooks.generateTestHeaderString({
        payload: rawWebhookPayload,
        secret: webhookSecret,
      });

      const webhookResult = await handleStripeWebhook(
        Buffer.from(rawWebhookPayload, "utf8"),
        signatureHeader,
        { webhookSecret }
      );
      expect(webhookResult.paymentStatus).toBe("paid");
      expect(webhookResult.stage).toBe("proof");

      // Gate must STILL reject unapproved v1 proof with 409 PROOF_NOT_APPROVED.
      await expect(assertProofApproved(orderId)).rejects.toMatchObject({
        statusCode: 409,
        code: "PROOF_NOT_APPROVED",
      });

      const proofsRes = await request(app)
        .get(`/api/v1/orders/${orderId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`);

      expect(proofsRes.status).toBe(200);
      const overview = (proofsRes.body as { data: OrderProofsOverview }).data;
      expect(overview.order.stage).toBe("proof");
      expect(overview.order.payment_status).toBe("paid");
      expect(overview.order.ready_for_production).toBe(false);
      expect(overview.proofs).toHaveLength(1);
      expect(overview.items).toHaveLength(1);
      expect("production_files" in overview).toBe(false);

      const v1 = overview.proofs[0];
      expect(v1).toBeDefined();
      if (!v1 || !overview.items[0]) {
        throw new Error("Expected initial v1 proof and item");
      }
      orderItemId = overview.items[0].id;
      proofV1Id = v1.id;
      createdProofPaths.add(v1.proof_file_path);

      expect(v1.version_number).toBe(1);
      expect(v1.status).toBe("pending_review");
      expect(v1.signed_preview_url).toMatch(/^https?:\/\//);
      expect(v1.specs?.division_slug).toBe("race_event_numbers");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "enforces unauthenticated 401 and cross-customer 403 isolation on proof endpoints",
    async () => {
      const [unauthGet, foreignGet, foreignApprove, foreignChange] = await Promise.all([
        request(app).get(`/api/v1/orders/${orderId}/proofs`),
        request(app)
          .get(`/api/v1/orders/${orderId}/proofs`)
          .set("Authorization", `Bearer ${customerBToken}`),
        request(app)
          .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/approve`)
          .set("Authorization", `Bearer ${customerBToken}`)
          .send({}),
        request(app)
          .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/request-changes`)
          .set("Authorization", `Bearer ${customerBToken}`)
          .send({ comment: "Unauthorized tamper attempt" }),
      ]);

      expect(unauthGet.status).toBe(401);
      expect(foreignGet.status).toBe(403);
      expect(foreignApprove.status).toBe(403);
      expect(foreignChange.status).toBe(403);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "logs change requests cleanly, blocks direct approval while changes_requested, and keeps gate locked",
    async () => {
      const emptyCommentRes = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/request-changes`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ comment: "  " });

      expect(emptyCommentRes.status).toBe(400);

      const changeRes = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/request-changes`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          comment: "Increase bib number font contrast and shift crest 2mm right",
        });

      expect(changeRes.status).toBe(200);
      const changeData = (changeRes.body as { data: ProofMutationResult }).data;
      expect(changeData.proof.status).toBe("changes_requested");
      expect(changeData.ready_for_production).toBe(false);
      expect(changeData.audit_log.action).toBe("changes_requested");
      expect(changeData.audit_log.actor_user_id).toBe(customerAId);
      expect(changeData.audit_log.actor_email).toBe(customerAEmail);
      expect(changeData.audit_log.version_number).toBe(1);

      // Cannot approve v1 while changes_requested until v2 is submitted.
      const approvePendingRevisionRes = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/approve`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ confirmed: true });

      expect(approvePendingRevisionRes.status).toBe(409);
      expect((approvePendingRevisionRes.body as ApiErrorBody).error.code).toBe(
        "PROOF_REVISION_REQUIRED"
      );

      // Hard gate remains locked.
      await expect(assertProofApproved(orderId)).rejects.toMatchObject({
        statusCode: 409,
        code: "PROOF_NOT_APPROVED",
      });

      const { data: changeNotif } = await adminClient
        .from("notification_logs")
        .select("template_key, status")
        .eq("order_id", orderId)
        .eq("template_key", "change_requested");

      expect(changeNotif?.length).toBeGreaterThanOrEqual(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "submits v2 superseding v1 without losing history, blocks approving stale v1, and unlocks gate on v2 approval",
    async () => {
      const updatedDoc: DesignerDocument = {
        ...designDoc,
        elements: designDoc.elements.map((el) =>
          el.placeholder_key === "runner_name" || el.id.includes("name")
            ? { ...el, text: "VALLEY TRAIL ULTRA 2026" }
            : el
        ),
      };

      const v2Res = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({
          order_item_id: orderItemId,
          design_json: updatedDoc,
          note: "Updated event title for v2 review",
        });

      expect(v2Res.status).toBe(201);
      const v2Data = (v2Res.body as { data: ProofMutationResult }).data;
      proofV2Id = v2Data.proof.id;
      createdProofPaths.add(v2Data.proof.proof_file_path);

      expect(v2Data.proof.version_number).toBe(2);
      expect(v2Data.proof.status).toBe("pending_review");
      expect(v2Data.ready_for_production).toBe(false);
      expect(v2Data.stage).toBe("proof");

      // Approving stale/superseded v1 must fail with 409.
      const staleApproveRes = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV1Id}/approve`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({});
      expect(staleApproveRes.status).toBe(409);

      // Verify full history preserves v1 (now superseded) alongside v2.
      const historyRes = await request(app)
        .get(`/api/v1/orders/${orderId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(historyRes.status).toBe(200);
      const history = (historyRes.body as { data: OrderProofsOverview }).data;
      expect(history.proofs).toHaveLength(2);
      const storedV1 = history.proofs.find((p) => p.version_number === 1);
      const storedV2 = history.proofs.find((p) => p.version_number === 2);
      expect(storedV1?.status).toBe("superseded");
      expect(storedV2?.status).toBe("pending_review");

      // Approve v2 -> unlocks gate while keeping orders.stage = 'proof'.
      const approveV2Res = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV2Id}/approve`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ confirmed: true, comment: "Typography and placement confirmed" });

      expect(approveV2Res.status).toBe(200);
      const approvedData = (approveV2Res.body as { data: ProofMutationResult }).data;
      expect(approvedData.proof.status).toBe("approved");
      expect(approvedData.ready_for_production).toBe(true);
      expect(approvedData.stage).toBe("proof");
      expect(approvedData.audit_log.action).toBe("approved");
      expect(approvedData.audit_log.actor_user_id).toBe(customerAId);
      expect(approvedData.audit_log.actor_email).toBe(customerAEmail);
      expect(approvedData.audit_log.proof_version_id).toBe(proofV2Id);
      expect(approvedData.audit_log.version_number).toBe(2);
      expect(approvedData.audit_log.acted_at).toBeTruthy();

      const gate = await assertProofApproved(orderId);
      expect(gate.ready_for_production).toBe(true);
      expect(gate.latest_approved_proof_ids).toEqual([proofV2Id]);

      const { data: approvedNotifs } = await adminClient
        .from("notification_logs")
        .select("template_key")
        .eq("order_id", orderId)
        .eq("template_key", "proof_approved");
      expect(approvedNotifs?.length).toBeGreaterThanOrEqual(1);
    },
    TEST_TIMEOUT_MS
  );

  it(
    "invalidates approved proof automatically on post-approval design or item edits and re-locks gate until re-approved",
    async () => {
      // 1) Modifying linked saved_design via PATCH /api/v1/designs/:id invalidates v2 -> creates pending v3.
      const patchedDoc: DesignerDocument = {
        ...designDoc,
        elements: designDoc.elements.map((el) =>
          el.placeholder_key === "runner_name" || el.id.includes("name")
            ? { ...el, text: "VALLEY TRAIL FINAL EDIT" }
            : el
        ),
      };

      const patchDesignRes = await request(app)
        .patch(`/api/v1/designs/${savedDesignId}`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ design_json: patchedDoc });

      expect(patchDesignRes.status).toBe(200);

      // Gate must immediately re-lock with 409 PROOF_NOT_APPROVED.
      let caughtError: unknown;
      try {
        await assertProofApproved(orderId);
      } catch (err: unknown) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(AppError);
      expect((caughtError as AppError).statusCode).toBe(409);
      expect((caughtError as AppError).code).toBe("PROOF_NOT_APPROVED");

      const afterEditGate = await getOrderApprovalGateStatus(orderId);
      expect(afterEditGate.ready_for_production).toBe(false);
      expect(afterEditGate.items[0]?.latest_version_number).toBe(3);
      expect(afterEditGate.items[0]?.latest_status).toBe("pending_review");

      const proofsAfterDesignEditRes = await request(app)
        .get(`/api/v1/orders/${orderId}/proofs`)
        .set("Authorization", `Bearer ${customerAToken}`);
      expect(proofsAfterDesignEditRes.status).toBe(200);
      const overview3 = (proofsAfterDesignEditRes.body as { data: OrderProofsOverview }).data;
      expect(overview3.proofs).toHaveLength(3);
      expect(overview3.order.ready_for_production).toBe(false);

      const v2AfterEdit = overview3.proofs.find((p) => p.version_number === 2);
      const v3 = overview3.proofs.find((p) => p.version_number === 3);
      expect(v2AfterEdit?.status).toBe("superseded");
      expect(v3?.status).toBe("pending_review");
      if (!v3) {
        throw new Error("Expected v3 created after design edit invalidation");
      }
      proofV3Id = v3.id;
      createdProofPaths.add(v3.proof_file_path);

      const invalidatedLog = overview3.audit_logs.find(
        (l) => l.action === "invalidated" && l.proof_version_id === proofV2Id
      );
      expect(invalidatedLog).toBeDefined();
      expect(invalidatedLog?.actor_user_id).toBe(customerAId);

      // Approve v3 -> unlocks again.
      const approveV3Res = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV3Id}/approve`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ confirmed: true });
      expect(approveV3Res.status).toBe(200);
      await expect(assertProofApproved(orderId)).resolves.toMatchObject({
        ready_for_production: true,
      });

      // 2) Post-approval CSV/config edit invalidation hook -> supersedes v3, creates v4 pending_review, re-locks gate.
      const csvInvalidation = await invalidateOrderItemProofOnEdit({
        orderId,
        orderItemId,
        actorUserId: customerAId,
        actorEmail: customerAEmail,
        reason: "Updated variable-data CSV attachment invalidated approved v3",
        updatedCsvPath: `orders/sample/${runId}.csv`,
        updatedCsvRowCount: 100,
      });
      proofV4Id = csvInvalidation.proof.id;
      createdProofPaths.add(csvInvalidation.proof.proof_file_path);

      expect(csvInvalidation.proof.version_number).toBe(4);
      expect(csvInvalidation.proof.status).toBe("pending_review");
      expect(csvInvalidation.ready_for_production).toBe(false);

      await expect(assertProofApproved(orderId)).rejects.toMatchObject({
        statusCode: 409,
        code: "PROOF_NOT_APPROVED",
      });

      // Approving v4 unlocks once more cleanly.
      const approveV4Res = await request(app)
        .post(`/api/v1/orders/${orderId}/proofs/${proofV4Id}/approve`)
        .set("Authorization", `Bearer ${customerAToken}`)
        .send({ confirmed: true });
      expect(approveV4Res.status).toBe(200);
      await expect(assertProofApproved(orderId)).resolves.toMatchObject({
        ready_for_production: true,
        latest_approved_proof_ids: [proofV4Id],
      });
    },
    TEST_TIMEOUT_MS
  );
});
