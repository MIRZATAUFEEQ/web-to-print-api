import type {
  DesignerDocument,
  DesignerElement,
  PlaceholderAlign,
  PlaceholderRule,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  toPlaceholderRule,
  toProductDivisionSummary,
  type DesignPlaceholderDbRow,
  type DivisionDbRow,
  type ProductDbRow,
  type ProductTemplateDbRow,
} from "../catalog/catalog.mappers";
import { calculateProductPricing } from "../pricing/pricing.service";
import { createArtworkSignedUrl } from "./artwork-upload.service";
import { validateDesignerDocumentBounds } from "./bounds-validator";
import type {
  CreateSavedDesignInput,
  PreviewProofInput,
  UpdateSavedDesignInput,
} from "./designer.schemas";
import type {
  ProofPreviewResult,
  SavedDesignConfiguration,
  SavedDesignDbRow,
  SavedDesignView,
} from "./designer.types";
import type { FitPlaceholderResult } from "./fitting.service";

const MM_PER_PT = 25.4 / 72;

const SAVED_DESIGN_SELECT_COLUMNS =
  "id, customer_id, organization_id, product_id, template_id, name, configuration, design_json, uploaded_artwork_path, preview_image_path, created_at, updated_at";

const PLACEHOLDER_SELECT_COLUMNS =
  "id, template_id, key, label, field_type, x_mm, y_mm, width_mm, height_mm, rotation_deg, shrink_to_fit, min_font_size_pt, max_font_size_pt, tracking_min_em, tracking_max_em, max_lines, align, font_family, default_color, required";

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function roundSvgCoord(value: number): string {
  return Number(value.toFixed(3)).toString();
}

function resolveTextAnchor(align: PlaceholderAlign): {
  anchor: "start" | "middle" | "end";
  offsetX: (widthMm: number) => number;
} {
  switch (align) {
    case "center":
      return { anchor: "middle", offsetX: (w) => w / 2 };
    case "right":
      return { anchor: "end", offsetX: (w) => w };
    case "left":
      return { anchor: "start", offsetX: () => 0 };
  }
}

interface ProductDesignContext {
  defaultSafeMarginMm: number;
  placeholders: PlaceholderRule[];
  backgroundHex: string;
}

function extractBackgroundHex(canvasConfig: unknown): string {
  if (typeof canvasConfig !== "object" || canvasConfig === null || Array.isArray(canvasConfig)) {
    return "#FFFFFF";
  }
  const candidate = (canvasConfig as Record<string, unknown>).background_color;
  if (typeof candidate === "string" && /^#[0-9a-fA-F]{3,8}$/.test(candidate.trim())) {
    return candidate.trim();
  }
  return "#FFFFFF";
}

async function loadProductDesignContext(
  productId: string,
  templateId: string | null | undefined
): Promise<ProductDesignContext> {
  const supabase = getSupabaseAdminClient();

  const { data: productRow, error: productError } = await supabase
    .from("products")
    .select("id, division_id, is_active")
    .eq("id", productId)
    .eq("is_active", true)
    .maybeSingle<Pick<ProductDbRow, "id" | "division_id" | "is_active">>();

  if (productError) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to load product context");
  }
  if (!productRow) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Configured product was not found");
  }

  const [divisionRes, templateRes, placeholdersRes] = await Promise.all([
    supabase
      .from("divisions")
      .select(
        "id, slug, name, tagline, description, default_dpi, default_bleed_mm, default_safe_margin_mm, supports_csv_merge, sort_order, is_active, created_at, updated_at"
      )
      .eq("id", productRow.division_id)
      .eq("is_active", true)
      .maybeSingle<DivisionDbRow>(),
    templateId
      ? supabase
          .from("product_templates")
          .select("id, product_id, name, preview_image_url, canvas_config, is_active")
          .eq("id", templateId)
          .eq("product_id", productId)
          .eq("is_active", true)
          .maybeSingle<ProductTemplateDbRow>()
      : Promise.resolve({ data: null, error: null }),
    templateId
      ? supabase
          .from("design_placeholders")
          .select(PLACEHOLDER_SELECT_COLUMNS)
          .eq("template_id", templateId)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (divisionRes.error) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to load division metadata");
  }
  if (!divisionRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Configured product division is unavailable");
  }

  const division = toProductDivisionSummary(divisionRes.data);
  let placeholders: PlaceholderRule[] = [];
  let backgroundHex = "#FFFFFF";

  if (templateId) {
    if (templateRes.error) {
      throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to load template metadata");
    }
    if (!templateRes.data) {
      throw new AppError(
        404,
        "TEMPLATE_NOT_FOUND",
        "Selected template does not exist for this product"
      );
    }
    if (placeholdersRes.error) {
      throw new AppError(
        500,
        "DESIGN_QUERY_FAILED",
        "Failed to load template placeholders"
      );
    }

    backgroundHex = extractBackgroundHex(templateRes.data.canvas_config);
    placeholders = ((placeholdersRes.data ?? []) as DesignPlaceholderDbRow[]).map(
      toPlaceholderRule
    );
  }

  return {
    defaultSafeMarginMm: division.default_safe_margin_mm,
    placeholders,
    backgroundHex,
  };
}

function assertStoragePathOwnership(
  user: AuthenticatedUser,
  storagePath: string | null | undefined,
  fieldLabel: string
): void {
  if (!storagePath || user.role === "admin") {
    return;
  }
  if (storagePath.startsWith("templates/")) {
    return;
  }
  if (!storagePath.startsWith(`${user.id}/`)) {
    throw new AppError(
      403,
      "FORBIDDEN",
      `You do not have permission to reference ${fieldLabel}`
    );
  }
}

function assertDesignPayloadOwnership(
  user: AuthenticatedUser,
  designJson: DesignerDocument,
  uploadedArtworkPath: string | null | undefined
): void {
  assertStoragePathOwnership(user, uploadedArtworkPath, "uploaded_artwork_path");
  for (const element of designJson.elements) {
    assertStoragePathOwnership(user, element.asset_path, `element '${element.id}' asset_path`);
  }
}

function assertDesignRecordAccess(
  user: AuthenticatedUser,
  row: Pick<SavedDesignDbRow, "customer_id" | "organization_id">
): void {
  if (user.role === "admin") {
    return;
  }
  if (row.customer_id === user.id) {
    return;
  }
  if (user.organization_id && row.organization_id === user.organization_id) {
    return;
  }
  throw new AppError(
    403,
    "FORBIDDEN",
    "You do not have permission to access this saved design"
  );
}

async function validateConfigurationAndBounds(params: {
  productId: string;
  templateId: string | null | undefined;
  configuration: SavedDesignConfiguration;
  designJson: DesignerDocument;
}): Promise<{
  backgroundHex: string;
  fittedPlaceholders: Record<string, FitPlaceholderResult>;
  safeBoundsMm: ReturnType<typeof validateDesignerDocumentBounds>["safe_bounds_mm"];
}> {
  if (params.designJson.product_id !== params.productId) {
    throw new AppError(400, "VALIDATION_ERROR", "design_json.product_id must match product_id");
  }

  const normalizedTemplateId = params.templateId ?? null;
  if (params.designJson.template_id !== normalizedTemplateId) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "design_json.template_id must match template_id"
    );
  }

  const [, context] = await Promise.all([
    calculateProductPricing({
      product_id: params.productId,
      width_mm: params.configuration.width_mm,
      height_mm: params.configuration.height_mm,
      orientation: params.configuration.orientation,
      material_key: params.configuration.material_key,
      finishing_keys: params.configuration.finishing_keys,
      quantity: params.configuration.quantity,
    }),
    loadProductDesignContext(params.productId, normalizedTemplateId),
  ]);

  const boundsCheck = validateDesignerDocumentBounds({
    document: params.designJson,
    placeholders: context.placeholders,
    expected_width_mm: params.configuration.width_mm,
    expected_height_mm: params.configuration.height_mm,
    minimum_safe_margin_mm: context.defaultSafeMarginMm,
  });

  if (!boundsCheck.valid) {
    throw new AppError(
      400,
      "DESIGN_BOUNDS_INVALID",
      "Design elements exceed printable safe zone or placeholder fitting bounds",
      boundsCheck.violations
    );
  }

  return {
    backgroundHex: context.backgroundHex,
    fittedPlaceholders: boundsCheck.fitted_placeholders,
    safeBoundsMm: boundsCheck.safe_bounds_mm,
  };
}

function renderElementSvg(
  element: DesignerElement,
  bleedMm: number,
  fittedPlaceholders: Record<string, FitPlaceholderResult>
): string {
  const centerX = bleedMm + element.x_mm + element.width_mm / 2;
  const centerY = bleedMm + element.y_mm + element.height_mm / 2;
  const transform =
    `translate(${roundSvgCoord(centerX)}, ${roundSvgCoord(centerY)}) ` +
    `rotate(${roundSvgCoord(element.rotation_deg)}) ` +
    `translate(${roundSvgCoord(-element.width_mm / 2)}, ${roundSvgCoord(-element.height_mm / 2)})`;

  if (element.type === "logo") {
    const labelText = element.asset_path
      ? element.asset_path.split("/").pop() ?? "artwork"
      : "ARTWORK";
    const fontSizeMm = Math.max(2.4, Math.min(6, element.height_mm * 0.22));
    return [
      `<g id="el-${escapeXml(element.id)}" transform="${transform}">`,
      `<rect x="0" y="0" width="${roundSvgCoord(element.width_mm)}" height="${roundSvgCoord(element.height_mm)}" fill="#f8fafc" fill-opacity="0.7" stroke="#0f172a" stroke-width="0.35" stroke-dasharray="1.2 0.8" />`,
      `<text x="${roundSvgCoord(element.width_mm / 2)}" y="${roundSvgCoord(element.height_mm / 2 + fontSizeMm * 0.35)}" text-anchor="middle" font-family="sans-serif" font-size="${roundSvgCoord(fontSizeMm)}" fill="#0f172a">${escapeXml(labelText)}</text>`,
      `</g>`,
    ].join("");
  }

  const key = element.placeholder_key ?? element.id;
  const fitted = fittedPlaceholders[key];
  const lines = fitted?.lines ?? (element.text ? [element.text] : []);
  if (lines.length === 0) {
    return "";
  }

  const resolvedFontPt = fitted?.resolved_font_size_pt ?? element.font_size_pt ?? 14;
  const resolvedTrackingEm = fitted?.resolved_tracking_em ?? element.tracking_em ?? 0;
  const fontSizeMm = resolvedFontPt * MM_PER_PT;
  const lineStepMm = fontSizeMm * 1.18;
  const align = element.align ?? "left";
  const { anchor, offsetX } = resolveTextAnchor(align);
  const anchorX = offsetX(element.width_mm);
  const blockHeightMm = lines.length === 1 ? fontSizeMm * 0.85 : fontSizeMm * 0.85 + (lines.length - 1) * lineStepMm;
  const startBaselineY = Math.max(
    fontSizeMm * 0.85,
    (element.height_mm - blockHeightMm) / 2 + fontSizeMm * 0.85
  );
  const fill = escapeXml(element.color ?? "#0f172a");
  const fontFamily = escapeXml(element.font_family ?? "sans-serif");

  const tspans = lines
    .map((line, lineIndex) => {
      const yPos = startBaselineY + lineIndex * lineStepMm;
      return `<tspan x="${roundSvgCoord(anchorX)}" y="${roundSvgCoord(yPos)}">${escapeXml(line)}</tspan>`;
    })
    .join("");

  return [
    `<g id="el-${escapeXml(element.id)}" transform="${transform}">`,
    `<text x="${roundSvgCoord(anchorX)}" y="${roundSvgCoord(startBaselineY)}" text-anchor="${anchor}" font-family="${fontFamily}" font-size="${roundSvgCoord(fontSizeMm)}" letter-spacing="${roundSvgCoord(resolvedTrackingEm)}em" fill="${fill}">${tspans}</text>`,
    `</g>`,
  ].join("");
}

export function buildProofSvg(params: {
  document: DesignerDocument;
  backgroundHex: string;
  fittedPlaceholders: Record<string, FitPlaceholderResult>;
  uploadedArtworkPath: string | null;
}): string {
  const { document } = params;
  const totalWidth = document.width_mm + document.bleed_mm * 2;
  const totalHeight = document.height_mm + document.bleed_mm * 2;
  const safeLeft = document.bleed_mm + document.safe_margin_mm;
  const safeTop = document.bleed_mm + document.safe_margin_mm;
  const safeWidth = Math.max(0.1, document.width_mm - document.safe_margin_mm * 2);
  const safeHeight = Math.max(0.1, document.height_mm - document.safe_margin_mm * 2);

  const elementsSvg = document.elements
    .map((el) => renderElementSvg(el, document.bleed_mm, params.fittedPlaceholders))
    .filter(Boolean)
    .join("");

  const artworkWatermark = params.uploadedArtworkPath
    ? `<text x="${roundSvgCoord(safeLeft + 1.5)}" y="${roundSvgCoord(document.bleed_mm + document.height_mm - 1.5)}" font-family="sans-serif" font-size="2.4" fill="#475569">Artwork: ${escapeXml(params.uploadedArtworkPath.split("/").pop() ?? "uploaded")}</text>`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${roundSvgCoord(totalWidth)}mm" height="${roundSvgCoord(totalHeight)}mm" viewBox="0 0 ${roundSvgCoord(totalWidth)} ${roundSvgCoord(totalHeight)}">`,
    `<rect x="0" y="0" width="${roundSvgCoord(totalWidth)}" height="${roundSvgCoord(totalHeight)}" fill="${escapeXml(params.backgroundHex)}" />`,
    elementsSvg,
    artworkWatermark,
    // Bleed boundary
    `<rect x="0.1" y="0.1" width="${roundSvgCoord(totalWidth - 0.2)}" height="${roundSvgCoord(totalHeight - 0.2)}" fill="none" stroke="#ef4444" stroke-width="0.25" stroke-dasharray="1.5 1" />`,
    // Trim boundary
    `<rect x="${roundSvgCoord(document.bleed_mm)}" y="${roundSvgCoord(document.bleed_mm)}" width="${roundSvgCoord(document.width_mm)}" height="${roundSvgCoord(document.height_mm)}" fill="none" stroke="#0f172a" stroke-width="0.25" />`,
    // Safe zone guide
    `<rect x="${roundSvgCoord(safeLeft)}" y="${roundSvgCoord(safeTop)}" width="${roundSvgCoord(safeWidth)}" height="${roundSvgCoord(safeHeight)}" fill="none" stroke="#22c55e" stroke-width="0.22" stroke-dasharray="1.2 1.2" />`,
    `</svg>`,
  ].join("");
}

/**
 * Rasterizes an SVG proof preview string into a PNG buffer via lazy-loaded `@resvg/resvg-js`.
 */
export async function renderSvgToPngBuffer(
  svg: string,
  widthPx = 800
): Promise<Buffer | null> {
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: widthPx },
    });
    return Buffer.from(resvg.render().asPng());
  } catch {
    return null;
  }
}

async function renderSvgToPngDataUrl(svg: string): Promise<string | undefined> {
  const pngBuffer = await renderSvgToPngBuffer(svg, 800);
  return pngBuffer
    ? `data:image/png;base64,${pngBuffer.toString("base64")}`
    : undefined;
}

async function toSavedDesignView(row: SavedDesignDbRow): Promise<SavedDesignView> {
  const [uploadedArtworkSignedUrl, previewImageSignedUrl] = await Promise.all([
    createArtworkSignedUrl(row.uploaded_artwork_path),
    createArtworkSignedUrl(row.preview_image_path),
  ]);

  return {
    id: row.id,
    customer_id: row.customer_id,
    organization_id: row.organization_id,
    product_id: row.product_id,
    template_id: row.template_id,
    name: row.name,
    configuration: row.configuration as SavedDesignConfiguration,
    design_json: row.design_json as DesignerDocument,
    uploaded_artwork_path: row.uploaded_artwork_path,
    uploaded_artwork_signed_url: uploadedArtworkSignedUrl,
    preview_image_path: row.preview_image_path,
    preview_image_signed_url: previewImageSignedUrl,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Generates an interactive proof preview (`svg` + optional rasterized PNG data URL)
 * after running authoritative product config, bounds, and fitting checks.
 */
export async function generateDesignProofPreview(
  user: AuthenticatedUser,
  input: PreviewProofInput
): Promise<ProofPreviewResult> {
  const uploadedPath = input.uploaded_artwork_path ?? null;
  assertDesignPayloadOwnership(user, input.design_json, uploadedPath);

  const validation = await validateConfigurationAndBounds({
    productId: input.product_id,
    templateId: input.template_id ?? null,
    configuration: input.configuration,
    designJson: input.design_json,
  });

  const previewSvg = buildProofSvg({
    document: input.design_json,
    backgroundHex: validation.backgroundHex,
    fittedPlaceholders: validation.fittedPlaceholders,
    uploadedArtworkPath: uploadedPath,
  });

  const shouldRenderPng = input.include_png !== false;
  const [previewPngDataUrl, uploadedSignedUrl] = await Promise.all([
    shouldRenderPng ? renderSvgToPngDataUrl(previewSvg) : Promise.resolve(undefined),
    createArtworkSignedUrl(uploadedPath),
  ]);

  return {
    preview_svg: previewSvg,
    ...(previewPngDataUrl !== undefined
      ? { preview_png_data_url: previewPngDataUrl }
      : {}),
    format: previewPngDataUrl ? "svg+png" : "svg",
    trim_mm: {
      width: input.design_json.width_mm,
      height: input.design_json.height_mm,
    },
    bleed_mm: input.design_json.bleed_mm,
    safe_margin_mm: input.design_json.safe_margin_mm,
    safe_bounds_mm: validation.safeBoundsMm,
    fitted_placeholders: validation.fittedPlaceholders,
    uploaded_artwork_signed_url: uploadedSignedUrl,
  };
}

/**
 * Validates and persists a customer's saved design record.
 */
export async function createSavedDesign(
  user: AuthenticatedUser,
  input: CreateSavedDesignInput
): Promise<SavedDesignView> {
  const uploadedPath = input.uploaded_artwork_path ?? null;
  const normalizedTemplateId = input.template_id ?? null;

  assertDesignPayloadOwnership(user, input.design_json, uploadedPath);

  await validateConfigurationAndBounds({
    productId: input.product_id,
    templateId: normalizedTemplateId,
    configuration: input.configuration,
    designJson: input.design_json,
  });

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("saved_designs")
    .insert({
      customer_id: user.id,
      organization_id: user.organization_id,
      product_id: input.product_id,
      template_id: normalizedTemplateId,
      name: input.name,
      configuration: input.configuration,
      design_json: input.design_json,
      uploaded_artwork_path: uploadedPath,
    })
    .select(SAVED_DESIGN_SELECT_COLUMNS)
    .single<SavedDesignDbRow>();

  if (error || !data) {
    throw new AppError(
      500,
      "DESIGN_CREATE_FAILED",
      "Failed to create saved design"
    );
  }

  return toSavedDesignView(data);
}

/**
 * Lists saved designs owned by the authenticated customer or their organization.
 */
export async function listSavedDesigns(
  user: AuthenticatedUser
): Promise<SavedDesignView[]> {
  const supabase = getSupabaseAdminClient();

  let query = supabase
    .from("saved_designs")
    .select(SAVED_DESIGN_SELECT_COLUMNS)
    .order("updated_at", { ascending: false });

  if (user.role !== "admin") {
    if (user.organization_id) {
      query = query.or(
        `customer_id.eq.${user.id},organization_id.eq.${user.organization_id}`
      );
    } else {
      query = query.eq("customer_id", user.id);
    }
  }

  const { data, error } = await query;
  if (error) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to load saved designs");
  }

  const rows = (data ?? []) as SavedDesignDbRow[];
  return Promise.all(rows.map((row) => toSavedDesignView(row)));
}

/**
 * Fetches one saved design by UUID after verifying customer/organization ownership.
 */
export async function getSavedDesignById(
  user: AuthenticatedUser,
  designId: string
): Promise<SavedDesignView> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("saved_designs")
    .select(SAVED_DESIGN_SELECT_COLUMNS)
    .eq("id", designId)
    .maybeSingle<SavedDesignDbRow>();

  if (error) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to fetch saved design");
  }
  if (!data) {
    throw new AppError(404, "DESIGN_NOT_FOUND", "Saved design was not found");
  }

  assertDesignRecordAccess(user, data);
  return toSavedDesignView(data);
}

/**
 * Updates an existing saved design after verifying ownership, configuration, and bounds.
 */
export async function updateSavedDesign(
  user: AuthenticatedUser,
  designId: string,
  input: UpdateSavedDesignInput
): Promise<SavedDesignView> {
  const supabase = getSupabaseAdminClient();
  const { data: existing, error: fetchError } = await supabase
    .from("saved_designs")
    .select(SAVED_DESIGN_SELECT_COLUMNS)
    .eq("id", designId)
    .maybeSingle<SavedDesignDbRow>();

  if (fetchError) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to fetch saved design");
  }
  if (!existing) {
    throw new AppError(404, "DESIGN_NOT_FOUND", "Saved design was not found");
  }

  assertDesignRecordAccess(user, existing);

  const nextTemplateId =
    input.template_id !== undefined ? input.template_id : existing.template_id;
  const nextConfiguration =
    input.configuration ?? (existing.configuration as SavedDesignConfiguration);
  const nextDesignJson =
    input.design_json ?? (existing.design_json as DesignerDocument);
  const nextUploadedArtworkPath =
    input.uploaded_artwork_path !== undefined
      ? input.uploaded_artwork_path
      : existing.uploaded_artwork_path;

  assertDesignPayloadOwnership(user, nextDesignJson, nextUploadedArtworkPath);

  await validateConfigurationAndBounds({
    productId: existing.product_id,
    templateId: nextTemplateId,
    configuration: nextConfiguration,
    designJson: nextDesignJson,
  });

  const { data: updated, error: updateError } = await supabase
    .from("saved_designs")
    .update({
      template_id: nextTemplateId,
      name: input.name ?? existing.name,
      configuration: nextConfiguration,
      design_json: nextDesignJson,
      uploaded_artwork_path: nextUploadedArtworkPath,
    })
    .eq("id", designId)
    .select(SAVED_DESIGN_SELECT_COLUMNS)
    .single<SavedDesignDbRow>();

  if (updateError || !updated) {
    throw new AppError(500, "DESIGN_UPDATE_FAILED", "Failed to update saved design");
  }

  const artworkOrConfigModified =
    input.template_id !== undefined ||
    input.configuration !== undefined ||
    input.design_json !== undefined ||
    input.uploaded_artwork_path !== undefined;

  if (artworkOrConfigModified) {
    const { invalidateProofsForUpdatedDesign } = await import(
      "../proofs/proofs.service"
    );
    await invalidateProofsForUpdatedDesign({
      savedDesignId: updated.id,
      actorUserId: user.id,
      actorEmail: user.email,
      updatedConfiguration: nextConfiguration,
      updatedDesignJson: nextDesignJson,
      updatedArtworkPath: nextUploadedArtworkPath,
    });
  }

  return toSavedDesignView(updated);
}

/**
 * Deletes a saved design after verifying customer/organization ownership.
 */
export async function deleteSavedDesign(
  user: AuthenticatedUser,
  designId: string
): Promise<{ id: string; deleted: true }> {
  const supabase = getSupabaseAdminClient();
  const { data: existing, error: fetchError } = await supabase
    .from("saved_designs")
    .select("id, customer_id, organization_id")
    .eq("id", designId)
    .maybeSingle<Pick<SavedDesignDbRow, "id" | "customer_id" | "organization_id">>();

  if (fetchError) {
    throw new AppError(500, "DESIGN_QUERY_FAILED", "Failed to fetch saved design");
  }
  if (!existing) {
    throw new AppError(404, "DESIGN_NOT_FOUND", "Saved design was not found");
  }

  assertDesignRecordAccess(user, existing);

  const { error: deleteError } = await supabase
    .from("saved_designs")
    .delete()
    .eq("id", designId);

  if (deleteError) {
    throw new AppError(500, "DESIGN_DELETE_FAILED", "Failed to delete saved design");
  }

  return { id: designId, deleted: true };
}
