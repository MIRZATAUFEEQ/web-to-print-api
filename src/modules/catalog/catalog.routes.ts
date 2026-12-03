import { Router, type Request, type Response } from "express";
import { asyncHandler } from "../../lib/async-handler";
import {
  divisionFilterQuerySchema,
  productSlugParamSchema,
} from "./catalog.schemas";
import {
  getProductBySlug,
  listDivisions,
  listGalleryItems,
  listProducts,
} from "./catalog.service";

/**
 * Router mounted at `/api/v1/divisions` for listing active print divisions.
 */
export const divisionsRouter = Router();

divisionsRouter.get(
  "/",
  asyncHandler(async (_req: Request, res: Response): Promise<void> => {
    const result = await listDivisions();
    res.status(200).json(result);
  })
);

/**
 * Router mounted at `/api/v1/products` for listing configurable products and retrieving template schemas.
 */
export const productsRouter = Router();

productsRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = divisionFilterQuerySchema.parse(req.query);
    const result = await listProducts(query.division);
    res.status(200).json(result);
  })
);

productsRouter.get(
  "/:slug",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const params = productSlugParamSchema.parse(req.params);
    const result = await getProductBySlug(params.slug);
    res.status(200).json(result);
  })
);

/**
 * Router mounted at `/api/v1/gallery` for browsing published live work showcase items.
 */
export const galleryRouter = Router();

galleryRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const query = divisionFilterQuerySchema.parse(req.query);
    const result = await listGalleryItems(query.division);
    res.status(200).json(result);
  })
);
