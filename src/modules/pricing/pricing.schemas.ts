import { z } from "zod";
import { PRODUCT_ORIENTATIONS } from "../../contracts/domain";

const PRODUCT_SLUG_REGEX = /^[a-z0-9-]+$/;
const OPTION_KEY_REGEX = /^[a-z0-9_]+$/;

/**
 * Strict request payload schema for `POST /api/v1/pricing/calculate`.
 * Rejects unknown fields (including any tampered client price, discount, or VAT overrides).
 */
export const calculatePricingSchema = z
  .object({
    product_id: z.string().uuid("product_id must be a valid UUID").optional(),
    product_slug: z
      .string()
      .trim()
      .min(2, "product_slug must be at least 2 characters")
      .max(120, "product_slug must be 120 characters or fewer")
      .regex(
        PRODUCT_SLUG_REGEX,
        "product_slug must contain lowercase letters, digits, or hyphens"
      )
      .optional(),
    width_mm: z.number().finite("width_mm must be finite").positive("width_mm must be > 0"),
    height_mm: z.number().finite("height_mm must be finite").positive("height_mm must be > 0"),
    orientation: z.enum(PRODUCT_ORIENTATIONS),
    material_key: z
      .string()
      .trim()
      .min(1, "material_key is required")
      .max(64)
      .regex(OPTION_KEY_REGEX, "material_key must be snake_case"),
    finishing_keys: z
      .array(
        z
          .string()
          .trim()
          .min(1, "finishing key cannot be empty")
          .max(64)
          .regex(OPTION_KEY_REGEX, "finishing_keys must contain snake_case keys")
      )
      .max(20, "Too many finishing options selected")
      .default([]),
    quantity: z
      .number()
      .int("quantity must be a whole integer")
      .min(1, "quantity must be at least 1")
      .max(1_000_000, "quantity must not exceed 1,000,000"),
  })
  .strict()
  .superRefine((payload, ctx) => {
    if (!payload.product_id && !payload.product_slug) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["product_id"],
        message: "Either product_id or product_slug is required",
      });
    }

    const seenFinishing = new Set<string>();
    payload.finishing_keys.forEach((key, index) => {
      if (seenFinishing.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["finishing_keys", index],
          message: `Duplicate finishing option '${key}'`,
        });
      }
      seenFinishing.add(key);
    });
  });

export type CalculatePricingInput = z.infer<typeof calculatePricingSchema>;
