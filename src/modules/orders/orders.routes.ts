import { Router, type Request } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth } from "../../middleware/auth";
import { checkoutOrderSchema, orderIdParamSchema } from "./orders.schemas";
import { createCheckoutOrder, getOrderInvoice } from "./orders.service";

function getAuthenticatedUser(req: Request) {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

export const ordersRouter = Router();

ordersRouter.use(requireAuth);

ordersRouter.post(
  "/checkout",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const payload = checkoutOrderSchema.parse(req.body);
    const result = await createCheckoutOrder(user, payload);
    res.status(201).json({ data: result });
  })
);

ordersRouter.get(
  "/:id/invoice",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = orderIdParamSchema.parse(req.params);
    const invoice = await getOrderInvoice(user, id);
    res.json({ data: invoice });
  })
);
