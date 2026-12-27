import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp, isPlainHttpInProduction } from "../src/app";
import { assertSupabaseEnvPresent, parseEnv } from "../src/config/env";
import {
  DIVISION_SLUGS,
  ORDER_STAGES,
  PROOF_STATUSES,
  USER_ROLES,
} from "../src/contracts/domain";
import { ARTWORK_SIGNED_URL_TTL_SECONDS } from "../src/modules/designer/artwork-upload.service";
import { PROOF_SIGNED_URL_TTL_SECONDS } from "../src/modules/production/approval-gate";

describe("API foundation & health check", () => {
  const app = createApp();

  it("GET /api/v1/health returns 200 OK with v1 status payload", async () => {
    const res = await request(app).get("/api/v1/health");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "ok",
      version: "v1",
    });
    expect(typeof (res.body as { timestamp?: unknown }).timestamp).toBe("string");
  });

  it("returns structured 404 JSON for unknown routes", async () => {
    const res = await request(app).get("/api/v1/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route GET /api/v1/does-not-exist was not found",
      },
    });
  });

  it("validates environment configuration and fails fast in production when Supabase vars are missing", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        ALLOWED_ORIGINS: "https://example.com",
      })
    ).toThrow(/Missing required Supabase environment variables/);

    expect(() =>
      assertSupabaseEnvPresent({
        SUPABASE_URL: "https://example.supabase.co",
      })
    ).toThrow(/SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("exposes canonical domain enums matching PRD.MD and AGENT.MD", () => {
    expect(USER_ROLES).toEqual(["public", "customer", "admin"]);
    expect(DIVISION_SLUGS).toEqual([
      "labels_stickers",
      "race_event_numbers",
      "mtb_boards",
      "stamps",
      "trophies",
      "laser_cut_work",
    ]);
    expect(ORDER_STAGES).toEqual([
      "quote",
      "order",
      "artwork",
      "proof",
      "production",
      "completed",
    ]);
    expect(PROOF_STATUSES).toEqual([
      "pending_review",
      "changes_requested",
      "approved",
      "superseded",
    ]);
  });

  it("enforces strict CORS allowlist and rejects disallowed origins with 403", async () => {
    const allowed = await request(app)
      .get("/api/v1/health")
      .set("Origin", "http://localhost:3000");
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000"
    );

    const disallowed = await request(app)
      .get("/api/v1/health")
      .set("Origin", "https://evil.example.com");
    expect(disallowed.status).toBe(403);
    expect(disallowed.body).toMatchObject({
      error: {
        code: "CORS_FORBIDDEN",
      },
    });
  });

  it("returns structured 400 JSON for malformed JSON payloads", async () => {
    const res = await request(app)
      .post("/api/v1/any-json-endpoint")
      .set("Content-Type", "application/json")
      .send("{invalid-json");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: "INVALID_JSON",
        message: "Malformed JSON request body",
      },
    });
  });

  it("enforces production security invariants: no wildcard CORS, HTTPS proxy check, and signed URL TTL <= 300s", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        ALLOWED_ORIGINS: "*",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_ANON_KEY: "anon-placeholder",
        SUPABASE_SERVICE_ROLE_KEY: "service-role-placeholder",
      })
    ).toThrow(/ALLOWED_ORIGINS must specify explicit origins/);

    expect(isPlainHttpInProduction("production", "http", "/api/v1/orders")).toBe(true);
    expect(isPlainHttpInProduction("production", "https", "/api/v1/orders")).toBe(false);
    expect(isPlainHttpInProduction("production", "http", "/api/v1/health")).toBe(false);
    expect(isPlainHttpInProduction("development", "http", "/api/v1/orders")).toBe(false);

    expect(ARTWORK_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(300);
    expect(PROOF_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(300);
  });
});
