import crypto from "node:crypto";
import { parse } from "csv-parse/sync";
import { env } from "../../config/env";
import type { DesignerDocument, DesignerElement, PlaceholderRule } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { AuthenticatedUser } from "../auth/auth.types";
import { toFiniteNumber } from "../catalog/catalog.mappers";
import {
  fitPlaceholderText,
  type FitPlaceholderResult,
} from "../designer/fitting.service";
import type { OrderDbRow, OrderItemDbRow } from "../orders/orders.types";
import { invalidateOrderItemProofOnEdit } from "../proofs/proofs.service";
import type {
  CsvFittedFieldPreview,
  CsvPreviewRow,
  CsvRowValidationError,
  CsvUploadResult,
  CsvValidatedBatchRow,
  CsvValidationSummary,
} from "./production.types";

const FORMULA_TRIGGER_REGEX = /^[\t\r]*[=+\-@]/;

interface DivisionCsvFlagRow {
  slug: string;
  supports_csv_merge: boolean;
  default_bleed_mm: number | string;
  default_safe_margin_mm: number | string;
}

interface PlaceholderDbRow {
  id: string;
  key: string;
  label: string;
  field_type: "text" | "logo" | "variable_text";
  x_mm: number | string;
  y_mm: number | string;
  width_mm: number | string;
  height_mm: number | string;
  rotation_deg: number | string;
  shrink_to_fit: boolean;
  min_font_size_pt: number | string;
  max_font_size_pt: number | string;
  tracking_min_em: number | string;
  tracking_max_em: number | string;
  max_lines: number | string;
  align: "left" | "center" | "right";
  font_family: string;
  default_color: string;
  required: boolean;
}

/**
 * Neutralizes OWASP CSV formula-injection payloads (`=`, `+`, `-`, `@`, leading tab/CR)
 * before storage, preview generation, or print rendering.
 */
export function sanitizeCsvCell(raw: string): {
  value: string;
  wasSanitized: boolean;
} {
  const trimmed = raw.trim();
  if (FORMULA_TRIGGER_REGEX.test(trimmed)) {
    const cleaned = trimmed.replace(/^[\t\r]+/, "");
    return {
      value: `'${cleaned}`,
      wasSanitized: true,
    };
  }
  return {
    value: trimmed,
    wasSanitized: false,
  };
}

function escapeCsvField(value: string): string {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serializes sanitized headers and rows back into strict RFC 4180 CSV text.
 */
export function serializeSanitizedCsv(
  headers: readonly string[],
  rows: readonly CsvValidatedBatchRow[]
): string {
  const lines: string[] = [headers.map(escapeCsvField).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvField(row.values[h] ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function extractVariablePlaceholdersFromDocument(
  document: DesignerDocument | null,
  dbPlaceholders: readonly PlaceholderRule[]
): PlaceholderRule[] {
  const dbVariablePlaceholders = dbPlaceholders.filter(
    (p) => p.field_type === "variable_text"
  );
  if (dbVariablePlaceholders.length > 0) {
    return dbVariablePlaceholders;
  }

  if (!document) {
    return [];
  }

  return document.elements
    .filter((el): el is DesignerElement => el.type === "variable_text")
    .map((el, idx) => ({
      id: el.id || `doc-var-${idx + 1}`,
      key: el.placeholder_key ?? el.id,
      label: el.placeholder_key ?? el.id,
      field_type: "variable_text",
      x_mm: el.x_mm,
      y_mm: el.y_mm,
      width_mm: el.width_mm,
      height_mm: el.height_mm,
      rotation_deg: el.rotation_deg,
      shrink_to_fit: true,
      min_font_size_pt: 7,
      max_font_size_pt: el.font_size_pt ?? 48,
      tracking_min_em: -0.08,
      tracking_max_em: 0.15,
      max_lines: 2,
      align: el.align ?? "center",
      font_family: el.font_family ?? "Space Grotesk",
      default_color: el.color ?? "#141413",
      required: true,
    }));
}

/**
 * Parses raw RFC 4180 CSV input, validates column headers, neutralizes formula
 * payloads, and evaluates every row individually against per-placeholder fitting
 * bounds without silently corrupting valid rows.
 */
export function validateAndFitCsvBatch(params: {
  csvContent: string;
  placeholders: readonly PlaceholderRule[];
  maxRowCount: number;
}): CsvValidationSummary {
  if (!params.csvContent || params.csvContent.trim().length === 0) {
    throw new AppError(400, "CSV_EMPTY", "CSV file is empty");
  }
  if (params.csvContent.includes("\0")) {
    throw new AppError(400, "CSV_INVALID_ENCODING", "CSV contains invalid null bytes");
  }

  let parsedRecords: Array<Record<string, unknown>>;
  try {
    parsedRecords = parse<Record<string, unknown>>(params.csvContent, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
      relax_column_count: false,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Invalid CSV syntax";
    throw new AppError(400, "CSV_PARSE_ERROR", `Failed parsing CSV: ${message}`);
  }

  if (parsedRecords.length === 0) {
    throw new AppError(400, "CSV_EMPTY", "CSV must contain a header row and at least 1 data row");
  }

  if (parsedRecords.length > params.maxRowCount) {
    throw new AppError(
      400,
      "CSV_ROW_COUNT_EXCEEDED",
      `CSV contains ${parsedRecords.length} rows, exceeding ordered quantity (${params.maxRowCount})`,
      {
        csv_row_count: parsedRecords.length,
        ordered_quantity: params.maxRowCount,
      }
    );
  }

  const firstRecord = parsedRecords[0] ?? {};
  const headers = Object.keys(firstRecord)
    .map((h) => h.trim())
    .filter((h) => h.length > 0);

  if (headers.length === 0) {
    throw new AppError(400, "CSV_MISSING_HEADERS", "CSV header row is empty");
  }

  const headerSet = new Set(headers);
  const missingHeaders = params.placeholders
    .filter((p) => p.required && !headerSet.has(p.key))
    .map((p) => p.key);

  if (missingHeaders.length > 0) {
    throw new AppError(
      400,
      "CSV_MISSING_HEADERS",
      `CSV is missing required template columns: ${missingHeaders.join(", ")}`,
      {
        missing_headers: missingHeaders,
        found_headers: headers,
      }
    );
  }

  const validRows: CsvValidatedBatchRow[] = [];
  const errors: CsvRowValidationError[] = [];
  let sanitizedCellsCount = 0;

  for (let idx = 0; idx < parsedRecords.length; idx += 1) {
    const rowNumber = idx + 1;
    const csvLine = idx + 2;
    const rawRow = parsedRecords[idx] ?? {};

    const sanitizedValues: Record<string, string> = {};
    for (const header of headers) {
      const rawCell = rawRow[header];
      const stringCell =
        typeof rawCell === "string"
          ? rawCell
          : typeof rawCell === "number" || typeof rawCell === "boolean"
            ? String(rawCell)
            : "";
      const { value, wasSanitized } = sanitizeCsvCell(stringCell);
      if (wasSanitized) {
        sanitizedCellsCount += 1;
      }
      sanitizedValues[header] = value;
    }

    const rowErrors: CsvRowValidationError[] = [];
    const fittedFields: Record<string, CsvFittedFieldPreview> = {};

    for (const placeholder of params.placeholders) {
      if (!headerSet.has(placeholder.key) && !placeholder.required) {
        continue;
      }

      const cellValue = sanitizedValues[placeholder.key] ?? "";
      if (placeholder.required && cellValue.trim().length === 0) {
        rowErrors.push({
          row_number: rowNumber,
          csv_line: csvLine,
          field: placeholder.key,
          code: "REQUIRED_VALUE_MISSING",
          value_preview: "",
          message: `Row ${rowNumber} (line ${csvLine}): missing required value for '${placeholder.key}'`,
        });
        continue;
      }

      if (cellValue.trim().length === 0) {
        fittedFields[placeholder.key] = {
          placeholder_key: placeholder.key,
          value: "",
          resolved_font_size_pt: placeholder.max_font_size_pt,
          resolved_tracking_em: 0,
          lines: [],
          fits: true,
        };
        continue;
      }

      const fit: FitPlaceholderResult = fitPlaceholderText({
        text: cellValue,
        width_mm: placeholder.width_mm,
        height_mm: placeholder.height_mm,
        font_family: placeholder.font_family,
        shrink_to_fit: placeholder.shrink_to_fit,
        min_font_size_pt: placeholder.min_font_size_pt,
        max_font_size_pt: placeholder.max_font_size_pt,
        tracking_min_em: placeholder.tracking_min_em,
        tracking_max_em: placeholder.tracking_max_em,
        max_lines: placeholder.max_lines,
      });

      if (!fit.fits) {
        rowErrors.push({
          row_number: rowNumber,
          csv_line: csvLine,
          field: placeholder.key,
          code: "TEXT_OVERFLOW",
          value_preview: cellValue.slice(0, 64),
          message:
            fit.overflow_reason ??
            `Row ${rowNumber} (line ${csvLine}): '${placeholder.key}' overflows printable bounds at ${placeholder.min_font_size_pt}pt`,
        });
        continue;
      }

      fittedFields[placeholder.key] = {
        placeholder_key: placeholder.key,
        value: cellValue,
        resolved_font_size_pt: fit.resolved_font_size_pt,
        resolved_tracking_em: fit.resolved_tracking_em,
        lines: fit.lines,
        fits: true,
      };
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
    } else {
      validRows.push({
        row_number: rowNumber,
        values: sanitizedValues,
        fitted_fields: fittedFields,
      });
    }
  }

  const invalidRowNumbers = new Set(errors.map((e) => e.row_number));
  const samplePreviewRows: CsvPreviewRow[] = validRows.slice(0, 3).map((row) => ({
    row_number: row.row_number,
    values: row.values,
    fitted_fields: Object.values(row.fitted_fields),
  }));

  return {
    headers,
    total_rows: parsedRecords.length,
    valid_row_count: validRows.length,
    invalid_row_count: invalidRowNumbers.size,
    sanitized_cells_count: sanitizedCellsCount,
    valid_rows: validRows,
    sample_preview_rows: samplePreviewRows,
    errors,
  };
}

function applyRowToPreviewDocument(
  baseDoc: DesignerDocument,
  row: CsvValidatedBatchRow
): DesignerDocument {
  return {
    ...baseDoc,
    elements: baseDoc.elements.map((el) => {
      if (el.type !== "variable_text") {
        return el;
      }
      const key = el.placeholder_key ?? el.id;
      const fitted = row.fitted_fields[key];
      const cellValue = row.values[key];
      if (!fitted && cellValue === undefined) {
        return el;
      }
      return {
        ...el,
        ...(cellValue !== undefined ? { text: cellValue } : {}),
        ...(fitted
          ? {
              font_size_pt: fitted.resolved_font_size_pt,
              tracking_em: fitted.resolved_tracking_em,
            }
          : {}),
      };
    }),
  };
}

/**
 * Loads `design_placeholders` rows mapped to `PlaceholderRule` for a given template ID.
 */
export async function loadTemplatePlaceholderRules(
  templateId: string | null | undefined,
  productId?: string
): Promise<PlaceholderRule[]> {
  const supabase = getSupabaseAdminClient();
  let resolvedTemplateId = templateId ?? null;

  if (!resolvedTemplateId && productId) {
    const { data: primaryTemplate } = await supabase
      .from("product_templates")
      .select("id")
      .eq("product_id", productId)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle<{ id: string }>();
    resolvedTemplateId = primaryTemplate?.id ?? null;
  }

  if (!resolvedTemplateId) {
    return [];
  }

  const { data, error } = await supabase
    .from("design_placeholders")
    .select(
      "id, key, label, field_type, x_mm, y_mm, width_mm, height_mm, rotation_deg, shrink_to_fit, min_font_size_pt, max_font_size_pt, tracking_min_em, tracking_max_em, max_lines, align, font_family, default_color, required"
    )
    .eq("template_id", resolvedTemplateId);

  if (error) {
    throw new AppError(500, "TEMPLATE_QUERY_FAILED", "Failed loading template placeholders");
  }

  return ((data ?? []) as PlaceholderDbRow[]).map((row) => ({
    id: row.id,
    key: row.key,
    label: row.label,
    field_type: row.field_type,
    x_mm: toFiniteNumber(row.x_mm, "design_placeholders.x_mm"),
    y_mm: toFiniteNumber(row.y_mm, "design_placeholders.y_mm"),
    width_mm: toFiniteNumber(row.width_mm, "design_placeholders.width_mm"),
    height_mm: toFiniteNumber(row.height_mm, "design_placeholders.height_mm"),
    rotation_deg: toFiniteNumber(row.rotation_deg, "design_placeholders.rotation_deg"),
    shrink_to_fit: row.shrink_to_fit,
    min_font_size_pt: toFiniteNumber(
      row.min_font_size_pt,
      "design_placeholders.min_font_size_pt"
    ),
    max_font_size_pt: toFiniteNumber(
      row.max_font_size_pt,
      "design_placeholders.max_font_size_pt"
    ),
    tracking_min_em: toFiniteNumber(
      row.tracking_min_em,
      "design_placeholders.tracking_min_em"
    ),
    tracking_max_em: toFiniteNumber(
      row.tracking_max_em,
      "design_placeholders.tracking_max_em"
    ),
    max_lines: toFiniteNumber(row.max_lines, "design_placeholders.max_lines"),
    align: row.align,
    font_family: row.font_family,
    default_color: row.default_color,
    required: row.required,
  }));
}

function buildFallbackDocForItem(
  order: OrderDbRow,
  item: OrderItemDbRow,
  division: DivisionCsvFlagRow,
  placeholders: readonly PlaceholderRule[]
): DesignerDocument {
  const config =
    typeof item.configuration === "object" && item.configuration !== null
      ? (item.configuration as Record<string, unknown>)
      : {};
  const existingDoc =
    typeof config.design_json === "object" && config.design_json !== null
      ? (config.design_json as DesignerDocument)
      : null;

  if (existingDoc) {
    return existingDoc;
  }

  const widthMm = typeof config.width_mm === "number" ? config.width_mm : 210;
  const heightMm = typeof config.height_mm === "number" ? config.height_mm : 148;
  const bleedMm = toFiniteNumber(division.default_bleed_mm, "divisions.default_bleed_mm");
  const safeMarginMm = toFiniteNumber(
    division.default_safe_margin_mm,
    "divisions.default_safe_margin_mm"
  );

  return {
    version: 1,
    product_id: item.product_id,
    template_id: null,
    width_mm: widthMm,
    height_mm: heightMm,
    bleed_mm: bleedMm,
    safe_margin_mm: safeMarginMm,
    elements:
      placeholders.length > 0
        ? placeholders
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
              text: order.order_number,
              font_family: p.font_family,
              font_size_pt: p.max_font_size_pt,
              color: p.default_color,
              align: p.align,
            }))
        : [],
  };
}

/**
 * Attaches or replaces variable-data CSV on an order item (`POST /api/v1/orders/:orderId/items/:itemId/csv`),
 * enforces row-level validation & formula sanitization, stores sanitized CSV in private
 * `artwork-uploads/{customerId}/csv/...`, and triggers the proof-before-print revision hook
 * (creating a new pending proof revision with sample fitted rows 1-3 and resetting gate lock).
 */
export async function uploadOrderItemCsv(params: {
  user: AuthenticatedUser;
  orderId: string;
  itemId: string;
  csvContent: string;
  skipInvalidRows?: boolean | undefined;
}): Promise<CsvUploadResult> {
  const supabase = getSupabaseAdminClient();

  const [orderRes, itemRes] = await Promise.all([
    supabase
      .from("orders")
      .select(
        "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at"
      )
      .eq("id", params.orderId)
      .maybeSingle<OrderDbRow>(),
    supabase
      .from("order_items")
      .select(
        "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count"
      )
      .eq("id", params.itemId)
      .eq("order_id", params.orderId)
      .maybeSingle<OrderItemDbRow>(),
  ]);

  if (orderRes.error) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed loading order");
  }
  if (!orderRes.data) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }
  const order = orderRes.data;

  if (
    params.user.role !== "admin" &&
    order.customer_id !== params.user.id &&
    (!params.user.organization_id ||
      order.organization_id !== params.user.organization_id)
  ) {
    throw new AppError(
      403,
      "FORBIDDEN",
      "You do not have permission to upload variable data for this order"
    );
  }

  if (order.payment_status !== "paid") {
    throw new AppError(
      409,
      "ORDER_NOT_PAID",
      "CSV variable data can only be uploaded after payment capture"
    );
  }
  if (order.stage === "completed") {
    throw new AppError(
      409,
      "ORDER_COMPLETED",
      "Completed orders cannot accept variable-data CSV updates"
    );
  }

  if (itemRes.error) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed loading order line item");
  }
  if (!itemRes.data) {
    throw new AppError(
      404,
      "ORDER_ITEM_NOT_FOUND",
      "Order line item was not found on this order"
    );
  }
  const item = itemRes.data;

  const { data: division, error: divErr } = await supabase
    .from("divisions")
    .select("slug, supports_csv_merge, default_bleed_mm, default_safe_margin_mm")
    .eq("slug", item.division_slug)
    .maybeSingle<DivisionCsvFlagRow>();

  if (divErr || !division) {
    throw new AppError(500, "DIVISION_QUERY_FAILED", "Failed resolving division CSV rules");
  }
  if (!division.supports_csv_merge) {
    throw new AppError(
      400,
      "CSV_MERGE_NOT_SUPPORTED",
      `Division '${item.division_slug}' does not support CSV variable-data merge`
    );
  }

  const itemConfig =
    typeof item.configuration === "object" && item.configuration !== null
      ? (item.configuration as Record<string, unknown>)
      : {};
  const existingDoc =
    typeof itemConfig.design_json === "object" && itemConfig.design_json !== null
      ? (itemConfig.design_json as DesignerDocument)
      : null;

  const dbPlaceholders = await loadTemplatePlaceholderRules(
    existingDoc?.template_id ?? null,
    item.product_id
  );
  const baseDoc = buildFallbackDocForItem(order, item, division, dbPlaceholders);
  const variablePlaceholders = extractVariablePlaceholdersFromDocument(
    baseDoc,
    dbPlaceholders
  );

  if (variablePlaceholders.length === 0) {
    throw new AppError(
      400,
      "NO_VARIABLE_PLACEHOLDERS",
      "Product template has no variable_text placeholders configured for CSV merge"
    );
  }

  const orderedQty = toFiniteNumber(item.quantity, "order_items.quantity");
  const validation = validateAndFitCsvBatch({
    csvContent: params.csvContent,
    placeholders: variablePlaceholders,
    maxRowCount: orderedQty,
  });

  if (validation.errors.length > 0 && !params.skipInvalidRows) {
    throw new AppError(
      422,
      "CSV_VALIDATION_FAILED",
      `${validation.invalid_row_count} of ${validation.total_rows} CSV row(s) failed validation`,
      {
        total_rows: validation.total_rows,
        valid_row_count: validation.valid_row_count,
        invalid_row_count: validation.invalid_row_count,
        sanitized_cells_count: validation.sanitized_cells_count,
        errors: validation.errors,
        sample_valid_rows: validation.sample_preview_rows,
      }
    );
  }

  if (validation.valid_rows.length === 0) {
    throw new AppError(
      422,
      "CSV_VALIDATION_FAILED",
      "No valid CSV rows passed placeholder fitting and required-field validation",
      {
        total_rows: validation.total_rows,
        valid_row_count: 0,
        invalid_row_count: validation.invalid_row_count,
        errors: validation.errors,
      }
    );
  }

  const sanitizedCsvText = serializeSanitizedCsv(validation.headers, validation.valid_rows);
  const storagePath = `${order.customer_id}/csv/${order.order_number}_${item.id}_${crypto.randomUUID()}.csv`;

  const { error: uploadErr } = await supabase.storage
    .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
    .upload(storagePath, Buffer.from(sanitizedCsvText, "utf8"), {
      contentType: "text/csv",
      upsert: false,
    });

  if (uploadErr) {
    throw new AppError(
      502,
      "CSV_STORAGE_FAILED",
      `Failed persisting sanitized CSV batch: ${uploadErr.message}`
    );
  }

  const firstValidRow = validation.valid_rows[0];
  const mergedPreviewDoc = firstValidRow
    ? applyRowToPreviewDocument(baseDoc, firstValidRow)
    : baseDoc;

  const proofRevision = await invalidateOrderItemProofOnEdit({
    orderId: order.id,
    orderItemId: item.id,
    actorUserId: params.user.id,
    actorEmail: params.user.email,
    reason:
      `Attached variable-data CSV (${validation.valid_row_count} valid row(s)` +
      `${validation.invalid_row_count > 0 ? `, ${validation.invalid_row_count} skipped` : ""}); ` +
      `new proof revision created with sample merged rows 1-${Math.min(3, validation.valid_row_count)}`,
    updatedDesignJson: mergedPreviewDoc,
    updatedCsvPath: storagePath,
    updatedCsvRowCount: validation.valid_row_count,
    updatedCsvPreviewRows: validation.sample_preview_rows,
  });

  return {
    order_id: order.id,
    order_item_id: item.id,
    division_slug: item.division_slug,
    csv_upload_path: storagePath,
    total_rows: validation.total_rows,
    valid_row_count: validation.valid_row_count,
    invalid_row_count: validation.invalid_row_count,
    sanitized_cells_count: validation.sanitized_cells_count,
    skipped_invalid_rows: validation.errors,
    sample_preview_rows: validation.sample_preview_rows,
    proof_revision: proofRevision,
  };
}
