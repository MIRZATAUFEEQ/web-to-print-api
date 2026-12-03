import { z } from "zod";
import {
  designerDocumentSchema,
  savedDesignConfigurationSchema,
} from "../designer/designer.schemas";

const STORAGE_PATH_REGEX = /^[a-zA-Z0-9/_.-]+$/;

const optionalArtworkPathSchema = z
  .string()
  .trim()
  .min(3)
  .max(300)
  .regex(STORAGE_PATH_REGEX, "uploaded_artwork_path contains invalid characters")
  .refine(
    (p) => !p.includes("..") && !p.startsWith("/"),
    "uploaded_artwork_path cannot contain traversal segments"
  )
  .nullable()
  .optional();

/**
 * Checkout request payload schema.
 * Deliberately strips unknown client fields (such as spoofed prices, discounts,
 * VAT totals, payment_status, customer_id, or role) rather than trusting them.
 */
export const checkoutOrderSchema = z
  .object({
    product_id: z.string().uuid("product_id must be a valid UUID"),
    saved_design_id: z
      .string()
      .uuid("saved_design_id must be a valid UUID")
      .nullable()
      .optional(),
    configuration: savedDesignConfigurationSchema.optional(),
    design_json: designerDocumentSchema.optional(),
    uploaded_artwork_path: optionalArtworkPathSchema,
    billing_name: z.string().trim().min(1).max(160).optional(),
    billing_email: z.string().trim().email().max(180).optional(),
    delivery_address: z.string().trim().min(4).max(400).optional(),
    notes: z.string().trim().max(500).optional(),
    idempotency_key: z
      .string()
      .trim()
      .min(8)
      .max(120)
      .regex(/^[a-zA-Z0-9_-]+$/, "idempotency_key contains invalid characters")
      .optional(),
  })
  .superRefine((payload, ctx) => {
    if (!payload.saved_design_id && !payload.configuration) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["configuration"],
        message: "configuration is required unless saved_design_id is provided",
      });
    }
  });

export const orderIdParamSchema = z.object({
  id: z.string().uuid("Order id must be a valid UUID"),
});

export type CheckoutOrderInput = z.infer<typeof checkoutOrderSchema>;
