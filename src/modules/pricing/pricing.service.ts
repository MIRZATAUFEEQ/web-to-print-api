import type {
  AppliedDiscountTier,
  PricingBreakdown,
  PricingFormulaType,
  ProductOrientation,
} from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { getSupabaseAnonClient } from "../../lib/supabase";
import {
  toCatalogPricingTier,
  toCatalogProductSummary,
  toFiniteNumber,
  toProductDivisionSummary,
  type DivisionDbRow,
  type PricingTierDbRow,
  type ProductDbRow,
} from "../catalog/catalog.mappers";
import type {
  CatalogPricingTier,
  CatalogProductSummary,
} from "../catalog/catalog.types";
import type { CalculatePricingInput } from "./pricing.schemas";

const PRODUCT_SELECT_COLUMNS =
  "id, division_id, slug, name, summary, pricing_formula_type, min_width_mm, max_width_mm, min_height_mm, max_height_mm, default_width_mm, default_height_mm, allowed_orientations, materials, finishing_options, base_setup_fee, base_unit_rate, xero_account_code, xero_tax_type, is_active";

const DIVISION_SELECT_COLUMNS =
  "id, slug, name, tagline, description, default_dpi, default_bleed_mm, default_safe_margin_mm, supports_csv_merge, sort_order, is_active, created_at, updated_at";

const PRICING_TIER_SELECT_COLUMNS =
  "id, product_id, min_qty, max_qty, discount_percent";

interface AppSettingRow {
  key: string;
  value: unknown;
}

export interface NextDiscountTierHint {
  min_qty: number;
  max_qty: number | null;
  discount_percent: number;
  units_needed: number;
}

export interface PricingProductMetadata {
  id: string;
  slug: string;
  name: string;
  division_slug: string;
  pricing_formula_type: PricingFormulaType;
}

export interface PricingCalculationResult {
  pricing: PricingBreakdown;
  product: PricingProductMetadata;
  next_tier: NextDiscountTierHint | null;
}

export interface PurePricingInput {
  product: Pick<
    CatalogProductSummary,
    | "slug"
    | "name"
    | "pricing_formula_type"
    | "min_width_mm"
    | "max_width_mm"
    | "min_height_mm"
    | "max_height_mm"
    | "default_width_mm"
    | "default_height_mm"
    | "allowed_orientations"
    | "materials"
    | "finishing_options"
    | "base_setup_fee"
    | "base_unit_rate"
    | "pricing_tiers"
  >;
  width_mm: number;
  height_mm: number;
  orientation: ProductOrientation;
  material_key: string;
  finishing_keys: readonly string[];
  quantity: number;
  vat_rate: number;
  currency: string;
}

interface ValidationDetail {
  path: string;
  message: string;
}

function penceToPounds(pence: number): number {
  return Number((pence / 100).toFixed(2));
}

function computeRawUnitPrice(params: {
  formula: PricingFormulaType;
  width_mm: number;
  height_mm: number;
  default_width_mm: number;
  default_height_mm: number;
  base_setup_fee: number;
  base_unit_rate: number;
  material_multiplier: number;
  material_rate_per_100cm2: number;
  finishing_unit_add: number;
  finishing_setup_add: number;
  quantity: number;
}): number {
  const totalSetupFee = params.base_setup_fee + params.finishing_setup_add;
  const setupPerUnit = totalSetupFee / params.quantity;
  const areaIn100Cm2 = (params.width_mm * params.height_mm) / 10_000;

  switch (params.formula) {
    case "area_tiered": {
      // Proportional material area pricing: setup/qty + (area/100cm² * material_rate + finishing).
      const unitProduction =
        areaIn100Cm2 * params.material_rate_per_100cm2 + params.finishing_unit_add;
      return setupPerUnit + unitProduction;
    }

    case "unit_tiered": {
      // Size-scaled unit pricing relative to the product's canonical default dimensions.
      const defaultAreaMm2 = params.default_width_mm * params.default_height_mm;
      const sizeFactor =
        defaultAreaMm2 > 0
          ? (params.width_mm * params.height_mm) / defaultAreaMm2
          : 1;
      const unitProduction =
        params.base_unit_rate * sizeFactor * params.material_multiplier +
        params.finishing_unit_add;
      return setupPerUnit + unitProduction;
    }

    case "engraving_plate": {
      // Base mount/housing or award body cost scaled by material + 300/600 DPI engraving plate area.
      const baseHardware = params.base_unit_rate * params.material_multiplier;
      const engravingAreaCost = areaIn100Cm2 * params.material_rate_per_100cm2;
      return (
        setupPerUnit + baseHardware + engravingAreaCost + params.finishing_unit_add
      );
    }

    case "cut_perimeter_area": {
      // Laser path cut length (meters) * cut rate * material factor + sheet substrate area + finishing.
      const perimeterMeters = (2 * (params.width_mm + params.height_mm)) / 1000;
      const perimeterCutCost =
        perimeterMeters * params.base_unit_rate * params.material_multiplier;
      const sheetMaterialCost = areaIn100Cm2 * params.material_rate_per_100cm2;
      return (
        setupPerUnit +
        perimeterCutCost +
        sheetMaterialCost +
        params.finishing_unit_add
      );
    }
  }
}

function selectDiscountTier(
  tiers: readonly CatalogPricingTier[],
  quantity: number
): {
  appliedTier: AppliedDiscountTier | null;
  nextTier: NextDiscountTierHint | null;
} {
  const sorted = [...tiers].sort((a, b) => a.min_qty - b.min_qty);

  let matched: CatalogPricingTier | null = null;
  for (const tier of sorted) {
    if (
      quantity >= tier.min_qty &&
      (tier.max_qty === null || quantity <= tier.max_qty)
    ) {
      matched = tier;
    }
  }

  // Find the first tier whose floor exceeds `quantity` and increases discount.
  const currentDiscount = matched?.discount_percent ?? 0;
  const upcoming = sorted.find(
    (tier) => tier.min_qty > quantity && tier.discount_percent > currentDiscount
  );

  return {
    appliedTier: matched
      ? {
          min_qty: matched.min_qty,
          max_qty: matched.max_qty,
          discount_percent: matched.discount_percent,
        }
      : null,
    nextTier: upcoming
      ? {
          min_qty: upcoming.min_qty,
          max_qty: upcoming.max_qty,
          discount_percent: upcoming.discount_percent,
          units_needed: upcoming.min_qty - quantity,
        }
      : null,
  };
}

/**
 * Pure deterministic pricing calculator enforcing product parameter bounds,
 * automatic quantity volume discounts, VAT calculation, and exact integer-penny rounding.
 */
export function calculatePricingFromRules(input: PurePricingInput): {
  pricing: PricingBreakdown;
  next_tier: NextDiscountTierHint | null;
} {
  const { product } = input;
  const issues: ValidationDetail[] = [];

  if (
    input.width_mm < product.min_width_mm ||
    input.width_mm > product.max_width_mm
  ) {
    issues.push({
      path: "width_mm",
      message: `width_mm must be between ${product.min_width_mm} mm and ${product.max_width_mm} mm for ${product.name}`,
    });
  }

  if (
    input.height_mm < product.min_height_mm ||
    input.height_mm > product.max_height_mm
  ) {
    issues.push({
      path: "height_mm",
      message: `height_mm must be between ${product.min_height_mm} mm and ${product.max_height_mm} mm for ${product.name}`,
    });
  }

  if (!product.allowed_orientations.includes(input.orientation)) {
    issues.push({
      path: "orientation",
      message: `orientation '${input.orientation}' is not allowed; supported options: ${product.allowed_orientations.join(", ")}`,
    });
  }

  const selectedMaterial = product.materials.find(
    (m) => m.key === input.material_key
  );
  if (!selectedMaterial) {
    issues.push({
      path: "material_key",
      message: `Unknown material '${input.material_key}'; available materials: ${product.materials.map((m) => m.key).join(", ")}`,
    });
  }

  const finishingMap = new Map(
    product.finishing_options.map((option) => [option.key, option])
  );
  let finishingUnitAdd = 0;
  let finishingSetupAdd = 0;

  for (const key of input.finishing_keys) {
    const option = finishingMap.get(key);
    if (!option) {
      issues.push({
        path: "finishing_keys",
        message: `Unknown finishing option '${key}' for product ${product.slug}`,
      });
    } else {
      finishingUnitAdd += option.unit_add;
      finishingSetupAdd += option.setup_add;
    }
  }

  if (issues.length > 0 || !selectedMaterial) {
    throw new AppError(
      400,
      "PRICING_CONFIGURATION_INVALID",
      issues[0]?.message ?? "Product configuration parameters are out of bounds",
      issues
    );
  }

  const rawUnitNet = computeRawUnitPrice({
    formula: product.pricing_formula_type,
    width_mm: input.width_mm,
    height_mm: input.height_mm,
    default_width_mm: product.default_width_mm,
    default_height_mm: product.default_height_mm,
    base_setup_fee: product.base_setup_fee,
    base_unit_rate: product.base_unit_rate,
    material_multiplier: selectedMaterial.multiplier,
    material_rate_per_100cm2: selectedMaterial.rate_per_100cm2,
    finishing_unit_add: finishingUnitAdd,
    finishing_setup_add: finishingSetupAdd,
    quantity: input.quantity,
  });

  // Perform every monetary aggregation in integer pence so float drift never occurs.
  const unitPriceNetPence = Math.max(1, Math.round(rawUnitNet * 100));
  const subtotalNetPence = unitPriceNetPence * input.quantity;

  const { appliedTier, nextTier } = selectDiscountTier(
    product.pricing_tiers,
    input.quantity
  );
  const discountPercent = appliedTier?.discount_percent ?? 0;
  const discountAmountPence = Math.round(
    (subtotalNetPence * discountPercent) / 100
  );
  const netAfterDiscountPence = subtotalNetPence - discountAmountPence;
  const vatAmountPence = Math.round(netAfterDiscountPence * input.vat_rate);
  const totalGrossPence = netAfterDiscountPence + vatAmountPence;
  const effectiveUnitGrossPence = Math.round(totalGrossPence / input.quantity);

  return {
    pricing: {
      currency: input.currency,
      quantity: input.quantity,
      unit_price_net: penceToPounds(unitPriceNetPence),
      subtotal_net: penceToPounds(subtotalNetPence),
      discount_percent: discountPercent,
      discount_amount: penceToPounds(discountAmountPence),
      net_after_discount: penceToPounds(netAfterDiscountPence),
      vat_rate: input.vat_rate,
      vat_amount: penceToPounds(vatAmountPence),
      total_gross: penceToPounds(totalGrossPence),
      effective_unit_gross: penceToPounds(effectiveUnitGrossPence),
      applied_tier: appliedTier,
    },
    next_tier: nextTier,
  };
}

async function loadPricingSettings(): Promise<{
  vat_rate: number;
  currency: string;
}> {
  const supabase = getSupabaseAnonClient();
  const settingsRes = await supabase
    .from("app_settings")
    .select("key, value")
    .in("key", ["vat_rate", "currency_code"]);

  if (settingsRes.error) {
    throw new AppError(
      500,
      "PRICING_SETTINGS_FAILED",
      "Failed to load tax and currency configuration"
    );
  }

  let vatRate = 0.2;
  let currency = "GBP";

  for (const row of (settingsRes.data ?? []) as AppSettingRow[]) {
    if (row.key === "vat_rate") {
      const parsed = toFiniteNumber(row.value, "app_settings.vat_rate");
      if (parsed >= 0 && parsed < 1) {
        vatRate = parsed;
      }
    } else if (row.key === "currency_code" && typeof row.value === "string") {
      const normalized = row.value.trim().toUpperCase();
      if (normalized.length === 3) {
        currency = normalized;
      }
    }
  }

  return { vat_rate: vatRate, currency };
}

/**
 * Loads active product rules, division constraints, volume tiers, and `app_settings` from Postgres,
 * then computes an authoritative pricing breakdown. Reused by `/api/v1/pricing/calculate` and checkout.
 */
export async function calculateProductPricing(
  input: CalculatePricingInput
): Promise<PricingCalculationResult> {
  const supabase = getSupabaseAnonClient();

  let productQuery = supabase
    .from("products")
    .select(PRODUCT_SELECT_COLUMNS)
    .eq("is_active", true);

  if (input.product_id) {
    productQuery = productQuery.eq("id", input.product_id);
  } else if (input.product_slug) {
    productQuery = productQuery.eq("slug", input.product_slug);
  }

  const productRes = await productQuery.maybeSingle<ProductDbRow>();
  if (productRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load product rules");
  }
  if (!productRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Configured product was not found");
  }

  const productRow = productRes.data;
  if (input.product_slug && productRow.slug !== input.product_slug) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Provided product_id and product_slug do not match"
    );
  }

  const [divisionRes, tiersRes, settings] = await Promise.all([
    supabase
      .from("divisions")
      .select(DIVISION_SELECT_COLUMNS)
      .eq("id", productRow.division_id)
      .eq("is_active", true)
      .maybeSingle<DivisionDbRow>(),
    supabase
      .from("pricing_tiers")
      .select(PRICING_TIER_SELECT_COLUMNS)
      .eq("product_id", productRow.id)
      .order("min_qty", { ascending: true }),
    loadPricingSettings(),
  ]);

  if (divisionRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load division metadata");
  }
  if (!divisionRes.data) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Configured product is unavailable");
  }
  if (tiersRes.error) {
    throw new AppError(500, "CATALOG_QUERY_FAILED", "Failed to load volume discount tiers");
  }

  const divisionSummary = toProductDivisionSummary(divisionRes.data);
  const tiers = ((tiersRes.data ?? []) as PricingTierDbRow[]).map(
    toCatalogPricingTier
  );
  const productSummary = toCatalogProductSummary(productRow, divisionSummary, tiers);

  const computed = calculatePricingFromRules({
    product: productSummary,
    width_mm: input.width_mm,
    height_mm: input.height_mm,
    orientation: input.orientation,
    material_key: input.material_key,
    finishing_keys: input.finishing_keys,
    quantity: input.quantity,
    vat_rate: settings.vat_rate,
    currency: settings.currency,
  });

  return {
    pricing: computed.pricing,
    product: {
      id: productSummary.id,
      slug: productSummary.slug,
      name: productSummary.name,
      division_slug: divisionSummary.slug,
      pricing_formula_type: productSummary.pricing_formula_type,
    },
    next_tier: computed.next_tier,
  };
}
