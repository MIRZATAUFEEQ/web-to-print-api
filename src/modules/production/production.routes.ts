import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth, requireRole } from "../../middleware/auth";
import { uploadOrderItemCsv } from "./csv-merge.service";
import { generateOrderPrintFiles } from "./print-engine.service";
import {
  adminOrderIdParamSchema,
  csvUploadBodySchema,
  orderItemCsvParamsSchema,
} from "./production.schemas";

const MAX_CSV_FILE_BYTES = 10 * 1024 * 1024;

const csvUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CSV_FILE_BYTES,
    files: 1,
  },
});

function handleCsvMultipart(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    next();
    return;
  }

  csvUploadMiddleware.single("file")(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        next(
          new AppError(
            413,
            "FILE_TOO_LARGE",
            "Uploaded CSV file exceeds the 10 MB limit"
          )
        );
        return;
      }
      next(new AppError(400, "INVALID_CSV_UPLOAD", err.message));
      return;
    }
    next(err);
  });
}

function getAuthenticatedUser(req: Request) {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

/**
 * Customer/admin variable-data CSV upload router mounted at `/api/v1/orders`.
 */
export const orderCsvRouter = Router();

orderCsvRouter.use(asyncHandler(requireAuth));

orderCsvRouter.post(
  "/:orderId/items/:itemId/csv",
  handleCsvMultipart,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(req);
    const { orderId, itemId } = orderItemCsvParamsSchema.parse(req.params);
    const body = csvUploadBodySchema.parse(req.body ?? {});

    let csvContent: string | undefined = body.csv_content;
    if (req.file) {
      const ext = req.file.originalname.split(".").pop()?.toLowerCase() ?? "";
      const mime = req.file.mimetype.toLowerCase();
      const allowedMimes = new Set([
        "text/csv",
        "text/plain",
        "application/csv",
        "application/vnd.ms-excel",
        "application/octet-stream",
      ]);
      if (ext !== "csv" && !mime.includes("csv")) {
        throw new AppError(
          400,
          "INVALID_FILE_TYPE",
          "Variable-data upload must be a .csv file"
        );
      }
      if (!allowedMimes.has(mime) && ext !== "csv") {
        throw new AppError(
          400,
          "INVALID_FILE_TYPE",
          `Unsupported CSV MIME type '${req.file.mimetype}'`
        );
      }
      csvContent = req.file.buffer.toString("utf8");
    }

    if (!csvContent || csvContent.trim().length === 0) {
      throw new AppError(
        400,
        "CSV_REQUIRED",
        "Provide either a multipart 'file' (.csv) upload or 'csv_content' text"
      );
    }

    const skipInvalidFromQuery = req.query["skip_invalid_rows"] === "true";
    const result = await uploadOrderItemCsv({
      user,
      orderId,
      itemId,
      csvContent,
      skipInvalidRows: body.skip_invalid_rows ?? skipInvalidFromQuery,
    });

    res.status(201).json({ data: result });
  })
);

/**
 * Admin-only print-file generation router mounted at `/api/v1/admin`.
 */
export const adminProductionRouter = Router();

adminProductionRouter.use(asyncHandler(requireAuth), requireRole("admin"));

adminProductionRouter.post(
  "/orders/:orderId/generate-print-files",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { orderId } = adminOrderIdParamSchema.parse(req.params);
    const result = await generateOrderPrintFiles(orderId);
    res.status(201).json({ data: result });
  })
);
