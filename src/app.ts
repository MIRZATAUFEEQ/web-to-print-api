import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import type { HealthResponse } from "./contracts/domain";
import { AppError } from "./lib/errors";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";

/**
 * Builds and configures the Express application instance.
 * Preserves raw request body on Stripe webhook routes for signature verification.
 */
export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        // Allow server-to-server / curl / mobile native calls with no Origin header.
        if (!origin) {
          callback(null, true);
          return;
        }
        if (env.allowedOriginsList.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(403, "CORS_FORBIDDEN", "Origin not allowed by CORS"));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  // Stripe webhooks require the raw unparsed payload for HMAC signature checks.
  app.use(
    "/api/v1/webhooks/stripe",
    express.raw({ type: "application/json", limit: "2mb" })
  );

  app.use((req, res, next) => {
    if (req.originalUrl.startsWith("/api/v1/webhooks/stripe")) {
      next();
      return;
    }
    express.json({ limit: "2mb" })(req, res, next);
  });

  app.get("/api/v1/health", (_req: Request, res: Response<HealthResponse>) => {
    res.status(200).json({
      status: "ok",
      version: "v1",
      timestamp: new Date().toISOString(),
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
