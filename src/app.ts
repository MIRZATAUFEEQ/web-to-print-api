import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import type { HealthResponse } from "./contracts/domain";
import { AppError } from "./lib/errors";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { adminOrdersRouter } from "./modules/admin/admin.routes";
import { authRouter, meRouter } from "./modules/auth/auth.routes";
import { adminCatalogRouter } from "./modules/catalog/admin-catalog.routes";
import {
  divisionsRouter,
  galleryRouter,
  productsRouter,
} from "./modules/catalog/catalog.routes";
import {
  customerOrderActionsRouter,
  customerRouter,
} from "./modules/customer/customer.routes";
import { pricingRouter } from "./modules/pricing/pricing.routes";
import { designsRouter } from "./modules/designer/designs.routes";
import { ordersRouter } from "./modules/orders/orders.routes";
import { webhooksRouter } from "./modules/orders/webhooks.routes";
import {
  adminProductionRouter,
  orderCsvRouter,
} from "./modules/production/production.routes";
import { proofsRouter } from "./modules/proofs/proofs.routes";

/**
 * Enforces HTTPS when running in production behind a TLS-terminating proxy (`x-forwarded-proto`).
 */
export function isPlainHttpInProduction(
  nodeEnv: string,
  forwardedProtoHeader: string | string[] | undefined,
  requestPath: string
): boolean {
  if (nodeEnv !== "production" || requestPath === "/api/v1/health") {
    return false;
  }
  const rawProto = Array.isArray(forwardedProtoHeader)
    ? forwardedProtoHeader[0]
    : forwardedProtoHeader;
  return typeof rawProto === "string" && rawProto.split(",")[0]?.trim().toLowerCase() === "http";
}

/**
 * Builds and configures the Express application instance.
 * Preserves raw request body on Stripe webhook routes for signature verification.
 */
export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(
    helmet({
      hsts:
        env.NODE_ENV === "production"
          ? { maxAge: 31536000, includeSubDomains: true }
          : false,
    })
  );

  app.use((req, _res, next) => {
    if (
      isPlainHttpInProduction(
        env.NODE_ENV,
        req.headers["x-forwarded-proto"],
        req.path
      )
    ) {
      next(new AppError(403, "HTTPS_REQUIRED", "HTTPS is required in production"));
      return;
    }
    next();
  });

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

  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/me", meRouter);
  app.use("/api/v1/divisions", divisionsRouter);
  app.use("/api/v1/products", productsRouter);
  app.use("/api/v1/gallery", galleryRouter);
  app.use("/api/v1/pricing", pricingRouter);
  app.use("/api/v1/designs", designsRouter);
  app.use("/api/v1/customer", customerRouter);
  app.use("/api/v1/orders", customerOrderActionsRouter);
  app.use("/api/v1/orders", ordersRouter);
  app.use("/api/v1/orders", proofsRouter);
  app.use("/api/v1/orders", orderCsvRouter);
  app.use("/api/v1/webhooks", webhooksRouter);
  app.use("/api/v1/admin", adminOrdersRouter);
  app.use("/api/v1/admin", adminCatalogRouter);
  app.use("/api/v1/admin", adminProductionRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
