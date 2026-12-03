import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { calculatePricingSchema } from "./pricing.schemas";
import { calculateProductPricing } from "./pricing.service";

/**
 * Router mounted at `/api/v1/pricing` providing public instant-calculator pricing
 * backed strictly by persisted server product rules, volume tiers, and VAT settings.
 */
export const pricingRouter = Router();

pricingRouter.post(
  "/calculate",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = calculatePricingSchema.parse(req.body);
    const result = await calculateProductPricing(input);
    res.status(200).json(result);
  })
);
