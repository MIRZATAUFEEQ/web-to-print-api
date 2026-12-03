import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { requireAuth, requireRole } from "../../middleware/auth";
import {
  createDivisionSchema,
  createProductSchema,
  createTemplateSchema,
  updateDivisionSchema,
  updateProductSchema,
  uuidParamSchema,
} from "./catalog.schemas";
import {
  createDivision,
  createProduct,
  createTemplate,
  updateDivision,
  updateProduct,
} from "./admin-catalog.service";

/**
 * Admin catalog extensibility router mounted at `/api/v1/admin`.
 * Every route strictly requires authenticated `admin` role resolved from DB.
 */
export const adminCatalogRouter = Router();

adminCatalogRouter.use(asyncHandler(requireAuth), requireRole("admin"));

adminCatalogRouter.post(
  "/divisions",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = createDivisionSchema.parse(req.body);
    const division = await createDivision(input);
    res.status(201).json({ division });
  })
);

adminCatalogRouter.patch(
  "/divisions/:id",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const params = uuidParamSchema.parse(req.params);
    const input = updateDivisionSchema.parse(req.body);
    const division = await updateDivision(params.id, input);
    res.status(200).json({ division });
  })
);

adminCatalogRouter.post(
  "/products",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = createProductSchema.parse(req.body);
    const product = await createProduct(input);
    res.status(201).json({ product });
  })
);

adminCatalogRouter.patch(
  "/products/:id",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const params = uuidParamSchema.parse(req.params);
    const input = updateProductSchema.parse(req.body);
    const product = await updateProduct(params.id, input);
    res.status(200).json({ product });
  })
);

adminCatalogRouter.post(
  "/templates",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = createTemplateSchema.parse(req.body);
    const template = await createTemplate(input);
    res.status(201).json({ template });
  })
);
