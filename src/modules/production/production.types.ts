import type { DivisionSlug } from "../../contracts/domain";
import type { ProofMutationResult } from "../proofs/proofs.types";

export type ProductionFileType = "pdf" | "png" | "csv_batch_zip";

export interface ProductionFileDbRow {
  id: string;
  order_id: string;
  order_item_id: string;
  proof_version_id: string;
  file_type: ProductionFileType;
  storage_path: string;
  file_name: string;
  checksum_sha256: string;
  dpi: number | string;
  bleed_mm: number | string;
  row_index: number | null;
  generated_at: string;
}

export interface ProductionFileRecord {
  id: string;
  order_id: string;
  order_item_id: string;
  proof_version_id: string;
  file_type: ProductionFileType;
  storage_path: string;
  file_name: string;
  checksum_sha256: string;
  dpi: number;
  bleed_mm: number;
  row_index: number | null;
  generated_at: string;
}

export interface GeneratePrintFilesResult {
  order_id: string;
  order_number: string;
  generated_count: number;
  files: ProductionFileRecord[];
}

export interface CsvRowValidationError {
  row_number: number;
  csv_line: number;
  field: string;
  code: "REQUIRED_VALUE_MISSING" | "TEXT_OVERFLOW" | "FORMULA_INJECTION_BLOCKED";
  value_preview: string;
  message: string;
}

export interface CsvFittedFieldPreview {
  placeholder_key: string;
  value: string;
  resolved_font_size_pt: number;
  resolved_tracking_em: number;
  lines: string[];
  fits: boolean;
}

export interface CsvPreviewRow {
  row_number: number;
  values: Record<string, string>;
  fitted_fields: CsvFittedFieldPreview[];
}

export interface CsvValidatedBatchRow {
  row_number: number;
  values: Record<string, string>;
  fitted_fields: Record<string, CsvFittedFieldPreview>;
}

export interface CsvValidationSummary {
  headers: string[];
  total_rows: number;
  valid_row_count: number;
  invalid_row_count: number;
  sanitized_cells_count: number;
  valid_rows: CsvValidatedBatchRow[];
  sample_preview_rows: CsvPreviewRow[];
  errors: CsvRowValidationError[];
}

export interface CsvUploadResult {
  order_id: string;
  order_item_id: string;
  division_slug: DivisionSlug;
  csv_upload_path: string;
  total_rows: number;
  valid_row_count: number;
  invalid_row_count: number;
  sanitized_cells_count: number;
  skipped_invalid_rows: CsvRowValidationError[];
  sample_preview_rows: CsvPreviewRow[];
  proof_revision: ProofMutationResult;
}
