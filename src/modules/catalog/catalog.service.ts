import type { PlaceholderRule } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { getSupabaseAnonClient } from "../../lib/supabase";
import {
  toCatalogDivision,
  toCatalogGalleryItem,
  toCatalogPricingTier,
  toCatalogProductSummary,
  toCatalogTemplate,
  toPlaceholderRule,
  toProductDivisionSummary,
  type DesignPlaceholderDbRow,
  type DivisionDbRow,
  type GalleryItemDbRow,
  type PricingTierDbRow,
  type ProductDbRow,
  type ProductTemplateDbRow,
} from "./catalog.mappers";
import type {
  CatalogPricingTier,
  GetProductDetailResponse,
  ListDivisionsResponse,
  ListGalleryResponse,
  ListProductsResponse,
} from "./catalog.types";

const DIVISION_SELECT_COLUMNS =
  "id, slug, name, tagline, description, default_dpi, default_bleed_mm, default_safe_margin_mm, supports_csv_merge, sort_order, is_active, created_at, updated_at";

const PRODUCT_SELECT_COLUMNS =
  "id, division_id, slug, name, summary, pricing_formula_type, min_width_mm, max_width_mm, min_height_mm, max_height_mm, default_width_mm, default_height_mm, allowed_orientations, materials, finishing_options, base_setup_fee, base_unit_rate, xero_account_code, xero_tax_type, is_active";

const PRICING_TIER_SELECT_COLUMNS =
  "id, product_id, min_qty, max_qty, discount_percent";

const TEMPLATE_SELECT_COLUMNS =
  "id, product_id, name, preview_image_url, canvas_config, is_active";

const PLACEHOLDER_SELECT_COLUMNS =
  "id, template_id, key, label, field_type, x_mm, y_mm, width_mm, height_mm, rotation_deg, shrink_to_fit, min_font_size_pt, max_font_size_pt, tracking_min_em, tracking_max_em, max_lines, align, font_family, default_color, required";

const GALLERY_SELECT_COLUMNS =
  "id, division_id, title, spec_caption, image_url, sort_order";

interface ProductDivisionIdRow {
  division_id: string;
}

/**
 * Lists all active print divisions ordered by `sort_order`, including active product counts.
 */
export async function listDivisions(): Promise<ListDivisionsResponse> {
  const supabase = getSupabaseAnonClient();

  const [divisionsRes, productsRes] = await Promise.all([
    supabase
      .from("divisions")
      .select(DIVISION_SELECT_COLUMNS)
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    supabase.from("products").select("division_id").eq("is_active", true),
  ]);

  if (divisionsRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load divisions"
    );
  }
  if (productsRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load product counts for divisions"
    );
  }

  const countByDivision = new Map<string, number>();
  for (const row of (productsRes.data ?? []) as ProductDivisionIdRow[]) {
    countByDivision.set(
      row.division_id,
      (countByDivision.get(row.division_id) ?? 0) + 1
    );
  }

  const items = ((divisionsRes.data ?? []) as DivisionDbRow[]).map((row) =>
    toCatalogDivision(row, countByDivision.get(row.id) ?? 0)
  );

  return {
    items,
    total: items.length,
  };
}

/**
 * Lists active parameter-driven products with dimension bounds, materials, finishing, and tiers.
 * Optionally filters by division slug.
 */
export async function listProducts(
  divisionSlug?: string
): Promise<ListProductsResponse> {
  const supabase = getSupabaseAnonClient();

  let divisionQuery = supabase
    .from("divisions")
    .select(DIVISION_SELECT_COLUMNS)
    .eq("is_active", true);

  if (divisionSlug) {
    divisionQuery = divisionQuery.eq("slug", divisionSlug);
  }

  const divisionsRes = await divisionQuery;
  if (divisionsRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load divisions");
  }

  const divisions = (divisionsRes.data ?? []) as DivisionDbRow[];
  if (divisions.length === 0) {
    return { items: [], total: 0 };
  }

  const divisionById = new Map<string, DivisionDbRow>();
  for (const division of divisions) {
    divisionById.set(division.id, division);
  }

  const productsRes = await supabase
    .from("products")
    .select(PRODUCT_SELECT_COLUMNS)
    .eq("is_active", true)
    .in("division_id", Array.from(divisionById.keys()))
    .order("name", { ascending: true });

  if (productsRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load products");
  }

  const products = (productsRes.data ?? []) as ProductDbRow[];
  if (products.length === 0) {
    return { items: [], total: 0 };
  }

  const productIds = products.map((product) => product.id);
  const tiersRes = await supabase
    .from("pricing_tiers")
    .select(PRICING_TIER_SELECT_COLUMNS)
    .in("product_id", productIds)
    .order("min_qty", { ascending: true });

  if (tiersRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load product pricing tiers"
    );
  }

  const tiersByProduct = new Map<string, CatalogPricingTier[]>();
  for (const tierRow of (tiersRes.data ?? []) as PricingTierDbRow[]) {
    const existing = tiersByProduct.get(tierRow.product_id) ?? [];
    existing.push(toCatalogPricingTier(tierRow));
    tiersByProduct.set(tierRow.product_id, existing);
  }

  const items = products.map((product) => {
    const division = divisionById.get(product.division_id);
    if (!division) {
      throw new AppError(
        500,
        "CATALOG_DATA_INVALID",
        "Product references an unavailable division"
      );
    }
    return toCatalogProductSummary(
      product,
      toProductDivisionSummary(division),
      tiersByProduct.get(product.id) ?? []
    );
  });

  return {
    items,
    total: items.length,
  };
}

/**
 * Fetches full product schema by `slug`, including parameter bounds, tiers, templates, and placeholder rules.
 */
export async function getProductBySlug(
  slug: string
): Promise<GetProductDetailResponse> {
  const supabase = getSupabaseAnonClient();

  const productRes = await supabase
    .from("products")
    .select(PRODUCT_SELECT_COLUMNS)
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle<ProductDbRow>();

  if (productRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load product");
  }

  if (!productRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", `Product '${slug}' was not found`);
  }

  const product = productRes.data;

  const [divisionRes, tiersRes, templatesRes] = await Promise.all([
    supabase
      .from("divisions")
      .select(DIVISION_SELECT_COLUMNS)
      .eq("id", product.division_id)
      .eq("is_active", true)
      .maybeSingle<DivisionDbRow>(),
    supabase
      .from("pricing_tiers")
      .select(PRICING_TIER_SELECT_COLUMNS)
      .eq("product_id", product.id)
      .order("min_qty", { ascending: true }),
    supabase
      .from("product_templates")
      .select(TEMPLATE_SELECT_COLUMNS)
      .eq("product_id", product.id)
      .eq("is_active", true)
      .order("name", { ascending: true }),
  ]);

  if (divisionRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load product division"
    );
  }
  if (!divisionRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", `Product '${slug}' was not found`);
  }
  if (tiersRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load product pricing tiers"
    );
  }
  if (templatesRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load product templates"
    );
  }

  const templateRows = (templatesRes.data ?? []) as ProductTemplateDbRow[];
  const placeholdersByTemplate = new Map<string, PlaceholderRule[]>();

  if (templateRows.length > 0) {
    const placeholdersRes = await supabase
      .from("design_placeholders")
      .select(PLACEHOLDER_SELECT_COLUMNS)
      .in(
        "template_id",
        templateRows.map((template) => template.id)
      )
      .order("required", { ascending: false })
      .order("key", { ascending: true });

    if (placeholdersRes.error) {
      throw new AppError(
        500,
        "CATALOG_QUERY_FAILED",
        "Failed to load template placeholder rules"
      );
    }

    for (const placeholderRow of (placeholdersRes.data ??
      []) as DesignPlaceholderDbRow[]) {
      const existing = placeholdersByTemplate.get(placeholderRow.template_id) ?? [];
      existing.push(toPlaceholderRule(placeholderRow));
      placeholdersByTemplate.set(placeholderRow.template_id, existing);
    }
  }

  const pricingTiers = ((tiersRes.data ?? []) as PricingTierDbRow[]).map(
    toCatalogPricingTier
  );
  const templates = templateRows.map((template) =>
    toCatalogTemplate(template, placeholdersByTemplate.get(template.id) ?? [])
  );

  return {
    product: {
      ...toCatalogProductSummary(
        product,
        toProductDivisionSummary(divisionRes.data),
        pricingTiers
      ),
      templates,
    },
  };
}

/**
 * Lists published live-work gallery showcase items ordered by `sort_order`.
 * Optionally filters by active division slug.
 */
export async function listGalleryItems(
  divisionSlug?: string
): Promise<ListGalleryResponse> {
  const supabase = getSupabaseAnonClient();

  let divisionQuery = supabase
    .from("divisions")
    .select(DIVISION_SELECT_COLUMNS)
    .eq("is_active", true);

  if (divisionSlug) {
    divisionQuery = divisionQuery.eq("slug", divisionSlug);
  }

  const divisionsRes = await divisionQuery;
  if (divisionsRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load gallery divisions"
    );
  }

  const divisions = (divisionsRes.data ?? []) as DivisionDbRow[];
  if (divisions.length === 0) {
    return { items: [], total: 0 };
  }

  const divisionById = new Map<string, DivisionDbRow>();
  for (const division of divisions) {
    divisionById.set(division.id, division);
  }

  const galleryRes = await supabase
    .from("gallery_items")
    .select(GALLERY_SELECT_COLUMNS)
    .eq("is_published", true)
    .in("division_id", Array.from(divisionById.keys()))
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (galleryRes.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to load gallery items"
    );
  }

  const items = ((galleryRes.data ?? []) as GalleryItemDbRow[]).map((row) => {
    const division = divisionById.get(row.division_id);
    if (!division) {
      throw new AppError(
        500,
        "CATALOG_DATA_INVALID",
        "Gallery item references an unavailable division"
      );
    }
    return toCatalogGalleryItem(row, division);
  });

  return {
    items,
    total: items.length,
  };
}
