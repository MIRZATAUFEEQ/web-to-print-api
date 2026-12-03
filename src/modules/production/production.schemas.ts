import { z } from "zod";

export const orderItemCsvParamsSchema = z.object({
  orderId: z.string().uuid("Invalid order ID"),
  itemId: z.string().uuid("Invalid order item ID"),
});

export const adminOrderIdParamSchema = z.object({
  orderId: z.string().uuid("Invalid order ID"),
});

export const csvUploadBodySchema = z
  .object({
    csv_content: z.string().min(1, "csv_content cannot be empty").optional(),
    skip_invalid_rows: z
      .union([z.boolean(), z.enum(["true", "false"])])
      .transform((v) => v === true || v === "true")
      .optional(),
  })
  .strict();
