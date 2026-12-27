import { randomUUID } from "node:crypto";
import path from "node:path";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { getSupabaseAdminClient } from "../../lib/supabase";
import type { ArtworkFormat, UploadedArtworkResult } from "./designer.types";

export const MAX_ARTWORK_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const PS_MAGIC = Buffer.from("%!PS-Adobe-", "ascii");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PE_MAGIC = Buffer.from("MZ", "ascii");
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

const ALLOWED_EXTENSION_TO_FORMAT: Record<string, ArtworkFormat> = {
  ".png": "png",
  ".pdf": "pdf",
  ".ai": "ai",
  ".svg": "svg",
};

const ALLOWED_MIMES_BY_FORMAT: Record<ArtworkFormat, ReadonlySet<string>> = {
  png: new Set(["image/png"]),
  pdf: new Set(["application/pdf", "application/x-pdf"]),
  ai: new Set([
    "application/postscript",
    "application/illustrator",
    "application/pdf",
    "application/octet-stream",
  ]),
  svg: new Set([
    "image/svg+xml",
    "text/xml",
    "application/xml",
    "text/plain",
  ]),
};

const CANONICAL_MIME_BY_FORMAT: Record<ArtworkFormat, string> = {
  png: "image/png",
  pdf: "application/pdf",
  ai: "application/postscript",
  svg: "image/svg+xml",
};

const DANGEROUS_TAG_BLOCK_REGEX =
  /<\s*(script|iframe|object|embed|applet|foreignobject|handler|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;

const DANGEROUS_SELF_CLOSING_TAG_REGEX =
  /<\s*(script|iframe|object|embed|applet|foreignobject|handler|meta|link|base)\b[^>]*\/?\s*>/gi;

const DOCTYPE_ENTITY_REGEX =
  /<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi;

const PROCESSING_INSTRUCTION_REGEX = /<\?(?!xml(?:\s|$))[\s\S]*?\?>/gi;
const CSS_IMPORT_REGEX = /@import[^;\n<]*;?/gi;

const INLINE_EVENT_HANDLER_REGEX =
  /\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

const HREF_ATTRIBUTE_REGEX =
  /\s+((?:xlink:)?href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

const CSS_UNSAFE_URL_REGEX =
  /url\(\s*(['"]?)(?!#)[^)]+\1\s*\)/gi;

const CSS_EXPRESSION_REGEX = /expression\s*\([^)]*\)/gi;

function isSafeFragmentReference(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return trimmed.startsWith("#") && !trimmed.includes(":");
}

/**
 * Strips XML entities/DOCTYPEs, active script blocks, foreignObject, inline event
 * handlers, and external references from uploaded SVG artwork.
 */
export function sanitizeSvgContent(rawSvg: string): string {
  const withoutBom = rawSvg.replace(/^\uFEFF/, "").trim();
  if (withoutBom.length === 0) {
    throw new AppError(400, "INVALID_ARTWORK_FILE", "Uploaded SVG file is empty");
  }

  let cleaned = withoutBom
    .replace(DOCTYPE_ENTITY_REGEX, "")
    .replace(PROCESSING_INSTRUCTION_REGEX, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  // Run block removal twice to eliminate nested dangerous wrappers.
  for (let pass = 0; pass < 2; pass += 1) {
    cleaned = cleaned
      .replace(DANGEROUS_TAG_BLOCK_REGEX, "")
      .replace(DANGEROUS_SELF_CLOSING_TAG_REGEX, "");
  }

  cleaned = cleaned
    .replace(INLINE_EVENT_HANDLER_REGEX, "")
    .replace(
      HREF_ATTRIBUTE_REGEX,
      (
        _fullMatch: string,
        attrName: string,
        doubleQuoted: string | undefined,
        singleQuoted: string | undefined,
        unquoted: string | undefined
      ) => {
        const value = doubleQuoted ?? singleQuoted ?? unquoted ?? "";
        if (isSafeFragmentReference(value)) {
          return ` ${attrName}="${value.trim()}"`;
        }
        return "";
      }
    )
    .replace(CSS_UNSAFE_URL_REGEX, "none")
    .replace(CSS_IMPORT_REGEX, "")
    .replace(CSS_EXPRESSION_REGEX, "");

  // Reject disguised HTML documents disguised with an `.svg` extension.
  const withoutXmlProlog = cleaned.replace(/^<\?xml[^>]*\?>\s*/i, "").trim();
  if (
    !/^<(?:svg|[a-z0-9_-]+:svg)\b/i.test(withoutXmlProlog) ||
    !/<\/(?:svg|[a-z0-9_-]+:svg)\s*>$/i.test(withoutXmlProlog)
  ) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "Uploaded SVG file must contain a valid <svg> root element"
    );
  }

  if (/<html\b|<body\b/i.test(withoutXmlProlog)) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "HTML payloads are not permitted in SVG uploads"
    );
  }

  return cleaned;
}

function assertNotExecutableBinary(buffer: Buffer): void {
  if (
    buffer.subarray(0, PE_MAGIC.length).equals(PE_MAGIC) ||
    buffer.subarray(0, ELF_MAGIC.length).equals(ELF_MAGIC) ||
    buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)
  ) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "Executable or archive payloads are not allowed"
    );
  }
}

function parsePngDimensions(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 24 || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "File does not have a valid PNG signature"
    );
  }

  const chunkType = buffer.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR") {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "PNG file is missing a valid IHDR header"
    );
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > 50_000 || height > 50_000) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "PNG image dimensions are out of bounds"
    );
  }

  return { width, height };
}

function assertPdfOrAiMagic(buffer: Buffer, format: "pdf" | "ai"): void {
  const head = buffer.subarray(0, Math.min(buffer.length, 64));
  const hasPdfSignature = head.includes(PDF_MAGIC);
  const hasPsSignature = head.includes(PS_MAGIC);

  if (format === "pdf" && !hasPdfSignature) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "Uploaded .pdf file does not match PDF magic bytes (%PDF-)"
    );
  }

  if (format === "ai" && !hasPdfSignature && !hasPsSignature) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "Uploaded .ai file must have valid Adobe Illustrator PDF or PostScript magic bytes"
    );
  }
}

export interface ArtworkUploadFileInput {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}

/**
 * Validates artwork file extension, MIME type, size limit, and magic bytes/XML
 * structure, sanitizes SVG payloads, and stores privately in `artwork-uploads`.
 */
export async function processAndUploadArtwork(
  userId: string,
  file: ArtworkUploadFileInput
): Promise<UploadedArtworkResult> {
  if (file.buffer.length === 0) {
    throw new AppError(400, "INVALID_ARTWORK_FILE", "Uploaded file is empty");
  }

  if (file.buffer.length > MAX_ARTWORK_FILE_BYTES) {
    throw new AppError(
      413,
      "FILE_TOO_LARGE",
      "Artwork file exceeds the maximum allowed size of 50 MB"
    );
  }

  assertNotExecutableBinary(file.buffer);

  const ext = path.extname(file.originalname).toLowerCase();
  const format = ALLOWED_EXTENSION_TO_FORMAT[ext];
  if (!format) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      "Unsupported file extension. Allowed formats: .pdf, .svg, .ai, .png"
    );
  }

  const normalizedMime = file.mimetype.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime && !ALLOWED_MIMES_BY_FORMAT[format].has(normalizedMime)) {
    throw new AppError(
      400,
      "INVALID_ARTWORK_FILE",
      `MIME type '${normalizedMime}' does not match .${format} artwork format`
    );
  }

  let uploadBuffer = file.buffer;
  let sanitized = false;
  let dimensionsPx: { width: number; height: number } | undefined;

  if (format === "png") {
    dimensionsPx = parsePngDimensions(file.buffer);
  } else if (format === "pdf" || format === "ai") {
    assertPdfOrAiMagic(file.buffer, format);
  } else {
    const cleanSvg = sanitizeSvgContent(file.buffer.toString("utf8"));
    uploadBuffer = Buffer.from(cleanSvg, "utf8");
    sanitized = true;
  }

  const storagePath = `${userId}/${randomUUID()}.${format}`;
  const canonicalMime = CANONICAL_MIME_BY_FORMAT[format];
  const adminClient = getSupabaseAdminClient();

  const { error: uploadError } = await adminClient.storage
    .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
    .upload(storagePath, uploadBuffer, {
      contentType: canonicalMime,
      upsert: false,
    });

  if (uploadError) {
    throw new AppError(
      502,
      "ARTWORK_STORAGE_FAILED",
      `Failed to store uploaded artwork: ${uploadError.message}`
    );
  }

  const signedUrl = await createArtworkSignedUrl(storagePath);
  const baseFileName = path.basename(file.originalname).slice(0, 180) || `artwork.${format}`;

  return {
    storage_path: storagePath,
    file_name: baseFileName,
    format,
    mime_type: canonicalMime,
    size_bytes: uploadBuffer.length,
    sanitized,
    signed_url: signedUrl,
    ...(dimensionsPx !== undefined ? { dimensions_px: dimensionsPx } : {}),
  };
}

export const ARTWORK_SIGNED_URL_TTL_SECONDS = 300;

/**
 * Generates a short-lived signed URL (`<= 300s`) for an object inside `artwork-uploads`.
 */
export async function createArtworkSignedUrl(
  storagePath: string | null,
  expiresInSeconds = ARTWORK_SIGNED_URL_TTL_SECONDS
): Promise<string | null> {
  if (!storagePath) {
    return null;
  }

  const boundedTtlSeconds = Math.min(
    Math.max(Math.floor(expiresInSeconds), 1),
    ARTWORK_SIGNED_URL_TTL_SECONDS
  );

  const adminClient = getSupabaseAdminClient();
  const { data, error } = await adminClient.storage
    .from(env.SUPABASE_BUCKET_ARTWORK_UPLOADS)
    .createSignedUrl(storagePath, boundedTtlSeconds);

  if (error || !data?.signedUrl) {
    return null;
  }

  return data.signedUrl;
}
