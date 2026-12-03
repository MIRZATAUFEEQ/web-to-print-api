import { z } from "zod";
import { designerDocumentSchema } from "../designer/designer.schemas";

export const proofOrderIdParamSchema = z.object({
  orderId: z.string().uuid("Invalid order ID"),
});

export const proofActionParamsSchema = z.object({
  orderId: z.string().uuid("Invalid order ID"),
  proofId: z.string().uuid("Invalid proof ID"),
});

const optionalVisualConfigurationSchema = z
  .object({
    width_mm: z.coerce.number().positive().optional(),
    height_mm: z.coerce.number().positive().optional(),
    orientation: z.enum(["portrait", "landscape", "square", "custom"]).optional(),
    material_key: z.string().trim().min(1).optional(),
    finishing_keys: z.array(z.string().trim().min(1)).optional(),
  })
  .strict();

export const createProofRevisionSchema = z
  .object({
    order_item_id: z.string().uuid("Invalid order item ID").optional(),
    saved_design_id: z.string().uuid("Invalid saved design ID").optional(),
    uploaded_artwork_path: z.string().trim().min(1).optional(),
    design_json: designerDocumentSchema.optional(),
    configuration: optionalVisualConfigurationSchema.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();

export const requestProofChangesSchema = z
  .object({
    comment: z
      .string()
      .trim()
      .min(3, "Please describe the requested changes (at least 3 characters)")
      .max(2000, "Change request comment cannot exceed 2000 characters"),
  })
  .strict();

export const approveProofSchema = z
  .object({
    comment: z.string().trim().max(1000).optional(),
    confirmed: z.boolean().optional(),
  })
  .strict()
  .refine((val) => val.confirmed !== false, {
    message: "Proof confirmation cannot be false when approving",
    path: ["confirmed"],
  });

export type CreateProofRevisionInput = z.infer<typeof createProofRevisionSchema>;
export type RequestProofChangesInput = z.infer<typeof requestProofChangesSchema>;
export type ApproveProofInput = z.infer<typeof approveProofSchema>;
