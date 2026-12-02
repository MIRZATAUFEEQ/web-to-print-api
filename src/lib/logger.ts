import pino from "pino";
import { env } from "../config/env";

/**
 * Structured JSON logger with automatic secret and auth-header redaction.
 */
export const logger = pino({
  level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "*.password",
      "*.token",
      "*.secret",
      "*.serviceRoleKey",
    ],
    censor: "[REDACTED]",
  },
});
