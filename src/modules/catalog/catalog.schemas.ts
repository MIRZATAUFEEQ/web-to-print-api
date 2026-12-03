import { z } from "zod";
import {
  PLACEHOLDER_ALIGNMENTS,
  PLACEHOLDER_FIELD_TYPES,
  PRICING_FORMULA_TYPES,
  PRODUCT_ORIENTATIONS,
} from "../../contracts/domain";

const SLUG_SNAKE_CASE_REGEX = /^[a-z0-9_]+$/;
const SLUG_KEBAB_CASE_REGEX = /^[a-z0-9-]+$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/** Query validation for `GET /api/v1/products` and `GET /api/v1/gallery`. */
export const divisionFilterQuerySchema = z.object({
  division: z
    .string()
    .trim()
    .min(1, "Division filter cannot be empty")
    .max(64, "Division filter must be 64 characters or fewer")
    .regex(
      SLUG_SNAKE_CASE_REGEX,
      "Division slug must contain lowercase letters, digits, or underscores only"
    )
    .optional(),
});

/** Route param validation for `GET /api/v1/products/:slug`. */
export const productSlugParamSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2, "Product slug is required")
    .max(120, "Product slug must be 120 characters or fewer")
    .regex(
      SLUG_KEBAB_CASE_REGEX,
      "Product slug must contain lowercase letters, digits, or hyphens only"
    ),
});

/** Shared UUID route param validator for admin `:id` routes. */
export const uuidParamSchema = z.object({
  id: z.string().uuid("Resource ID must be a valid UUID"),
});

/** Material specification schema persisted into `products.materials` JSONB. */
export const materialOptionSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1, "Material key is required")
      .max(64)
      .regex(SLUG_SNAKE_CASE_REGEX, "Material key must be snake_case"),
    label: z.string().trim().min(1, "Material label is required").max(120),
    multiplier: z.number().finite().positive("Material multiplier must be > 0"),
    rate_per_100cm2: z
      .number()
      .finite()
      .min(0, "Material rate_per_100cm2 must be >= 0"),
    thickness_mm: z.number().finite().positive().optional(),
  })
  .strict();

/** Finishing option schema persisted into `products.finishing_options` JSONB. */
export const finishingOptionSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1, "Finishing key is required")
      .max(64)
      .regex(SLUG_SNAKE_CASE_REGEX, "Finishing key must be snake_case"),
    label: z.string().trim().min(1, "Finishing label is required").max(120),
    unit_add: z.number().finite().min(0, "Finishing unit_add must be >= 0"),
    setup_add: z.number().finite().min(0, "Finishing setup_add must be >= 0"),
  })
  .strict();

/** Volume discount tier schema persisted into `pricing_tiers`. */
export const pricingTierInputSchema = z
  .object({
    min_qty: z.number().int().min(1, "min_qty must be >= 1"),
    max_qty: z.number().int().min(1).nullable().optional(),
    discount_percent: z
      .number()
      .finite()
      .min(0, "discount_percent must be >= 0")
      .lt(100, "discount_percent must be < 100"),
  })
  .strict()
  .superRefine((tier, ctx) => {
    if (tier.max_qty !== undefined && tier.max_qty !== null && tier.max_qty < tier.min_qty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["max_qty"],
        message: "max_qty must be greater than or equal to min_qty",
      });
    }
  });

/** Validates dimension ranges and ensures defaults fall within `[min, max]`. */
export function validateDimensionBounds(
  bounds: {
    min_width_mm: number;
    max_width_mm: number;
    min_height_mm: number;
    max_height_mm: number;
    default_width_mm: number;
    default_height_mm: number;
  },
  ctx: z.RefinementCtx
): void {
  if (bounds.max_width_mm < bounds.min_width_mm) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["max_width_mm"],
      message: "max_width_mm must be greater than or equal to min_width_mm",
    });
  }
  if (bounds.max_height_mm < bounds.min_height_mm) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["max_height_mm"],
      message: "max_height_mm must be greater than or equal to min_height_mm",
    });
  }
  if (
    bounds.default_width_mm < bounds.min_width_mm ||
    bounds.default_width_mm > bounds.max_width_mm
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["default_width_mm"],
      message: "default_width_mm must fall within [min_width_mm, max_width_mm]",
    });
  }
  if (
    bounds.default_height_mm < bounds.min_height_mm ||
    bounds.default_height_mm > bounds.max_height_mm
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["default_height_mm"],
      message: "default_height_mm must fall within [min_height_mm, max_height_mm]",
    });
  }
}

function validateUniqueKeys(
  items: ReadonlyArray<{ key: string }>,
  fieldName: string,
  ctx: z.RefinementCtx
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [fieldName, index, "key"],
        message: `Duplicate key '${item.key}' in ${fieldName}`,
      });
    }
    seen.add(item.key);
  });
}

function validatePricingTiers(
  tiers: ReadonlyArray<z.infer<typeof pricingTierInputSchema>>,
  ctx: z.RefinementCtx
): void {
  const sorted = tiers
    .map((tier, index) => ({ tier, index }))
    .sort((a, b) => a.tier.min_qty - b.tier.min_qty);

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const current = sorted[i];
    const next = sorted[i + 1];
    if (!current || !next) {
      continue;
    }

    if (current.tier.min_qty === next.tier.min_qty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pricing_tiers", next.index, "min_qty"],
        message: `Duplicate tier min_qty ${next.tier.min_qty}`,
      });
      continue;
    }

    if (current.tier.max_qty === undefined || current.tier.max_qty === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pricing_tiers", current.index, "max_qty"],
        message: "Only the highest quantity tier may omit max_qty",
      });
    } else if (current.tier.max_qty >= next.tier.min_qty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pricing_tiers", next.index, "min_qty"],
        message: `Tier starting at ${next.tier.min_qty} overlaps previous tier ending at ${current.tier.max_qty}`,
      });
    }
  }
}

/** Payload schema for `POST /api/v1/admin/divisions`. */
export const createDivisionSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(2, "Division slug must be at least 2 characters")
      .max(64, "Division slug must be 64 characters or fewer")
      .regex(SLUG_SNAKE_CASE_REGEX, "Division slug must be lowercase snake_case"),
    name: z.string().trim().min(2, "Division name is required").max(120),
    tagline: z.string().trim().max(240).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    default_dpi: z.number().int().min(72, "default_dpi must be >= 72").max(2400),
    default_bleed_mm: z.number().finite().min(0).max(50),
    default_safe_margin_mm: z.number().finite().min(0).max(50),
    supports_csv_merge: z.boolean().optional(),
    sort_order: z.number().int().min(0).max(10000).optional(),
    is_active: z.boolean().optional(),
  })
  .strict();

/** Payload schema for `PATCH /api/v1/admin/divisions/:id`. */
export const updateDivisionSchema = createDivisionSchema
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided for division update",
  });

/** Strict SKU-less parameter-driven product creation schema for `POST /api/v1/admin/products`. */
export const createProductSchema = z
  .object({
    division_id: z.string().uuid().optional(),
    division_slug: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(SLUG_SNAKE_CASE_REGEX)
      .optional(),
    slug: z
      .string()
      .trim()
      .min(2, "Product slug must be at least 2 characters")
      .max(120, "Product slug must be 120 characters or fewer")
      .regex(SLUG_KEBAB_CASE_REGEX, "Product slug must be lowercase kebab-case"),
    name: z.string().trim().min(2, "Product name is required").max(160),
    summary: z.string().trim().max(2000).nullable().optional(),
    pricing_formula_type: z.enum(PRICING_FORMULA_TYPES),
    min_width_mm: z.number().finite().positive("min_width_mm must be > 0"),
    max_width_mm: z.number().finite().positive("max_width_mm must be > 0"),
    min_height_mm: z.number().finite().positive("min_height_mm must be > 0"),
    max_height_mm: z.number().finite().positive("max_height_mm must be > 0"),
    default_width_mm: z.number().finite().positive("default_width_mm must be > 0"),
    default_height_mm: z.number().finite().positive("default_height_mm must be > 0"),
    allowed_orientations: z
      .array(z.enum(PRODUCT_ORIENTATIONS))
      .min(1, "At least one orientation must be allowed"),
    materials: z
      .array(materialOptionSchema)
      .min(1, "At least one material option is required"),
    finishing_options: z.array(finishingOptionSchema).optional(),
    pricing_tiers: z.array(pricingTierInputSchema).optional(),
    base_setup_fee: z.number().finite().min(0),
    base_unit_rate: z.number().finite().min(0),
    xero_account_code: z.string().trim().min(1).max(32).optional(),
    xero_tax_type: z.string().trim().min(1).max(32).optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .superRefine((product, ctx) => {
    if (!product.division_id && !product.division_slug) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["division_id"],
        message: "Either division_id or division_slug is required",
      });
    }
    validateDimensionBounds(product, ctx);

    const orientationSet = new Set(product.allowed_orientations);
    if (orientationSet.size !== product.allowed_orientations.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["allowed_orientations"],
        message: "allowed_orientations must not contain duplicates",
      });
    }

    validateUniqueKeys(product.materials, "materials", ctx);
    if (product.finishing_options) {
      validateUniqueKeys(product.finishing_options, "finishing_options", ctx);
    }
    if (product.pricing_tiers) {
      validatePricingTiers(product.pricing_tiers, ctx);
    }
  });

/**
 * Partial update schema for `PATCH /api/v1/admin/products/:id`.
 * Cross-field dimension bounds against existing values are validated after loading the current row.
 */
export const updateProductSchema = z
  .object({
    division_id: z.string().uuid().optional(),
    division_slug: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(SLUG_SNAKE_CASE_REGEX)
      .optional(),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(SLUG_KEBAB_CASE_REGEX)
      .optional(),
    name: z.string().trim().min(2).max(160).optional(),
    summary: z.string().trim().max(2000).nullable().optional(),
    pricing_formula_type: z.enum(PRICING_FORMULA_TYPES).optional(),
    min_width_mm: z.number().finite().positive().optional(),
    max_width_mm: z.number().finite().positive().optional(),
    min_height_mm: z.number().finite().positive().optional(),
    max_height_mm: z.number().finite().positive().optional(),
    default_width_mm: z.number().finite().positive().optional(),
    default_height_mm: z.number().finite().positive().optional(),
    allowed_orientations: z.array(z.enum(PRODUCT_ORIENTATIONS)).min(1).optional(),
    materials: z.array(materialOptionSchema).min(1).optional(),
    finishing_options: z.array(finishingOptionSchema).optional(),
    pricing_tiers: z.array(pricingTierInputSchema).optional(),
    base_setup_fee: z.number().finite().min(0).optional(),
    base_unit_rate: z.number().finite().min(0).optional(),
    xero_account_code: z.string().trim().min(1).max(32).optional(),
    xero_tax_type: z.string().trim().min(1).max(32).optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .superRefine((patch, ctx) => {
    if (Object.keys(patch).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one field must be provided for product update",
      });
    }
    if (patch.allowed_orientations) {
      const orientationSet = new Set(patch.allowed_orientations);
      if (orientationSet.size !== patch.allowed_orientations.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["allowed_orientations"],
          message: "allowed_orientations must not contain duplicates",
        });
      }
    }
    if (patch.materials) {
      validateUniqueKeys(patch.materials, "materials", ctx);
    }
    if (patch.finishing_options) {
      validateUniqueKeys(patch.finishing_options, "finishing_options", ctx);
    }
    if (patch.pricing_tiers) {
      validatePricingTiers(patch.pricing_tiers, ctx);
    }
  });

/** Placeholder fitting rule input matching `design_placeholders` table columns. */
export const placeholderRuleInputSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1, "Placeholder key is required")
      .max(64)
      .regex(SLUG_SNAKE_CASE_REGEX, "Placeholder key must be snake_case"),
    label: z.string().trim().min(1, "Placeholder label is required").max(120),
    field_type: z.enum(PLACEHOLDER_FIELD_TYPES),
    x_mm: z.number().finite().min(0, "x_mm must be >= 0"),
    y_mm: z.number().finite().min(0, "y_mm must be >= 0"),
    width_mm: z.number().finite().positive("width_mm must be > 0"),
    height_mm: z.number().finite().positive("height_mm must be > 0"),
    rotation_deg: z.number().finite().min(-360).max(360).optional(),
    shrink_to_fit: z.boolean().optional(),
    min_font_size_pt: z.number().finite().positive("min_font_size_pt must be > 0"),
    max_font_size_pt: z.number().finite().positive("max_font_size_pt must be > 0"),
    tracking_min_em: z.number().finite().min(-0.5).max(1).optional(),
    tracking_max_em: z.number().finite().min(-0.5).max(2).optional(),
    max_lines: z.number().int().min(1).max(50).optional(),
    align: z.enum(PLACEHOLDER_ALIGNMENTS).optional(),
    font_family: z.string().trim().min(1).max(80).optional(),
    default_color: z
      .string()
      .trim()
      .regex(HEX_COLOR_REGEX, "default_color must be a 6-digit hex code (e.g. #141413)")
      .optional(),
    required: z.boolean().optional(),
  })
  .strict()
  .superRefine((placeholder, ctx) => {
    if (placeholder.max_font_size_pt < placeholder.min_font_size_pt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["max_font_size_pt"],
        message: "max_font_size_pt must be greater than or equal to min_font_size_pt",
      });
    }
    const trackingMin = placeholder.tracking_min_em ?? -0.05;
    const trackingMax = placeholder.tracking_max_em ?? 0.1;
    if (trackingMax < trackingMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tracking_max_em"],
        message: "tracking_max_em must be greater than or equal to tracking_min_em",
      });
    }
  });

/** Template + placeholder rules creation schema for `POST /api/v1/admin/templates`. */
export const createTemplateSchema = z
  .object({
    product_id: z.string().uuid().optional(),
    product_slug: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .regex(SLUG_KEBAB_CASE_REGEX)
      .optional(),
    name: z.string().trim().min(2, "Template name is required").max(160),
    preview_image_url: z.string().trim().max(500).nullable().optional(),
    canvas_config: z
      .object({
        bleed_mm: z.number().finite().min(0).max(50).optional(),
        safe_margin_mm: z.number().finite().min(0).max(50).optional(),
        dpi: z.number().int().min(72).max(2400).optional(),
        background_color: z
          .string()
          .trim()
          .regex(HEX_COLOR_REGEX, "background_color must be a 6-digit hex code")
          .optional(),
      })
      .strict()
      .optional(),
    is_active: z.boolean().optional(),
    placeholders: z
      .array(placeholderRuleInputSchema)
      .min(1, "At least one placeholder fitting rule is required"),
  })
  .strict()
  .superRefine((template, ctx) => {
    if (!template.product_id && !template.product_slug) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["product_id"],
        message: "Either product_id or product_slug is required",
      });
    }
    validateUniqueKeys(template.placeholders, "placeholders", ctx);
  });

export type CreateDivisionInput = z.infer<typeof createDivisionSchema>;
export type UpdateDivisionInput = z.infer<typeof updateDivisionSchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;
