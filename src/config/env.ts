import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().max(65535).default(4000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  ALLOWED_ORIGINS: z.string().min(1).default("http://localhost:3000"),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (val) =>
        val.startsWith("postgres://") || val.startsWith("postgresql://"),
      "DATABASE_URL must start with postgres:// or postgresql://"
    )
    .optional(),
  SUPABASE_BUCKET_ARTWORK_UPLOADS: z.string().min(1).default("artwork-uploads"),
  SUPABASE_BUCKET_PROOFS: z.string().min(1).default("proofs"),
  SUPABASE_BUCKET_PRODUCTION_FILES: z.string().min(1).default("production-files"),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().email().default("orders@digitalheroes.co.in"),
  FRONTEND_BASE_URL: z.string().url().default("http://localhost:3000"),
  SEED_CUSTOMER_EMAIL: z.string().email().optional(),
  SEED_CUSTOMER_PASSWORD: z.string().min(1).optional(),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(1).optional(),
});

export type AppEnv = z.infer<typeof envSchema> & {
  allowedOriginsList: string[];
};

/**
 * Parses and validates raw environment variables using Zod.
 * Fails fast in production if Supabase credentials are missing.
 */
export function parseEnv(raw: NodeJS.ProcessEnv): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${fieldErrors}`);
  }

  const data = parsed.data;
  if (data.NODE_ENV === "production") {
    assertSupabaseEnvPresent(data);
  }

  const allowedOriginsList = data.ALLOWED_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (
    data.NODE_ENV === "production" &&
    (allowedOriginsList.length === 0 || allowedOriginsList.includes("*"))
  ) {
    throw new Error(
      "Invalid environment configuration: ALLOWED_ORIGINS must specify explicit origins (no '*') in production"
    );
  }

  return {
    ...data,
    allowedOriginsList,
  };
}

/**
 * Ensures required Supabase environment variables are present before creating clients.
 */
export function assertSupabaseEnvPresent(config: {
  SUPABASE_URL?: string | undefined;
  SUPABASE_ANON_KEY?: string | undefined;
  SUPABASE_SERVICE_ROLE_KEY?: string | undefined;
}): {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
} {
  const missing: string[] = [];
  if (!config.SUPABASE_URL) missing.push("SUPABASE_URL");
  if (!config.SUPABASE_ANON_KEY) missing.push("SUPABASE_ANON_KEY");
  if (!config.SUPABASE_SERVICE_ROLE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");

  if (missing.length > 0) {
    throw new Error(
      `Missing required Supabase environment variables: ${missing.join(", ")}`
    );
  }

  return {
    SUPABASE_URL: config.SUPABASE_URL!,
    SUPABASE_ANON_KEY: config.SUPABASE_ANON_KEY!,
    SUPABASE_SERVICE_ROLE_KEY: config.SUPABASE_SERVICE_ROLE_KEY!,
  };
}

export const env: AppEnv = parseEnv(process.env);

/** Returns true when a real non-placeholder Stripe secret key is configured. */
export function isStripeConfigured(config: AppEnv = env): boolean {
  const key = config.STRIPE_SECRET_KEY?.trim();
  return Boolean(key && !key.includes("placeholder"));
}

/** Returns true when a real non-placeholder Stripe webhook secret is configured. */
export function isStripeWebhookSecretConfigured(config: AppEnv = env): boolean {
  const secret = config.STRIPE_WEBHOOK_SECRET?.trim();
  return Boolean(secret && !secret.includes("placeholder"));
}

/** Returns true when a real non-placeholder Resend API key is configured. */
export function isResendConfigured(config: AppEnv = env): boolean {
  const key = config.RESEND_API_KEY?.trim();
  return Boolean(key && !key.includes("placeholder"));
}
