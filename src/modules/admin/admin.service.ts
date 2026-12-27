import { env } from "../../config/env";
import type {
  DesignerDocument,
  DivisionSlug,
  OrderStage,
  OrgRole,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { AuthenticatedUser, AuthUserRole } from "../auth/auth.types";
import { toFiniteNumber, type DivisionDbRow } from "../catalog/catalog.mappers";
import { createArtworkSignedUrl } from "../designer/artwork-upload.service";
import type { SavedDesignConfiguration } from "../designer/designer.types";
import { defaultEmailService, type EmailService } from "../notifications/email.service";
import type {
  OrderDbRow,
  OrderItemDbRow,
  ProofVersionDbRow,
  XeroSalesInvoicePayload,
} from "../orders/orders.types";
import {
  assertProofApproved,
  getOrderApprovalGateStatus,
} from "../production/approval-gate";
import { evaluatePipelineStageTransition } from "../production/pipeline-state-machine";
import type { ProductionFileDbRow } from "../production/production.types";
import { getOrderProofs } from "../proofs/proofs.service";
import type {
  AdminAnalyticsQuery,
  AdminUsersQuery,
  ListAdminOrdersQuery,
  UpdateAdminOrderStageInput,
} from "./admin.schemas";
import type {
  AdminAnalyticsReport,
  AdminArchiveResult,
  AdminCustomerBrief,
  AdminDivisionThroughput,
  AdminOrderDetail,
  AdminOrderItemDetail,
  AdminOrdersListResponse,
  AdminOrderSummary,
  AdminOrganizationBrief,
  AdminProductionFileDownloadView,
  AdminProductionFileView,
  AdminStageUpdateResult,
  AdminUsersListResponse,
  AdminUserSummary,
  XeroExportResult,
} from "./admin.types";
import {
  defaultXeroSyncAdapter,
  type XeroEligibleOrderRecord,
  type XeroSyncAdapter,
} from "./xero-export.service";

const ORDER_SELECT_COLUMNS =
  "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at";

const ORDER_ITEM_SELECT_COLUMNS =
  "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count";

const PROOF_SELECT_COLUMNS =
  "id, order_id, order_item_id, version_number, status, proof_file_path, source_snapshot, customer_comment, created_by, created_at";

const PRODUCTION_FILE_SELECT_COLUMNS =
  "id, order_id, order_item_id, proof_version_id, file_type, storage_path, file_name, checksum_sha256, dpi, bleed_mm, row_index, generated_at";

const PRODUCTION_SIGNED_URL_TTL_SECONDS = 300;

interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: AuthUserRole;
  created_at: string;
  updated_at: string;
}

interface OrganizationRow {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
  is_corporate: boolean;
}

interface OrgMemberRow {
  user_id: string;
  organization_id: string;
  org_role: OrgRole;
}

interface ApprovalLogIdRow {
  proof_version_id: string;
}

export interface AdminServiceDependencies {
  emailService?: EmailService | undefined;
  xeroAdapter?: XeroSyncAdapter | undefined;
}

function resolveDateBoundary(raw: string, bound: "start" | "end"): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return bound === "start" ? `${raw}T00:00:00.000Z` : `${raw}T23:59:59.999Z`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, "VALIDATION_ERROR", `Invalid date filter '${raw}'`);
  }
  return parsed.toISOString();
}

function parseSnapshotRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseItemConfig(raw: unknown): {
  configuration: SavedDesignConfiguration;
  design_json: DesignerDocument | null;
  uploaded_artwork_path: string | null;
} {
  const obj = parseSnapshotRecord(raw);
  const finishingKeys = Array.isArray(obj.finishing_keys)
    ? obj.finishing_keys.filter((v): v is string => typeof v === "string")
    : [];
  const orientation =
    obj.orientation === "portrait" ||
    obj.orientation === "landscape" ||
    obj.orientation === "square" ||
    obj.orientation === "custom"
      ? obj.orientation
      : "landscape";

  return {
    configuration: {
      width_mm: typeof obj.width_mm === "number" ? obj.width_mm : 0,
      height_mm: typeof obj.height_mm === "number" ? obj.height_mm : 0,
      orientation,
      material_key: typeof obj.material_key === "string" ? obj.material_key : "standard",
      finishing_keys: finishingKeys,
      quantity: typeof obj.quantity === "number" ? obj.quantity : 1,
    },
    design_json:
      typeof obj.design_json === "object" && obj.design_json !== null
        ? (obj.design_json as DesignerDocument)
        : null,
    uploaded_artwork_path:
      typeof obj.uploaded_artwork_path === "string"
        ? obj.uploaded_artwork_path
        : null,
  };
}

function toPence(amount: number): number {
  return Math.round(amount * 100);
}

function fromPence(pence: number): number {
  return Number((pence / 100).toFixed(2));
}

function escapePostgrestLike(raw: string): string {
  return raw.replace(/[,()*%]/g, "").trim();
}

interface AdminHydratedBatch {
  profilesById: Map<string, ProfileRow>;
  orgsById: Map<string, OrganizationRow>;
  itemsByOrderId: Map<string, OrderItemDbRow[]>;
  latestProofByItemId: Map<string, ProofVersionDbRow>;
  approvedProofIds: Set<string>;
  prodFileCountByOrderId: Map<string, number>;
}

async function hydrateAdminOrdersMeta(
  orders: readonly OrderDbRow[]
): Promise<AdminHydratedBatch> {
  const profilesById = new Map<string, ProfileRow>();
  const orgsById = new Map<string, OrganizationRow>();
  const itemsByOrderId = new Map<string, OrderItemDbRow[]>();
  const latestProofByItemId = new Map<string, ProofVersionDbRow>();
  const approvedProofIds = new Set<string>();
  const prodFileCountByOrderId = new Map<string, number>();

  if (orders.length === 0) {
    return {
      profilesById,
      orgsById,
      itemsByOrderId,
      latestProofByItemId,
      approvedProofIds,
      prodFileCountByOrderId,
    };
  }

  const supabase = getSupabaseAdminClient();
  const orderIds = orders.map((o) => o.id);
  const customerIds = Array.from(new Set(orders.map((o) => o.customer_id)));
  const orgIds = Array.from(new Set(orders.map((o) => o.organization_id)));

  const [profilesRes, orgsRes, itemsRes, proofsRes, prodFilesRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, phone, role, created_at, updated_at")
      .in("id", customerIds),
    supabase
      .from("organizations")
      .select("id, name, billing_email, tax_number, is_corporate")
      .in("id", orgIds),
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .in("order_id", orderIds),
    supabase
      .from("proof_versions")
      .select(PROOF_SELECT_COLUMNS)
      .in("order_id", orderIds)
      .order("version_number", { ascending: false }),
    supabase
      .from("production_files")
      .select("id, order_id")
      .in("order_id", orderIds),
  ]);

  if (
    profilesRes.error ||
    orgsRes.error ||
    itemsRes.error ||
    proofsRes.error ||
    prodFilesRes.error
  ) {
    throw new AppError(
      500,
      "ADMIN_ORDER_QUERY_FAILED",
      "Failed hydrating admin job pipeline records"
    );
  }

  for (const profile of (profilesRes.data ?? []) as ProfileRow[]) {
    profilesById.set(profile.id, profile);
  }
  for (const org of (orgsRes.data ?? []) as OrganizationRow[]) {
    orgsById.set(org.id, org);
  }
  for (const item of (itemsRes.data ?? []) as OrderItemDbRow[]) {
    const existing = itemsByOrderId.get(item.order_id);
    if (existing) {
      existing.push(item);
    } else {
      itemsByOrderId.set(item.order_id, [item]);
    }
  }
  for (const proof of (proofsRes.data ?? []) as ProofVersionDbRow[]) {
    if (!latestProofByItemId.has(proof.order_item_id)) {
      latestProofByItemId.set(proof.order_item_id, proof);
    }
  }
  for (const file of (prodFilesRes.data ?? []) as Array<{ id: string; order_id: string }>) {
    prodFileCountByOrderId.set(
      file.order_id,
      (prodFileCountByOrderId.get(file.order_id) ?? 0) + 1
    );
  }

  const approvedCandidateIds = Array.from(latestProofByItemId.values())
    .filter((proof) => proof.status === "approved")
    .map((proof) => proof.id);

  if (approvedCandidateIds.length > 0) {
    const { data: logRows, error: logError } = await supabase
      .from("proof_approval_logs")
      .select("proof_version_id")
      .eq("action", "approved")
      .in("proof_version_id", approvedCandidateIds);

    if (logError) {
      throw new AppError(
        500,
        "ADMIN_ORDER_QUERY_FAILED",
        "Failed querying approval audit logs for admin queue"
      );
    }
    for (const row of (logRows ?? []) as ApprovalLogIdRow[]) {
      approvedProofIds.add(row.proof_version_id);
    }
  }

  return {
    profilesById,
    orgsById,
    itemsByOrderId,
    latestProofByItemId,
    approvedProofIds,
    prodFileCountByOrderId,
  };
}

function buildAdminOrderSummary(
  order: OrderDbRow,
  meta: AdminHydratedBatch
): AdminOrderSummary {
  const profile = meta.profilesById.get(order.customer_id);
  const org = meta.orgsById.get(order.organization_id);
  const items = meta.itemsByOrderId.get(order.id) ?? [];
  const primaryItem = items[0] ?? null;

  const latestProofs = items
    .map((item) => meta.latestProofByItemId.get(item.id))
    .filter((proof): proof is ProofVersionDbRow => Boolean(proof));

  const latestProof =
    latestProofs.length > 0
      ? latestProofs.reduce((best, curr) =>
          curr.created_at > best.created_at ? curr : best
        )
      : null;

  const blockingReasons: string[] = [];
  if (order.payment_status !== "paid") {
    blockingReasons.push(`Payment status is '${order.payment_status}'`);
  }
  for (const item of items) {
    const proof = meta.latestProofByItemId.get(item.id);
    if (!proof) {
      blockingReasons.push(`Missing proof for '${item.product_name}'`);
    } else if (proof.status !== "approved") {
      blockingReasons.push(`Proof v${proof.version_number} is '${proof.status}'`);
    } else if (!meta.approvedProofIds.has(proof.id)) {
      blockingReasons.push(`Proof v${proof.version_number} missing approval audit log`);
    }
  }

  const readyForProduction =
    order.payment_status === "paid" &&
    items.length > 0 &&
    blockingReasons.length === 0;

  const divisions = Array.from(new Set(items.map((item) => item.division_slug)));
  const hasCsv = items.some((item) => item.has_csv_variable_data);
  const csvRowCount = items.reduce(
    (sum, item) => sum + (item.csv_row_count ?? 0),
    0
  );

  const customer: AdminCustomerBrief = {
    id: order.customer_id,
    email: profile?.email ?? "",
    full_name: profile?.full_name ?? null,
    phone: profile?.phone ?? null,
  };

  const organization: AdminOrganizationBrief = {
    id: order.organization_id,
    name: org?.name ?? "Customer Account",
    billing_email: org?.billing_email ?? null,
    tax_number: org?.tax_number ?? null,
  };

  return {
    id: order.id,
    order_number: order.order_number,
    invoice_number: order.invoice_number,
    stage: order.stage,
    payment_status: order.payment_status,
    is_archived: order.is_archived,
    reordered_from_order_id: order.reordered_from_order_id,
    currency: order.currency,
    subtotal_net: toFiniteNumber(order.subtotal_net, "orders.subtotal_net"),
    discount_total: toFiniteNumber(order.discount_total, "orders.discount_total"),
    vat_rate: toFiniteNumber(order.vat_rate, "orders.vat_rate"),
    vat_amount: toFiniteNumber(order.vat_amount, "orders.vat_amount"),
    total_gross: toFiniteNumber(order.total_gross, "orders.total_gross"),
    xero_sync_status: order.xero_sync_status,
    customer,
    organization,
    item_count: items.length,
    divisions,
    primary_product_name: primaryItem?.product_name ?? null,
    has_csv_variable_data: hasCsv,
    csv_row_count: hasCsv ? csvRowCount : null,
    latest_proof_version: latestProof
      ? toFiniteNumber(latestProof.version_number, "proof_versions.version_number")
      : null,
    latest_proof_status: latestProof ? latestProof.status : null,
    ready_for_production: readyForProduction,
    blocking_reason: readyForProduction
      ? null
      : blockingReasons.join("; ") || "Awaiting proof approval",
    production_file_count: meta.prodFileCountByOrderId.get(order.id) ?? 0,
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}

/**
 * Searchable & filterable Admin Production Queue (`GET /api/v1/admin/orders`).
 * Supports `stage`, `payment_status`, `customer` (name/email/org/order_number), `dateFrom`/`dateTo`,
 * `division` / `product_type`, and `archived` filters.
 */
export async function listAdminOrders(
  query: ListAdminOrdersQuery
): Promise<AdminOrdersListResponse> {
  const supabase = getSupabaseAdminClient();
  const divisionFilter = query.division ?? query.product_type;

  let matchingDivisionOrderIds: string[] | null = null;
  if (divisionFilter) {
    const { data: itemRows, error: itemErr } = await supabase
      .from("order_items")
      .select("order_id")
      .eq("division_slug", divisionFilter);

    if (itemErr) {
      throw new AppError(
        500,
        "ADMIN_ORDER_QUERY_FAILED",
        "Failed filtering orders by division"
      );
    }

    matchingDivisionOrderIds = Array.from(
      new Set(((itemRows ?? []) as Array<{ order_id: string }>).map((r) => r.order_id))
    );

    if (matchingDivisionOrderIds.length === 0) {
      return {
        orders: [],
        total: 0,
        limit: query.limit,
        offset: query.offset,
      };
    }
  }

  let matchingCustomerIds: string[] = [];
  let matchingOrgIds: string[] = [];
  let cleanedCustomerSearch = "";

  if (query.customer) {
    cleanedCustomerSearch = escapePostgrestLike(query.customer);
    if (cleanedCustomerSearch.length > 0) {
      const [profilesMatchRes, orgsMatchRes] = await Promise.all([
        supabase
          .from("profiles")
          .select("id")
          .or(
            `full_name.ilike.%${cleanedCustomerSearch}%,email.ilike.%${cleanedCustomerSearch}%`
          ),
        supabase
          .from("organizations")
          .select("id")
          .ilike("name", `%${cleanedCustomerSearch}%`),
      ]);

      if (profilesMatchRes.error || orgsMatchRes.error) {
        throw new AppError(
          500,
          "ADMIN_ORDER_QUERY_FAILED",
          "Failed searching customer records"
        );
      }

      matchingCustomerIds = ((profilesMatchRes.data ?? []) as Array<{ id: string }>).map(
        (r) => r.id
      );
      matchingOrgIds = ((orgsMatchRes.data ?? []) as Array<{ id: string }>).map(
        (r) => r.id
      );
    }
  }

  let dbQuery = supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS, { count: "exact" })
    .order("created_at", { ascending: false })
    .range(query.offset, query.offset + query.limit - 1);

  if (query.stage) {
    dbQuery = dbQuery.eq("stage", query.stage);
  }
  if (query.payment_status) {
    dbQuery = dbQuery.eq("payment_status", query.payment_status);
  }
  if (query.archived !== undefined) {
    dbQuery = dbQuery.eq("is_archived", query.archived);
  }
  if (query.dateFrom) {
    dbQuery = dbQuery.gte("created_at", resolveDateBoundary(query.dateFrom, "start"));
  }
  if (query.dateTo) {
    dbQuery = dbQuery.lte("created_at", resolveDateBoundary(query.dateTo, "end"));
  }
  if (matchingDivisionOrderIds !== null) {
    dbQuery = dbQuery.in("id", matchingDivisionOrderIds);
  }

  if (cleanedCustomerSearch.length > 0) {
    const orClauses = [
      `order_number.ilike.%${cleanedCustomerSearch}%`,
      `invoice_number.ilike.%${cleanedCustomerSearch}%`,
    ];
    if (matchingCustomerIds.length > 0) {
      orClauses.push(`customer_id.in.(${matchingCustomerIds.join(",")})`);
    }
    if (matchingOrgIds.length > 0) {
      orClauses.push(`organization_id.in.(${matchingOrgIds.join(",")})`);
    }
    dbQuery = dbQuery.or(orClauses.join(","));
  }

  const { data: orderRows, error, count } = await dbQuery;
  if (error) {
    throw new AppError(500, "ADMIN_ORDER_QUERY_FAILED", "Failed querying admin orders");
  }

  const rows = (orderRows ?? []) as OrderDbRow[];
  const meta = await hydrateAdminOrdersMeta(rows);

  return {
    orders: rows.map((row) => buildAdminOrderSummary(row, meta)),
    total: typeof count === "number" ? count : rows.length,
    limit: query.limit,
    offset: query.offset,
  };
}

/**
 * Loads the complete internal staff job dossier (`GET /api/v1/admin/orders/:id`),
 * including proof revisions, audit logs, approval gate status, and `production_files`.
 * Short-lived signed URLs on `production-files` are populated ONLY when `ready_for_production === true`.
 */
export async function getAdminOrderDetail(
  actorUser: AuthenticatedUser,
  orderId: string
): Promise<AdminOrderDetail> {
  const supabase = getSupabaseAdminClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (orderError) {
    throw new AppError(500, "ADMIN_ORDER_QUERY_FAILED", "Failed loading order dossier");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  const [meta, gateStatus, proofOverview, prodFilesRes] = await Promise.all([
    hydrateAdminOrdersMeta([order]),
    getOrderApprovalGateStatus(order.id),
    getOrderProofs(actorUser, order.id),
    supabase
      .from("production_files")
      .select(PRODUCTION_FILE_SELECT_COLUMNS)
      .eq("order_id", order.id)
      .order("row_index", { ascending: true, nullsFirst: true }),
  ]);

  if (prodFilesRes.error) {
    throw new AppError(
      500,
      "ADMIN_ORDER_QUERY_FAILED",
      "Failed loading production files for order dossier"
    );
  }

  const summary = buildAdminOrderSummary(order, meta);
  const rawItems = meta.itemsByOrderId.get(order.id) ?? [];

  const items: AdminOrderItemDetail[] = await Promise.all(
    rawItems.map(async (item) => {
      const parsed = parseItemConfig(item.configuration);
      const uploadedSignedUrl = parsed.uploaded_artwork_path
        ? await createArtworkSignedUrl(parsed.uploaded_artwork_path)
        : null;

      return {
        id: item.id,
        product_id: item.product_id,
        saved_design_id: item.saved_design_id,
        division_slug: item.division_slug,
        product_name: item.product_name,
        configuration: parsed.configuration,
        design_json: parsed.design_json,
        uploaded_artwork_path: parsed.uploaded_artwork_path,
        uploaded_artwork_signed_url: uploadedSignedUrl,
        quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
        unit_price_net: toFiniteNumber(item.unit_price_net, "order_items.unit_price_net"),
        discount_percent: toFiniteNumber(
          item.discount_percent,
          "order_items.discount_percent"
        ),
        line_total_net: toFiniteNumber(item.line_total_net, "order_items.line_total_net"),
        line_vat: toFiniteNumber(item.line_vat, "order_items.line_vat"),
        line_total_gross: toFiniteNumber(
          item.line_total_gross,
          "order_items.line_total_gross"
        ),
        xero_account_code: item.xero_account_code,
        xero_tax_type: item.xero_tax_type,
        has_csv_variable_data: item.has_csv_variable_data,
        csv_upload_path: item.csv_upload_path,
        csv_row_count: item.csv_row_count,
      };
    })
  );

  const rawProdFiles = (prodFilesRes.data ?? []) as ProductionFileDbRow[];
  const productionFiles: AdminProductionFileView[] = await Promise.all(
    rawProdFiles.map(async (row) => {
      let signedDownloadUrl: string | null = null;
      if (gateStatus.ready_for_production) {
        const { data: signedData } = await supabase.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .createSignedUrl(row.storage_path, PRODUCTION_SIGNED_URL_TTL_SECONDS);
        signedDownloadUrl = signedData?.signedUrl ?? null;
      }

      return {
        id: row.id,
        order_id: row.order_id,
        order_item_id: row.order_item_id,
        proof_version_id: row.proof_version_id,
        file_type: row.file_type,
        storage_path: row.storage_path,
        file_name: row.file_name,
        checksum_sha256: row.checksum_sha256,
        dpi: toFiniteNumber(row.dpi, "production_files.dpi"),
        bleed_mm: toFiniteNumber(row.bleed_mm, "production_files.bleed_mm"),
        row_index: row.row_index,
        generated_at: row.generated_at,
        signed_download_url: signedDownloadUrl,
      };
    })
  );

  return {
    ...summary,
    xero_payload: order.xero_payload as XeroSalesInvoicePayload,
    items,
    proofs: proofOverview.proofs,
    audit_logs: proofOverview.audit_logs,
    approval_gate: gateStatus,
    production_files: productionFiles,
  };
}

/**
 * Advances an order along the canonical pipeline (`PATCH /api/v1/admin/orders/:id/stage`).
 * Enforces `assertProofApproved` before entering `production` or `completed` (`409`),
 * logs audit context with actor identity, and fires `sendStatusChanged` / `sendOrderCompleted`.
 */
export async function advanceAdminOrderStage(
  actorUser: AuthenticatedUser,
  orderId: string,
  input: UpdateAdminOrderStageInput,
  deps: AdminServiceDependencies = {}
): Promise<AdminStageUpdateResult> {
  const supabase = getSupabaseAdminClient();
  const emailService = deps.emailService ?? defaultEmailService;

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (orderError) {
    throw new AppError(500, "ADMIN_STAGE_FAILED", "Failed loading order for stage update");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  const [gateStatus, proofsCountRes, prodFilesCountRes, profileRes] = await Promise.all([
    getOrderApprovalGateStatus(order.id),
    supabase
      .from("proof_versions")
      .select("id", { count: "exact", head: true })
      .eq("order_id", order.id),
    supabase
      .from("production_files")
      .select("id", { count: "exact", head: true })
      .eq("order_id", order.id),
    supabase
      .from("profiles")
      .select("email")
      .eq("id", order.customer_id)
      .maybeSingle<{ email: string }>(),
  ]);

  if (input.stage === "production" || input.stage === "completed") {
    await assertProofApproved(order.id);
  }

  const transition = evaluatePipelineStageTransition({
    currentStage: order.stage,
    targetStage: input.stage,
    paymentStatus: order.payment_status,
    itemCount: gateStatus.items.length,
    proofCount: proofsCountRes.count ?? 0,
    readyForProduction: gateStatus.ready_for_production,
    productionFileCount: prodFilesCountRes.count ?? 0,
    isArchived: order.is_archived,
  });

  const { data: updatedOrder, error: updateError } = await supabase
    .from("orders")
    .update({ stage: transition.nextStage })
    .eq("id", order.id)
    .select(ORDER_SELECT_COLUMNS)
    .single<OrderDbRow>();

  if (updateError || !updatedOrder) {
    throw new AppError(500, "ADMIN_STAGE_FAILED", "Failed persisting pipeline stage update");
  }

  logger.info(
    {
      orderId: updatedOrder.id,
      orderNumber: updatedOrder.order_number,
      actorUserId: actorUser.id,
      previousStage: transition.previousStage,
      nextStage: transition.nextStage,
      note: input.note ?? null,
    },
    "Admin advanced order pipeline stage"
  );

  const recipientEmail = profileRes.data?.email ?? "";
  if (recipientEmail) {
    const notifications: Array<Promise<unknown>> = [
      emailService.sendStatusChanged({
        orderId: updatedOrder.id,
        orderNumber: updatedOrder.order_number,
        recipientEmail,
        previousStage: transition.previousStage,
        nextStage: transition.nextStage,
      }),
    ];

    if (transition.nextStage === "completed") {
      notifications.push(
        emailService.sendOrderCompleted({
          orderId: updatedOrder.id,
          orderNumber: updatedOrder.order_number,
          recipientEmail,
        })
      );
    }

    await Promise.allSettled(notifications);
  }

  return {
    order_id: updatedOrder.id,
    order_number: updatedOrder.order_number,
    previous_stage: transition.previousStage,
    stage: updatedOrder.stage,
    ready_for_production: gateStatus.ready_for_production,
    note: input.note ?? null,
    updated_at: updatedOrder.updated_at,
  };
}

/**
 * Archives or unarchives a completed order (`POST /api/v1/admin/orders/:id/archive`).
 */
export async function archiveAdminOrder(
  actorUser: AuthenticatedUser,
  orderId: string,
  archived: boolean
): Promise<AdminArchiveResult> {
  const supabase = getSupabaseAdminClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (orderError) {
    throw new AppError(500, "ADMIN_ARCHIVE_FAILED", "Failed loading order for archive");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  if (archived && order.stage !== "completed") {
    throw new AppError(
      409,
      "ORDER_NOT_COMPLETED",
      `Only 'completed' orders can be archived (current stage: '${order.stage}')`
    );
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ is_archived: archived })
    .eq("id", order.id)
    .select(ORDER_SELECT_COLUMNS)
    .single<OrderDbRow>();

  if (updateError || !updated) {
    throw new AppError(500, "ADMIN_ARCHIVE_FAILED", "Failed updating order archive state");
  }

  logger.info(
    {
      orderId: updated.id,
      orderNumber: updated.order_number,
      actorUserId: actorUser.id,
      isArchived: updated.is_archived,
    },
    "Admin updated order archive flag"
  );

  return {
    order_id: updated.id,
    order_number: updated.order_number,
    stage: updated.stage,
    is_archived: updated.is_archived,
    updated_at: updated.updated_at,
  };
}

/**
 * Generates an admin-only short-lived (`<= 300s`) signed download URL for a generated
 * high-resolution PDF, PNG, or CSV batch ZIP (`GET /api/v1/admin/orders/:id/files/:fileId/download`).
 * Strictly gated by `assertProofApproved` (`409 PROOF_NOT_APPROVED`).
 */
export async function getAdminProductionFileDownloadUrl(
  actorUser: AuthenticatedUser,
  orderId: string,
  fileId: string
): Promise<AdminProductionFileDownloadView> {
  const supabase = getSupabaseAdminClient();

  const [orderRes, fileRes] = await Promise.all([
    supabase
      .from("orders")
      .select("id, order_number")
      .eq("id", orderId)
      .maybeSingle<{ id: string; order_number: string }>(),
    supabase
      .from("production_files")
      .select(PRODUCTION_FILE_SELECT_COLUMNS)
      .eq("id", fileId)
      .eq("order_id", orderId)
      .maybeSingle<ProductionFileDbRow>(),
  ]);

  if (orderRes.error || fileRes.error) {
    throw new AppError(
      500,
      "PRODUCTION_DOWNLOAD_FAILED",
      "Failed loading production file metadata"
    );
  }
  if (!orderRes.data) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }
  if (!fileRes.data) {
    throw new AppError(
      404,
      "PRODUCTION_FILE_NOT_FOUND",
      "Production file was not found on this order"
    );
  }

  // Hard server-side approval gate BEFORE signing any private `production-files` URL.
  await assertProofApproved(orderId, fileRes.data.order_item_id);

  const { data: signedData, error: signError } = await supabase.storage
    .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
    .createSignedUrl(fileRes.data.storage_path, PRODUCTION_SIGNED_URL_TTL_SECONDS);

  if (signError || !signedData?.signedUrl) {
    throw new AppError(
      502,
      "PRODUCTION_SIGNING_FAILED",
      `Failed generating signed URL for production file: ${signError?.message ?? "unknown"}`
    );
  }

  logger.info(
    {
      orderId: orderRes.data.id,
      fileId: fileRes.data.id,
      fileName: fileRes.data.file_name,
      actorUserId: actorUser.id,
    },
    "Admin generated short-lived signed download URL for production file"
  );

  return {
    file_id: fileRes.data.id,
    order_id: orderRes.data.id,
    order_number: orderRes.data.order_number,
    file_name: fileRes.data.file_name,
    file_type: fileRes.data.file_type,
    checksum_sha256: fileRes.data.checksum_sha256,
    dpi: toFiniteNumber(fileRes.data.dpi, "production_files.dpi"),
    bleed_mm: toFiniteNumber(fileRes.data.bleed_mm, "production_files.bleed_mm"),
    row_index: fileRes.data.row_index,
    expires_in_seconds: PRODUCTION_SIGNED_URL_TTL_SECONDS,
    download_url: signedData.signedUrl,
  };
}

/**
 * Computes order totals, payment-status-filtered revenue metrics (including `paid`,
 * excluding `unpaid`/`failed`, and explicitly accounting for `refunded`), pipeline breakdown,
 * and product-family throughput across divisions (`GET /api/v1/admin/analytics`).
 */
export async function getAdminAnalytics(
  query: AdminAnalyticsQuery
): Promise<AdminAnalyticsReport> {
  const supabase = getSupabaseAdminClient();
  const divisionFilter = (query.division ?? query.product_type ?? null) as
    | DivisionSlug
    | null;

  let matchingDivisionOrderIds: string[] | null = null;
  if (divisionFilter) {
    const { data: itemRows, error: itemErr } = await supabase
      .from("order_items")
      .select("order_id")
      .eq("division_slug", divisionFilter);

    if (itemErr) {
      throw new AppError(
        500,
        "ANALYTICS_QUERY_FAILED",
        "Failed filtering analytics by division"
      );
    }

    matchingDivisionOrderIds = Array.from(
      new Set(((itemRows ?? []) as Array<{ order_id: string }>).map((r) => r.order_id))
    );
  }

  let ordersQuery = supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .order("created_at", { ascending: false });

  if (query.dateFrom) {
    ordersQuery = ordersQuery.gte(
      "created_at",
      resolveDateBoundary(query.dateFrom, "start")
    );
  }
  if (query.dateTo) {
    ordersQuery = ordersQuery.lte("created_at", resolveDateBoundary(query.dateTo, "end"));
  }
  if (matchingDivisionOrderIds !== null && matchingDivisionOrderIds.length > 0) {
    ordersQuery = ordersQuery.in("id", matchingDivisionOrderIds);
  }

  const [divisionsRes, ordersRes] = await Promise.all([
    supabase
      .from("divisions")
      .select("id, slug, name")
      .order("sort_order", { ascending: true }),
    matchingDivisionOrderIds !== null && matchingDivisionOrderIds.length === 0
      ? Promise.resolve({ data: [], error: null })
      : ordersQuery,
  ]);

  if (divisionsRes.error || ordersRes.error) {
    throw new AppError(
      500,
      "ANALYTICS_QUERY_FAILED",
      "Failed loading analytics source records"
    );
  }

  const orders = (ordersRes.data ?? []) as OrderDbRow[];
  const divisions = (divisionsRes.data ?? []) as Array<
    Pick<DivisionDbRow, "id" | "slug" | "name">
  >;

  const pipelineStages: Record<OrderStage, number> = {
    quote: 0,
    order: 0,
    artwork: 0,
    proof: 0,
    production: 0,
    completed: 0,
  };

  let paidCount = 0;
  let refundedCount = 0;
  let unpaidCount = 0;
  let failedCount = 0;
  let archivedCount = 0;

  let paidNetPence = 0;
  let paidVatPence = 0;
  let paidGrossPence = 0;
  let refundedNetPence = 0;
  let refundedVatPence = 0;
  let refundedGrossPence = 0;

  const orderById = new Map<string, OrderDbRow>();
  let primaryCurrency = "GBP";

  for (const order of orders) {
    orderById.set(order.id, order);
    pipelineStages[order.stage] += 1;
    if (order.is_archived) {
      archivedCount += 1;
    }

    const subtotalPence = toPence(toFiniteNumber(order.subtotal_net, "orders.subtotal_net"));
    const discountPence = toPence(
      toFiniteNumber(order.discount_total, "orders.discount_total")
    );
    const netAfterDiscountPence = subtotalPence - discountPence;
    const vatPence = toPence(toFiniteNumber(order.vat_amount, "orders.vat_amount"));
    const grossPence = toPence(toFiniteNumber(order.total_gross, "orders.total_gross"));

    switch (order.payment_status) {
      case "paid":
        paidCount += 1;
        primaryCurrency = order.currency || primaryCurrency;
        paidNetPence += netAfterDiscountPence;
        paidVatPence += vatPence;
        paidGrossPence += grossPence;
        break;
      case "refunded":
        refundedCount += 1;
        refundedNetPence += netAfterDiscountPence;
        refundedVatPence += vatPence;
        refundedGrossPence += grossPence;
        break;
      case "unpaid":
        unpaidCount += 1;
        break;
      case "failed":
        failedCount += 1;
        break;
    }
  }

  const orderIds = orders.map((o) => o.id);
  const [itemsRes, meta] = await Promise.all([
    orderIds.length > 0
      ? supabase.from("order_items").select(ORDER_ITEM_SELECT_COLUMNS).in("order_id", orderIds)
      : Promise.resolve({ data: [], error: null }),
    hydrateAdminOrdersMeta(orders),
  ]);

  if (itemsRes.error) {
    throw new AppError(
      500,
      "ANALYTICS_QUERY_FAILED",
      "Failed loading line items for division throughput"
    );
  }

  let readyForProductionCount = 0;
  for (const order of orders) {
    if (buildAdminOrderSummary(order, meta).ready_for_production) {
      readyForProductionCount += 1;
    }
  }

  interface MutableDivisionStats {
    division_slug: DivisionSlug;
    division_name: string;
    orderIds: Set<string>;
    item_count: number;
    total_units: number;
    paidNetPence: number;
    paidGrossPence: number;
  }

  const throughputMap = new Map<string, MutableDivisionStats>();
  for (const div of divisions) {
    throughputMap.set(div.slug, {
      division_slug: div.slug as DivisionSlug,
      division_name: div.name,
      orderIds: new Set<string>(),
      item_count: 0,
      total_units: 0,
      paidNetPence: 0,
      paidGrossPence: 0,
    });
  }

  for (const item of (itemsRes.data ?? []) as OrderItemDbRow[]) {
    if (divisionFilter && item.division_slug !== divisionFilter) {
      continue;
    }
    const parentOrder = orderById.get(item.order_id);
    if (!parentOrder || parentOrder.payment_status !== "paid") {
      continue;
    }

    let bucket = throughputMap.get(item.division_slug);
    if (!bucket) {
      bucket = {
        division_slug: item.division_slug,
        division_name: item.division_slug,
        orderIds: new Set<string>(),
        item_count: 0,
        total_units: 0,
        paidNetPence: 0,
        paidGrossPence: 0,
      };
      throughputMap.set(item.division_slug, bucket);
    }

    bucket.orderIds.add(item.order_id);
    bucket.item_count += 1;
    bucket.total_units += toFiniteNumber(item.quantity, "order_items.quantity");
    bucket.paidNetPence += toPence(
      toFiniteNumber(item.line_total_net, "order_items.line_total_net")
    );
    bucket.paidGrossPence += toPence(
      toFiniteNumber(item.line_total_gross, "order_items.line_total_gross")
    );
  }

  const divisionThroughput: AdminDivisionThroughput[] = Array.from(
    throughputMap.values()
  ).map((entry) => ({
    division_slug: entry.division_slug,
    division_name: entry.division_name,
    order_count: entry.orderIds.size,
    item_count: entry.item_count,
    total_units: entry.total_units,
    paid_net_revenue: fromPence(entry.paidNetPence),
    paid_gross_revenue: fromPence(entry.paidGrossPence),
  }));

  const averagePaidGross =
    paidCount > 0 ? Number((fromPence(paidGrossPence) / paidCount).toFixed(2)) : 0;

  return {
    generated_at: new Date().toISOString(),
    filters: {
      dateFrom: query.dateFrom ?? null,
      dateTo: query.dateTo ?? null,
      division: divisionFilter,
    },
    totals: {
      all_orders_count: orders.length,
      paid_orders_count: paidCount,
      refunded_orders_count: refundedCount,
      unpaid_orders_count: unpaidCount,
      failed_orders_count: failedCount,
      ready_for_production_count: readyForProductionCount,
      archived_count: archivedCount,
    },
    revenue: {
      currency: primaryCurrency,
      recognized_net_revenue: fromPence(paidNetPence),
      recognized_vat_total: fromPence(paidVatPence),
      recognized_gross_revenue: fromPence(paidGrossPence),
      average_paid_order_value_gross: averagePaidGross,
      refunded_net_total: fromPence(refundedNetPence),
      refunded_vat_total: fromPence(refundedVatPence),
      refunded_gross_total: fromPence(refundedGrossPence),
      net_settled_after_refunds_net: fromPence(paidNetPence - refundedNetPence),
      net_settled_after_refunds_gross: fromPence(paidGrossPence - refundedGrossPence),
    },
    pipeline_stages: pipelineStages,
    division_throughput: divisionThroughput,
  };
}

/**
 * Lists platform users and primary organization context (`GET /api/v1/admin/users`).
 */
export async function listAdminUsers(
  query: AdminUsersQuery
): Promise<AdminUsersListResponse> {
  const supabase = getSupabaseAdminClient();

  let dbQuery = supabase
    .from("profiles")
    .select("id, email, full_name, phone, role, created_at, updated_at", {
      count: "exact",
    })
    .order("created_at", { ascending: false })
    .range(query.offset, query.offset + query.limit - 1);

  if (query.role) {
    dbQuery = dbQuery.eq("role", query.role);
  }
  if (query.search) {
    const cleaned = escapePostgrestLike(query.search);
    if (cleaned.length > 0) {
      dbQuery = dbQuery.or(`full_name.ilike.%${cleaned}%,email.ilike.%${cleaned}%`);
    }
  }

  const { data: profileRows, error: profilesError, count } = await dbQuery;
  if (profilesError) {
    throw new AppError(500, "ADMIN_USERS_QUERY_FAILED", "Failed loading user accounts");
  }

  const profiles = (profileRows ?? []) as ProfileRow[];
  const userIds = profiles.map((p) => p.id);

  const orgByUserId = new Map<
    string,
    { id: string; name: string; org_role: OrgRole; is_corporate: boolean }
  >();

  if (userIds.length > 0) {
    const { data: memberships, error: memberError } = await supabase
      .from("organization_members")
      .select("user_id, organization_id, org_role")
      .in("user_id", userIds);

    if (memberError) {
      throw new AppError(
        500,
        "ADMIN_USERS_QUERY_FAILED",
        "Failed loading user organization memberships"
      );
    }

    const memberRows = (memberships ?? []) as OrgMemberRow[];
    const orgIds = Array.from(new Set(memberRows.map((m) => m.organization_id)));
    const orgMap = new Map<string, OrganizationRow>();

    if (orgIds.length > 0) {
      const { data: orgRows, error: orgError } = await supabase
        .from("organizations")
        .select("id, name, billing_email, tax_number, is_corporate")
        .in("id", orgIds);

      if (orgError) {
        throw new AppError(
          500,
          "ADMIN_USERS_QUERY_FAILED",
          "Failed loading organization names"
        );
      }
      for (const org of (orgRows ?? []) as OrganizationRow[]) {
        orgMap.set(org.id, org);
      }
    }

    for (const member of memberRows) {
      if (!orgByUserId.has(member.user_id)) {
        const org = orgMap.get(member.organization_id);
        if (org) {
          orgByUserId.set(member.user_id, {
            id: org.id,
            name: org.name,
            org_role: member.org_role,
            is_corporate: org.is_corporate,
          });
        }
      }
    }
  }

  const users: AdminUserSummary[] = profiles.map((p) => ({
    id: p.id,
    email: p.email,
    full_name: p.full_name,
    phone: p.phone,
    role: p.role,
    organization: orgByUserId.get(p.id) ?? null,
    created_at: p.created_at,
    updated_at: p.updated_at,
  }));

  return {
    users,
    total: typeof count === "number" ? count : users.length,
    limit: query.limit,
    offset: query.offset,
  };
}

/**
 * Updates a user's persisted application role (`PATCH /api/v1/admin/users/:id/role`),
 * blocking self-demotion so administrators cannot accidentally remove their own console access.
 */
export async function updateAdminUserRole(
  actorUser: AuthenticatedUser,
  targetUserId: string,
  nextRole: AuthUserRole
): Promise<AdminUserSummary> {
  if (actorUser.id === targetUserId && nextRole !== "admin") {
    throw new AppError(
      409,
      "CANNOT_DEMOTE_SELF",
      "Administrators cannot revoke their own admin role"
    );
  }

  const supabase = getSupabaseAdminClient();
  const { data: existing, error: fetchError } = await supabase
    .from("profiles")
    .select("id, email, full_name, phone, role, created_at, updated_at")
    .eq("id", targetUserId)
    .maybeSingle<ProfileRow>();

  if (fetchError) {
    throw new AppError(500, "ADMIN_USER_UPDATE_FAILED", "Failed loading user profile");
  }
  if (!existing) {
    throw new AppError(404, "USER_NOT_FOUND", "Target user was not found");
  }

  const { data: updated, error: updateError } = await supabase
    .from("profiles")
    .update({ role: nextRole })
    .eq("id", targetUserId)
    .select("id, email, full_name, phone, role, created_at, updated_at")
    .single<ProfileRow>();

  if (updateError || !updated) {
    throw new AppError(500, "ADMIN_USER_UPDATE_FAILED", "Failed updating user role");
  }

  logger.info(
    {
      targetUserId: updated.id,
      previousRole: existing.role,
      nextRole: updated.role,
      actorUserId: actorUser.id,
    },
    "Admin updated user application role"
  );

  const userSummaryList = await listAdminUsers({
    search: updated.email,
    limit: 5,
    offset: 0,
  });
  const matched = userSummaryList.users.find((u) => u.id === updated.id);
  if (matched) {
    return matched;
  }

  return {
    id: updated.id,
    email: updated.email,
    full_name: updated.full_name,
    phone: updated.phone,
    role: updated.role,
    organization: null,
    created_at: updated.created_at,
    updated_at: updated.updated_at,
  };
}

/**
 * Exports paid & refunded order accounting lines via `XeroSyncAdapter`
 * (`GET /api/v1/admin/export/xero`), excluding unpaid and failed checkouts cleanly.
 */
export async function exportAdminXeroAccounting(
  params: {
    dateFrom?: string | undefined;
    dateTo?: string | undefined;
    includeRefunded: boolean;
    markExported: boolean;
  },
  deps: AdminServiceDependencies = {}
): Promise<{ exportResult: XeroExportResult; csvContent: string }> {
  const supabase = getSupabaseAdminClient();
  const adapter = deps.xeroAdapter ?? defaultXeroSyncAdapter;

  const allowedStatuses: Array<"paid" | "refunded"> = params.includeRefunded
    ? ["paid", "refunded"]
    : ["paid"];

  let ordersQuery = supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .in("payment_status", allowedStatuses)
    .order("created_at", { ascending: true });

  if (params.dateFrom) {
    ordersQuery = ordersQuery.gte(
      "created_at",
      resolveDateBoundary(params.dateFrom, "start")
    );
  }
  if (params.dateTo) {
    ordersQuery = ordersQuery.lte("created_at", resolveDateBoundary(params.dateTo, "end"));
  }

  const { data: orderRows, error: ordersError } = await ordersQuery;
  if (ordersError) {
    throw new AppError(
      500,
      "XERO_EXPORT_FAILED",
      "Failed loading paid orders for Xero export"
    );
  }

  const orders = (orderRows ?? []) as OrderDbRow[];
  const orderIds = orders.map((o) => o.id);
  const customerIds = Array.from(new Set(orders.map((o) => o.customer_id)));

  const [itemsRes, profilesRes] = await Promise.all([
    orderIds.length > 0
      ? supabase.from("order_items").select(ORDER_ITEM_SELECT_COLUMNS).in("order_id", orderIds)
      : Promise.resolve({ data: [], error: null }),
    customerIds.length > 0
      ? supabase
          .from("profiles")
          .select("id, email, full_name")
          .in("id", customerIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (itemsRes.error || profilesRes.error) {
    throw new AppError(
      500,
      "XERO_EXPORT_FAILED",
      "Failed hydrating order line items for Xero export"
    );
  }

  const itemsByOrder = new Map<string, OrderItemDbRow[]>();
  for (const item of (itemsRes.data ?? []) as OrderItemDbRow[]) {
    const existing = itemsByOrder.get(item.order_id);
    if (existing) {
      existing.push(item);
    } else {
      itemsByOrder.set(item.order_id, [item]);
    }
  }

  const profileById = new Map<string, { email: string; full_name: string | null }>();
  for (const profile of (profilesRes.data ?? []) as Array<{
    id: string;
    email: string;
    full_name: string | null;
  }>) {
    profileById.set(profile.id, profile);
  }

  const eligibleRecords: XeroEligibleOrderRecord[] = orders.map((order) => {
    const profile = profileById.get(order.customer_id);
    return {
      order,
      items: itemsByOrder.get(order.id) ?? [],
      contactName: profile?.full_name ?? profile?.email ?? "Customer",
      contactEmail: profile?.email ?? "",
    };
  });

  const exportResult = adapter.buildExport(eligibleRecords);
  const csvContent = adapter.formatCsv(exportResult);

  if (params.markExported && orderIds.length > 0) {
    const { error: markErr } = await supabase
      .from("orders")
      .update({ xero_sync_status: "exported" })
      .in("id", orderIds)
      .eq("xero_sync_status", "pending");

    if (markErr) {
      logger.warn(
        { err: markErr.message },
        "Failed updating xero_sync_status after Xero export"
      );
    }
  }

  return { exportResult, csvContent };
}
