import { Router, type Request } from "express";
import { asyncHandler } from "../../lib/async-handler";
import { AppError } from "../../lib/errors";
import { requireAuth } from "../../middleware/auth";
import {
  approveProofSchema,
  createProofRevisionSchema,
  proofActionParamsSchema,
  proofOrderIdParamSchema,
  requestProofChangesSchema,
} from "./proofs.schemas";
import {
  approveProof,
  createProofRevision,
  getOrderProofs,
  requestProofChanges,
} from "./proofs.service";

function getAuthenticatedUser(req: Request) {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

export const proofsRouter = Router();

proofsRouter.use(requireAuth);

proofsRouter.get(
  "/:orderId/proofs",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { orderId } = proofOrderIdParamSchema.parse(req.params);
    const overview = await getOrderProofs(user, orderId);
    res.json({ data: overview });
  })
);

proofsRouter.post(
  "/:orderId/proofs",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { orderId } = proofOrderIdParamSchema.parse(req.params);
    const payload = createProofRevisionSchema.parse(req.body ?? {});
    const created = await createProofRevision(user, orderId, payload);
    res.status(201).json({ data: created });
  })
);

proofsRouter.post(
  "/:orderId/proofs/:proofId/request-changes",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { orderId, proofId } = proofActionParamsSchema.parse(req.params);
    const payload = requestProofChangesSchema.parse(req.body);
    const updated = await requestProofChanges(user, orderId, proofId, payload);
    res.json({ data: updated });
  })
);

proofsRouter.post(
  "/:orderId/proofs/:proofId/approve",
  asyncHandler(async (req, res) => {
    const user = getAuthenticatedUser(req);
    const { orderId, proofId } = proofActionParamsSchema.parse(req.params);
    const payload = approveProofSchema.parse(req.body ?? {});
    const approved = await approveProof(user, orderId, proofId, payload);
    res.json({ data: approved });
  })
);
