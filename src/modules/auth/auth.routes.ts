import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { AppError } from "../../lib/errors";
import { requireAuth } from "../../middleware/auth";
import {
  loginSchema,
  refreshSchema,
  signupSchema,
  updateMeSchema,
} from "./auth.schemas";
import {
  getMe,
  loginWithPassword,
  logoutSession,
  refreshAuthSession,
  signupCustomer,
  updateMe,
} from "./auth.service";
import type { AuthenticatedUser } from "./auth.types";

/**
 * Wraps async route handlers and middleware so any rejected promise forwards to Express error handling.
 */
function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void handler(req, res, next).catch(next);
  };
}

function getAuthenticatedUser(req: Request): AuthenticatedUser {
  if (!req.user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return req.user;
}

/**
 * Router mounted at `/api/v1/auth` for signup, login, token refresh, and logout.
 */
export const authRouter = Router();

authRouter.post(
  "/signup",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = signupSchema.parse(req.body);
    const result = await signupCustomer(input);
    res.status(201).json(result);
  })
);

authRouter.post(
  "/login",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = loginSchema.parse(req.body);
    const result = await loginWithPassword(input);
    res.status(200).json(result);
  })
);

authRouter.post(
  "/refresh",
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = refreshSchema.parse(req.body);
    const result = await refreshAuthSession(input.refresh_token);
    res.status(200).json(result);
  })
);

authRouter.post(
  "/logout",
  asyncHandler(requireAuth),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(req);
    await logoutSession(user.access_token);
    res.status(200).json({ success: true });
  })
);

/**
 * Router mounted at `/api/v1/me` for retrieving and updating the authenticated user's profile & org.
 */
export const meRouter = Router();

meRouter.get(
  "/",
  asyncHandler(requireAuth),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(req);
    const result = await getMe(user.id);
    res.status(200).json(result);
  })
);

meRouter.patch(
  "/",
  asyncHandler(requireAuth),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const user = getAuthenticatedUser(req);
    const input = updateMeSchema.parse(req.body);
    const result = await updateMe(user, input);
    res.status(200).json(result);
  })
);
