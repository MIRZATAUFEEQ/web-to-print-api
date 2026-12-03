import type {
  PlaceholderAlign,
  PlaceholderFieldType,
  PlaceholderRule,
  PricingFormulaType,
  ProductOrientation,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import type {
  AdminDivisionView,
  AdminProductView,
  CatalogDivision,
  CatalogFinishingOption,
  CatalogGalleryItem,
  CatalogMaterialOption,
  CatalogPricingTier,
  CatalogProductDivisionSummary,
  CatalogProductSummary,
  CatalogProductTemplate,
  TemplateCanvasConfig,
} from "./catalog.types";

export interface DivisionDbRow {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  description: string | null;
  default_dpi: number | string;
  default_bleed_mm: number | string;
  default_safe_margin_mm: number | string;
  supports_csv_merge: boolean;
  sort_order: number | string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductDbRow {
  id: string;
  division_id: string;
  slug: string;
  name: string;
  summary: string | null;
  pricing_formula_type: PricingFormulaType;
  min_width_mm: number | string;
  max_width_mm: number | string;
  min_height_mm: number | string;
  max_height_mm: number | string;
  default_width_mm: number | string;
  default_height_mm: number | string;
  allowed_orientations: unknown;
  materials: unknown;
  finishing_options: unknown;
  base_setup_fee: number | string;
  base_unit_rate: number | string;
  xero_account_code: string;
  xero_tax_type: string;
  is_active: boolean;
}

export interface PricingTierDbRow {
  id: string;
  product_id: string;
  min_qty: number | string;
  max_qty: number | string | null;
  discount_percent: number | string;
}

export interface ProductTemplateDbRow {
  id: string;
  product_id: string;
  name: string;
  preview_image_url: string | null;
  canvas_config: unknown;
  is_active: boolean;
}

export interface DesignPlaceholderDbRow {
  id: string;
  template_id: string;
  key: string;
  label: string;
  field_type: PlaceholderFieldType;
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
  align: PlaceholderAlign;
  font_family: string;
  default_color: string;
  required: boolean;
}

export interface GalleryItemDbRow {
  id: string;
  division_id: string;
  title: string;
  spec_caption: string;
  image_url: string;
  sort_order: number | string;
}

/** Converts Postgres integer/numeric JSON values safely into finite JavaScript numbers. */
export function toFiniteNumber(value: unknown, fieldName: string): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  throw new AppError(
    500,
    "CATALOG_DATA_INVALID",
    `Invalid numeric value persisted for field '${fieldName}'`
  );
}

/** Converts JSON string fields safely without unsafe object stringification. */
export function toRequiredString(value: unknown, fieldName: string): string {
  if (typeof value === "string") {
    return value;
  }
  throw new AppError(
    500,
    "CATALOG_DATA_INVALID",
    `Invalid string value persisted for field '${fieldName}'`
  );
}

export function normalizeOrientations(raw: unknown): ProductOrientation[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(
    (entry): entry is ProductOrientation =>
      entry === "portrait" ||
      entry === "landscape" ||
      entry === "square" ||
      entry === "custom"
  );
}

export function normalizeMaterials(raw: unknown): CatalogMaterialOption[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .filter((entry): entry is Record<string, unknown> => {
      return typeof entry === "object" && entry !== null;
    })
    .map((entry) => {
      const material: CatalogMaterialOption = {
        key: toRequiredString(entry.key, "materials.key"),
        label: toRequiredString(entry.label, "materials.label"),
        multiplier: toFiniteNumber(entry.multiplier, "materials.multiplier"),
        rate_per_100cm2: toFiniteNumber(
          entry.rate_per_100cm2,
          "materials.rate_per_100cm2"
        ),
      };
      if (entry.thickness_mm !== undefined && entry.thickness_mm !== null) {
        material.thickness_mm = toFiniteNumber(
          entry.thickness_mm,
          "materials.thickness_mm"
        );
      }
      return material;
    });
}

export function normalizeFinishingOptions(raw: unknown): CatalogFinishingOption[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .filter((entry): entry is Record<string, unknown> => {
      return typeof entry === "object" && entry !== null;
    })
    .map((entry) => ({
      key: toRequiredString(entry.key, "finishing_options.key"),
      label: toRequiredString(entry.label, "finishing_options.label"),
      unit_add: toFiniteNumber(entry.unit_add, "finishing_options.unit_add"),
      setup_add: toFiniteNumber(entry.setup_add, "finishing_options.setup_add"),
    }));
}

export function normalizeCanvasConfig(raw: unknown): TemplateCanvasConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  return raw as TemplateCanvasConfig;
}

export function toCatalogDivision(
  row: DivisionDbRow,
  productCount: number
): CatalogDivision {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    default_dpi: toFiniteNumber(row.default_dpi, "default_dpi"),
    default_bleed_mm: toFiniteNumber(row.default_bleed_mm, "default_bleed_mm"),
    default_safe_margin_mm: toFiniteNumber(
      row.default_safe_margin_mm,
      "default_safe_margin_mm"
    ),
    supports_csv_merge: row.supports_csv_merge,
    sort_order: toFiniteNumber(row.sort_order, "sort_order"),
    is_active: row.is_active,
    product_count: productCount,
  };
}

export function toAdminDivisionView(row: DivisionDbRow): AdminDivisionView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    default_dpi: toFiniteNumber(row.default_dpi, "default_dpi"),
    default_bleed_mm: toFiniteNumber(row.default_bleed_mm, "default_bleed_mm"),
    default_safe_margin_mm: toFiniteNumber(
      row.default_safe_margin_mm,
      "default_safe_margin_mm"
    ),
    supports_csv_merge: row.supports_csv_merge,
    sort_order: toFiniteNumber(row.sort_order, "sort_order"),
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toProductDivisionSummary(
  row: DivisionDbRow
): CatalogProductDivisionSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    default_dpi: toFiniteNumber(row.default_dpi, "default_dpi"),
    default_bleed_mm: toFiniteNumber(row.default_bleed_mm, "default_bleed_mm"),
    default_safe_margin_mm: toFiniteNumber(
      row.default_safe_margin_mm,
      "default_safe_margin_mm"
    ),
    supports_csv_merge: row.supports_csv_merge,
  };
}

export function toCatalogPricingTier(row: PricingTierDbRow): CatalogPricingTier {
  return {
    id: row.id,
    min_qty: toFiniteNumber(row.min_qty, "min_qty"),
    max_qty:
      row.max_qty === null ? null : toFiniteNumber(row.max_qty, "max_qty"),
    discount_percent: toFiniteNumber(row.discount_percent, "discount_percent"),
  };
}

export function toCatalogProductSummary(
  row: ProductDbRow,
  division: CatalogProductDivisionSummary,
  pricingTiers: CatalogPricingTier[]
): CatalogProductSummary {
  return {
    id: row.id,
    division_id: row.division_id,
    division,
    slug: row.slug,
    name: row.name,
    summary: row.summary,
    pricing_formula_type: row.pricing_formula_type,
    min_width_mm: toFiniteNumber(row.min_width_mm, "min_width_mm"),
    max_width_mm: toFiniteNumber(row.max_width_mm, "max_width_mm"),
    min_height_mm: toFiniteNumber(row.min_height_mm, "min_height_mm"),
    max_height_mm: toFiniteNumber(row.max_height_mm, "max_height_mm"),
    default_width_mm: toFiniteNumber(row.default_width_mm, "default_width_mm"),
    default_height_mm: toFiniteNumber(
      row.default_height_mm,
      "default_height_mm"
    ),
    allowed_orientations: normalizeOrientations(row.allowed_orientations),
    materials: normalizeMaterials(row.materials),
    finishing_options: normalizeFinishingOptions(row.finishing_options),
    base_setup_fee: toFiniteNumber(row.base_setup_fee, "base_setup_fee"),
    base_unit_rate: toFiniteNumber(row.base_unit_rate, "base_unit_rate"),
    pricing_tiers: pricingTiers,
    is_active: row.is_active,
  };
}

export function toAdminProductView(
  row: ProductDbRow,
  division: CatalogProductDivisionSummary,
  pricingTiers: CatalogPricingTier[]
): AdminProductView {
  return {
    ...toCatalogProductSummary(row, division, pricingTiers),
    xero_account_code: row.xero_account_code,
    xero_tax_type: row.xero_tax_type,
  };
}

export function toPlaceholderRule(row: DesignPlaceholderDbRow): PlaceholderRule {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    field_type: row.field_type,
    x_mm: toFiniteNumber(row.x_mm, "x_mm"),
    y_mm: toFiniteNumber(row.y_mm, "y_mm"),
    width_mm: toFiniteNumber(row.width_mm, "width_mm"),
    height_mm: toFiniteNumber(row.height_mm, "height_mm"),
    rotation_deg: toFiniteNumber(row.rotation_deg, "rotation_deg"),
    shrink_to_fit: row.shrink_to_fit,
    min_font_size_pt: toFiniteNumber(row.min_font_size_pt, "min_font_size_pt"),
    max_font_size_pt: toFiniteNumber(row.max_font_size_pt, "max_font_size_pt"),
    tracking_min_em: toFiniteNumber(row.tracking_min_em, "tracking_min_em"),
    tracking_max_em: toFiniteNumber(row.tracking_max_em, "tracking_max_em"),
    max_lines: toFiniteNumber(row.max_lines, "max_lines"),
    align: row.align,
    font_family: row.font_family,
    default_color: row.default_color,
    required: row.required,
  };
}

export function toCatalogTemplate(
  row: ProductTemplateDbRow,
  placeholders: PlaceholderRule[]
): CatalogProductTemplate {
  return {
    id: row.id,
    product_id: row.product_id,
    name: row.name,
    preview_image_url: row.preview_image_url,
    canvas_config: normalizeCanvasConfig(row.canvas_config),
    is_active: row.is_active,
    placeholders,
  };
}

export function toCatalogGalleryItem(
  row: GalleryItemDbRow,
  division: Pick<DivisionDbRow, "slug" | "name">
): CatalogGalleryItem {
  return {
    id: row.id,
    division_id: row.division_id,
    division_slug: division.slug,
    division_name: division.name,
    title: row.title,
    spec_caption: row.spec_caption,
    image_url: row.image_url,
    sort_order: toFiniteNumber(row.sort_order, "sort_order"),
  };
}
