/**
 * Canonical shared domain contracts for Digital Heroes Web-to-Print Platform.
 * Mirrored identically in web-to-print-frontend/src/types/domain.ts.
 */

export const USER_ROLES = ["public", "customer", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ORG_ROLES = ["owner", "buyer", "viewer"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const DIVISION_SLUGS = [
  "labels_stickers",
  "race_event_numbers",
  "mtb_boards",
  "stamps",
  "trophies",
  "laser_cut_work",
] as const;
export type DivisionSlug = (typeof DIVISION_SLUGS)[number];

export const ORDER_STAGES = [
  "quote",
  "order",
  "artwork",
  "proof",
  "production",
  "completed",
] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];

export const PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "failed",
  "refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PROOF_STATUSES = [
  "pending_review",
  "changes_requested",
  "approved",
  "superseded",
] as const;
export type ProofStatus = (typeof PROOF_STATUSES)[number];

export const PRICING_FORMULA_TYPES = [
  "area_tiered",
  "unit_tiered",
  "engraving_plate",
  "cut_perimeter_area",
] as const;
export type PricingFormulaType = (typeof PRICING_FORMULA_TYPES)[number];

export const PRODUCT_ORIENTATIONS = [
  "portrait",
  "landscape",
  "square",
  "custom",
] as const;
export type ProductOrientation = (typeof PRODUCT_ORIENTATIONS)[number];

export const PLACEHOLDER_FIELD_TYPES = [
  "text",
  "logo",
  "variable_text",
] as const;
export type PlaceholderFieldType = (typeof PLACEHOLDER_FIELD_TYPES)[number];

export const PLACEHOLDER_ALIGNMENTS = ["left", "center", "right"] as const;
export type PlaceholderAlign = (typeof PLACEHOLDER_ALIGNMENTS)[number];

/**
 * Per-placeholder printable bounds and typography fitting constraints.
 */
export interface PlaceholderRule {
  id: string;
  key: string;
  label: string;
  field_type: PlaceholderFieldType;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  height_mm: number;
  rotation_deg: number;
  shrink_to_fit: boolean;
  min_font_size_pt: number;
  max_font_size_pt: number;
  tracking_min_em: number;
  tracking_max_em: number;
  max_lines: number;
  align: PlaceholderAlign;
  font_family: string;
  default_color: string;
  required: boolean;
}

/**
 * Request payload for authoritative server-side instant price calculation.
 */
export interface PricingRequest {
  product_id?: string | undefined;
  product_slug?: string | undefined;
  width_mm: number;
  height_mm: number;
  orientation: ProductOrientation;
  material_key: string;
  finishing_keys: string[];
  quantity: number;
}

export interface AppliedDiscountTier {
  min_qty: number;
  max_qty: number | null;
  discount_percent: number;
}

/**
 * Authoritative server pricing response with net, discount, VAT, and gross totals.
 */
export interface PricingBreakdown {
  currency: string;
  quantity: number;
  unit_price_net: number;
  subtotal_net: number;
  discount_percent: number;
  discount_amount: number;
  net_after_discount: number;
  vat_rate: number;
  vat_amount: number;
  total_gross: number;
  effective_unit_gross: number;
  applied_tier: AppliedDiscountTier | null;
}

export type DesignerElementType = "text" | "variable_text" | "logo";

export interface DesignerElement {
  id: string;
  type: DesignerElementType;
  placeholder_key?: string | undefined;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  height_mm: number;
  rotation_deg: number;
  text?: string | undefined;
  font_family?: string | undefined;
  font_size_pt?: number | undefined;
  tracking_em?: number | undefined;
  color?: string | undefined;
  align?: PlaceholderAlign | undefined;
  asset_path?: string | undefined;
  locked?: boolean | undefined;
}

/**
 * Serializable in-browser designer document persisted to saved_designs and proof snapshots.
 */
export interface DesignerDocument {
  version: 1;
  product_id: string;
  template_id: string | null;
  width_mm: number;
  height_mm: number;
  bleed_mm: number;
  safe_margin_mm: number;
  elements: DesignerElement[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface HealthResponse {
  status: "ok";
  version: "v1";
  timestamp: string;
}
