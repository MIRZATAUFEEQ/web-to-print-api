import { z } from "zod";
import { AppError } from "../../lib/errors";
import { getSupabaseAdminClient } from "../../lib/supabase";
import {
  toAdminDivisionView,
  toAdminProductView,
  toCatalogPricingTier,
  toCatalogTemplate,
  toFiniteNumber,
  toPlaceholderRule,
  toProductDivisionSummary,
  type DesignPlaceholderDbRow,
  type DivisionDbRow,
  type PricingTierDbRow,
  type ProductDbRow,
  type ProductTemplateDbRow,
} from "./catalog.mappers";
import {
  validateDimensionBounds,
  type CreateDivisionInput,
  type CreateProductInput,
  type CreateTemplateInput,
  type UpdateDivisionInput,
  type UpdateProductInput,
} from "./catalog.schemas";
import type {
  AdminDivisionView,
  AdminProductView,
  CatalogPricingTier,
  CatalogProductTemplate,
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

function mapDbConflictOrThrow(
  pgError: { code?: string; message?: string },
  duplicateMessage: string,
  fallbackMessage: string
): never {
  if (pgError.code === "23505") {
    throw new AppError(409, "SLUG_ALREADY_EXISTS", duplicateMessage);
  }
  if (pgError.code === "23503") {
    throw new AppError(400, "FOREIGN_KEY_VIOLATION", fallbackMessage);
  }
  throw new AppError(500, "CATALOG_MUTATION_FAILED", fallbackMessage);
}

async function resolveDivisionRow(params: {
  divisionId?: string | undefined;
  divisionSlug?: string | undefined;
}): Promise<DivisionDbRow> {
  const adminClient = getSupabaseAdminClient();

  let query = adminClient.from("divisions").select(DIVISION_SELECT_COLUMNS);
  if (params.divisionId) {
    query = query.eq("id", params.divisionId);
  } else if (params.divisionSlug) {
    query = query.eq("slug", params.divisionSlug);
  } else {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Either division_id or division_slug is required"
    );
  }

  const res = await query.maybeSingle<DivisionDbRow>();
  if (res.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to resolve target division"
    );
  }
  if (!res.data) {
    throw new AppError(404, "DIVISION_NOT_FOUND", "Target division was not found");
  }

  if (
    params.divisionId &&
    params.divisionSlug &&
    res.data.slug !== params.divisionSlug
  ) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Provided division_id and division_slug do not match"
    );
  }

  return res.data;
}

async function resolveProductRow(params: {
  productId?: string | undefined;
  productSlug?: string | undefined;
}): Promise<ProductDbRow> {
  const adminClient = getSupabaseAdminClient();

  let query = adminClient.from("products").select(PRODUCT_SELECT_COLUMNS);
  if (params.productId) {
    query = query.eq("id", params.productId);
  } else if (params.productSlug) {
    query = query.eq("slug", params.productSlug);
  } else {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Either product_id or product_slug is required"
    );
  }

  const res = await query.maybeSingle<ProductDbRow>();
  if (res.error) {
    throw new AppError(
      500,
      "CATALOG_QUERY_FAILED",
      "Failed to resolve target product"
    );
  }
  if (!res.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Target product was not found");
  }

  if (
    params.productId &&
    params.productSlug &&
    res.data.slug !== params.productSlug
  ) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Provided product_id and product_slug do not match"
    );
  }

  return res.data;
}

/**
 * Creates a new print division (`POST /api/v1/admin/divisions`) without schema changes.
 */
export async function createDivision(
  input: CreateDivisionInput
): Promise<AdminDivisionView> {
  const adminClient = getSupabaseAdminClient();

  const insertPayload = {
    slug: input.slug,
    name: input.name,
    tagline: input.tagline ?? null,
    description: input.description ?? null,
    default_dpi: input.default_dpi,
    default_bleed_mm: input.default_bleed_mm,
    default_safe_margin_mm: input.default_safe_margin_mm,
    supports_csv_merge: input.supports_csv_merge ?? false,
    sort_order: input.sort_order ?? 100,
    is_active: input.is_active ?? true,
  };

  const res = await adminClient
    .from("divisions")
    .insert(insertPayload)
    .select(DIVISION_SELECT_COLUMNS)
    .single<DivisionDbRow>();

  if (res.error) {
    mapDbConflictOrThrow(
      res.error,
      `Division slug '${input.slug}' already exists`,
      "Failed to create division"
    );
  }

  return toAdminDivisionView(res.data);
}

/**
 * Updates an existing print division (`PATCH /api/v1/admin/divisions/:id`).
 */
export async function updateDivision(
  id: string,
  input: UpdateDivisionInput
): Promise<AdminDivisionView> {
  const adminClient = getSupabaseAdminClient();

  const updatePayload: Record<string, unknown> = {};
  if (input.slug !== undefined) updatePayload.slug = input.slug;
  if (input.name !== undefined) updatePayload.name = input.name;
  if (input.tagline !== undefined) updatePayload.tagline = input.tagline;
  if (input.description !== undefined) updatePayload.description = input.description;
  if (input.default_dpi !== undefined) updatePayload.default_dpi = input.default_dpi;
  if (input.default_bleed_mm !== undefined) {
    updatePayload.default_bleed_mm = input.default_bleed_mm;
  }
  if (input.default_safe_margin_mm !== undefined) {
    updatePayload.default_safe_margin_mm = input.default_safe_margin_mm;
  }
  if (input.supports_csv_merge !== undefined) {
    updatePayload.supports_csv_merge = input.supports_csv_merge;
  }
  if (input.sort_order !== undefined) updatePayload.sort_order = input.sort_order;
  if (input.is_active !== undefined) updatePayload.is_active = input.is_active;

  const res = await adminClient
    .from("divisions")
    .update(updatePayload)
    .eq("id", id)
    .select(DIVISION_SELECT_COLUMNS)
    .maybeSingle<DivisionDbRow>();

  if (res.error) {
    mapDbConflictOrThrow(
      res.error,
      "Division slug already exists",
      "Failed to update division"
    );
  }

  if (!res.data) {
    throw new AppError(404, "DIVISION_NOT_FOUND", `Division '${id}' was not found`);
  }

  return toAdminDivisionView(res.data);
}

/**
 * Creates a parameter-driven, SKU-less product (`POST /api/v1/admin/products`)
 * and optional volume discount tiers.
 */
export async function createProduct(
  input: CreateProductInput
): Promise<AdminProductView> {
  const adminClient = getSupabaseAdminClient();
  const division = await resolveDivisionRow({
    divisionId: input.division_id,
    divisionSlug: input.division_slug,
  });

  const insertPayload = {
    division_id: division.id,
    slug: input.slug,
    name: input.name,
    summary: input.summary ?? null,
    pricing_formula_type: input.pricing_formula_type,
    min_width_mm: input.min_width_mm,
    max_width_mm: input.max_width_mm,
    min_height_mm: input.min_height_mm,
    max_height_mm: input.max_height_mm,
    default_width_mm: input.default_width_mm,
    default_height_mm: input.default_height_mm,
    allowed_orientations: input.allowed_orientations,
    materials: input.materials,
    finishing_options: input.finishing_options ?? [],
    base_setup_fee: input.base_setup_fee,
    base_unit_rate: input.base_unit_rate,
    xero_account_code: input.xero_account_code ?? "200",
    xero_tax_type: input.xero_tax_type ?? "OUTPUT2",
    is_active: input.is_active ?? true,
  };

  const productRes = await adminClient
    .from("products")
    .insert(insertPayload)
    .select(PRODUCT_SELECT_COLUMNS)
    .single<ProductDbRow>();

  if (productRes.error) {
    mapDbConflictOrThrow(
      productRes.error,
      `Product slug '${input.slug}' already exists`,
      "Failed to create product"
    );
  }

  const createdProduct = productRes.data;
  let createdTiers: CatalogPricingTier[] = [];

  if (input.pricing_tiers && input.pricing_tiers.length > 0) {
    const tiersRes = await adminClient
      .from("pricing_tiers")
      .insert(
        input.pricing_tiers.map((tier) => ({
          product_id: createdProduct.id,
          min_qty: tier.min_qty,
          max_qty: tier.max_qty ?? null,
          discount_percent: tier.discount_percent,
        }))
      )
      .select(PRICING_TIER_SELECT_COLUMNS);

    if (tiersRes.error) {
      // Roll back the product row so partial product definitions are not left behind.
      await adminClient.from("products").delete().eq("id", createdProduct.id);
      throw new AppError(
        500,
        "CATALOG_MUTATION_FAILED",
        "Failed to create pricing tiers for product"
      );
    }

    createdTiers = ((tiersRes.data ?? []) as PricingTierDbRow[])
      .map(toCatalogPricingTier)
      .sort((a, b) => a.min_qty - b.min_qty);
  }

  return toAdminProductView(
    createdProduct,
    toProductDivisionSummary(division),
    createdTiers
  );
}

/**
 * Validates merged parameter bounds before saving a partial product update,
 * converting DB CHECK violations into clear field-level `400 VALIDATION_ERROR` responses.
 */
function assertMergedBoundsValid(
  existing: ProductDbRow,
  patch: UpdateProductInput
): void {
  const merged = {
    min_width_mm:
      patch.min_width_mm ?? toFiniteNumber(existing.min_width_mm, "min_width_mm"),
    max_width_mm:
      patch.max_width_mm ?? toFiniteNumber(existing.max_width_mm, "max_width_mm"),
    min_height_mm:
      patch.min_height_mm ??
      toFiniteNumber(existing.min_height_mm, "min_height_mm"),
    max_height_mm:
      patch.max_height_mm ??
      toFiniteNumber(existing.max_height_mm, "max_height_mm"),
    default_width_mm:
      patch.default_width_mm ??
      toFiniteNumber(existing.default_width_mm, "default_width_mm"),
    default_height_mm:
      patch.default_height_mm ??
      toFiniteNumber(existing.default_height_mm, "default_height_mm"),
  };

  const boundsCheckSchema = z.object({
    min_width_mm: z.number(),
    max_width_mm: z.number(),
    min_height_mm: z.number(),
    max_height_mm: z.number(),
    default_width_mm: z.number(),
    default_height_mm: z.number(),
  }).superRefine(validateDimensionBounds);

  boundsCheckSchema.parse(merged);
}

/**
 * Updates a parameter-driven product (`PATCH /api/v1/admin/products/:id`)
 * and optionally replaces its volume discount tiers.
 */
export async function updateProduct(
  id: string,
  input: UpdateProductInput
): Promise<AdminProductView> {
  const adminClient = getSupabaseAdminClient();

  const existingRes = await adminClient
    .from("products")
    .select(PRODUCT_SELECT_COLUMNS)
    .eq("id", id)
    .maybeSingle<ProductDbRow>();

  if (existingRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load product");
  }
  if (!existingRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", `Product '${id}' was not found`);
  }

  const existingProduct = existingRes.data;
  assertMergedBoundsValid(existingProduct, input);

  const targetDivision =
    input.division_id !== undefined || input.division_slug !== undefined
      ? await resolveDivisionRow({
          divisionId: input.division_id,
          divisionSlug: input.division_slug,
        })
      : await resolveDivisionRow({ divisionId: existingProduct.division_id });

  const updatePayload: Record<string, unknown> = {};
  if (input.division_id !== undefined || input.division_slug !== undefined) {
    updatePayload.division_id = targetDivision.id;
  }
  if (input.slug !== undefined) updatePayload.slug = input.slug;
  if (input.name !== undefined) updatePayload.name = input.name;
  if (input.summary !== undefined) updatePayload.summary = input.summary;
  if (input.pricing_formula_type !== undefined) {
    updatePayload.pricing_formula_type = input.pricing_formula_type;
  }
  if (input.min_width_mm !== undefined) {
    updatePayload.min_width_mm = input.min_width_mm;
  }
  if (input.max_width_mm !== undefined) {
    updatePayload.max_width_mm = input.max_width_mm;
  }
  if (input.min_height_mm !== undefined) {
    updatePayload.min_height_mm = input.min_height_mm;
  }
  if (input.max_height_mm !== undefined) {
    updatePayload.max_height_mm = input.max_height_mm;
  }
  if (input.default_width_mm !== undefined) {
    updatePayload.default_width_mm = input.default_width_mm;
  }
  if (input.default_height_mm !== undefined) {
    updatePayload.default_height_mm = input.default_height_mm;
  }
  if (input.allowed_orientations !== undefined) {
    updatePayload.allowed_orientations = input.allowed_orientations;
  }
  if (input.materials !== undefined) updatePayload.materials = input.materials;
  if (input.finishing_options !== undefined) {
    updatePayload.finishing_options = input.finishing_options;
  }
  if (input.base_setup_fee !== undefined) {
    updatePayload.base_setup_fee = input.base_setup_fee;
  }
  if (input.base_unit_rate !== undefined) {
    updatePayload.base_unit_rate = input.base_unit_rate;
  }
  if (input.xero_account_code !== undefined) {
    updatePayload.xero_account_code = input.xero_account_code;
  }
  if (input.xero_tax_type !== undefined) {
    updatePayload.xero_tax_type = input.xero_tax_type;
  }
  if (input.is_active !== undefined) updatePayload.is_active = input.is_active;

  let updatedProduct = existingProduct;
  if (Object.keys(updatePayload).length > 0) {
    const updateRes = await adminClient
      .from("products")
      .update(updatePayload)
      .eq("id", id)
      .select(PRODUCT_SELECT_COLUMNS)
      .single<ProductDbRow>();

    if (updateRes.error) {
      mapDbConflictOrThrow(
        updateRes.error,
        "Product slug already exists",
        "Failed to update product"
      );
    }
    updatedProduct = updateRes.data;
  }

  let tiers: CatalogPricingTier[];
  if (input.pricing_tiers !== undefined) {
    const previousTiersRes = await adminClient
      .from("pricing_tiers")
      .select(PRICING_TIER_SELECT_COLUMNS)
      .eq("product_id", id);

    if (previousTiersRes.error) {
      throw new AppError(
        500,
        "CATALOG_QUERY_FAILED",
        "Failed to inspect existing pricing tiers"
      );
    }

    const previousTiers = (previousTiersRes.data ?? []) as PricingTierDbRow[];
    const deleteRes = await adminClient
      .from("pricing_tiers")
      .delete()
      .eq("product_id", id);

    if (deleteRes.error) {
      throw new AppError(
        500,
        "CATALOG_MUTATION_FAILED",
        "Failed to replace product pricing tiers"
      );
    }

    if (input.pricing_tiers.length === 0) {
      tiers = [];
    } else {
      const insertTiersRes = await adminClient
        .from("pricing_tiers")
        .insert(
          input.pricing_tiers.map((tier) => ({
            product_id: id,
            min_qty: tier.min_qty,
            max_qty: tier.max_qty ?? null,
            discount_percent: tier.discount_percent,
          }))
        )
        .select(PRICING_TIER_SELECT_COLUMNS);

      if (insertTiersRes.error) {
        if (previousTiers.length > 0) {
          await adminClient.from("pricing_tiers").insert(
            previousTiers.map((tier) => ({
              id: tier.id,
              product_id: tier.product_id,
              min_qty: tier.min_qty,
              max_qty: tier.max_qty,
              discount_percent: tier.discount_percent,
            }))
          );
        }
        throw new AppError(
          500,
          "CATALOG_MUTATION_FAILED",
          "Failed to insert updated pricing tiers"
        );
      }

      tiers = ((insertTiersRes.data ?? []) as PricingTierDbRow[])
        .map(toCatalogPricingTier)
        .sort((a, b) => a.min_qty - b.min_qty);
    }
  } else {
    const currentTiersRes = await adminClient
      .from("pricing_tiers")
      .select(PRICING_TIER_SELECT_COLUMNS)
      .eq("product_id", id)
      .order("min_qty", { ascending: true });

    if (currentTiersRes.error) {
      throw new AppError(
        500,
        "CATALOG_QUERY_FAILED",
        "Failed to load product pricing tiers"
      );
    }

    tiers = ((currentTiersRes.data ?? []) as PricingTierDbRow[]).map(
      toCatalogPricingTier
    );
  }

  return toAdminProductView(
    updatedProduct,
    toProductDivisionSummary(targetDivision),
    tiers
  );
}

/**
 * Creates a reusable design template with nested placeholder fitting rules (`POST /api/v1/admin/templates`).
 */
export async function createTemplate(
  input: CreateTemplateInput
): Promise<CatalogProductTemplate> {
  const adminClient = getSupabaseAdminClient();
  const product = await resolveProductRow({
    productId: input.product_id,
    productSlug: input.product_slug,
  });

  const templateInsertPayload = {
    product_id: product.id,
    name: input.name,
    preview_image_url: input.preview_image_url ?? null,
    canvas_config: input.canvas_config ?? {},
    is_active: input.is_active ?? true,
  };

  const templateRes = await adminClient
    .from("product_templates")
    .insert(templateInsertPayload)
    .select(TEMPLATE_SELECT_COLUMNS)
    .single<ProductTemplateDbRow>();

  if (templateRes.error) {
    throw new AppError(
      500,
      "CATALOG_MUTATION_FAILED",
      "Failed to create product template"
    );
  }

  const createdTemplate = templateRes.data;

  const placeholdersRes = await adminClient
    .from("design_placeholders")
    .insert(
      input.placeholders.map((placeholder) => ({
        template_id: createdTemplate.id,
        key: placeholder.key,
        label: placeholder.label,
        field_type: placeholder.field_type,
        x_mm: placeholder.x_mm,
        y_mm: placeholder.y_mm,
        width_mm: placeholder.width_mm,
        height_mm: placeholder.height_mm,
        rotation_deg: placeholder.rotation_deg ?? 0,
        shrink_to_fit: placeholder.shrink_to_fit ?? true,
        min_font_size_pt: placeholder.min_font_size_pt,
        max_font_size_pt: placeholder.max_font_size_pt,
        tracking_min_em: placeholder.tracking_min_em ?? -0.05,
        tracking_max_em: placeholder.tracking_max_em ?? 0.1,
        max_lines: placeholder.max_lines ?? 1,
        align: placeholder.align ?? "center",
        font_family: placeholder.font_family ?? "Space Grotesk",
        default_color: placeholder.default_color ?? "#141413",
        required: placeholder.required ?? false,
      }))
    )
    .select(PLACEHOLDER_SELECT_COLUMNS);

  if (placeholdersRes.error) {
    await adminClient
      .from("product_templates")
      .delete()
      .eq("id", createdTemplate.id);
    throw new AppError(
      500,
      "CATALOG_MUTATION_FAILED",
      "Failed to create placeholder fitting rules for template"
    );
  }

  const placeholders = (
    (placeholdersRes.data ?? []) as DesignPlaceholderDbRow[]
  ).map(toPlaceholderRule);

  return toCatalogTemplate(createdTemplate, placeholders);
}
