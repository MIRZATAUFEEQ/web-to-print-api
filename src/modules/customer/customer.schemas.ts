import { z } from "zod";
import { ORDER_STAGES, PAYMENT_STATUSES } from "../../contracts/domain";

export const customerOrderIdParamSchema = z.object({
  id: z.string().uuid("Order id must be a valid UUID"),
});

export const listCustomerOrdersQuerySchema = z.object({
  stage: z.enum(ORDER_STAGES).optional(),
  payment_status: z.enum(PAYMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Optional payload for `POST /api/v1/orders/:id/reorder`.
 * Empty body `{}` triggers immediate 1-click clone using saved order quantities;
 * single-item orders also support tweaking `quantity` with live server tier repricing.
 */
export const reorderOrderBodySchema = z
  .object({
    quantity: z.number().int().min(1).max(1_000_000).optional(),
    idempotency_key: z
      .string()
      .trim()
      .min(8)
      .max(120)
      .regex(/^[a-zA-Z0-9_-]+$/, "idempotency_key contains invalid characters")
      .optional(),
  })
  .default({});

export type ListCustomerOrdersQuery = z.infer<typeof listCustomerOrdersQuerySchema>;
export type ReorderOrderInput = z.infer<typeof reorderOrderBodySchema>;
