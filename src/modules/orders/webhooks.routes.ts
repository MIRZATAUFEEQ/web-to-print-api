import { Router } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { handleStripeWebhook } from "./orders.service";

export const webhooksRouter = Router();

webhooksRouter.post(
  "/stripe",
  asyncHandler(async (req, res) => {
    const rawBody = req.body as unknown;
    if (!Buffer.isBuffer(rawBody)) {
      throw new AppError(
        400,
        "INVALID_WEBHOOK_PAYLOAD",
        "Stripe webhook payload must be raw JSON bytes"
      );
    }

    const sigHeader = req.headers["stripe-signature"];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

    const result = await handleStripeWebhook(rawBody, signature);
    res.status(200).json(result);
  })
);
