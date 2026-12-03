import { z } from "zod";
import {
  PLACEHOLDER_ALIGNMENTS,
  PLACEHOLDER_FIELD_TYPES,
  PRODUCT_ORIENTATIONS,
} from "../../contracts/domain";

const OPTION_KEY_REGEX = /^[a-z0-9_]+$/;
const SAFE_COLOR_REGEX = /^(#[0-9a-fA-F]{3,8}|rgb\([0-9,\s.]+\)|[a-zA-Z]{3,24})$/;
const PLACEHOLDER_KEY_REGEX = /^[a-zA-Z0-9_-]+$/;
const STORAGE_PATH_REGEX = /^[a-zA-Z0-9/_.-]+$/;

export const savedDesignConfigurationSchema = z
  .object({
    width_mm: z.number().finite().positive().max(20_000),
    height_mm: z.number().finite().positive().max(20_000),
    orientation: z.enum(PRODUCT_ORIENTATIONS),
    material_key: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(OPTION_KEY_REGEX, "material_key must be snake_case"),
    finishing_keys: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(OPTION_KEY_REGEX, "finishing_keys must be snake_case")
      )
      .max(20)
      .default([]),
    quantity: z.number().int().min(1).max(1_000_000),
  })
  .strict()
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.finishing_keys.forEach((key, index) => {
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["finishing_keys", index],
          message: `Duplicate finishing option '${key}'`,
        });
      }
      seen.add(key);
    });
  });

export const designerElementSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    type: z.enum(PLACEHOLDER_FIELD_TYPES),
    placeholder_key: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(PLACEHOLDER_KEY_REGEX, "placeholder_key contains invalid characters")
      .optional(),
    x_mm: z.number().finite().min(-1000).max(20_000),
    y_mm: z.number().finite().min(-1000).max(20_000),
    width_mm: z.number().finite().positive().max(20_000),
    height_mm: z.number().finite().positive().max(20_000),
    rotation_deg: z.number().finite().min(-360).max(360),
    text: z.string().max(500).optional(),
    font_family: z.string().trim().min(1).max(80).optional(),
    font_size_pt: z.number().finite().min(1).max(400).optional(),
    tracking_em: z.number().finite().min(-0.3).max(1).optional(),
    color: z
      .string()
      .trim()
      .regex(SAFE_COLOR_REGEX, "color must be a valid hex, rgb(), or named color")
      .optional(),
    align: z.enum(PLACEHOLDER_ALIGNMENTS).optional(),
    asset_path: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(STORAGE_PATH_REGEX, "asset_path contains invalid characters")
      .optional(),
    locked: z.boolean().optional(),
  })
  .strict();

export const designerDocumentSchema = z
  .object({
    version: z.literal(1),
    product_id: z.string().uuid("design_json.product_id must be a valid UUID"),
    template_id: z.string().uuid("design_json.template_id must be a valid UUID").nullable(),
    width_mm: z.number().finite().positive().max(20_000),
    height_mm: z.number().finite().positive().max(20_000),
    bleed_mm: z.number().finite().min(0).max(100),
    safe_margin_mm: z.number().finite().min(0).max(200),
    elements: z.array(designerElementSchema).max(100),
  })
  .strict();

const uploadedArtworkPathSchema = z
  .string()
  .trim()
  .min(3)
  .max(300)
  .regex(STORAGE_PATH_REGEX, "uploaded_artwork_path contains invalid characters")
  .refine(
    (path) => !path.includes("..") && !path.startsWith("/"),
    "uploaded_artwork_path cannot contain traversal segments"
  );

export const createSavedDesignSchema = z
  .object({
    product_id: z.string().uuid("product_id must be a valid UUID"),
    template_id: z.string().uuid("template_id must be a valid UUID").nullable().optional(),
    name: z.string().trim().min(2).max(140),
    configuration: savedDesignConfigurationSchema,
    design_json: designerDocumentSchema,
    uploaded_artwork_path: uploadedArtworkPathSchema.nullable().optional(),
  })
  .strict();

export const updateSavedDesignSchema = z
  .object({
    template_id: z.string().uuid("template_id must be a valid UUID").nullable().optional(),
    name: z.string().trim().min(2).max(140).optional(),
    configuration: savedDesignConfigurationSchema.optional(),
    design_json: designerDocumentSchema.optional(),
    uploaded_artwork_path: uploadedArtworkPathSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (payload) =>
      payload.name !== undefined ||
      payload.template_id !== undefined ||
      payload.configuration !== undefined ||
      payload.design_json !== undefined ||
      payload.uploaded_artwork_path !== undefined,
    { message: "At least one field must be provided for update" }
  );

export const previewProofSchema = z
  .object({
    product_id: z.string().uuid("product_id must be a valid UUID"),
    template_id: z.string().uuid("template_id must be a valid UUID").nullable().optional(),
    configuration: savedDesignConfigurationSchema,
    design_json: designerDocumentSchema,
    uploaded_artwork_path: uploadedArtworkPathSchema.nullable().optional(),
    include_png: z.boolean().optional(),
  })
  .strict();

export const designIdParamSchema = z.object({
  id: z.string().uuid("Design id must be a valid UUID"),
});

export type CreateSavedDesignInput = z.infer<typeof createSavedDesignSchema>;
export type UpdateSavedDesignInput = z.infer<typeof updateSavedDesignSchema>;
export type PreviewProofInput = z.infer<typeof previewProofSchema>;
