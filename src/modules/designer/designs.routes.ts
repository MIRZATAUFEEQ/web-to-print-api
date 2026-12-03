import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth } from "../../middleware/auth";
import {
  MAX_ARTWORK_FILE_BYTES,
  processAndUploadArtwork,
} from "./artwork-upload.service";
import {
  createSavedDesignSchema,
  designIdParamSchema,
  previewProofSchema,
  updateSavedDesignSchema,
} from "./designer.schemas";
import {
  createSavedDesign,
  deleteSavedDesign,
  generateDesignProofPreview,
  getSavedDesignById,
  listSavedDesigns,
  updateSavedDesign,
} from "./designs.service";

const artworkUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ARTWORK_FILE_BYTES,
    files: 1,
  },
}).single("file");

function handleSingleArtworkUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  artworkUploadMiddleware(req, res, (err: unknown) => {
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
            "Artwork file exceeds the maximum allowed size of 50 MB"
          )
        );
        return;
      }

      next(new AppError(400, "INVALID_ARTWORK_FILE", err.message));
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

export const designsRouter = Router();

designsRouter.use(requireAuth);

designsRouter.post(
  "/upload-artwork",
  handleSingleArtworkUpload,
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const file = req.file;
    if (!file) {
      throw new AppError(
        400,
        "MISSING_ARTWORK_FILE",
        "Multipart form field 'file' is required"
      );
    }

    const uploaded = await processAndUploadArtwork(user.id, {
      originalname: file.originalname,
      mimetype: file.mimetype,
      buffer: file.buffer,
    });

    res.status(201).json({ data: uploaded });
  })
);

designsRouter.post(
  "/preview-proof",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const payload = previewProofSchema.parse(req.body);
    const preview = await generateDesignProofPreview(user, payload);
    res.json({ data: preview });
  })
);

designsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const payload = createSavedDesignSchema.parse(req.body);
    const created = await createSavedDesign(user, payload);
    res.status(201).json({ data: created });
  })
);

designsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const items = await listSavedDesigns(user);
    res.json({ data: items });
  })
);

designsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = designIdParamSchema.parse(req.params);
    const design = await getSavedDesignById(user, id);
    res.json({ data: design });
  })
);

designsRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = designIdParamSchema.parse(req.params);
    const payload = updateSavedDesignSchema.parse(req.body);
    const updated = await updateSavedDesign(user, id, payload);
    res.json({ data: updated });
  })
);

designsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { id } = designIdParamSchema.parse(req.params);
    const result = await deleteSavedDesign(user, id);
    res.json({ data: result });
  })
);
