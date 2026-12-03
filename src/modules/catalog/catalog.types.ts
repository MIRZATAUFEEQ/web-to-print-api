import type {
  PlaceholderRule,
  PricingFormulaType,
  ProductOrientation,
} from "../../contracts/domain";

/** Material option stored on a parameter-driven product (`products.materials`). */
export interface CatalogMaterialOption {
  key: string;
  label: string;
  multiplier: number;
  rate_per_100cm2: number;
  thickness_mm?: number | undefined;
}

/** Finishing add-on option stored on a parameter-driven product (`products.finishing_options`). */
export interface CatalogFinishingOption {
  key: string;
  label: string;
  unit_add: number;
  setup_add: number;
}

/** Automatic quantity discount tier (`pricing_tiers`). */
export interface CatalogPricingTier {
  id: string;
  min_qty: number;
  max_qty: number | null;
  discount_percent: number;
}

/** Public division summary returned by `GET /api/v1/divisions`. */
export interface CatalogDivision {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  default_dpi: number;
  default_bleed_mm: number;
  default_safe_margin_mm: number;
  supports_csv_merge: boolean;
  sort_order: number;
  is_active: boolean;
  product_count: number;
}

/** Embedded division specs included inside product responses. */
export interface CatalogProductDivisionSummary {
  id: string;
  slug: string;
  name: string;
  default_dpi: number;
  default_bleed_mm: number;
  default_safe_margin_mm: number;
  supports_csv_merge: boolean;
}

/** Parameter-driven product summary returned by `GET /api/v1/products`. */
export interface CatalogProductSummary {
  id: string;
  division_id: string;
  division: CatalogProductDivisionSummary;
  slug: string;
  name: string;
  summary: string | null;
  pricing_formula_type: PricingFormulaType;
  min_width_mm: number;
  max_width_mm: number;
  min_height_mm: number;
  max_height_mm: number;
  default_width_mm: number;
  default_height_mm: number;
  allowed_orientations: ProductOrientation[];
  materials: CatalogMaterialOption[];
  finishing_options: CatalogFinishingOption[];
  base_setup_fee: number;
  base_unit_rate: number;
  pricing_tiers: CatalogPricingTier[];
  is_active: boolean;
}

/** Printable geometry & styling configuration on a product template (`product_templates.canvas_config`). */
export interface TemplateCanvasConfig {
  bleed_mm?: number | undefined;
  safe_margin_mm?: number | undefined;
  dpi?: number | undefined;
  background_color?: string | undefined;
  [key: string]: unknown;
}

/** Template plus per-placeholder fitting constraints returned by `GET /api/v1/products/:slug`. */
export interface CatalogProductTemplate {
  id: string;
  product_id: string;
  name: string;
  preview_image_url: string | null;
  canvas_config: TemplateCanvasConfig;
  is_active: boolean;
  placeholders: PlaceholderRule[];
}

/** Full product detail including templates and placeholder fitting rules. */
export interface CatalogProductDetail extends CatalogProductSummary {
  templates: CatalogProductTemplate[];
}

/** Published gallery showcase entry returned by `GET /api/v1/gallery`. */
export interface CatalogGalleryItem {
  id: string;
  division_id: string;
  division_slug: string;
  division_name: string;
  title: string;
  spec_caption: string;
  image_url: string;
  sort_order: number;
}

/** Admin view of a product including Xero accounting mapping fields. */
export interface AdminProductView extends CatalogProductSummary {
  xero_account_code: string;
  xero_tax_type: string;
}

/** Admin view of a division record. */
export interface AdminDivisionView {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  default_dpi: number;
  default_bleed_mm: number;
  default_safe_margin_mm: number;
  supports_csv_merge: boolean;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ListDivisionsResponse {
  items: CatalogDivision[];
  total: number;
}

export interface ListProductsResponse {
  items: CatalogProductSummary[];
  total: number;
}

export interface GetProductDetailResponse {
  product: CatalogProductDetail;
}

export interface ListGalleryResponse {
  items: CatalogGalleryItem[];
  total: number;
}
