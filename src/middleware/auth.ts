import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "../lib/errors";
import { resolveUserFromAccessToken } from "../modules/auth/auth.service";
import type { AuthUserRole } from "../modules/auth/auth.types";

/**
 * Extracts a Bearer token from the `Authorization` header (case-insensitive scheme).
 * Returns `null` when the header is missing or malformed.
 */
export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    return null;
  }

  return match[1];
}

/**
 * Attaches `req.user` when a valid Bearer JWT is present.
 * Leaves `req.user` undefined for anonymous or invalid/expired tokens without failing the request.
 */
export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    next();
    return;
  }

  try {
    req.user = await resolveUserFromAccessToken(token);
  } catch {
    // Treat invalid or expired tokens as unauthenticated on optional-auth routes.
    req.user = undefined;
  }

  next();
}

/**
 * Enforces a valid Bearer JWT and populates `req.user` from persisted DB identity/role records.
 * Passes `401 UNAUTHORIZED` (or `401 PROFILE_NOT_FOUND`) to Express error handling on failure.
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
    return;
  }

  try {
    req.user = await resolveUserFromAccessToken(token);
    next();
  } catch (err: unknown) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(
      new AppError(
        401,
        "UNAUTHORIZED",
        "Invalid or expired authentication token"
      )
    );
  }
}

/**
 * Restricts route access to users holding one of `allowedRoles` (DB-resolved `req.user.role`).
 * Returns `401 UNAUTHORIZED` when unauthenticated and `403 FORBIDDEN` when role is insufficient.
 */
export function requireRole(
  ...allowedRoles: ReadonlyArray<AuthUserRole>
): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(
        new AppError(
          403,
          "FORBIDDEN",
          "You do not have permission to perform this action"
        )
      );
      return;
    }

    next();
  };
}
