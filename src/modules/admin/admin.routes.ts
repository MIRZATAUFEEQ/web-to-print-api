import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth, requireRole } from "../../middleware/auth";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  adminAnalyticsQuerySchema,
  adminFileDownloadParamsSchema,
  adminOrderIdParamSchema,
  adminUserIdParamSchema,
  adminUsersQuerySchema,
  archiveAdminOrderSchema,
  listAdminOrdersQuerySchema,
  updateAdminOrderStageSchema,
  updateAdminUserRoleSchema,
  xeroExportQuerySchema,
} from "./admin.schemas";
import {
  advanceAdminOrderStage,
  archiveAdminOrder,
  exportAdminXeroAccounting,
  getAdminAnalytics,
  getAdminOrderDetail,
  getAdminProductionFileDownloadUrl,
  listAdminOrders,
  listAdminUsers,
  updateAdminUserRole,
} from "./admin.service";

function getAdminActor(req: Request): AuthenticatedUser {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

/**
 * Admin production pipeline, analytics, user management, and Xero export router
 * mounted at `/api/v1/admin`.
 */
export const adminOrdersRouter = Router();

adminOrdersRouter.use(asyncHandler(requireAuth), requireRole("admin"));

adminOrdersRouter.get(
  "/orders",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = listAdminOrdersQuerySchema.parse(req.query);
    const result = await listAdminOrders(query);
    res.status(200).json({ data: result });
  })
);

adminOrdersRouter.get(
  "/orders/:id",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const actor = getAdminActor(req);
    const { id } = adminOrderIdParamSchema.parse(req.params);
    const detail = await getAdminOrderDetail(actor, id);
    res.status(200).json({ data: detail });
  })
);

adminOrdersRouter.patch(
  "/orders/:id/stage",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const actor = getAdminActor(req);
    const { id } = adminOrderIdParamSchema.parse(req.params);
    const body = updateAdminOrderStageSchema.parse(req.body ?? {});
    const result = await advanceAdminOrderStage(actor, id, body);
    res.status(200).json({ data: result });
  })
);

adminOrdersRouter.post(
  "/orders/:id/archive",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const actor = getAdminActor(req);
    const { id } = adminOrderIdParamSchema.parse(req.params);
    const body = archiveAdminOrderSchema.parse(req.body ?? {});
    const result = await archiveAdminOrder(actor, id, body.archived);
    res.status(200).json({ data: result });
  })
);

adminOrdersRouter.get(
  "/orders/:id/files/:fileId/download",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const actor = getAdminActor(req);
    const { id, fileId } = adminFileDownloadParamsSchema.parse(req.params);
    const download = await getAdminProductionFileDownloadUrl(actor, id, fileId);
    res.status(200).json({ data: download });
  })
);

adminOrdersRouter.get(
  "/analytics",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = adminAnalyticsQuerySchema.parse(req.query);
    const report = await getAdminAnalytics(query);
    res.status(200).json({ data: report });
  })
);

adminOrdersRouter.get(
  "/users",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = adminUsersQuerySchema.parse(req.query);
    const result = await listAdminUsers(query);
    res.status(200).json({ data: result });
  })
);

adminOrdersRouter.patch(
  "/users/:id/role",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const actor = getAdminActor(req);
    const { id } = adminUserIdParamSchema.parse(req.params);
    const body = updateAdminUserRoleSchema.parse(req.body ?? {});
    const updated = await updateAdminUserRole(actor, id, body.role);
    res.status(200).json({ data: updated });
  })
);

adminOrdersRouter.get(
  "/export/xero",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = xeroExportQuerySchema.parse(req.query);
    const { exportResult, csvContent } = await exportAdminXeroAccounting({
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      includeRefunded: query.includeRefunded,
      markExported: query.markExported,
    });

    if (query.format === "json") {
      res.status(200).json({ data: exportResult });
      return;
    }

    const fileDate = exportResult.generated_at.slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="digital-heroes-xero-export-${fileDate}.csv"`
    );
    res.status(200).send(csvContent);
  })
);
