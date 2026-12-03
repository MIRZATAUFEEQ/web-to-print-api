import type {
  DesignerDocument,
  ProductOrientation,
} from "../../contracts/domain";
import type { PrintableSafeBoundsMm } from "./bounds-validator";
import type { FitPlaceholderResult } from "./fitting.service";

export type ArtworkFormat = "pdf" | "svg" | "ai" | "png";

export interface SavedDesignConfiguration {
  width_mm: number;
  height_mm: number;
  orientation: ProductOrientation;
  material_key: string;
  finishing_keys: string[];
  quantity: number;
}

export interface UploadedArtworkResult {
  storage_path: string;
  file_name: string;
  format: ArtworkFormat;
  mime_type: string;
  size_bytes: number;
  sanitized: boolean;
  signed_url: string | null;
  dimensions_px?: {
    width: number;
    height: number;
  } | undefined;
}

export interface ProofPreviewResult {
  preview_svg: string;
  preview_png_data_url?: string | undefined;
  format: "svg" | "svg+png";
  trim_mm: {
    width: number;
    height: number;
  };
  bleed_mm: number;
  safe_margin_mm: number;
  safe_bounds_mm: PrintableSafeBoundsMm;
  fitted_placeholders: Record<string, FitPlaceholderResult>;
  uploaded_artwork_signed_url: string | null;
}

export interface SavedDesignView {
  id: string;
  customer_id: string;
  organization_id: string | null;
  product_id: string;
  template_id: string | null;
  name: string;
  configuration: SavedDesignConfiguration;
  design_json: DesignerDocument;
  uploaded_artwork_path: string | null;
  uploaded_artwork_signed_url: string | null;
  preview_image_path: string | null;
  preview_image_signed_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface SavedDesignDbRow {
  id: string;
  customer_id: string;
  organization_id: string | null;
  product_id: string;
  template_id: string | null;
  name: string;
  configuration: unknown;
  design_json: unknown;
  uploaded_artwork_path: string | null;
  preview_image_path: string | null;
  created_at: string;
  updated_at: string;
}
