import { env } from "../../config/env";
import type {
  DesignerDocument,
  PricingBreakdown,
  ProductOrientation,
  ProofStatus,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";
import { getMe } from "../auth/auth.service";
import type { AuthenticatedUser } from "../auth/auth.types";
import { toFiniteNumber, type DivisionDbRow, type ProductDbRow } from "../catalog/catalog.mappers";
import { validateDesignerDocumentBounds } from "../designer/bounds-validator";
import { listSavedDesigns } from "../designer/designs.service";
import type {
  SavedDesignConfiguration,
  SavedDesignDbRow,
} from "../designer/designer.types";
import {
  assertCustomerOrderAccess,
  createStripeCheckoutSession,
  generateOrderDocumentNumbers,
  type OrderServiceDependencies,
} from "../orders/orders.service";
import type {
  OrderDbRow,
  OrderItemDbRow,
  ProofVersionDbRow,
} from "../orders/orders.types";
import { buildMultiLineXeroSalesInvoicePayload } from "../orders/xero-payload";
import { calculateProductPricing } from "../pricing/pricing.service";
import { PROOF_SIGNED_URL_TTL_SECONDS } from "../production/approval-gate";
import { getOrderProofs } from "../proofs/proofs.service";
import type {
  ListCustomerOrdersQuery,
  ReorderOrderInput,
} from "./customer.schemas";
import type {
  CustomerDashboardSummary,
  CustomerInvoiceSummary,
  CustomerOrderDetail,
  CustomerOrderItemSummary,
  CustomerOrdersListResponse,
  CustomerOrderSummary,
  CustomerProofSummaryItem,
  ReorderedOrderItemResult,
  ReorderOrderResult,
} from "./customer.types";

const ORDER_SELECT_COLUMNS =
  "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at";

const ORDER_ITEM_SELECT_COLUMNS =
  "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count";

const PROOF_SELECT_COLUMNS =
  "id, order_id, order_item_id, version_number, status, proof_file_path, source_snapshot, customer_comment, created_by, created_at";

interface SnapshotConfiguration extends SavedDesignConfiguration {
  uploaded_artwork_path?: string | null | undefined;
  design_json?: DesignerDocument | null | undefined;
  delivery_address?: string | undefined;
  notes?: string | undefined;
}

interface ProfileSummaryRow {
  id: string;
  email: string;
  full_name: string | null;
}

interface OrganizationSummaryRow {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
  xero_contact_id: string | null;
}

interface ApprovalLogIdRow {
  proof_version_id: string;
}

function buildOwnershipOrClause(user: AuthenticatedUser): string {
  return user.organization_id
    ? `customer_id.eq.${user.id},organization_id.eq.${user.organization_id}`
    : `customer_id.eq.${user.id}`;
}

function parseSnapshotRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseOrientation(value: unknown): ProductOrientation {
  if (
    value === "portrait" ||
    value === "landscape" ||
    value === "square" ||
    value === "custom"
  ) {
    return value;
  }
  return "landscape";
}

function parseItemConfiguration(raw: unknown): SnapshotConfiguration {
  const obj = parseSnapshotRecord(raw);
  const finishingKeys = Array.isArray(obj.finishing_keys)
    ? obj.finishing_keys.filter((v): v is string => typeof v === "string")
    : [];

  return {
    width_mm: typeof obj.width_mm === "number" ? obj.width_mm : 0,
    height_mm: typeof obj.height_mm === "number" ? obj.height_mm : 0,
    orientation: parseOrientation(obj.orientation),
    material_key: typeof obj.material_key === "string" ? obj.material_key : "standard",
    finishing_keys: finishingKeys,
    quantity: typeof obj.quantity === "number" ? obj.quantity : 1,
    ...(typeof obj.uploaded_artwork_path === "string" ||
    obj.uploaded_artwork_path === null
      ? { uploaded_artwork_path: obj.uploaded_artwork_path }
      : {}),
    ...(typeof obj.design_json === "object" && obj.design_json !== null
      ? { design_json: obj.design_json as DesignerDocument }
      : {}),
    ...(typeof obj.delivery_address === "string"
      ? { delivery_address: obj.delivery_address }
      : {}),
    ...(typeof obj.notes === "string" ? { notes: obj.notes } : {}),
  };
}

function stripInternalConfigFields(
  config: SnapshotConfiguration
): {
  cleanConfig: SavedDesignConfiguration;
  uploadedArtworkPath: string | null;
  designJson: DesignerDocument | null;
} {
  return {
    cleanConfig: {
      width_mm: config.width_mm,
      height_mm: config.height_mm,
      orientation: config.orientation,
      material_key: config.material_key,
      finishing_keys: [...config.finishing_keys],
      quantity: config.quantity,
    },
    uploadedArtworkPath: config.uploaded_artwork_path ?? null,
    designJson: config.design_json ?? null,
  };
}

async function createProofSignedUrlsMap(
  paths: readonly string[]
): Promise<Map<string, string | null>> {
  const uniquePaths = Array.from(new Set(paths.filter((p) => p.length > 0)));
  const urlMap = new Map<string, string | null>();
  if (uniquePaths.length === 0) {
    return urlMap;
  }

  const supabase = getSupabaseAdminClient();
  const resolved = await Promise.all(
    uniquePaths.map(async (storagePath) => {
      const { data, error } = await supabase.storage
        .from(env.SUPABASE_BUCKET_PROOFS)
        .createSignedUrl(storagePath, PROOF_SIGNED_URL_TTL_SECONDS);

      if (error || !data?.signedUrl) {
        logger.warn(
          { proofPath: storagePath, err: error?.message },
          "Failed creating customer proof signed preview URL"
        );
        return [storagePath, null] as const;
      }

      return [storagePath, data.signedUrl] as const;
    })
  );

  for (const [storagePath, signedUrl] of resolved) {
    urlMap.set(storagePath, signedUrl);
  }
  return urlMap;
}

interface HydratedOrderMeta {
  itemsByOrderId: Map<string, OrderItemDbRow[]>;
  latestProofByItemId: Map<string, ProofVersionDbRow>;
  approvedProofIds: Set<string>;
  activeProductIds: Set<string>;
  signedUrlByPath: Map<string, string | null>;
}

/**
 * Batch-hydrates items, latest proof versions, immutable approval log checks,
 * active product availability, and signed `proofs` URLs for a list of orders.
 * Explicitly NEVER queries or touches `production_files`.
 */
async function hydrateOrderSummariesContext(
  orders: readonly OrderDbRow[]
): Promise<HydratedOrderMeta> {
  const itemsByOrderId = new Map<string, OrderItemDbRow[]>();
  const latestProofByItemId = new Map<string, ProofVersionDbRow>();
  const approvedProofIds = new Set<string>();
  const activeProductIds = new Set<string>();
  const signedUrlByPath = new Map<string, string | null>();

  if (orders.length === 0) {
    return {
      itemsByOrderId,
      latestProofByItemId,
      approvedProofIds,
      activeProductIds,
      signedUrlByPath,
    };
  }

  const supabase = getSupabaseAdminClient();
  const orderIds = orders.map((order) => order.id);

  const [itemsRes, proofsRes] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .in("order_id", orderIds),
    supabase
      .from("proof_versions")
      .select(PROOF_SELECT_COLUMNS)
      .in("order_id", orderIds)
      .order("version_number", { ascending: false }),
  ]);

  if (itemsRes.error || proofsRes.error) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed loading customer order details"
    );
  }

  const items = (itemsRes.data ?? []) as OrderItemDbRow[];
  const proofs = (proofsRes.data ?? []) as ProofVersionDbRow[];

  const productIds = new Set<string>();
  for (const item of items) {
    productIds.add(item.product_id);
    const list = itemsByOrderId.get(item.order_id);
    if (list) {
      list.push(item);
    } else {
      itemsByOrderId.set(item.order_id, [item]);
    }
  }

  for (const proof of proofs) {
    if (!latestProofByItemId.has(proof.order_item_id)) {
      latestProofByItemId.set(proof.order_item_id, proof);
    }
  }

  const latestProofs = Array.from(latestProofByItemId.values());
  const approvedCandidateIds = latestProofs
    .filter((proof) => proof.status === "approved")
    .map((proof) => proof.id);

  const [activeProductsRes, approvedLogsRes, resolvedUrls] = await Promise.all([
    productIds.size > 0
      ? supabase
          .from("products")
          .select("id")
          .in("id", Array.from(productIds))
          .eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    approvedCandidateIds.length > 0
      ? supabase
          .from("proof_approval_logs")
          .select("proof_version_id")
          .in("proof_version_id", approvedCandidateIds)
          .eq("action", "approved")
      : Promise.resolve({ data: [], error: null }),
    createProofSignedUrlsMap(latestProofs.map((proof) => proof.proof_file_path)),
  ]);

  if (activeProductsRes.error) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed checking active products for reorder eligibility"
    );
  }
  if (approvedLogsRes.error) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed checking proof approval audit state"
    );
  }

  for (const row of (activeProductsRes.data ?? []) as Array<{ id: string }>) {
    activeProductIds.add(row.id);
  }
  for (const row of (approvedLogsRes.data ?? []) as ApprovalLogIdRow[]) {
    approvedProofIds.add(row.proof_version_id);
  }

  return {
    itemsByOrderId,
    latestProofByItemId,
    approvedProofIds,
    activeProductIds,
    signedUrlByPath: resolvedUrls,
  };
}

function toCustomerOrderSummary(
  order: OrderDbRow,
  meta: HydratedOrderMeta
): CustomerOrderSummary {
  const items = meta.itemsByOrderId.get(order.id) ?? [];
  const primaryItem = items[0] ?? null;

  const latestProofs = items
    .map((item) => meta.latestProofByItemId.get(item.id))
    .filter((proof): proof is ProofVersionDbRow => Boolean(proof));

  const latestProof =
    latestProofs.length > 0
      ? latestProofs.reduce((best, current) =>
          current.created_at > best.created_at ? current : best
        )
      : null;

  const readyForProduction =
    order.payment_status === "paid" &&
    items.length > 0 &&
    items.every((item) => {
      const itemProof = meta.latestProofByItemId.get(item.id);
      return (
        itemProof !== undefined &&
        itemProof.status === "approved" &&
        meta.approvedProofIds.has(itemProof.id)
      );
    });

  const canReorder =
    items.length > 0 &&
    items.every((item) => meta.activeProductIds.has(item.product_id));

  return {
    id: order.id,
    order_number: order.order_number,
    invoice_number: order.invoice_number,
    stage: order.stage,
    payment_status: order.payment_status,
    currency: order.currency,
    subtotal_net: toFiniteNumber(order.subtotal_net, "orders.subtotal_net"),
    discount_total: toFiniteNumber(order.discount_total, "orders.discount_total"),
    vat_rate: toFiniteNumber(order.vat_rate, "orders.vat_rate"),
    vat_amount: toFiniteNumber(order.vat_amount, "orders.vat_amount"),
    total_gross: toFiniteNumber(order.total_gross, "orders.total_gross"),
    reordered_from_order_id: order.reordered_from_order_id,
    ready_for_production: readyForProduction,
    item_count: items.length,
    primary_product_id: primaryItem?.product_id ?? null,
    primary_product_name: primaryItem?.product_name ?? null,
    primary_division_slug: primaryItem?.division_slug ?? null,
    latest_proof_version: latestProof
      ? toFiniteNumber(latestProof.version_number, "proof_versions.version_number")
      : null,
    latest_proof_status: latestProof ? latestProof.status : null,
    latest_proof_signed_url: latestProof
      ? meta.signedUrlByPath.get(latestProof.proof_file_path) ?? null
      : null,
    invoice_url: `/api/v1/orders/${order.id}/invoice`,
    proofs_url: `/api/v1/orders/${order.id}/proofs`,
    can_reorder: canReorder,
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}

function isActionableProofStatus(status: ProofStatus): boolean {
  return status === "pending_review" || status === "changes_requested";
}

/**
 * Aggregates customer-scoped summary data for all 6 mandatory PRD §10 modules
 * (`GET /api/v1/customer/dashboard`). Strictly isolated to `user.id` / `user.organization_id`.
 */
export async function getCustomerDashboard(
  user: AuthenticatedUser
): Promise<CustomerDashboardSummary> {
  const supabase = getSupabaseAdminClient();
  const ownershipFilter = buildOwnershipOrClause(user);

  const [meData, ordersRes, savedDesigns] = await Promise.all([
    getMe(user.id),
    supabase
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .or(ownershipFilter)
      .order("created_at", { ascending: false })
      .limit(50),
    listSavedDesigns({ ...user, role: "customer" }),
  ]);

  if (ordersRes.error) {
    throw new AppError(
      500,
      "CUSTOMER_DASHBOARD_FAILED",
      "Failed loading customer dashboard orders"
    );
  }

  const orderRows = (ordersRes.data ?? []) as OrderDbRow[];
  const meta = await hydrateOrderSummariesContext(orderRows);

  const orderSummaries = orderRows.map((order) => toCustomerOrderSummary(order, meta));

  const activeProofs: CustomerProofSummaryItem[] = [];
  for (const order of orderRows) {
    const items = meta.itemsByOrderId.get(order.id) ?? [];
    for (const item of items) {
      const latestProof = meta.latestProofByItemId.get(item.id);
      if (!latestProof || !isActionableProofStatus(latestProof.status)) {
        continue;
      }
      activeProofs.push({
        order_id: order.id,
        order_number: order.order_number,
        order_item_id: item.id,
        proof_id: latestProof.id,
        product_id: item.product_id,
        product_name: item.product_name,
        division_slug: item.division_slug,
        version_number: toFiniteNumber(
          latestProof.version_number,
          "proof_versions.version_number"
        ),
        status: latestProof.status,
        signed_preview_url:
          meta.signedUrlByPath.get(latestProof.proof_file_path) ?? null,
        customer_comment: latestProof.customer_comment,
        proofs_url: `/api/v1/orders/${order.id}/proofs`,
        created_at: latestProof.created_at,
      });
    }
  }

  activeProofs.sort((a, b) => b.created_at.localeCompare(a.created_at));

  const paidInvoices: CustomerInvoiceSummary[] = orderSummaries
    .filter(
      (order) =>
        order.payment_status === "paid" || order.payment_status === "refunded"
    )
    .map((order) => ({
      order_id: order.id,
      order_number: order.order_number,
      invoice_number: order.invoice_number,
      payment_status: order.payment_status,
      currency: order.currency,
      subtotal_net: order.subtotal_net,
      discount_total: order.discount_total,
      vat_rate: order.vat_rate,
      vat_amount: order.vat_amount,
      total_gross: order.total_gross,
      invoice_url: order.invoice_url,
      created_at: order.created_at,
    }));

  const reorderableCount = orderSummaries.filter((order) => order.can_reorder).length;

  return {
    account: {
      user: meData.user,
      organization: meData.organization,
    },
    stats: {
      total_orders: orderSummaries.length,
      active_proofs_needing_review: activeProofs.length,
      saved_designs_count: savedDesigns.length,
      paid_invoices_count: paidInvoices.length,
      reorderable_orders_count: reorderableCount,
    },
    active_proofs: activeProofs,
    recent_orders: orderSummaries.slice(0, 10),
    saved_designs: savedDesigns,
    recent_invoices: paidInvoices.slice(0, 10),
  };
}

/**
 * Lists the authenticated customer's order history with pipeline status, signed proof URLs,
 * invoice URLs, and reorder eligibility (`GET /api/v1/customer/orders`).
 */
export async function listCustomerOrders(
  user: AuthenticatedUser,
  query: ListCustomerOrdersQuery
): Promise<CustomerOrdersListResponse> {
  const supabase = getSupabaseAdminClient();
  const ownershipFilter = buildOwnershipOrClause(user);

  let dbQuery = supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS, { count: "exact" })
    .or(ownershipFilter)
    .order("created_at", { ascending: false })
    .range(query.offset, query.offset + query.limit - 1);

  if (query.stage) {
    dbQuery = dbQuery.eq("stage", query.stage);
  }
  if (query.payment_status) {
    dbQuery = dbQuery.eq("payment_status", query.payment_status);
  }

  const { data, error, count } = await dbQuery;
  if (error) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed loading customer orders"
    );
  }

  const orderRows = (data ?? []) as OrderDbRow[];
  const meta = await hydrateOrderSummariesContext(orderRows);

  return {
    orders: orderRows.map((order) => toCustomerOrderSummary(order, meta)),
    total: typeof count === "number" ? count : orderRows.length,
    limit: query.limit,
    offset: query.offset,
  };
}

/**
 * Returns full customer-scoped detail for a single order (`GET /api/v1/customer/orders/:id`),
 * including line items, signed proof previews, and immutable audit logs.
 * Explicitly NEVER returns `production_files` records or links.
 */
export async function getCustomerOrderDetail(
  user: AuthenticatedUser,
  orderId: string
): Promise<CustomerOrderDetail> {
  const supabase = getSupabaseAdminClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (orderError) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed loading customer order detail"
    );
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  assertCustomerOrderAccess(user, order);

  const [meta, itemsRes, proofOverview] = await Promise.all([
    hydrateOrderSummariesContext([order]),
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("order_id", order.id),
    getOrderProofs(user, order.id),
  ]);

  if (itemsRes.error) {
    throw new AppError(
      500,
      "CUSTOMER_ORDER_QUERY_FAILED",
      "Failed loading customer order items"
    );
  }

  const itemRows = (itemsRes.data ?? []) as OrderItemDbRow[];
  const summary = toCustomerOrderSummary(order, meta);

  const items: CustomerOrderItemSummary[] = itemRows.map((item) => {
    const parsedConfig = parseItemConfiguration(item.configuration);
    const { cleanConfig, uploadedArtworkPath } = stripInternalConfigFields(parsedConfig);
    const latestProof = meta.latestProofByItemId.get(item.id) ?? null;

    return {
      id: item.id,
      product_id: item.product_id,
      saved_design_id: item.saved_design_id,
      division_slug: item.division_slug,
      product_name: item.product_name,
      configuration: cleanConfig,
      uploaded_artwork_path: uploadedArtworkPath,
      quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
      unit_price_net: toFiniteNumber(
        item.unit_price_net,
        "order_items.unit_price_net"
      ),
      discount_percent: toFiniteNumber(
        item.discount_percent,
        "order_items.discount_percent"
      ),
      line_total_net: toFiniteNumber(
        item.line_total_net,
        "order_items.line_total_net"
      ),
      line_vat: toFiniteNumber(item.line_vat, "order_items.line_vat"),
      line_total_gross: toFiniteNumber(
        item.line_total_gross,
        "order_items.line_total_gross"
      ),
      has_csv_variable_data: item.has_csv_variable_data,
      csv_row_count: item.csv_row_count,
      latest_proof: latestProof
        ? {
            id: latestProof.id,
            version_number: toFiniteNumber(
              latestProof.version_number,
              "proof_versions.version_number"
            ),
            status: latestProof.status,
            signed_preview_url:
              meta.signedUrlByPath.get(latestProof.proof_file_path) ?? null,
            customer_comment: latestProof.customer_comment,
            created_at: latestProof.created_at,
          }
        : null,
    };
  });

  return {
    ...summary,
    items,
    proofs: proofOverview.proofs,
    audit_logs: proofOverview.audit_logs,
  };
}

function toPence(pounds: number): number {
  return Math.round(pounds * 100);
}

function fromPence(pence: number): number {
  return Number((pence / 100).toFixed(2));
}

/**
 * One-Click Reorder (`POST /api/v1/orders/:id/reorder`):
 * Verifies ownership of `:id`, clones line items (`product_id`, `saved_design_id`,
 * `configuration`, `design_json`, `uploaded_artwork_path`), recalculates authoritative
 * server pricing and VAT from live catalog/tier rules (never copies stale historic totals),
 * persists a fresh `'quote'` / `'unpaid'` order linked via `reordered_from_order_id`,
 * and creates a transactional Stripe Checkout Session.
 */
export async function reorderOrder(
  user: AuthenticatedUser,
  sourceOrderId: string,
  input: ReorderOrderInput = {},
  deps: OrderServiceDependencies = {}
): Promise<ReorderOrderResult> {
  const supabase = getSupabaseAdminClient();

  const { data: sourceOrder, error: sourceOrderError } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", sourceOrderId)
    .maybeSingle<OrderDbRow>();

  if (sourceOrderError) {
    throw new AppError(
      500,
      "REORDER_QUERY_FAILED",
      "Failed loading source order for reorder"
    );
  }
  if (!sourceOrder) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Source order was not found");
  }

  assertCustomerOrderAccess(user, sourceOrder);

  const [sourceItemsRes, profileRes, orgRes] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("order_id", sourceOrder.id),
    supabase
      .from("profiles")
      .select("id, email, full_name")
      .eq("id", user.id)
      .maybeSingle<ProfileSummaryRow>(),
    supabase
      .from("organizations")
      .select("id, name, billing_email, tax_number, xero_contact_id")
      .eq("id", user.organization_id)
      .maybeSingle<OrganizationSummaryRow>(),
  ]);

  if (sourceItemsRes.error) {
    throw new AppError(
      500,
      "REORDER_QUERY_FAILED",
      "Failed loading source order line items"
    );
  }

  const sourceItems = (sourceItemsRes.data ?? []) as OrderItemDbRow[];
  if (sourceItems.length === 0) {
    throw new AppError(
      400,
      "REORDER_EMPTY_ORDER",
      "Cannot reorder an order without configured line items"
    );
  }

  if (input.quantity !== undefined && sourceItems.length > 1) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "quantity override is only supported when reordering single-item orders"
    );
  }

  if (profileRes.error || !profileRes.data) {
    throw new AppError(500, "REORDER_QUERY_FAILED", "Failed loading customer profile");
  }

  interface PreparedCloneItem {
    sourceItem: OrderItemDbRow;
    product: Pick<
      ProductDbRow,
      "id" | "division_id" | "name" | "xero_account_code" | "xero_tax_type"
    >;
    division: Pick<DivisionDbRow, "id" | "slug" | "default_safe_margin_mm">;
    savedDesignId: string | null;
    cleanConfig: SavedDesignConfiguration;
    snapshotConfig: SnapshotConfiguration;
    pricing: PricingBreakdown;
  }

  const preparedItems: PreparedCloneItem[] = [];

  for (const item of sourceItems) {
    const parsedConfig = parseItemConfiguration(item.configuration);
    const {
      cleanConfig: baseConfig,
      uploadedArtworkPath: itemArtworkPath,
      designJson: itemDesignJson,
    } = stripInternalConfigFields(parsedConfig);

    let savedDesign: SavedDesignDbRow | null = null;
    if (item.saved_design_id) {
      const { data: designRow, error: designError } = await supabase
        .from("saved_designs")
        .select(
          "id, customer_id, organization_id, product_id, template_id, name, configuration, design_json, uploaded_artwork_path, preview_image_path, created_at, updated_at"
        )
        .eq("id", item.saved_design_id)
        .maybeSingle<SavedDesignDbRow>();

      if (designError) {
        throw new AppError(500, "REORDER_QUERY_FAILED", "Failed verifying saved design");
      }
      if (designRow) {
        assertCustomerOrderAccess(user, designRow);
        savedDesign = designRow;
      }
    }

    const effectiveConfig: SavedDesignConfiguration = {
      ...baseConfig,
      quantity: input.quantity ?? baseConfig.quantity,
    };

    const resolvedDesignJson =
      itemDesignJson ??
      (savedDesign?.design_json
        ? (savedDesign.design_json as DesignerDocument)
        : null);
    const resolvedArtworkPath =
      itemArtworkPath ?? savedDesign?.uploaded_artwork_path ?? null;

    if (
      resolvedArtworkPath &&
      user.role !== "admin" &&
      !resolvedArtworkPath.startsWith("templates/") &&
      !resolvedArtworkPath.startsWith(`${user.id}/`)
    ) {
      throw new AppError(
        403,
        "FORBIDDEN",
        "You do not have permission to reuse this artwork asset"
      );
    }

    if (resolvedDesignJson && user.role !== "admin") {
      for (const element of resolvedDesignJson.elements) {
        if (
          element.asset_path &&
          !element.asset_path.startsWith("templates/") &&
          !element.asset_path.startsWith(`${user.id}/`)
        ) {
          throw new AppError(
            403,
            "FORBIDDEN",
            `You do not have permission to reuse element '${element.id}' artwork`
          );
        }
      }
    }

    const [pricingRes, productRes] = await Promise.all([
      calculateProductPricing({
        product_id: item.product_id,
        width_mm: effectiveConfig.width_mm,
        height_mm: effectiveConfig.height_mm,
        orientation: effectiveConfig.orientation,
        material_key: effectiveConfig.material_key,
        finishing_keys: effectiveConfig.finishing_keys,
        quantity: effectiveConfig.quantity,
      }),
      supabase
        .from("products")
        .select("id, division_id, name, xero_account_code, xero_tax_type")
        .eq("id", item.product_id)
        .eq("is_active", true)
        .maybeSingle<
          Pick<
            ProductDbRow,
            "id" | "division_id" | "name" | "xero_account_code" | "xero_tax_type"
          >
        >(),
    ]);

    if (productRes.error || !productRes.data) {
      throw new AppError(
        400,
        "PRODUCT_UNAVAILABLE",
        `Product '${item.product_name}' is no longer active for reorder`
      );
    }

    const { data: divisionRow, error: divisionError } = await supabase
      .from("divisions")
      .select("id, slug, default_safe_margin_mm")
      .eq("id", productRes.data.division_id)
      .maybeSingle<Pick<DivisionDbRow, "id" | "slug" | "default_safe_margin_mm">>();

    if (divisionError || !divisionRow) {
      throw new AppError(500, "REORDER_QUERY_FAILED", "Failed loading product division");
    }

    if (resolvedDesignJson) {
      const bounds = validateDesignerDocumentBounds({
        document: resolvedDesignJson,
        expected_width_mm: effectiveConfig.width_mm,
        expected_height_mm: effectiveConfig.height_mm,
        minimum_safe_margin_mm: toFiniteNumber(
          divisionRow.default_safe_margin_mm,
          "divisions.default_safe_margin_mm"
        ),
      });

      if (!bounds.valid) {
        throw new AppError(
          400,
          "DESIGN_BOUNDS_INVALID",
          "Saved design artwork violates current printable safe boundaries",
          bounds.violations
        );
      }
    }

    const snapshotConfig: SnapshotConfiguration = {
      ...effectiveConfig,
      uploaded_artwork_path: resolvedArtworkPath,
      design_json: resolvedDesignJson,
    };

    preparedItems.push({
      sourceItem: item,
      product: productRes.data,
      division: divisionRow,
      savedDesignId: savedDesign ? savedDesign.id : item.saved_design_id,
      cleanConfig: effectiveConfig,
      snapshotConfig,
      pricing: pricingRes.pricing,
    });
  }

  let totalSubtotalPence = 0;
  let totalDiscountPence = 0;
  let totalNetAfterDiscountPence = 0;
  let totalVatPence = 0;
  let totalGrossPence = 0;
  let totalQuantity = 0;

  for (const prepared of preparedItems) {
    totalSubtotalPence += toPence(prepared.pricing.subtotal_net);
    totalDiscountPence += toPence(prepared.pricing.discount_amount);
    totalNetAfterDiscountPence += toPence(prepared.pricing.net_after_discount);
    totalVatPence += toPence(prepared.pricing.vat_amount);
    totalGrossPence += toPence(prepared.pricing.total_gross);
    totalQuantity += prepared.pricing.quantity;
  }

  const firstPrepared = preparedItems[0];
  if (!firstPrepared) {
    throw new AppError(400, "REORDER_EMPTY_ORDER", "No line items prepared for reorder");
  }

  const currency = firstPrepared.pricing.currency;
  const vatRate = firstPrepared.pricing.vat_rate;
  const subtotalNet = fromPence(totalSubtotalPence);
  const discountTotal = fromPence(totalDiscountPence);
  const netAfterDiscount = fromPence(totalNetAfterDiscountPence);
  const vatAmount = fromPence(totalVatPence);
  const totalGross = fromPence(totalGrossPence);

  const aggregatedPricing: PricingBreakdown =
    preparedItems.length === 1
      ? firstPrepared.pricing
      : {
          currency,
          quantity: totalQuantity,
          unit_price_net: Number((netAfterDiscount / totalQuantity).toFixed(2)),
          subtotal_net: subtotalNet,
          discount_percent:
            totalSubtotalPence > 0
              ? Number(((totalDiscountPence / totalSubtotalPence) * 100).toFixed(2))
              : 0,
          discount_amount: discountTotal,
          net_after_discount: netAfterDiscount,
          vat_rate: vatRate,
          vat_amount: vatAmount,
          total_gross: totalGross,
          effective_unit_gross: Number((totalGross / totalQuantity).toFixed(2)),
          applied_tier: null,
        };

  const { orderNumber, invoiceNumber } = generateOrderDocumentNumbers();
  const nowIso = new Date().toISOString();
  const contactName = profileRes.data.full_name ?? user.email;
  const billingEmail = orgRes.data?.billing_email ?? profileRes.data.email;
  const orgName = orgRes.data?.name ?? contactName;

  const xeroPayload = buildMultiLineXeroSalesInvoicePayload({
    orderNumber,
    invoiceNumber,
    invoiceDateIso: nowIso,
    contactName,
    emailAddress: billingEmail,
    organizationName: orgName,
    taxNumber: orgRes.data?.tax_number ?? null,
    xeroContactId: orgRes.data?.xero_contact_id ?? null,
    currency,
    vatRate,
    subtotalNet,
    discountTotal,
    netAfterDiscount,
    totalTax: vatAmount,
    totalGross,
    paymentStatus: "unpaid",
    lines: preparedItems.map((prepared) => ({
      productName: prepared.product.name,
      configuration: prepared.cleanConfig,
      pricing: prepared.pricing,
      xeroAccountCode: prepared.product.xero_account_code,
      xeroTaxType: prepared.product.xero_tax_type,
    })),
  });

  const { data: insertedOrder, error: orderInsertError } = await supabase
    .from("orders")
    .insert({
      order_number: orderNumber,
      invoice_number: invoiceNumber,
      customer_id: user.id,
      organization_id: user.organization_id,
      stage: "quote",
      payment_status: "unpaid",
      currency,
      subtotal_net: subtotalNet,
      discount_total: discountTotal,
      vat_rate: vatRate,
      vat_amount: vatAmount,
      total_gross: totalGross,
      xero_payload: xeroPayload,
      xero_sync_status: "pending",
      reordered_from_order_id: sourceOrder.id,
    })
    .select(ORDER_SELECT_COLUMNS)
    .single<OrderDbRow>();

  if (orderInsertError || !insertedOrder) {
    throw new AppError(500, "REORDER_CREATE_FAILED", "Failed to create reordered quote");
  }

  const itemsInsertPayload = preparedItems.map((prepared) => ({
    order_id: insertedOrder.id,
    product_id: prepared.product.id,
    saved_design_id: prepared.savedDesignId,
    division_slug: prepared.division.slug,
    product_name: prepared.product.name,
    configuration: prepared.snapshotConfig,
    quantity: prepared.pricing.quantity,
    unit_price_net: prepared.pricing.unit_price_net,
    discount_percent: prepared.pricing.discount_percent,
    line_total_net: prepared.pricing.net_after_discount,
    line_vat: prepared.pricing.vat_amount,
    line_total_gross: prepared.pricing.total_gross,
    xero_account_code: prepared.product.xero_account_code,
    xero_tax_type: prepared.product.xero_tax_type,
    has_csv_variable_data: false,
    csv_upload_path: null,
    csv_row_count: null,
  }));

  const { data: insertedItems, error: itemInsertError } = await supabase
    .from("order_items")
    .insert(itemsInsertPayload)
    .select(ORDER_ITEM_SELECT_COLUMNS);

  if (itemInsertError || !insertedItems) {
    await supabase.from("orders").delete().eq("id", insertedOrder.id);
    throw new AppError(
      500,
      "REORDER_CREATE_FAILED",
      "Failed to clone configured line items for reorder"
    );
  }

  const sessionLabel =
    preparedItems.length === 1
      ? firstPrepared.product.name
      : `${firstPrepared.product.name} + ${preparedItems.length - 1} more item(s)`;

  let stripeSession: { id: string; url: string };
  try {
    stripeSession = await createStripeCheckoutSession({
      orderId: insertedOrder.id,
      orderNumber,
      invoiceNumber,
      customerId: user.id,
      customerEmail: billingEmail,
      productName: sessionLabel,
      configuration: {
        ...firstPrepared.cleanConfig,
        quantity: totalQuantity,
      },
      totalGrossPounds: totalGross,
      currency,
      idempotencyKey: `reorder_${insertedOrder.id}_${input.idempotency_key ?? "attempt_1"}`,
      customStripe: deps.stripeClient,
    });
  } catch (err: unknown) {
    await supabase.from("orders").delete().eq("id", insertedOrder.id);
    throw err;
  }

  const { error: sessionUpdateError } = await supabase
    .from("orders")
    .update({ stripe_session_id: stripeSession.id })
    .eq("id", insertedOrder.id);

  if (sessionUpdateError) {
    logger.warn(
      { orderId: insertedOrder.id, err: sessionUpdateError.message },
      "Failed storing stripe_session_id onto reordered quote"
    );
  }

  const serializedItems: ReorderedOrderItemResult[] = (
    insertedItems as OrderItemDbRow[]
  ).map((row) => ({
    id: row.id,
    product_id: row.product_id,
    saved_design_id: row.saved_design_id,
    division_slug: row.division_slug,
    product_name: row.product_name,
    quantity: toFiniteNumber(row.quantity, "order_items.quantity"),
    unit_price_net: toFiniteNumber(row.unit_price_net, "order_items.unit_price_net"),
    discount_percent: toFiniteNumber(
      row.discount_percent,
      "order_items.discount_percent"
    ),
    line_total_net: toFiniteNumber(row.line_total_net, "order_items.line_total_net"),
    line_vat: toFiniteNumber(row.line_vat, "order_items.line_vat"),
    line_total_gross: toFiniteNumber(
      row.line_total_gross,
      "order_items.line_total_gross"
    ),
  }));

  return {
    orderId: insertedOrder.id,
    orderNumber,
    invoiceNumber,
    checkoutUrl: stripeSession.url,
    stripeSessionId: stripeSession.id,
    stage: "quote",
    paymentStatus: "unpaid",
    reorderedFromOrderId: sourceOrder.id,
    pricing: aggregatedPricing,
    items: serializedItems,
    xeroSyncStatus: "pending",
  };
}
