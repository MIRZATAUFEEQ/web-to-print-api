import { Router, type Request } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth, requireRole } from "../../middleware/auth";
import {
  customerOrderIdParamSchema,
  listCustomerOrdersQuerySchema,
  reorderOrderBodySchema,
} from "./customer.schemas";
import {
  getCustomerDashboard,
  getCustomerOrderDetail,
  listCustomerOrders,
  reorderOrder,
} from "./customer.service";

function getAuthenticatedUser(req: Request) {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

/**
 * Customer portal routes mounted at `/api/v1/customer`:
 * - `GET /api/v1/customer/dashboard`
 * - `GET /api/v1/customer/orders`
 * - `GET /api/v1/customer/orders/:id`
 */
export const customerRouter = Router();

customerRouter.use(requireAuth, requireRole("customer", "admin"));

customerRouter.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const dashboard = await getCustomerDashboard(user);
    res.json({ data: dashboard });
  })
);

customerRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const query = listCustomerOrdersQuerySchema.parse(req.query);
    const orders = await listCustomerOrders(user, query);
    res.json({ data: orders });
  })
);

customerRouter.get(
  "/orders/:id",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = customerOrderIdParamSchema.parse(req.params);
    const detail = await getCustomerOrderDetail(user, id);
    res.json({ data: detail });
  })
);

/**
 * Customer order action routes mounted at `/api/v1/orders`:
 * - `POST /api/v1/orders/:id/reorder`
 */
export const customerOrderActionsRouter = Router();

customerOrderActionsRouter.use(requireAuth, requireRole("customer", "admin"));

customerOrderActionsRouter.post(
  "/:id/reorder",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = customerOrderIdParamSchema.parse(req.params);
    const payload = reorderOrderBodySchema.parse(req.body ?? {});
    const reordered = await reorderOrder(user, id, payload);
    res.status(201).json({ data: reordered });
  })
);
