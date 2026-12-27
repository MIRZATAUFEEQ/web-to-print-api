import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { type ArchiverError, ZipArchive } from "archiver";
import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";
import { env } from "../../config/env";
import type {
  DesignerDocument,
  DesignerElement,
  DivisionSlug,
  PlaceholderRule,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { getSupabaseAdminClient } from "../../lib/supabase";
import { toFiniteNumber } from "../catalog/catalog.mappers";
import {
  fitPlaceholderText,
  type FitPlaceholderResult,
} from "../designer/fitting.service";
import type { OrderDbRow, OrderItemDbRow } from "../orders/orders.types";
import { assertProofApproved } from "./approval-gate";
import {
  loadTemplatePlaceholderRules,
  validateAndFitCsvBatch,
} from "./csv-merge.service";
import {
  getBundledFontFiles,
  registerBundledFontsOnPdf,
  resolveBundledFont,
} from "./font-loader";
import type {
  CsvValidatedBatchRow,
  GeneratePrintFilesResult,
  ProductionFileDbRow,
  ProductionFileRecord,
} from "./production.types";

const PT_PER_MM = 72 / 25.4;
const MM_PER_PT = 25.4 / 72;

interface DivisionPrintSpecRow {
  slug: DivisionSlug;
  default_dpi: number | string;
  default_bleed_mm: number | string;
  default_safe_margin_mm: number | string;
}

interface ApprovedProofRow {
  id: string;
  order_item_id: string;
  version_number: number | string;
  source_snapshot: unknown;
}

interface ProductionRenderedAsset {
  fileType: "pdf" | "png" | "csv_batch_zip";
  storagePath: string;
  fileName: string;
  buffer: Buffer;
  contentType: string;
  checksumSha256: string;
  dpi: number;
  bleedMm: number;
  rowIndex: number | null;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  return cleaned.length > 0 ? cleaned : "output";
}

function formatUtcDateCompact(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function roundCoord(value: number): string {
  return (Math.round(value * 1000) / 1000).toString();
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Computes SHA-256 hex digest for integrity auditing (`production_files.checksum_sha256`).
 */
export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Builds canonical order-scoped storage paths and filenames matching PRD §07:
 * `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`.
 */
export function buildProductionStoragePath(params: {
  orderNumber: string;
  divisionSlug: DivisionSlug;
  dateCompact: string;
  outputLabel: string;
  ext: string;
}): { storagePath: string; fileName: string } {
  const safeOrder = sanitizeSegment(params.orderNumber);
  const safeDivision = sanitizeSegment(params.divisionSlug);
  const safeDate = sanitizeSegment(params.dateCompact);
  const safeOutput = sanitizeSegment(params.outputLabel);
  const safeExt = params.ext.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

  const fileName = `${safeOrder}_${safeDivision}_${safeDate}_${safeOutput}.${safeExt}`;
  return {
    fileName,
    storagePath: `orders/${safeOrder}/${fileName}`,
  };
}

function resolveColorForDivision(
  rawColor: string | undefined,
  divisionSlug: DivisionSlug
): string {
  if (divisionSlug === "stamps") {
    return "#000000";
  }
  return rawColor && rawColor.trim().length > 0 ? rawColor.trim() : "#141413";
}

function fitDocumentElements(params: {
  document: DesignerDocument;
  placeholders: readonly PlaceholderRule[];
}): Record<string, FitPlaceholderResult> {
  const placeholderByKey = new Map(params.placeholders.map((p) => [p.key, p]));
  const fitted: Record<string, FitPlaceholderResult> = {};

  for (const element of params.document.elements) {
    if (element.type === "logo") {
      continue;
    }
    const text = element.text ?? "";
    const key = element.placeholder_key ?? element.id;
    const rule = placeholderByKey.get(key);

    fitted[key] = fitPlaceholderText({
      text,
      width_mm: element.width_mm,
      height_mm: element.height_mm,
      font_family: rule?.font_family ?? element.font_family ?? "Inter",
      shrink_to_fit: rule?.shrink_to_fit ?? true,
      min_font_size_pt: rule?.min_font_size_pt ?? 6,
      max_font_size_pt:
        rule?.max_font_size_pt ?? Math.max(6, element.font_size_pt ?? 24),
      tracking_min_em: rule?.tracking_min_em ?? -0.06,
      tracking_max_em: rule?.tracking_max_em ?? 0.12,
      max_lines: rule?.max_lines ?? 4,
      preferred_font_size_pt: element.font_size_pt,
      preferred_tracking_em: element.tracking_em,
    });
  }

  return fitted;
}

function isPngBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function isSvgBuffer(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 512)).toString("utf8").toLowerCase();
  return sample.includes("<svg");
}

function buildCropMarksSvg(
  trimWidthMm: number,
  trimHeightMm: number,
  bleedMm: number
): string {
  if (bleedMm <= 0) {
    return "";
  }
  const markLen = Math.max(1.2, Math.min(bleedMm * 0.85, 4));
  const x0 = bleedMm;
  const x1 = bleedMm + trimWidthMm;
  const y0 = bleedMm;
  const y1 = bleedMm + trimHeightMm;

  return [
    `<g stroke="#141413" stroke-width="0.2" fill="none">`,
    `<line x1="${roundCoord(x0)}" y1="0" x2="${roundCoord(x0)}" y2="${roundCoord(markLen)}" />`,
    `<line x1="0" y1="${roundCoord(y0)}" x2="${roundCoord(markLen)}" y2="${roundCoord(y0)}" />`,
    `<line x1="${roundCoord(x1)}" y1="0" x2="${roundCoord(x1)}" y2="${roundCoord(markLen)}" />`,
    `<line x1="${roundCoord(x1 + bleedMm - markLen)}" y1="${roundCoord(y0)}" x2="${roundCoord(x1 + bleedMm)}" y2="${roundCoord(y0)}" />`,
    `<line x1="${roundCoord(x0)}" y1="${roundCoord(y1 + bleedMm - markLen)}" x2="${roundCoord(x0)}" y2="${roundCoord(y1 + bleedMm)}" />`,
    `<line x1="0" y1="${roundCoord(y1)}" x2="${roundCoord(markLen)}" y2="${roundCoord(y1)}" />`,
    `<line x1="${roundCoord(x1)}" y1="${roundCoord(y1 + bleedMm - markLen)}" x2="${roundCoord(x1)}" y2="${roundCoord(y1 + bleedMm)}" />`,
    `<line x1="${roundCoord(x1 + bleedMm - markLen)}" y1="${roundCoord(y1)}" x2="${roundCoord(x1 + bleedMm)}" y2="${roundCoord(y1)}" />`,
    `</g>`,
  ].join("");
}

function renderProductionSvg(params: {
  document: DesignerDocument;
  divisionSlug: DivisionSlug;
  bleedMm: number;
  backgroundHex: string;
  fitted: Record<string, FitPlaceholderResult>;
  assetBuffers: ReadonlyMap<string, Buffer>;
}): string {
  const { document } = params;
  const totalWidth = document.width_mm + params.bleedMm * 2;
  const totalHeight = document.height_mm + params.bleedMm * 2;
  const fillBg = params.divisionSlug === "stamps" ? "#FFFFFF" : params.backgroundHex;

  const elementMarkup = document.elements
    .map((el) => {
      const cx = params.bleedMm + el.x_mm + el.width_mm / 2;
      const cy = params.bleedMm + el.y_mm + el.height_mm / 2;
      const transform =
        `translate(${roundCoord(cx)}, ${roundCoord(cy)}) ` +
        `rotate(${roundCoord(el.rotation_deg)}) ` +
        `translate(${roundCoord(-el.width_mm / 2)}, ${roundCoord(-el.height_mm / 2)})`;

      if (el.type === "logo") {
        const assetBuf = el.asset_path ? params.assetBuffers.get(el.asset_path) : undefined;
        if (assetBuf && isPngBuffer(assetBuf)) {
          const dataUri = `data:image/png;base64,${assetBuf.toString("base64")}`;
          return `<g transform="${transform}"><image x="0" y="0" width="${roundCoord(el.width_mm)}" height="${roundCoord(el.height_mm)}" href="${dataUri}" preserveAspectRatio="xMidYMid meet" /></g>`;
        }
        if (assetBuf && isSvgBuffer(assetBuf)) {
          const innerSvg = assetBuf
            .toString("utf8")
            .replace(/<\?xml[\s\S]*?\?>/gi, "");
          return `<g transform="${transform}"><svg x="0" y="0" width="${roundCoord(el.width_mm)}" height="${roundCoord(el.height_mm)}" preserveAspectRatio="xMidYMid meet">${innerSvg.replace(/^[\s\S]*?<svg[^>]*>/i, "").replace(/<\/svg>\s*$/i, "")}</svg></g>`;
        }
        const label = el.asset_path?.split("/").pop() ?? "UPLOADED ARTWORK";
        return [
          `<g transform="${transform}">`,
          `<rect x="0" y="0" width="${roundCoord(el.width_mm)}" height="${roundCoord(el.height_mm)}" fill="none" stroke="#141413" stroke-width="0.25" />`,
          `<text x="${roundCoord(el.width_mm / 2)}" y="${roundCoord(el.height_mm / 2)}" text-anchor="middle" font-family="Inter" font-size="3.5" fill="#141413">${escapeXml(label)}</text>`,
          `</g>`,
        ].join("");
      }

      const key = el.placeholder_key ?? el.id;
      const fit = params.fitted[key];
      const lines = fit?.lines ?? (el.text ? [el.text] : []);
      if (lines.length === 0) {
        return "";
      }

      const fontSizePt = fit?.resolved_font_size_pt ?? el.font_size_pt ?? 14;
      const trackingEm = fit?.resolved_tracking_em ?? el.tracking_em ?? 0;
      const fontSizeMm = fontSizePt * MM_PER_PT;
      const lineStepMm = fontSizeMm * 1.18;
      const align = el.align ?? "left";
      const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
      const anchorX =
        align === "center" ? el.width_mm / 2 : align === "right" ? el.width_mm : 0;
      const blockHeight =
        lines.length === 1
          ? fontSizeMm * 0.85
          : fontSizeMm * 0.85 + (lines.length - 1) * lineStepMm;
      const startY = Math.max(
        fontSizeMm * 0.85,
        (el.height_mm - blockHeight) / 2 + fontSizeMm * 0.85
      );

      const resolvedFont = resolveBundledFont(el.font_family);
      const fill = escapeXml(resolveColorForDivision(el.color, params.divisionSlug));
      const tspans = lines
        .map((line, i) => {
          const yPos = startY + i * lineStepMm;
          return `<tspan x="${roundCoord(anchorX)}" y="${roundCoord(yPos)}">${escapeXml(line)}</tspan>`;
        })
        .join("");

      return [
        `<g transform="${transform}">`,
        `<text x="${roundCoord(anchorX)}" y="${roundCoord(startY)}" text-anchor="${anchor}" font-family="${escapeXml(resolvedFont.cssFamily)}" font-size="${roundCoord(fontSizeMm)}" letter-spacing="${roundCoord(trackingEm)}em" fill="${fill}">${tspans}</text>`,
        `</g>`,
      ].join("");
    })
    .filter(Boolean)
    .join("");

  const cutPathMarkup =
    params.divisionSlug === "laser_cut_work"
      ? `<rect x="${roundCoord(params.bleedMm)}" y="${roundCoord(params.bleedMm)}" width="${roundCoord(document.width_mm)}" height="${roundCoord(document.height_mm)}" fill="none" stroke="#E84A27" stroke-width="0.15" />`
      : "";

  const cropMarks = buildCropMarksSvg(
    document.width_mm,
    document.height_mm,
    params.bleedMm
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${roundCoord(totalWidth)}mm" height="${roundCoord(totalHeight)}mm" viewBox="0 0 ${roundCoord(totalWidth)} ${roundCoord(totalHeight)}">`,
    `<rect x="0" y="0" width="${roundCoord(totalWidth)}" height="${roundCoord(totalHeight)}" fill="${escapeXml(fillBg)}" />`,
    elementMarkup,
    cutPathMarkup,
    cropMarks,
    `</svg>`,
  ].join("");
}

async function renderProductionPngBuffer(params: {
  svg: string;
  totalWidthMm: number;
  dpi: number;
}): Promise<Buffer> {
  const { Resvg } = await import("@resvg/resvg-js");
  const targetWidthPx = Math.max(
    120,
    Math.round((params.totalWidthMm / 25.4) * params.dpi)
  );
  const resvg = new Resvg(params.svg, {
    fitTo: { mode: "width", value: targetWidthPx },
    font: {
      fontFiles: getBundledFontFiles(),
      loadSystemFonts: false,
      defaultFontFamily: "Inter",
    },
  });
  return Buffer.from(resvg.render().asPng());
}

async function renderProductionPdfBuffer(params: {
  document: DesignerDocument;
  divisionSlug: DivisionSlug;
  bleedMm: number;
  backgroundHex: string;
  fitted: Record<string, FitPlaceholderResult>;
  assetBuffers: ReadonlyMap<string, Buffer>;
}): Promise<Buffer> {
  const { document } = params;
  const totalWidthPt = (document.width_mm + params.bleedMm * 2) * PT_PER_MM;
  const totalHeightPt = (document.height_mm + params.bleedMm * 2) * PT_PER_MM;

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: [totalWidthPt, totalHeightPt],
      margin: 0,
      compress: true,
      info: {
        Title: `Digital Heroes Production File (${params.divisionSlug})`,
        Creator: "Digital Heroes Web-to-Print Server Engine",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", (err: Error) => reject(err));

    registerBundledFontsOnPdf(doc);

    const fillBg = params.divisionSlug === "stamps" ? "#FFFFFF" : params.backgroundHex;
    doc.save().rect(0, 0, totalWidthPt, totalHeightPt).fill(fillBg).restore();

    for (const element of document.elements) {
      drawElementOnPdf({
        doc,
        element,
        bleedMm: params.bleedMm,
        divisionSlug: params.divisionSlug,
        fitted: params.fitted,
        assetBuffers: params.assetBuffers,
      });
    }

    if (params.divisionSlug === "laser_cut_work") {
      doc
        .save()
        .lineWidth(0.5)
        .strokeColor("#E84A27")
        .rect(
          params.bleedMm * PT_PER_MM,
          params.bleedMm * PT_PER_MM,
          document.width_mm * PT_PER_MM,
          document.height_mm * PT_PER_MM
        )
        .stroke()
        .restore();
    }

    if (params.bleedMm > 0) {
      drawPdfCropMarks(doc, document.width_mm, document.height_mm, params.bleedMm);
    }

    doc.end();
  });
}

function drawPdfCropMarks(
  doc: InstanceType<typeof PDFDocument>,
  trimWidthMm: number,
  trimHeightMm: number,
  bleedMm: number
): void {
  const markPt = Math.max(3, Math.min(bleedMm * 0.85, 4) * PT_PER_MM);
  const x0 = bleedMm * PT_PER_MM;
  const x1 = (bleedMm + trimWidthMm) * PT_PER_MM;
  const y0 = bleedMm * PT_PER_MM;
  const y1 = (bleedMm + trimHeightMm) * PT_PER_MM;
  const pageW = (trimWidthMm + bleedMm * 2) * PT_PER_MM;
  const pageH = (trimHeightMm + bleedMm * 2) * PT_PER_MM;

  doc.save().lineWidth(0.4).strokeColor("#141413");
  doc.moveTo(x0, 0).lineTo(x0, markPt).stroke();
  doc.moveTo(0, y0).lineTo(markPt, y0).stroke();
  doc.moveTo(x1, 0).lineTo(x1, markPt).stroke();
  doc.moveTo(pageW - markPt, y0).lineTo(pageW, y0).stroke();
  doc.moveTo(x0, pageH - markPt).lineTo(x0, pageH).stroke();
  doc.moveTo(0, y1).lineTo(markPt, y1).stroke();
  doc.moveTo(x1, pageH - markPt).lineTo(x1, pageH).stroke();
  doc.moveTo(pageW - markPt, y1).lineTo(pageW, y1).stroke();
  doc.restore();
}

function drawElementOnPdf(params: {
  doc: InstanceType<typeof PDFDocument>;
  element: DesignerElement;
  bleedMm: number;
  divisionSlug: DivisionSlug;
  fitted: Record<string, FitPlaceholderResult>;
  assetBuffers: ReadonlyMap<string, Buffer>;
}): void {
  const { doc, element } = params;
  const centerXPt = (params.bleedMm + element.x_mm + element.width_mm / 2) * PT_PER_MM;
  const centerYPt = (params.bleedMm + element.y_mm + element.height_mm / 2) * PT_PER_MM;
  const widthPt = element.width_mm * PT_PER_MM;
  const heightPt = element.height_mm * PT_PER_MM;

  doc.save();
  doc.translate(centerXPt, centerYPt);
  if (element.rotation_deg !== 0) {
    doc.rotate(element.rotation_deg, { origin: [0, 0] });
  }
  doc.translate(-widthPt / 2, -heightPt / 2);

  if (element.type === "logo") {
    const assetBuf = element.asset_path
      ? params.assetBuffers.get(element.asset_path)
      : undefined;
    if (assetBuf && isPngBuffer(assetBuf)) {
      doc.image(assetBuf, 0, 0, {
        fit: [widthPt, heightPt],
        align: "center",
        valign: "center",
      });
      doc.restore();
      return;
    }
    if (assetBuf && isSvgBuffer(assetBuf)) {
      SVGtoPDF(doc, assetBuf.toString("utf8"), 0, 0, {
        width: widthPt,
        height: heightPt,
        preserveAspectRatio: "xMidYMid meet",
      });
      doc.restore();
      return;
    }

    doc.lineWidth(0.6).strokeColor("#141413").rect(0, 0, widthPt, heightPt).stroke();
    doc
      .font("Inter")
      .fontSize(9)
      .fillColor("#141413")
      .text(element.asset_path?.split("/").pop() ?? "ARTWORK", 0, heightPt / 2 - 5, {
        width: widthPt,
        align: "center",
      });
    doc.restore();
    return;
  }

  const key = element.placeholder_key ?? element.id;
  const fit = params.fitted[key];
  const lines = fit?.lines ?? (element.text ? [element.text] : []);
  if (lines.length === 0) {
    doc.restore();
    return;
  }

  const fontSizePt = fit?.resolved_font_size_pt ?? element.font_size_pt ?? 14;
  const trackingEm = fit?.resolved_tracking_em ?? element.tracking_em ?? 0;
  const charSpacingPt = trackingEm * fontSizePt;
  const resolvedFont = resolveBundledFont(element.font_family);
  const fillColor = resolveColorForDivision(element.color, params.divisionSlug);

  const lineStepPt = fontSizePt * 1.18;
  const blockHeightPt =
    lines.length === 1
      ? fontSizePt
      : fontSizePt + (lines.length - 1) * lineStepPt;
  const startY = Math.max(0, (heightPt - blockHeightPt) / 2);

  doc
    .font(resolvedFont.key)
    .fontSize(fontSizePt)
    .fillColor(fillColor);

  lines.forEach((line, lineIndex) => {
    doc.text(line, 0, startY + lineIndex * lineStepPt, {
      width: widthPt,
      align: element.align ?? "left",
      lineBreak: false,
      characterSpacing: charSpacingPt,
    });
  });

  doc.restore();
}

async function buildBatchZipBuffer(
  entries: ReadonlyArray<{ fileName: string; buffer: Buffer }>
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const stream = new PassThrough();
    const chunks: Buffer[] = [];

    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    archive.on("warning", (err: ArchiverError) => {
      logger.warn({ err: err.message }, "Archiver ZIP warning");
    });
    archive.on("error", (err: ArchiverError) => reject(err));

    archive.pipe(stream);
    for (const entry of entries) {
      archive.append(entry.buffer, { name: entry.fileName });
    }
    void archive.finalize();
  });
}

async function loadDocumentAssetsOnce(
  document: DesignerDocument,
  uploadedArtworkPath: string | null
): Promise<Map<string, Buffer>> {
  const supabase = getSupabaseAdminClient();
  const assetPaths = new Set<string>();
  if (uploadedArtworkPath) {
    assetPaths.add(uploadedArtworkPath);
  }
  for (const el of document.elements) {
    if (el.asset_path) {
      assetPaths.add(el.asset_path);
    }
  }

  const cache = new Map<string, Buffer>();
  for (const assetPath of assetPaths) {
    const { data, error } = await supabase.storage
      .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
      .download(assetPath);
    if (!error && data) {
      const ab = await data.arrayBuffer();
      cache.set(assetPath, Buffer.from(ab));
    }
  }
  return cache;
}

function applyCsvRowToDocument(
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
      const val = row.values[key];
      const fit = row.fitted_fields[key];
      if (val === undefined && !fit) {
        return el;
      }
      return {
        ...el,
        ...(val !== undefined ? { text: val } : {}),
        ...(fit
          ? {
              font_size_pt: fit.resolved_font_size_pt,
              tracking_em: fit.resolved_tracking_em,
            }
          : {}),
      };
    }),
  };
}

/**
 * Generates high-resolution server-side PDF & PNG production outputs (and per-row CSV
 * outputs + batch ZIP for variable-data jobs) strictly after verifying the hard proof
 * approval gate (`assertProofApproved`), uploads them into the private admin-only
 * `production-files` bucket with `OrderID_ProductType_Date_Output` naming, and persists
 * `checksum_sha256` metadata in `production_files`.
 */
export async function generateOrderPrintFiles(
  orderId: string
): Promise<GeneratePrintFilesResult> {
  // Hard server-side approval gate FIRST (throws 409 PROOF_NOT_APPROVED if unapproved).
  const gateStatus = await assertProofApproved(orderId);
  const supabase = getSupabaseAdminClient();

  const [orderRes, itemsRes] = await Promise.all([
    supabase
      .from("orders")
      .select(
        "id, order_number, invoice_number, customer_id, organization_id, stage, payment_status, stripe_session_id, stripe_payment_intent_id, currency, subtotal_net, discount_total, vat_rate, vat_amount, total_gross, xero_payload, xero_sync_status, reordered_from_order_id, is_archived, created_at, updated_at"
      )
      .eq("id", orderId)
      .single<OrderDbRow>(),
    supabase
      .from("order_items")
      .select(
        "id, order_id, product_id, saved_design_id, division_slug, product_name, configuration, quantity, unit_price_net, discount_percent, line_total_net, line_vat, line_total_gross, xero_account_code, xero_tax_type, has_csv_variable_data, csv_upload_path, csv_row_count"
      )
      .eq("order_id", orderId),
  ]);

  if (orderRes.error || !orderRes.data) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order was not found");
  }
  if (itemsRes.error || !itemsRes.data) {
    throw new AppError(500, "ORDER_QUERY_FAILED", "Failed loading order line items");
  }

  const order = orderRes.data;
  const items = itemsRes.data as OrderItemDbRow[];
  const dateCompact = formatUtcDateCompact(new Date());

  const uniqueDivisions = Array.from(new Set(items.map((item) => item.division_slug)));
  const { data: divisionRows, error: divErr } = await supabase
    .from("divisions")
    .select("slug, default_dpi, default_bleed_mm, default_safe_margin_mm")
    .in("slug", uniqueDivisions);

  if (divErr) {
    throw new AppError(500, "DIVISION_QUERY_FAILED", "Failed loading division print specs");
  }

  const divisionMap = new Map<DivisionSlug, DivisionPrintSpecRow>(
    ((divisionRows ?? []) as DivisionPrintSpecRow[]).map((d) => [d.slug, d])
  );

  const insertedFiles: ProductionFileRecord[] = [];

  for (const item of items) {
    const itemGate = gateStatus.items.find((g) => g.order_item_id === item.id);
    if (!itemGate?.latest_proof_id) {
      throw new AppError(
        409,
        "PROOF_NOT_APPROVED",
        `Missing approved proof for item '${item.product_name}'`
      );
    }

    const { data: approvedProof, error: proofErr } = await supabase
      .from("proof_versions")
      .select("id, order_item_id, version_number, source_snapshot")
      .eq("id", itemGate.latest_proof_id)
      .single<ApprovedProofRow>();

    if (proofErr || !approvedProof) {
      throw new AppError(
        500,
        "PROOF_QUERY_FAILED",
        "Failed reading approved proof source snapshot"
      );
    }

    const snapshot =
      typeof approvedProof.source_snapshot === "object" &&
      approvedProof.source_snapshot !== null
        ? (approvedProof.source_snapshot as Record<string, unknown>)
        : {};

    const snapshotConfig =
      typeof snapshot.configuration === "object" && snapshot.configuration !== null
        ? (snapshot.configuration as Record<string, unknown>)
        : {};

    const divisionSpec = divisionMap.get(item.division_slug);
    const dpi = divisionSpec
      ? toFiniteNumber(divisionSpec.default_dpi, "divisions.default_dpi")
      : 300;
    const divisionBleedMm = divisionSpec
      ? toFiniteNumber(divisionSpec.default_bleed_mm, "divisions.default_bleed_mm")
      : 3;
    const divisionSafeMarginMm = divisionSpec
      ? toFiniteNumber(
          divisionSpec.default_safe_margin_mm,
          "divisions.default_safe_margin_mm"
        )
      : 4;

    const rawDoc =
      typeof snapshot.design_json === "object" && snapshot.design_json !== null
        ? (snapshot.design_json as DesignerDocument)
        : null;

    const baseDoc: DesignerDocument = rawDoc ?? {
      version: 1,
      product_id: item.product_id,
      template_id: null,
      width_mm:
        typeof snapshotConfig.width_mm === "number" ? snapshotConfig.width_mm : 210,
      height_mm:
        typeof snapshotConfig.height_mm === "number" ? snapshotConfig.height_mm : 148,
      bleed_mm: divisionBleedMm,
      safe_margin_mm: divisionSafeMarginMm,
      elements: [],
    };

    const bleedMm =
      item.division_slug === "stamps" ? 0 : Math.max(baseDoc.bleed_mm, divisionBleedMm);
    const totalWidthMm = baseDoc.width_mm + bleedMm * 2;
    const placeholders = await loadTemplatePlaceholderRules(
      baseDoc.template_id,
      item.product_id
    );
    const backgroundHex = "#FFFFFF";
    const uploadedArtworkPath =
      typeof snapshot.uploaded_artwork_path === "string"
        ? snapshot.uploaded_artwork_path
        : null;

    const assetBuffers = await loadDocumentAssetsOnce(baseDoc, uploadedArtworkPath);
    const renderedAssets: ProductionRenderedAsset[] = [];

    const snapshotCsvPath =
      typeof snapshot.csv_upload_path === "string"
        ? snapshot.csv_upload_path
        : item.csv_upload_path;

    if (item.has_csv_variable_data && snapshotCsvPath) {
      const { data: csvBlob, error: csvDownloadErr } = await supabase.storage
        .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
        .download(snapshotCsvPath);

      if (csvDownloadErr || !csvBlob) {
        throw new AppError(
          500,
          "CSV_DOWNLOAD_FAILED",
          `Failed reading approved CSV batch from storage: ${csvDownloadErr?.message ?? "unknown error"}`
        );
      }

      const csvText = Buffer.from(await csvBlob.arrayBuffer()).toString("utf8");
      const varPlaceholders = placeholders.filter((p) => p.field_type === "variable_text");
      const effectivePlaceholders: PlaceholderRule[] =
        varPlaceholders.length > 0
          ? varPlaceholders
          : baseDoc.elements
              .filter((el) => el.type === "variable_text")
              .map((el) => ({
                id: el.id,
                key: el.placeholder_key ?? el.id,
                label: el.placeholder_key ?? el.id,
                field_type: "variable_text" as const,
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

      const batch = validateAndFitCsvBatch({
        csvContent: csvText,
        placeholders: effectivePlaceholders,
        maxRowCount: toFiniteNumber(item.quantity, "order_items.quantity"),
      });

      const zipEntries: Array<{ fileName: string; buffer: Buffer }> = [];

      for (const row of batch.valid_rows) {
        const paddedRow = String(row.row_number).padStart(4, "0");
        const rowDoc = applyCsvRowToDocument(baseDoc, row);
        const fitted = fitDocumentElements({ document: rowDoc, placeholders });

        const svg = renderProductionSvg({
          document: rowDoc,
          divisionSlug: item.division_slug,
          bleedMm,
          backgroundHex,
          fitted,
          assetBuffers,
        });

        const [pdfBuffer, pngBuffer] = await Promise.all([
          renderProductionPdfBuffer({
            document: rowDoc,
            divisionSlug: item.division_slug,
            bleedMm,
            backgroundHex,
            fitted,
            assetBuffers,
          }),
          renderProductionPngBuffer({ svg, totalWidthMm, dpi }),
        ]);

        const pdfNames = buildProductionStoragePath({
          orderNumber: order.order_number,
          divisionSlug: item.division_slug,
          dateCompact,
          outputLabel: `row${paddedRow}_print`,
          ext: "pdf",
        });
        const pngNames = buildProductionStoragePath({
          orderNumber: order.order_number,
          divisionSlug: item.division_slug,
          dateCompact,
          outputLabel: `row${paddedRow}_print`,
          ext: "png",
        });

        renderedAssets.push(
          {
            fileType: "pdf",
            storagePath: pdfNames.storagePath,
            fileName: pdfNames.fileName,
            buffer: pdfBuffer,
            contentType: "application/pdf",
            checksumSha256: computeSha256Hex(pdfBuffer),
            dpi,
            bleedMm,
            rowIndex: row.row_number,
          },
          {
            fileType: "png",
            storagePath: pngNames.storagePath,
            fileName: pngNames.fileName,
            buffer: pngBuffer,
            contentType: "image/png",
            checksumSha256: computeSha256Hex(pngBuffer),
            dpi,
            bleedMm,
            rowIndex: row.row_number,
          }
        );

        zipEntries.push(
          { fileName: pdfNames.fileName, buffer: pdfBuffer },
          { fileName: pngNames.fileName, buffer: pngBuffer }
        );
      }

      const zipBuffer = await buildBatchZipBuffer(zipEntries);
      const zipNames = buildProductionStoragePath({
        orderNumber: order.order_number,
        divisionSlug: item.division_slug,
        dateCompact,
        outputLabel: "batch",
        ext: "zip",
      });

      renderedAssets.push({
        fileType: "csv_batch_zip",
        storagePath: zipNames.storagePath,
        fileName: zipNames.fileName,
        buffer: zipBuffer,
        contentType: "application/zip",
        checksumSha256: computeSha256Hex(zipBuffer),
        dpi,
        bleedMm,
        rowIndex: null,
      });
    } else {
      const fitted = fitDocumentElements({ document: baseDoc, placeholders });
      const svg = renderProductionSvg({
        document: baseDoc,
        divisionSlug: item.division_slug,
        bleedMm,
        backgroundHex,
        fitted,
        assetBuffers,
      });

      const [pdfBuffer, pngBuffer] = await Promise.all([
        renderProductionPdfBuffer({
          document: baseDoc,
          divisionSlug: item.division_slug,
          bleedMm,
          backgroundHex,
          fitted,
          assetBuffers,
        }),
        renderProductionPngBuffer({ svg, totalWidthMm, dpi }),
      ]);

      const pdfNames = buildProductionStoragePath({
        orderNumber: order.order_number,
        divisionSlug: item.division_slug,
        dateCompact,
        outputLabel: "print",
        ext: "pdf",
      });
      const pngNames = buildProductionStoragePath({
        orderNumber: order.order_number,
        divisionSlug: item.division_slug,
        dateCompact,
        outputLabel: "print",
        ext: "png",
      });

      renderedAssets.push(
        {
          fileType: "pdf",
          storagePath: pdfNames.storagePath,
          fileName: pdfNames.fileName,
          buffer: pdfBuffer,
          contentType: "application/pdf",
          checksumSha256: computeSha256Hex(pdfBuffer),
          dpi,
          bleedMm,
          rowIndex: null,
        },
        {
          fileType: "png",
          storagePath: pngNames.storagePath,
          fileName: pngNames.fileName,
          buffer: pngBuffer,
          contentType: "image/png",
          checksumSha256: computeSha256Hex(pngBuffer),
          dpi,
          bleedMm,
          rowIndex: null,
        }
      );
    }

    // Upload rendered assets to private admin-only `production-files` bucket in bounded batches
    // with idempotent retry backoff to withstand transient storage network drops.
    const UPLOAD_CONCURRENCY = 3;
    const uploadAssetWithRetry = async (asset: ProductionRenderedAsset) => {
      let lastError: { message: string } | null = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const res = await supabase.storage
          .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
          .upload(asset.storagePath, asset.buffer, {
            contentType: asset.contentType,
            upsert: true,
          });
        if (!res.error) {
          return { asset, error: null };
        }
        lastError = res.error;
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 400));
        }
      }
      return { asset, error: lastError };
    };

    for (let i = 0; i < renderedAssets.length; i += UPLOAD_CONCURRENCY) {
      const chunk = renderedAssets.slice(i, i + UPLOAD_CONCURRENCY);
      const uploadResults = await Promise.all(
        chunk.map((asset) => uploadAssetWithRetry(asset))
      );

      const failed = uploadResults.find((r) => r.error);
      if (failed?.error) {
        throw new AppError(
          502,
          "PRODUCTION_STORAGE_FAILED",
          `Failed uploading production asset '${failed.asset.fileName}': ${failed.error.message}`
        );
      }
    }

    // Replace previous rows for this item safely so retries remain idempotent.
    await supabase.from("production_files").delete().eq("order_item_id", item.id);

    const rowsToInsert = renderedAssets.map((asset) => ({
      order_id: order.id,
      order_item_id: item.id,
      proof_version_id: approvedProof.id,
      file_type: asset.fileType,
      storage_path: asset.storagePath,
      file_name: asset.fileName,
      checksum_sha256: asset.checksumSha256,
      dpi: asset.dpi,
      bleed_mm: asset.bleedMm,
      row_index: asset.rowIndex,
    }));

    const { data: persistedRows, error: insertErr } = await supabase
      .from("production_files")
      .insert(rowsToInsert)
      .select(
        "id, order_id, order_item_id, proof_version_id, file_type, storage_path, file_name, checksum_sha256, dpi, bleed_mm, row_index, generated_at"
      );

    if (insertErr || !persistedRows) {
      throw new AppError(
        500,
        "PRODUCTION_DB_FAILED",
        `Failed recording production_files rows: ${insertErr?.message ?? "unknown error"}`
      );
    }

    for (const row of persistedRows as ProductionFileDbRow[]) {
      insertedFiles.push({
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
      });
    }
  }

  return {
    order_id: order.id,
    order_number: order.order_number,
    generated_count: insertedFiles.length,
    files: insertedFiles,
  };
}
