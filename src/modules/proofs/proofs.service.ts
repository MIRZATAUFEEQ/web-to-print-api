import { env } from "../../config/env";
import type { DesignerDocument, DivisionSlug, OrderStage } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { AuthenticatedUser } from "../auth/auth.types";
import { toFiniteNumber } from "../catalog/catalog.mappers";
import { validateDesignerDocumentBounds } from "../designer/bounds-validator";
import { buildProofSvg, renderSvgToPngBuffer } from "../designer/designs.service";
import type {
  SavedDesignConfiguration,
  SavedDesignDbRow,
} from "../designer/designer.types";
import { defaultEmailService, type EmailService } from "../notifications/email.service";
import type {
  OrderDbRow,
  OrderItemDbRow,
  ProofVersionDbRow,
} from "../orders/orders.types";
import {
  getOrderApprovalGateStatus,
  PROOF_SIGNED_URL_TTL_SECONDS,
} from "../production/approval-gate";
import type {
  ApproveProofInput,
  CreateProofRevisionInput,
  RequestProofChangesInput,
} from "./proofs.schemas";
import type {
  OrderProofsOverview,
  PostApprovalInvalidationInput,
  ProofApprovalLogDbRow,
  ProofApprovalLogView,
  ProofAuditAction,
  ProofMutationResult,
  ProofOrderItemSummary,
  ProofSpecSummary,
  ProofVersionView,
} from "./proofs.types";

const ORDER_SELECT_COLUMNS =
  "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at";

const ORDER_ITEM_SELECT_COLUMNS =
  "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count";

const PROOF_SELECT_COLUMNS =
  "id, order_id, order_item_id, version_number, status, proof_file_path, source_snapshot, customer_comment, created_by, created_at";

const PROOF_LOG_SELECT_COLUMNS =
  "id, proof_version_id, order_id, action, actor_user_id, actor_email, comment, acted_at";

interface DivisionSpecRow {
  slug: DivisionSlug;
  default_dpi: number | string;
  default_bleed_mm: number | string;
  default_safe_margin_mm: number | string;
}

interface SnapshotConfiguration extends SavedDesignConfiguration {
  uploaded_artwork_path?: string | null | undefined;
  design_json?: DesignerDocument | null | undefined;
  delivery_address?: string | undefined;
  notes?: string | undefined;
}

export interface ProofServiceDependencies {
  emailService?: EmailService | undefined;
}

function assertOrderRecordAccess(
  user: AuthenticatedUser,
  order: Pick<OrderDbRow, "customer_id" | "organization_id">
): void {
  if (user.role === "admin") {
    return;
  }
  if (order.customer_id === user.id) {
    return;
  }
  if (user.organization_id && order.organization_id === user.organization_id) {
    return;
  }
  throw new AppError(
    403,
    "FORBIDDEN",
    "You do not have permission to access proofs for this order"
  );
}

function formatUtcDateCompact(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

async function createProofSignedUrl(storagePath: string): Promise<string | null> {
  if (!storagePath) {
    return null;
  }
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.storage
    .from(env.SUPABASE_BUCKET_PROOFS)
    .createSignedUrl(storagePath, PROOF_SIGNED_URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    logger.warn(
      { proofPath: storagePath, err: error?.message },
      "Failed creating signed URL for proof asset"
    );
    return null;
  }
  return data.signedUrl;
}

function parseSnapshotRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseSnapshotConfiguration(raw: unknown): SnapshotConfiguration {
  const obj = parseSnapshotRecord(raw);
  const finishingKeys = Array.isArray(obj.finishing_keys)
    ? obj.finishing_keys.filter((v): v is string => typeof v === "string")
    : [];

  return {
    width_mm: typeof obj.width_mm === "number" ? obj.width_mm : 0,
    height_mm: typeof obj.height_mm === "number" ? obj.height_mm : 0,
    orientation:
      obj.orientation === "portrait" ||
      obj.orientation === "landscape" ||
      obj.orientation === "square" ||
      obj.orientation === "custom"
        ? obj.orientation
        : "landscape",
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

function buildProofSpecsSummary(
  item: OrderItemDbRow | undefined,
  divisionSpec: DivisionSpecRow | undefined,
  snapshot: Record<string, unknown>
): ProofSpecSummary | null {
  if (!item) {
    return null;
  }
  const itemConfig = parseSnapshotConfiguration(item.configuration);
  const snapConfig = parseSnapshotConfiguration(snapshot.configuration);
  const snapDesign =
    typeof snapshot.design_json === "object" && snapshot.design_json !== null
      ? (snapshot.design_json as Partial<DesignerDocument>)
      : null;

  const widthMm =
    snapConfig.width_mm > 0
      ? snapConfig.width_mm
      : itemConfig.width_mm > 0
        ? itemConfig.width_mm
        : typeof snapDesign?.width_mm === "number"
          ? snapDesign.width_mm
          : null;

  const heightMm =
    snapConfig.height_mm > 0
      ? snapConfig.height_mm
      : itemConfig.height_mm > 0
        ? itemConfig.height_mm
        : typeof snapDesign?.height_mm === "number"
          ? snapDesign.height_mm
          : null;

  const bleedMm =
    typeof snapDesign?.bleed_mm === "number"
      ? snapDesign.bleed_mm
      : divisionSpec
        ? toFiniteNumber(divisionSpec.default_bleed_mm, "divisions.default_bleed_mm")
        : 3;

  const safeMarginMm =
    typeof snapDesign?.safe_margin_mm === "number"
      ? snapDesign.safe_margin_mm
      : divisionSpec
        ? toFiniteNumber(
            divisionSpec.default_safe_margin_mm,
            "divisions.default_safe_margin_mm"
          )
        : 3;

  const dpi = divisionSpec
    ? toFiniteNumber(divisionSpec.default_dpi, "divisions.default_dpi")
    : 300;

  return {
    width_mm: widthMm,
    height_mm: heightMm,
    bleed_mm: bleedMm,
    safe_margin_mm: safeMarginMm,
    dpi,
    orientation: snapConfig.orientation ?? itemConfig.orientation ?? null,
    material_key: snapConfig.material_key ?? itemConfig.material_key ?? null,
    finishing_keys:
      snapConfig.finishing_keys.length > 0
        ? snapConfig.finishing_keys
        : itemConfig.finishing_keys,
    quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
    division_slug: item.division_slug,
    product_name: item.product_name,
  };
}

function buildFallbackDocumentFromOrderItem(
  order: OrderDbRow,
  item: OrderItemDbRow,
  config: SnapshotConfiguration,
  divisionSpec?: DivisionSpecRow
): DesignerDocument {
  if (config.design_json) {
    return config.design_json;
  }

  const bleedMm = divisionSpec
    ? toFiniteNumber(divisionSpec.default_bleed_mm, "divisions.default_bleed_mm")
    : 3;
  const safeMarginMm = divisionSpec
    ? toFiniteNumber(
        divisionSpec.default_safe_margin_mm,
        "divisions.default_safe_margin_mm"
      )
    : 5;
  const widthMm = config.width_mm > 0 ? config.width_mm : 210;
  const heightMm = config.height_mm > 0 ? config.height_mm : 148;

  return {
    version: 1,
    product_id: item.product_id,
    template_id: null,
    width_mm: widthMm,
    height_mm: heightMm,
    bleed_mm: bleedMm,
    safe_margin_mm: safeMarginMm,
    elements: [
      {
        id: "uploaded-artwork-proof",
        type: config.uploaded_artwork_path ? "logo" : "text",
        x_mm: safeMarginMm,
        y_mm: safeMarginMm,
        width_mm: Math.max(10, widthMm - safeMarginMm * 2),
        height_mm: Math.max(10, heightMm - safeMarginMm * 2),
        rotation_deg: 0,
        ...(config.uploaded_artwork_path
          ? { asset_path: config.uploaded_artwork_path }
          : {
              text: `${item.product_name} · ${order.order_number}`,
              font_family: "Inter",
              font_size_pt: 16,
              color: "#141413",
              align: "center",
            }),
      },
    ],
  };
}

async function resolveOrderCustomerEmail(order: OrderDbRow): Promise<string> {
  const xeroPayload = parseSnapshotRecord(order.xero_payload);
  if (typeof xeroPayload.EmailAddress === "string" && xeroPayload.EmailAddress.includes("@")) {
    return xeroPayload.EmailAddress;
  }

  const supabase = getSupabaseAdminClient();
  const { data } = await supabase
    .from("profiles")
    .select("email")
    .eq("id", order.customer_id)
    .maybeSingle<{ email: string }>();

  return data?.email ?? "";
}

async function insertAuditLog(params: {
  proofVersionId: string;
  orderId: string;
  action: ProofAuditAction;
  actorUserId: string;
  actorEmail: string;
  comment: string | null;
}): Promise<ProofApprovalLogDbRow> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("proof_approval_logs")
    .insert({
      proof_version_id: params.proofVersionId,
      order_id: params.orderId,
      action: params.action,
      actor_user_id: params.actorUserId,
      actor_email: params.actorEmail,
      comment: params.comment,
    })
    .select(PROOF_LOG_SELECT_COLUMNS)
    .single<ProofApprovalLogDbRow>();

  if (error || !data) {
    throw new AppError(
      500,
      "PROOF_AUDIT_LOG_FAILED",
      `Failed writing proof audit log entry: ${error?.message ?? "unknown error"}`
    );
  }

  return data;
}

function toProofVersionView(
  row: ProofVersionDbRow,
  signedUrl: string | null,
  specs: ProofSpecSummary | null
): ProofVersionView {
  return {
    id: row.id,
    order_id: row.order_id,
    order_item_id: row.order_item_id,
    version_number: toFiniteNumber(row.version_number, "proof_versions.version_number"),
    status: row.status,
    proof_file_path: row.proof_file_path,
    signed_preview_url: signedUrl,
    source_snapshot: parseSnapshotRecord(row.source_snapshot),
    customer_comment: row.customer_comment,
    created_by: row.created_by,
    created_at: row.created_at,
    specs,
  };
}

function toAuditLogView(
  row: ProofApprovalLogDbRow,
  versionByProofId: Map<string, number>
): ProofApprovalLogView {
  return {
    id: row.id,
    proof_version_id: row.proof_version_id,
    version_number: versionByProofId.get(row.proof_version_id) ?? null,
    order_id: row.order_id,
    action: row.action,
    actor_user_id: row.actor_user_id,
    actor_email: row.actor_email,
    comment: row.comment,
    acted_at: row.acted_at,
  };
}

async function fetchOrderAndAssertAccess(
  user: AuthenticatedUser,
  orderId: string
): Promise<OrderDbRow> {
  const supabase = getSupabaseAdminClient();
  const { data: order, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT_COLUMNS)
    .eq("id", orderId)
    .maybeSingle<OrderDbRow>();

  if (error) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed loading order record");
  }
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }

  assertOrderRecordAccess(user, order);
  return order;
}

async function fetchDivisionSpecsMap(
  divisionSlugs: DivisionSlug[]
): Promise<Map<DivisionSlug, DivisionSpecRow>> {
  const unique = Array.from(new Set(divisionSlugs));
  if (unique.length === 0) {
    return new Map();
  }
  const supabase = getSupabaseAdminClient();
  const { data } = await supabase
    .from("divisions")
    .select("slug, default_dpi, default_bleed_mm, default_safe_margin_mm")
    .in("slug", unique);

  const map = new Map<DivisionSlug, DivisionSpecRow>();
  for (const row of (data ?? []) as DivisionSpecRow[]) {
    map.set(row.slug, row);
  }
  return map;
}

/**
 * Lists versioned proofs (`v1, v2...`), short-lived signed `proofs` bucket preview URLs,
 * division/configuration specs, ready-for-production gate status, and immutable
 * `proof_approval_logs` for an order (`GET /api/v1/orders/:orderId/proofs`).
 * Explicitly NEVER queries or exposes `production_files`.
 */
export async function getOrderProofs(
  user: AuthenticatedUser,
  orderId: string
): Promise<OrderProofsOverview> {
  const order = await fetchOrderAndAssertAccess(user, orderId);
  const supabase = getSupabaseAdminClient();

  const [itemsRes, proofsRes, logsRes, gateStatus] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("order_id", order.id),
    supabase
      .from("proof_versions")
      .select(PROOF_SELECT_COLUMNS)
      .eq("order_id", order.id)
      .order("version_number", { ascending: false }),
    supabase
      .from("proof_approval_logs")
      .select(PROOF_LOG_SELECT_COLUMNS)
      .eq("order_id", order.id)
      .order("acted_at", { ascending: true }),
    getOrderApprovalGateStatus(order.id),
  ]);

  if (itemsRes.error || proofsRes.error || logsRes.error) {
    throw new AppError(500, "PROOF_QUERY_FAILED", "Failed loading order proof history");
  }

  const itemRows = (itemsRes.data ?? []) as OrderItemDbRow[];
  const proofRows = (proofsRes.data ?? []) as ProofVersionDbRow[];
  const logRows = (logsRes.data ?? []) as ProofApprovalLogDbRow[];

  const divisionSpecs = await fetchDivisionSpecsMap(
    itemRows.map((row) => row.division_slug)
  );
  const itemById = new Map<string, OrderItemDbRow>(
    itemRows.map((row) => [row.id, row])
  );
  const gateByItemId = new Map(
    gateStatus.items.map((itemGate) => [itemGate.order_item_id, itemGate])
  );

  const versionByProofId = new Map<string, number>();
  const signedUrls = await Promise.all(
    proofRows.map((proof) => {
      versionByProofId.set(
        proof.id,
        toFiniteNumber(proof.version_number, "proof_versions.version_number")
      );
      return createProofSignedUrl(proof.proof_file_path);
    })
  );

  const proofs: ProofVersionView[] = proofRows.map((proof, index) => {
    const item = itemById.get(proof.order_item_id);
    const divisionSpec = item ? divisionSpecs.get(item.division_slug) : undefined;
    const snapshot = parseSnapshotRecord(proof.source_snapshot);
    return toProofVersionView(
      proof,
      signedUrls[index] ?? null,
      buildProofSpecsSummary(item, divisionSpec, snapshot)
    );
  });

  const items: ProofOrderItemSummary[] = itemRows.map((item) => {
    const gateItem = gateByItemId.get(item.id);
    return {
      id: item.id,
      product_id: item.product_id,
      saved_design_id: item.saved_design_id,
      division_slug: item.division_slug,
      product_name: item.product_name,
      quantity: toFiniteNumber(item.quantity, "order_items.quantity"),
      configuration: parseSnapshotConfiguration(item.configuration),
      has_csv_variable_data: item.has_csv_variable_data,
      csv_row_count: item.csv_row_count,
      latest_proof_id: gateItem?.latest_proof_id ?? null,
      latest_version_number: gateItem?.latest_version_number ?? null,
      latest_status: gateItem?.latest_status ?? null,
      approved: gateItem?.approved ?? false,
    };
  });

  const auditLogs = logRows.map((log) => toAuditLogView(log, versionByProofId));

  return {
    order: {
      id: order.id,
      order_number: order.order_number,
      stage: order.stage,
      payment_status: order.payment_status,
      ready_for_production: gateStatus.ready_for_production,
      blocking_reason: gateStatus.blocking_reason,
      created_at: order.created_at,
      updated_at: order.updated_at,
    },
    items,
    proofs,
    audit_logs: auditLogs,
  };
}

/**
 * Shared internal revision generator used by both `POST /api/v1/orders/:orderId/proofs`
 * and automatic post-approval edit invalidation. Never overwrites prior version rows
 * or storage objects; marks prior active/approved versions `'superseded'` and records
 * immutable audit entries before resetting `ready_for_production = false`.
 */
async function createNextProofRevisionInternal(params: {
  order: OrderDbRow;
  item: OrderItemDbRow;
  actorUserId: string;
  actorEmail: string;
  nextConfiguration: SnapshotConfiguration;
  nextSavedDesignId: string | null;
  nextCsvPath?: string | null | undefined;
  nextCsvRowCount?: number | null | undefined;
  nextCsvPreviewRows?: unknown;
  revisionReason: string | null;
  markEditInvalidation: boolean;
  emailService: EmailService;
}): Promise<ProofMutationResult> {
  const supabase = getSupabaseAdminClient();

  const [existingProofsRes, divisionSpecs] = await Promise.all([
    supabase
      .from("proof_versions")
      .select(PROOF_SELECT_COLUMNS)
      .eq("order_item_id", params.item.id)
      .order("version_number", { ascending: false }),
    fetchDivisionSpecsMap([params.item.division_slug]),
  ]);

  if (existingProofsRes.error) {
    throw new AppError(
      500,
      "PROOF_QUERY_FAILED",
      "Failed checking existing proof revisions"
    );
  }

  const existingProofs = (existingProofsRes.data ?? []) as ProofVersionDbRow[];
  const latestExisting = existingProofs[0] ?? null;
  const maxVersion = latestExisting
    ? toFiniteNumber(latestExisting.version_number, "proof_versions.version_number")
    : 0;
  const nextVersion = maxVersion + 1;

  const divisionSpec = divisionSpecs.get(params.item.division_slug);
  const proofDoc = buildFallbackDocumentFromOrderItem(
    params.order,
    params.item,
    params.nextConfiguration,
    divisionSpec
  );
  const bounds = validateDesignerDocumentBounds({ document: proofDoc });

  const svg = buildProofSvg({
    document: proofDoc,
    backgroundHex: "#FFFFFF",
    fittedPlaceholders: bounds.fitted_placeholders,
    uploadedArtworkPath: params.nextConfiguration.uploaded_artwork_path ?? null,
  });

  const pngBuffer = await renderSvgToPngBuffer(svg, 800);
  const fileExt = pngBuffer ? "png" : "svg";
  const uploadBytes = pngBuffer ?? Buffer.from(svg, "utf8");
  const contentType = pngBuffer ? "image/png" : "image/svg+xml";

  const yyyymmdd = formatUtcDateCompact(new Date());
  const proofStoragePath = `orders/${params.order.order_number}/${params.order.order_number}_${params.item.division_slug}_${yyyymmdd}_proof_v${nextVersion}.${fileExt}`;

  const { error: uploadError } = await supabase.storage
    .from(env.SUPABASE_BUCKET_PROOFS)
    .upload(proofStoragePath, uploadBytes, {
      contentType,
      upsert: true,
    });

  if (uploadError) {
    throw new AppError(
      502,
      "PROOF_STORAGE_FAILED",
      `Failed storing proof revision v${nextVersion}: ${uploadError.message}`
    );
  }

  // Record audit invalidation entry if a previously approved version is being replaced.
  const priorApproved = existingProofs.find((p) => p.status === "approved");
  if (priorApproved && params.markEditInvalidation) {
    const priorApprovedVersion = toFiniteNumber(
      priorApproved.version_number,
      "proof_versions.version_number"
    );
    await insertAuditLog({
      proofVersionId: priorApproved.id,
      orderId: params.order.id,
      action: "invalidated",
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      comment:
        params.revisionReason ??
        `Prior approval for v${priorApprovedVersion} invalidated by post-approval edit`,
    });
  }

  // Supersede prior non-superseded proof versions without overwriting snapshots or files.
  const priorIdsToSupersede = existingProofs
    .filter((p) => p.status !== "superseded")
    .map((p) => p.id);

  if (priorIdsToSupersede.length > 0) {
    const { error: supersedeError } = await supabase
      .from("proof_versions")
      .update({ status: "superseded" })
      .in("id", priorIdsToSupersede);

    if (supersedeError) {
      throw new AppError(
        500,
        "PROOF_SUPERSEDE_FAILED",
        "Failed superseding prior proof versions"
      );
    }
  }

  // Update order item configuration/artwork references (never mutating prices or totals).
  const itemPatch: Record<string, unknown> = {
    saved_design_id: params.nextSavedDesignId,
    configuration: params.nextConfiguration,
  };
  if (params.nextCsvPath !== undefined) {
    itemPatch.csv_upload_path = params.nextCsvPath;
    itemPatch.has_csv_variable_data = params.nextCsvPath !== null;
  }
  if (params.nextCsvRowCount !== undefined) {
    itemPatch.csv_row_count = params.nextCsvRowCount;
  }

  const { error: itemUpdateError } = await supabase
    .from("order_items")
    .update(itemPatch)
    .eq("id", params.item.id);

  if (itemUpdateError) {
    throw new AppError(
      500,
      "ORDER_ITEM_UPDATE_FAILED",
      "Failed persisting revised item snapshot"
    );
  }

  // Ensure order remains/returns to `'proof'` stage until new version is approved & advanced.
  let currentStage: OrderStage = params.order.stage;
  if (currentStage !== "proof") {
    const { data: stageUpdated, error: stageError } = await supabase
      .from("orders")
      .update({ stage: "proof" })
      .eq("id", params.order.id)
      .select("stage")
      .single<{ stage: OrderStage }>();

    if (stageError || !stageUpdated) {
      throw new AppError(
        500,
        "ORDER_STAGE_UPDATE_FAILED",
        "Failed resetting order stage to proof for revision review"
      );
    }
    currentStage = stageUpdated.stage;
  }

  const sourceSnapshot: Record<string, unknown> = {
    order_id: params.order.id,
    order_number: params.order.order_number,
    order_item_id: params.item.id,
    product_id: params.item.product_id,
    division_slug: params.item.division_slug,
    configuration: params.nextConfiguration,
    design_json: proofDoc,
    uploaded_artwork_path: params.nextConfiguration.uploaded_artwork_path ?? null,
    fitted_placeholders: bounds.fitted_placeholders,
    ...(params.nextCsvPath ? { csv_upload_path: params.nextCsvPath } : {}),
    ...(params.nextCsvRowCount != null
      ? { csv_row_count: params.nextCsvRowCount }
      : {}),
    ...(params.nextCsvPreviewRows !== undefined
      ? { csv_preview_rows: params.nextCsvPreviewRows }
      : {}),
    supersedes_proof_version: maxVersion > 0 ? maxVersion : null,
    revision_reason: params.revisionReason,
    generated_at_utc: new Date().toISOString(),
  };

  const { data: insertedProof, error: insertError } = await supabase
    .from("proof_versions")
    .insert({
      order_id: params.order.id,
      order_item_id: params.item.id,
      version_number: nextVersion,
      status: "pending_review",
      proof_file_path: proofStoragePath,
      source_snapshot: sourceSnapshot,
      customer_comment: params.revisionReason,
      created_by: params.actorUserId,
    })
    .select(PROOF_SELECT_COLUMNS)
    .single<ProofVersionDbRow>();

  if (insertError || !insertedProof) {
    throw new AppError(
      500,
      "PROOF_CREATE_FAILED",
      `Failed creating proof revision v${nextVersion}`
    );
  }

  const auditRow = await insertAuditLog({
    proofVersionId: insertedProof.id,
    orderId: params.order.id,
    action: "generated",
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    comment:
      params.revisionReason ??
      `Proof v${nextVersion} generated for review`,
  });

  const recipientEmail = await resolveOrderCustomerEmail(params.order);
  if (recipientEmail) {
    await Promise.allSettled([
      params.emailService.sendProofReady({
        orderId: params.order.id,
        orderNumber: params.order.order_number,
        recipientEmail,
        versionNumber: nextVersion,
        proofId: insertedProof.id,
        idempotencyKey: `proof_ready_${insertedProof.id}_v${nextVersion}`,
      }),
    ]);
  }

  const [signedUrl, gateStatus] = await Promise.all([
    createProofSignedUrl(insertedProof.proof_file_path),
    getOrderApprovalGateStatus(params.order.id),
  ]);

  const proofView = toProofVersionView(
    insertedProof,
    signedUrl,
    buildProofSpecsSummary(params.item, divisionSpec, sourceSnapshot)
  );
  const versionMap = new Map<string, number>([[insertedProof.id, nextVersion]]);

  return {
    order_id: params.order.id,
    order_number: params.order.order_number,
    stage: currentStage,
    ready_for_production: gateStatus.ready_for_production,
    proof: proofView,
    audit_log: toAuditLogView(auditRow, versionMap),
  };
}

/**
 * Submits a new immutable proof revision (`v2, v3...`), marks prior unapproved or
 * previously approved versions `'superseded'`, writes preview PNG/SVG to private `proofs`
 * bucket, ensures `orders.stage = 'proof'`, and fires `EmailService.sendProofReady`.
 */
export async function createProofRevision(
  user: AuthenticatedUser,
  orderId: string,
  input: CreateProofRevisionInput,
  deps: ProofServiceDependencies = {}
): Promise<ProofMutationResult> {
  const emailService = deps.emailService ?? defaultEmailService;
  const order = await fetchOrderAndAssertAccess(user, orderId);

  if (order.payment_status !== "paid") {
    throw new AppError(
      409,
      "ORDER_NOT_PAID",
      "Proof revisions can only be created after payment capture is verified"
    );
  }
  if (order.stage === "completed") {
    throw new AppError(
      409,
      "ORDER_COMPLETED",
      "Completed orders cannot accept new proof revisions"
    );
  }

  const supabase = getSupabaseAdminClient();
  const { data: itemRows, error: itemsError } = await supabase
    .from("order_items")
    .select(ORDER_ITEM_SELECT_COLUMNS)
    .eq("order_id", order.id);

  if (itemsError) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed querying order items");
  }

  const items = (itemRows ?? []) as OrderItemDbRow[];
  if (items.length === 0) {
    throw new AppError(404, "ORDER_ITEM_NOT_FOUND", "Order has no line items");
  }

  let targetItem: OrderItemDbRow | undefined;
  if (input.order_item_id) {
    targetItem = items.find((i) => i.id === input.order_item_id);
    if (!targetItem) {
      throw new AppError(
        404,
        "ORDER_ITEM_NOT_FOUND",
        "Specified order_item_id does not belong to this order"
      );
    }
  } else if (items.length === 1) {
    targetItem = items[0];
  } else {
    throw new AppError(
      400,
      "ORDER_ITEM_REQUIRED",
      "order_item_id is required for multi-item orders"
    );
  }

  if (!targetItem) {
    throw new AppError(404, "ORDER_ITEM_NOT_FOUND", "Order line item was not found");
  }

  if (
    input.uploaded_artwork_path &&
    user.role !== "admin" &&
    !input.uploaded_artwork_path.startsWith(`${user.id}/`)
  ) {
    throw new AppError(
      403,
      "FORBIDDEN",
      "Uploaded artwork path does not belong to your account"
    );
  }

  let nextSavedDesign: SavedDesignDbRow | null = null;
  let nextSavedDesignId = targetItem.saved_design_id;
  if (input.saved_design_id) {
    const { data: designRow, error: designErr } = await supabase
      .from("saved_designs")
      .select(
        "id, customer_id, organization_id, product_id, template_id, name, configuration, design_json, uploaded_artwork_path, preview_image_path, created_at, updated_at"
      )
      .eq("id", input.saved_design_id)
      .maybeSingle<SavedDesignDbRow>();

    if (designErr) {
      throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed loading saved design");
    }
    if (!designRow) {
      throw new AppError(404, "DESIGN_NOT_FOUND", "Saved design was not found");
    }
    if (
      user.role !== "admin" &&
      designRow.customer_id !== user.id &&
      (!user.organization_id || designRow.organization_id !== user.organization_id)
    ) {
      throw new AppError(
        403,
        "FORBIDDEN",
        "You do not have permission to attach that saved design"
      );
    }
    nextSavedDesign = designRow;
    nextSavedDesignId = designRow.id;
  }

  const baseConfig = parseSnapshotConfiguration(targetItem.configuration);
  const designConfig = nextSavedDesign
    ? parseSnapshotConfiguration(nextSavedDesign.configuration)
    : null;

  const nextConfiguration: SnapshotConfiguration = {
    ...baseConfig,
    ...(designConfig
      ? {
          orientation: designConfig.orientation,
          material_key: designConfig.material_key,
          finishing_keys: designConfig.finishing_keys,
        }
      : {}),
    ...(input.configuration?.orientation
      ? { orientation: input.configuration.orientation }
      : {}),
    ...(input.configuration?.material_key
      ? { material_key: input.configuration.material_key }
      : {}),
    ...(input.configuration?.finishing_keys
      ? { finishing_keys: input.configuration.finishing_keys }
      : {}),
    ...(input.configuration?.width_mm
      ? { width_mm: input.configuration.width_mm }
      : {}),
    ...(input.configuration?.height_mm
      ? { height_mm: input.configuration.height_mm }
      : {}),
    design_json:
      input.design_json ??
      (nextSavedDesign
        ? (nextSavedDesign.design_json as DesignerDocument)
        : baseConfig.design_json ?? null),
    uploaded_artwork_path:
      input.uploaded_artwork_path ??
      (nextSavedDesign
        ? nextSavedDesign.uploaded_artwork_path
        : baseConfig.uploaded_artwork_path ?? null),
  };

  return createNextProofRevisionInternal({
    order,
    item: targetItem,
    actorUserId: user.id,
    actorEmail: user.email,
    nextConfiguration,
    nextSavedDesignId,
    revisionReason: input.note ?? null,
    markEditInvalidation: true,
    emailService,
  });
}

/**
 * Records a mandatory non-empty customer/admin change request on the active proof
 * (`POST /api/v1/orders/:orderId/proofs/:proofId/request-changes`), inserts an
 * immutable `proof_approval_logs` entry, keeps `ready_for_production = false`, and
 * notifies via `EmailService.sendChangeRequested`.
 */
export async function requestProofChanges(
  user: AuthenticatedUser,
  orderId: string,
  proofId: string,
  input: RequestProofChangesInput,
  deps: ProofServiceDependencies = {}
): Promise<ProofMutationResult> {
  const emailService = deps.emailService ?? defaultEmailService;
  const order = await fetchOrderAndAssertAccess(user, orderId);

  if (order.payment_status !== "paid") {
    throw new AppError(
      409,
      "ORDER_NOT_PAID",
      "Proof change requests require a paid order"
    );
  }
  if (order.stage === "completed") {
    throw new AppError(
      409,
      "ORDER_COMPLETED",
      "Completed orders cannot be sent back for proof changes"
    );
  }

  const supabase = getSupabaseAdminClient();
  const { data: proof, error: proofErr } = await supabase
    .from("proof_versions")
    .select(PROOF_SELECT_COLUMNS)
    .eq("id", proofId)
    .eq("order_id", order.id)
    .maybeSingle<ProofVersionDbRow>();

  if (proofErr) {
    throw new AppError(500, "PROOF_QUERY_FAILED", "Failed loading proof version");
  }
  if (!proof) {
    throw new AppError(404, "PROOF_NOT_FOUND", "Proof version was not found for this order");
  }
  if (proof.status === "superseded") {
    throw new AppError(
      409,
      "PROOF_SUPERSEDED",
      "Cannot request changes on a superseded proof version"
    );
  }

  const { data: latestRow } = await supabase
    .from("proof_versions")
    .select("id, version_number")
    .eq("order_item_id", proof.order_item_id)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; version_number: number | string }>();

  if (latestRow && latestRow.id !== proof.id) {
    throw new AppError(
      409,
      "PROOF_NOT_LATEST",
      "Only the latest proof version for this item can receive change requests"
    );
  }

  const versionNumber = toFiniteNumber(
    proof.version_number,
    "proof_versions.version_number"
  );

  const { data: updatedProof, error: updateError } = await supabase
    .from("proof_versions")
    .update({
      status: "changes_requested",
      customer_comment: input.comment,
    })
    .eq("id", proof.id)
    .select(PROOF_SELECT_COLUMNS)
    .single<ProofVersionDbRow>();

  if (updateError || !updatedProof) {
    throw new AppError(
      500,
      "PROOF_UPDATE_FAILED",
      "Failed updating proof status to changes_requested"
    );
  }

  let currentStage: OrderStage = order.stage;
  if (currentStage !== "proof") {
    const { data: updatedOrder } = await supabase
      .from("orders")
      .update({ stage: "proof" })
      .eq("id", order.id)
      .select("stage")
      .single<{ stage: OrderStage }>();
    if (updatedOrder) {
      currentStage = updatedOrder.stage;
    }
  }

  const auditRow = await insertAuditLog({
    proofVersionId: updatedProof.id,
    orderId: order.id,
    action: "changes_requested",
    actorUserId: user.id,
    actorEmail: user.email,
    comment: input.comment,
  });

  const customerEmail = await resolveOrderCustomerEmail(order);
  if (customerEmail) {
    await Promise.allSettled([
      emailService.sendChangeRequested({
        orderId: order.id,
        orderNumber: order.order_number,
        recipientEmail: customerEmail,
        versionNumber,
        comment: input.comment,
      }),
    ]);
  }

  const [itemRes, signedUrl, gateStatus] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("id", updatedProof.order_item_id)
      .maybeSingle<OrderItemDbRow>(),
    createProofSignedUrl(updatedProof.proof_file_path),
    getOrderApprovalGateStatus(order.id),
  ]);

  const item = itemRes.data ?? undefined;
  const divisionSpecs = item
    ? await fetchDivisionSpecsMap([item.division_slug])
    : new Map<DivisionSlug, DivisionSpecRow>();
  const divisionSpec = item ? divisionSpecs.get(item.division_slug) : undefined;
  const snapshot = parseSnapshotRecord(updatedProof.source_snapshot);

  return {
    order_id: order.id,
    order_number: order.order_number,
    stage: currentStage,
    ready_for_production: gateStatus.ready_for_production,
    proof: toProofVersionView(
      updatedProof,
      signedUrl,
      buildProofSpecsSummary(item, divisionSpec, snapshot)
    ),
    audit_log: toAuditLogView(
      auditRow,
      new Map([[updatedProof.id, versionNumber]])
    ),
  };
}

/**
 * Approves the active latest proof version (`POST /api/v1/orders/:orderId/proofs/:proofId/approve`),
 * appends an immutable `proof_approval_logs` entry (`who`, `version`, `when`),
 * unlocks `ready_for_production = true` while keeping `orders.stage = 'proof'` until
 * Admin advances into `'production'`, and fires `EmailService.sendProofApproved`.
 */
export async function approveProof(
  user: AuthenticatedUser,
  orderId: string,
  proofId: string,
  input: ApproveProofInput,
  deps: ProofServiceDependencies = {}
): Promise<ProofMutationResult> {
  const emailService = deps.emailService ?? defaultEmailService;
  const order = await fetchOrderAndAssertAccess(user, orderId);

  if (order.payment_status !== "paid") {
    throw new AppError(
      409,
      "ORDER_NOT_PAID",
      "Proof approval requires verified payment capture"
    );
  }
  if (order.stage === "completed") {
    throw new AppError(
      409,
      "ORDER_COMPLETED",
      "Order is already completed"
    );
  }

  const supabase = getSupabaseAdminClient();
  const { data: proof, error: proofErr } = await supabase
    .from("proof_versions")
    .select(PROOF_SELECT_COLUMNS)
    .eq("id", proofId)
    .eq("order_id", order.id)
    .maybeSingle<ProofVersionDbRow>();

  if (proofErr) {
    throw new AppError(500, "PROOF_QUERY_FAILED", "Failed loading proof version");
  }
  if (!proof) {
    throw new AppError(404, "PROOF_NOT_FOUND", "Proof version was not found for this order");
  }
  if (proof.status === "superseded") {
    throw new AppError(
      409,
      "PROOF_SUPERSEDED",
      "Superseded proof versions cannot be approved; please approve the latest revision"
    );
  }
  if (proof.status === "changes_requested") {
    throw new AppError(
      409,
      "PROOF_REVISION_REQUIRED",
      "This proof has pending change requests; submit a new proof revision before approving"
    );
  }

  const { data: latestRow } = await supabase
    .from("proof_versions")
    .select("id, version_number")
    .eq("order_item_id", proof.order_item_id)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; version_number: number | string }>();

  if (latestRow && latestRow.id !== proof.id) {
    throw new AppError(
      409,
      "PROOF_NOT_LATEST",
      "Only the latest active proof version can be approved"
    );
  }

  const versionNumber = toFiniteNumber(
    proof.version_number,
    "proof_versions.version_number"
  );

  // If already approved cleanly with an audit entry, keep idempotent.
  if (proof.status === "approved") {
    const { data: existingLog } = await supabase
      .from("proof_approval_logs")
      .select(PROOF_LOG_SELECT_COLUMNS)
      .eq("proof_version_id", proof.id)
      .eq("action", "approved")
      .order("acted_at", { ascending: false })
      .limit(1)
      .maybeSingle<ProofApprovalLogDbRow>();

    if (existingLog) {
      const [itemRes, signedUrl, gateStatus] = await Promise.all([
        supabase
          .from("order_items")
          .select(ORDER_ITEM_SELECT_COLUMNS)
          .eq("id", proof.order_item_id)
          .maybeSingle<OrderItemDbRow>(),
        createProofSignedUrl(proof.proof_file_path),
        getOrderApprovalGateStatus(order.id),
      ]);
      const item = itemRes.data ?? undefined;
      const divisionSpecs = item
        ? await fetchDivisionSpecsMap([item.division_slug])
        : new Map<DivisionSlug, DivisionSpecRow>();
      const divisionSpec = item ? divisionSpecs.get(item.division_slug) : undefined;
      return {
        order_id: order.id,
        order_number: order.order_number,
        stage: order.stage,
        ready_for_production: gateStatus.ready_for_production,
        proof: toProofVersionView(
          proof,
          signedUrl,
          buildProofSpecsSummary(item, divisionSpec, parseSnapshotRecord(proof.source_snapshot))
        ),
        audit_log: toAuditLogView(existingLog, new Map([[proof.id, versionNumber]])),
      };
    }
  }

  const { data: updatedProof, error: updateError } = await supabase
    .from("proof_versions")
    .update({
      status: "approved",
      ...(input.comment !== undefined ? { customer_comment: input.comment } : {}),
    })
    .eq("id", proof.id)
    .select(PROOF_SELECT_COLUMNS)
    .single<ProofVersionDbRow>();

  if (updateError || !updatedProof) {
    throw new AppError(500, "PROOF_UPDATE_FAILED", "Failed recording proof approval");
  }

  // Ensure order stays in `'proof'` until Admin explicitly advances `proof -> production`.
  let currentStage: OrderStage = order.stage;
  if (currentStage === "quote" || currentStage === "order" || currentStage === "artwork") {
    const { data: updatedOrder } = await supabase
      .from("orders")
      .update({ stage: "proof" })
      .eq("id", order.id)
      .select("stage")
      .single<{ stage: OrderStage }>();
    if (updatedOrder) {
      currentStage = updatedOrder.stage;
    }
  }

  const auditRow = await insertAuditLog({
    proofVersionId: updatedProof.id,
    orderId: order.id,
    action: "approved",
    actorUserId: user.id,
    actorEmail: user.email,
    comment: input.comment ?? null,
  });

  const customerEmail = await resolveOrderCustomerEmail(order);
  if (customerEmail) {
    await Promise.allSettled([
      emailService.sendProofApproved({
        orderId: order.id,
        orderNumber: order.order_number,
        recipientEmail: customerEmail,
        versionNumber,
      }),
    ]);
  }

  const [itemRes, signedUrl, gateStatus] = await Promise.all([
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("id", updatedProof.order_item_id)
      .maybeSingle<OrderItemDbRow>(),
    createProofSignedUrl(updatedProof.proof_file_path),
    getOrderApprovalGateStatus(order.id),
  ]);

  const item = itemRes.data ?? undefined;
  const divisionSpecs = item
    ? await fetchDivisionSpecsMap([item.division_slug])
    : new Map<DivisionSlug, DivisionSpecRow>();
  const divisionSpec = item ? divisionSpecs.get(item.division_slug) : undefined;

  return {
    order_id: order.id,
    order_number: order.order_number,
    stage: currentStage,
    ready_for_production: gateStatus.ready_for_production,
    proof: toProofVersionView(
      updatedProof,
      signedUrl,
      buildProofSpecsSummary(
        item,
        divisionSpec,
        parseSnapshotRecord(updatedProof.source_snapshot)
      )
    ),
    audit_log: toAuditLogView(auditRow, new Map([[updatedProof.id, versionNumber]])),
  };
}

/**
 * Invalidates prior proof approval on a specific `order_items` row whenever its design,
 * configuration, uploaded artwork, or attached CSV variable-data file is modified after
 * proof generation/approval, producing a new `'pending_review'` revision (`v(n+1)`),
 * appending an audit record, and locking `ready_for_production` until re-approved.
 */
export async function invalidateOrderItemProofOnEdit(
  input: PostApprovalInvalidationInput,
  deps: ProofServiceDependencies = {}
): Promise<ProofMutationResult> {
  const emailService = deps.emailService ?? defaultEmailService;
  const supabase = getSupabaseAdminClient();

  const [orderRes, itemRes] = await Promise.all([
    supabase
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .eq("id", input.orderId)
      .maybeSingle<OrderDbRow>(),
    supabase
      .from("order_items")
      .select(ORDER_ITEM_SELECT_COLUMNS)
      .eq("id", input.orderItemId)
      .eq("order_id", input.orderId)
      .maybeSingle<OrderItemDbRow>(),
  ]);

  if (orderRes.error || !orderRes.data) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }
  if (itemRes.error || !itemRes.data) {
    throw new AppError(404, "ORDER_ITEM_NOT_FOUND", "Order line item was not found");
  }

  const order = orderRes.data;
  const item = itemRes.data;

  if (order.payment_status !== "paid" || order.stage === "completed") {
    throw new AppError(
      409,
      "PROOF_INVALIDATION_NOT_APPLICABLE",
      "Only paid non-completed orders can invalidate proofs into new revisions"
    );
  }

  const currentConfig = parseSnapshotConfiguration(item.configuration);
  const nextConfiguration: SnapshotConfiguration = {
    ...currentConfig,
    ...(input.updatedConfiguration ?? {}),
    ...(input.updatedDesignJson !== undefined
      ? { design_json: input.updatedDesignJson }
      : {}),
    ...(input.updatedArtworkPath !== undefined
      ? { uploaded_artwork_path: input.updatedArtworkPath }
      : {}),
  };

  return createNextProofRevisionInternal({
    order,
    item,
    actorUserId: input.actorUserId,
    actorEmail: input.actorEmail,
    nextConfiguration,
    nextSavedDesignId: item.saved_design_id,
    nextCsvPath: input.updatedCsvPath,
    nextCsvRowCount: input.updatedCsvRowCount,
    nextCsvPreviewRows: input.updatedCsvPreviewRows,
    revisionReason: input.reason,
    markEditInvalidation: true,
    emailService,
  });
}

/**
 * Hook invoked when a `saved_designs` row is updated (`PATCH /api/v1/designs/:id`).
 * Automatically invalidates any approved or active proofs on paid, non-completed
 * `order_items` linked to `savedDesignId`, creating new `'pending_review'` revisions.
 */
export async function invalidateProofsForUpdatedDesign(params: {
  savedDesignId: string;
  actorUserId: string;
  actorEmail: string;
  updatedConfiguration: SavedDesignConfiguration;
  updatedDesignJson: DesignerDocument;
  updatedArtworkPath: string | null;
  reason?: string | undefined;
}): Promise<ProofMutationResult[]> {
  const supabase = getSupabaseAdminClient();
  const { data: linkedItems, error } = await supabase
    .from("order_items")
    .select(ORDER_ITEM_SELECT_COLUMNS)
    .eq("saved_design_id", params.savedDesignId);

  if (error || !linkedItems || linkedItems.length === 0) {
    return [];
  }

  const results: ProofMutationResult[] = [];
  for (const item of linkedItems as OrderItemDbRow[]) {
    const { data: order } = await supabase
      .from("orders")
      .select("id, payment_status, stage")
      .eq("id", item.order_id)
      .maybeSingle<Pick<OrderDbRow, "id" | "payment_status" | "stage">>();

    if (!order || order.payment_status !== "paid" || order.stage === "completed") {
      continue;
    }

    const result = await invalidateOrderItemProofOnEdit({
      orderId: order.id,
      orderItemId: item.id,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      reason:
        params.reason ??
        "Linked saved design was edited; prior proof approval invalidated pending review of new revision",
      updatedConfiguration: params.updatedConfiguration,
      updatedDesignJson: params.updatedDesignJson,
      updatedArtworkPath: params.updatedArtworkPath,
    });
    results.push(result);
  }

  return results;
}
