import { z } from "zod";
import { ORDER_STAGES, PAYMENT_STATUSES } from "../../contracts/domain";

const DIVISION_SLUG_FILTER_REGEX = /^[a-z0-9_]+$/;

const DATE_OR_ISO_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/;

const optionalDateFilterSchema = z
  .string()
  .trim()
  .regex(DATE_OR_ISO_REGEX, "Must be YYYY-MM-DD or an ISO 8601 UTC timestamp")
  .optional();

const booleanQueryFlagSchema = z
  .enum(["true", "false"])
  .transform((val) => val === "true")
  .optional();

export const adminOrderIdParamSchema = z.object({
  id: z.string().uuid("Order id must be a valid UUID"),
});

export const adminFileDownloadParamsSchema = z.object({
  id: z.string().uuid("Order id must be a valid UUID"),
  fileId: z.string().uuid("File id must be a valid UUID"),
});

export const adminUserIdParamSchema = z.object({
  id: z.string().uuid("User id must be a valid UUID"),
});

export const listAdminOrdersQuerySchema = z.object({
  stage: z.enum(ORDER_STAGES).optional(),
  payment_status: z.enum(PAYMENT_STATUSES).optional(),
  customer: z.string().trim().min(1).max(160).optional(),
  dateFrom: optionalDateFilterSchema,
  dateTo: optionalDateFilterSchema,
  division: z
    .string()
    .trim()
    .regex(DIVISION_SLUG_FILTER_REGEX, "division must be a snake_case slug")
    .optional(),
  product_type: z
    .string()
    .trim()
    .regex(DIVISION_SLUG_FILTER_REGEX, "product_type must be a snake_case slug")
    .optional(),
  archived: booleanQueryFlagSchema,
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export const updateAdminOrderStageSchema = z.object({
  stage: z.enum(ORDER_STAGES),
  note: z.string().trim().max(500).optional(),
});

export const archiveAdminOrderSchema = z
  .object({
    archived: z.boolean().default(true),
  })
  .default({ archived: true });

export const adminAnalyticsQuerySchema = z.object({
  dateFrom: optionalDateFilterSchema,
  dateTo: optionalDateFilterSchema,
  division: z
    .string()
    .trim()
    .regex(DIVISION_SLUG_FILTER_REGEX, "division must be a snake_case slug")
    .optional(),
  product_type: z
    .string()
    .trim()
    .regex(DIVISION_SLUG_FILTER_REGEX, "product_type must be a snake_case slug")
    .optional(),
});

export const adminUsersQuerySchema = z.object({
  role: z.enum(["customer", "admin"]).optional(),
  search: z.string().trim().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export const updateAdminUserRoleSchema = z.object({
  role: z.enum(["customer", "admin"]),
});

export const xeroExportQuerySchema = z.object({
  format: z.enum(["csv", "json"]).default("csv"),
  dateFrom: optionalDateFilterSchema,
  dateTo: optionalDateFilterSchema,
  includeRefunded: z
    .enum(["true", "false"])
    .default("true")
    .transform((val) => val === "true"),
  markExported: z
    .enum(["true", "false"])
    .default("false")
    .transform((val) => val === "true"),
});

export type ListAdminOrdersQuery = z.infer<typeof listAdminOrdersQuerySchema>;
export type UpdateAdminOrderStageInput = z.infer<typeof updateAdminOrderStageSchema>;
export type ArchiveAdminOrderInput = z.infer<typeof archiveAdminOrderSchema>;
export type AdminAnalyticsQuery = z.infer<typeof adminAnalyticsQuerySchema>;
export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;
export type UpdateAdminUserRoleInput = z.infer<typeof updateAdminUserRoleSchema>;
export type XeroExportQuery = z.infer<typeof xeroExportQuerySchema>;
