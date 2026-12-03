import type { DivisionSlug, OrderStage, PaymentStatus, ProofStatus } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { getSupabaseAdminClient } from "../../lib/supabase";
import { toFiniteNumber } from "../catalog/catalog.mappers";

export const PROOF_SIGNED_URL_TTL_SECONDS = 300;

interface GateOrderRow {
  id: string;
  order_number: string;
  payment_status: PaymentStatus;
  stage: OrderStage;
}

interface GateOrderItemRow {
  id: string;
  order_id: string;
  division_slug: DivisionSlug;
  product_name: string;
}

interface GateProofVersionRow {
  id: string;
  order_item_id: string;
  version_number: number | string;
  status: ProofStatus;
  created_at: string;
}

interface GateApprovalLogRow {
  id: string;
  proof_version_id: string;
  actor_user_id: string;
  actor_email: string;
  acted_at: string;
}

/**
 * Per-item proof approval status evaluated against the latest active proof version
 * and immutable `proof_approval_logs` audit trail.
 */
export interface OrderItemApprovalStatus {
  order_item_id: string;
  division_slug: DivisionSlug;
  product_name: string;
  latest_proof_id: string | null;
  latest_version_number: number | null;
  latest_status: ProofStatus | null;
  approved_log_id: string | null;
  approved_at: string | null;
  approved_by_user_id: string | null;
  approved_by_email: string | null;
  approved: boolean;
}

/**
 * Order-wide readiness snapshot computed strictly from verified payment capture,
 * latest active proof versions per item, and matching approval audit logs.
 */
export interface OrderApprovalGateStatus {
  order_id: string;
  order_number: string;
  payment_status: PaymentStatus;
  stage: OrderStage;
  ready_for_production: boolean;
  blocking_reason: string | null;
  items: OrderItemApprovalStatus[];
  latest_approved_proof_ids: string[];
}

/**
 * Computes whether an order (or a single order item) has cleared both verified
 * payment capture and latest-version proof approval with an immutable audit entry.
 */
export async function getOrderApprovalGateStatus(
  orderId: string,
  orderItemId?: string
): Promise<OrderApprovalGateStatus> {
  const supabase = getSupabaseAdminClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, order_number, payment_status, stage")
    .eq("id", orderId)
    .maybeSingle<GateOrderRow>();

  if (orderError) {
    throw new AppError(500, "APPROVAL_GATE_QUERY_FAILED", "Failed querying order status");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  let itemsQuery = supabase
    .from("order_items")
    .select("id, order_id, division_slug, product_name")
    .eq("order_id", order.id);

  if (orderItemId) {
    itemsQuery = itemsQuery.eq("id", orderItemId);
  }

  const { data: itemRows, error: itemsError } = await itemsQuery;
  if (itemsError) {
    throw new AppError(500, "APPROVAL_GATE_QUERY_FAILED", "Failed querying order line items");
  }

  const items = (itemRows ?? []) as GateOrderItemRow[];
  if (items.length === 0) {
    if (orderItemId) {
      throw new AppError(
        404,
        "ORDER_ITEM_NOT_FOUND",
        "Order line item was not found on this order"
      );
    }
    return {
      order_id: order.id,
      order_number: order.order_number,
      payment_status: order.payment_status,
      stage: order.stage,
      ready_for_production: false,
      blocking_reason: "Order has no line items awaiting proof approval",
      items: [],
      latest_approved_proof_ids: [],
    };
  }

  const itemIds = items.map((item) => item.id);
  const { data: proofRows, error: proofsError } = await supabase
    .from("proof_versions")
    .select("id, order_item_id, version_number, status, created_at")
    .eq("order_id", order.id)
    .in("order_item_id", itemIds)
    .order("version_number", { ascending: false });

  if (proofsError) {
    throw new AppError(
      500,
      "APPROVAL_GATE_QUERY_FAILED",
      "Failed querying proof versions for approval gate"
    );
  }

  const latestByItem = new Map<string, GateProofVersionRow>();
  for (const row of (proofRows ?? []) as GateProofVersionRow[]) {
    if (!latestByItem.has(row.order_item_id)) {
      latestByItem.set(row.order_item_id, row);
    }
  }

  const latestProofIds = Array.from(latestByItem.values()).map((row) => row.id);
  const approvedLogByProofId = new Map<string, GateApprovalLogRow>();

  if (latestProofIds.length > 0) {
    const { data: logRows, error: logError } = await supabase
      .from("proof_approval_logs")
      .select("id, proof_version_id, actor_user_id, actor_email, acted_at")
      .eq("order_id", order.id)
      .eq("action", "approved")
      .in("proof_version_id", latestProofIds)
      .order("acted_at", { ascending: false });

    if (logError) {
      throw new AppError(
        500,
        "APPROVAL_GATE_QUERY_FAILED",
        "Failed querying proof approval logs"
      );
    }

    for (const log of (logRows ?? []) as GateApprovalLogRow[]) {
      if (!approvedLogByProofId.has(log.proof_version_id)) {
        approvedLogByProofId.set(log.proof_version_id, log);
      }
    }
  }

  const itemStatuses: OrderItemApprovalStatus[] = [];
  const blockingReasons: string[] = [];
  const latestApprovedProofIds: string[] = [];

  if (order.payment_status !== "paid") {
    blockingReasons.push(
      `Order payment_status is '${order.payment_status}'; verified payment capture is required`
    );
  }

  for (const item of items) {
    const latestProof = latestByItem.get(item.id) ?? null;
    const latestVersionNumber = latestProof
      ? toFiniteNumber(latestProof.version_number, "proof_versions.version_number")
      : null;
    const approvalLog = latestProof
      ? approvedLogByProofId.get(latestProof.id) ?? null
      : null;

    const itemApproved =
      order.payment_status === "paid" &&
      latestProof !== null &&
      latestProof.status === "approved" &&
      approvalLog !== null;

    if (!latestProof) {
      blockingReasons.push(`No proof version exists yet for item '${item.product_name}'`);
    } else if (latestProof.status !== "approved") {
      blockingReasons.push(
        `Latest proof v${latestVersionNumber} for '${item.product_name}' has status '${latestProof.status}'`
      );
    } else if (!approvalLog) {
      blockingReasons.push(
        `Proof v${latestVersionNumber} for '${item.product_name}' lacks an approval audit log entry`
      );
    } else if (order.payment_status === "paid") {
      latestApprovedProofIds.push(latestProof.id);
    }

    itemStatuses.push({
      order_item_id: item.id,
      division_slug: item.division_slug,
      product_name: item.product_name,
      latest_proof_id: latestProof?.id ?? null,
      latest_version_number: latestVersionNumber,
      latest_status: latestProof?.status ?? null,
      approved_log_id: approvalLog?.id ?? null,
      approved_at: approvalLog?.acted_at ?? null,
      approved_by_user_id: approvalLog?.actor_user_id ?? null,
      approved_by_email: approvalLog?.actor_email ?? null,
      approved: itemApproved,
    });
  }

  const readyForProduction =
    order.payment_status === "paid" &&
    itemStatuses.length > 0 &&
    itemStatuses.every((item) => item.approved);

  return {
    order_id: order.id,
    order_number: order.order_number,
    payment_status: order.payment_status,
    stage: order.stage,
    ready_for_production: readyForProduction,
    blocking_reason: readyForProduction
      ? null
      : blockingReasons.join("; ") || "Proof approval is required before production",
    items: itemStatuses,
    latest_approved_proof_ids: latestApprovedProofIds,
  };
}

/**
 * Hard server-side approval gate used by ALL print-file generators, admin file downloads,
 * and stage transitions into `production`. Throws `409 PROOF_NOT_APPROVED` until every
 * targeted item has its latest active proof approved with an immutable audit entry.
 */
export async function assertProofApproved(
  orderId: string,
  orderItemId?: string
): Promise<OrderApprovalGateStatus> {
  const gateStatus = await getOrderApprovalGateStatus(orderId, orderItemId);

  if (!gateStatus.ready_for_production) {
    throw new AppError(
      409,
      "PROOF_NOT_APPROVED",
      gateStatus.blocking_reason ??
        "Production files remain locked until the active proof version is explicitly approved",
      {
        orderId: gateStatus.order_id,
        orderNumber: gateStatus.order_number,
        paymentStatus: gateStatus.payment_status,
        stage: gateStatus.stage,
        readyForProduction: false,
        items: gateStatus.items,
      }
    );
  }

  return gateStatus;
}
