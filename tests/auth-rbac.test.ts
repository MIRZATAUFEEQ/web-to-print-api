import crypto from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { ApiErrorBody } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import {
  optionalAuth,
  requireAuth,
  requireRole,
} from "../src/middleware/auth";
import { errorHandler } from "../src/middleware/error-handler";
import type {
  AuthMeResponse,
  AuthSessionResponse,
} from "../src/modules/auth/auth.types";

const TEST_TIMEOUT_MS = 25_000;

interface RbacAuthResponse {
  userId: string | null;
  role: string | null;
}

interface RbacRoleCheckResponse {
  ok: boolean;
  role: string | null;
}

interface RbacOptionalResponse {
  hasUser: boolean;
  userId: string | null;
  role: string | null;
}

function buildIsolatedRbacApp(): Express {
  const rbacApp = express();
  rbacApp.use(express.json());

  rbacApp.get("/rbac/auth", requireAuth, (req: Request, res: Response) => {
    res.status(200).json({
      userId: req.user?.id ?? null,
      role: req.user?.role ?? null,
    });
  });

  rbacApp.get(
    "/rbac/admin-only",
    requireAuth,
    requireRole("admin"),
    (req: Request, res: Response) => {
      res.status(200).json({
        ok: true,
        role: req.user?.role ?? null,
      });
    }
  );

  rbacApp.get(
    "/rbac/role-without-auth",
    requireRole("admin"),
    (_req: Request, res: Response) => {
      res.status(200).json({ ok: true });
    }
  );

  rbacApp.get(
    "/rbac/customer-or-admin",
    requireAuth,
    requireRole("customer", "admin"),
    (req: Request, res: Response) => {
      res.status(200).json({
        ok: true,
        role: req.user?.role ?? null,
      });
    }
  );

  rbacApp.get(
    "/rbac/optional",
    optionalAuth,
    (req: Request, res: Response) => {
      res.status(200).json({
        hasUser: req.user !== undefined,
        userId: req.user?.id ?? null,
        role: req.user?.role ?? null,
      });
    }
  );

  rbacApp.use(errorHandler);
  return rbacApp;
}

describe("Auth & RBAC integration (Step 1.3)", () => {
  const app = createApp();
  const rbacApp = buildIsolatedRbacApp();
  const adminClient = getSupabaseAdminClient();

  const runId = crypto.randomUUID().slice(0, 8);
  const customerEmail = `auth-rbac-cust-${runId}@example.com`;
  const customerPassword = `CustPass!${runId}99`;
  const adminEmail = `auth-rbac-admin-${runId}@example.com`;
  const adminPassword = `AdminPass!${runId}99`;

  const createdUserIds = new Set<string>();
  const createdOrgIds = new Set<string>();

  let customerUserId = "";
  let customerOrgId = "";
  let customerAccessToken = "";
  let customerRefreshToken = "";

  function trackAccount(userId?: string, orgId?: string): void {
    if (userId) {
      createdUserIds.add(userId);
    }
    if (orgId) {
      createdOrgIds.add(orgId);
    }
  }

  afterAll(async () => {
    const userIds = Array.from(createdUserIds);

    if (userIds.length > 0) {
      const { data: memberships } = await adminClient
        .from("organization_members")
        .select("organization_id")
        .in("user_id", userIds);

      for (const row of memberships ?? []) {
        if (typeof row.organization_id === "string") {
          createdOrgIds.add(row.organization_id);
        }
      }

      for (const userId of userIds) {
        const { error } = await adminClient.auth.admin.deleteUser(userId);
        if (error) {
          throw new Error(
            `Failed to delete ephemeral test user ${userId}: ${error.message}`
          );
        }
      }
    }

    const orgIds = Array.from(createdOrgIds);
    if (orgIds.length > 0) {
      const { error } = await adminClient
        .from("organizations")
        .delete()
        .in("id", orgIds);
      if (error) {
        throw new Error(
          `Failed to delete ephemeral test organizations: ${error.message}`
        );
      }
    }
  }, TEST_TIMEOUT_MS);

  it(
    "POST /api/v1/auth/signup creates a customer account and personal org, ignoring role escalation",
    async () => {
      const res = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: customerEmail.toUpperCase(),
          password: customerPassword,
          full_name: "Ephemeral Customer",
          phone: "+447700900123",
          organization_name: "Ephemeral Print Co",
          role: "admin",
        });

      expect(res.status).toBe(201);
      const body = res.body as AuthSessionResponse;
      trackAccount(body.user?.id, body.organization?.id);

      expect(body.session.token_type).toBe("bearer");
      expect(typeof body.session.access_token).toBe("string");
      expect(body.session.access_token.length).toBeGreaterThan(20);
      expect(typeof body.session.refresh_token).toBe("string");
      expect(body.session.refresh_token.length).toBeGreaterThan(10);

      expect(body.user).toMatchObject({
        email: customerEmail,
        full_name: "Ephemeral Customer",
        phone: "+447700900123",
        role: "customer",
      });

      expect(body.organization).toMatchObject({
        name: "Ephemeral Print Co",
        billing_email: customerEmail,
        is_corporate: false,
        org_role: "owner",
      });

      // Verify persisted DB profile role remains strictly 'customer'.
      const { data: profileRow, error: profileError } = await adminClient
        .from("profiles")
        .select("role")
        .eq("id", body.user.id)
        .single<{ role: string }>();

      expect(profileError).toBeNull();
      expect(profileRow?.role).toBe("customer");

      customerUserId = body.user.id;
      customerOrgId = body.organization.id;
      customerAccessToken = body.session.access_token;
      customerRefreshToken = body.session.refresh_token;
    },
    TEST_TIMEOUT_MS
  );

  it(
    "POST /api/v1/auth/signup returns 409 EMAIL_ALREADY_EXISTS for duplicate email",
    async () => {
      const res = await request(app).post("/api/v1/auth/signup").send({
        email: customerEmail,
        password: customerPassword,
      });

      expect(res.status).toBe(409);
      const body = res.body as ApiErrorBody;
      expect(body.error.code).toBe("EMAIL_ALREADY_EXISTS");
    },
    TEST_TIMEOUT_MS
  );

  it(
    "POST /api/v1/auth/login succeeds with valid credentials and returns 401 INVALID_CREDENTIALS on bad password",
    async () => {
      const invalidRes = await request(app).post("/api/v1/auth/login").send({
        email: customerEmail,
        password: "WrongPassword123!",
      });

      expect(invalidRes.status).toBe(401);
      expect((invalidRes.body as ApiErrorBody).error.code).toBe(
        "INVALID_CREDENTIALS"
      );

      const validRes = await request(app).post("/api/v1/auth/login").send({
        email: customerEmail,
        password: customerPassword,
      });

      expect(validRes.status).toBe(200);
      const body = validRes.body as AuthSessionResponse;
      expect(typeof body.session.access_token).toBe("string");
      expect(typeof body.session.refresh_token).toBe("string");
      expect(body.user.id).toBe(customerUserId);
      expect(body.user.role).toBe("customer");
      expect(body.organization.id).toBe(customerOrgId);

      customerAccessToken = body.session.access_token;
      customerRefreshToken = body.session.refresh_token;
    },
    TEST_TIMEOUT_MS
  );

  it(
    "POST /api/v1/auth/refresh exchanges a valid refresh token and rejects an invalid one with 401",
    async () => {
      const invalidRes = await request(app).post("/api/v1/auth/refresh").send({
        refresh_token: "invalid-refresh-token-value",
      });

      expect(invalidRes.status).toBe(401);
      expect((invalidRes.body as ApiErrorBody).error.code).toBe(
        "INVALID_REFRESH_TOKEN"
      );

      const validRes = await request(app).post("/api/v1/auth/refresh").send({
        refresh_token: customerRefreshToken,
      });

      expect(validRes.status).toBe(200);
      const body = validRes.body as AuthSessionResponse;
      expect(typeof body.session.access_token).toBe("string");
      expect(body.session.access_token.length).toBeGreaterThan(20);
      expect(typeof body.session.refresh_token).toBe("string");
      expect(body.user.id).toBe(customerUserId);
      expect(body.organization.id).toBe(customerOrgId);

      customerAccessToken = body.session.access_token;
      customerRefreshToken = body.session.refresh_token;
    },
    TEST_TIMEOUT_MS
  );

  it(
    "GET /api/v1/me enforces Bearer auth, rejects missing/invalid JWTs, and ignores spoofed role/user headers",
    async () => {
      const missingRes = await request(app).get("/api/v1/me");
      expect(missingRes.status).toBe(401);
      expect((missingRes.body as ApiErrorBody).error.code).toBe("UNAUTHORIZED");

      const malformedRes = await request(app)
        .get("/api/v1/me")
        .set("Authorization", "Bearer not.a.valid.jwt");
      expect(malformedRes.status).toBe(401);
      expect((malformedRes.body as ApiErrorBody).error.code).toBe(
        "UNAUTHORIZED"
      );

      const validRes = await request(app)
        .get("/api/v1/me")
        .set("Authorization", `Bearer ${customerAccessToken}`)
        .set("x-role", "admin")
        .set("x-user-id", "00000000-0000-0000-0000-000000000000");

      expect(validRes.status).toBe(200);
      const body = validRes.body as AuthMeResponse;
      expect(body.user).toMatchObject({
        id: customerUserId,
        email: customerEmail,
        role: "customer",
      });
      expect(body.organization).toMatchObject({
        id: customerOrgId,
        org_role: "owner",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "PATCH /api/v1/me updates profile and organization billing details while preventing role escalation",
    async () => {
      const patchRes = await request(app)
        .patch("/api/v1/me")
        .set("Authorization", `Bearer ${customerAccessToken}`)
        .send({
          full_name: "Updated Customer Name",
          phone: "+447700900999",
          role: "admin",
          organization: {
            name: "Updated Print Studio",
            billing_email: "billing@updated-studio.example.com",
            tax_number: "GB123456789",
          },
        });

      expect(patchRes.status).toBe(200);
      const patchBody = patchRes.body as AuthMeResponse;
      expect(patchBody.user).toMatchObject({
        id: customerUserId,
        full_name: "Updated Customer Name",
        phone: "+447700900999",
        role: "customer",
      });
      expect(patchBody.organization).toMatchObject({
        id: customerOrgId,
        name: "Updated Print Studio",
        billing_email: "billing@updated-studio.example.com",
        tax_number: "GB123456789",
      });

      const getRes = await request(app)
        .get("/api/v1/me")
        .set("Authorization", `Bearer ${customerAccessToken}`);

      expect(getRes.status).toBe(200);
      const getBody = getRes.body as AuthMeResponse;
      expect(getBody.user).toMatchObject({
        id: customerUserId,
        full_name: "Updated Customer Name",
        phone: "+447700900999",
        role: "customer",
      });
      expect(getBody.organization).toMatchObject({
        id: customerOrgId,
        name: "Updated Print Studio",
        billing_email: "billing@updated-studio.example.com",
        tax_number: "GB123456789",
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "RBAC middleware enforces optionalAuth, requireAuth, requireRole('admin'), and requireRole('customer', 'admin')",
    async () => {
      // Unauthenticated requests to requireAuth and requireRole('admin') return 401.
      const unauthProtected = await request(rbacApp).get("/rbac/auth");
      expect(unauthProtected.status).toBe(401);
      expect((unauthProtected.body as ApiErrorBody).error.code).toBe(
        "UNAUTHORIZED"
      );

      const unauthAdmin = await request(rbacApp).get("/rbac/admin-only");
      expect(unauthAdmin.status).toBe(401);
      expect((unauthAdmin.body as ApiErrorBody).error.code).toBe(
        "UNAUTHORIZED"
      );

      const unauthRoleOnly = await request(rbacApp).get(
        "/rbac/role-without-auth"
      );
      expect(unauthRoleOnly.status).toBe(401);
      expect((unauthRoleOnly.body as ApiErrorBody).error.code).toBe(
        "UNAUTHORIZED"
      );

      // Customer JWT calling requireRole('admin') returns 403 FORBIDDEN.
      const custAdminRes = await request(rbacApp)
        .get("/rbac/admin-only")
        .set("Authorization", `Bearer ${customerAccessToken}`);
      expect(custAdminRes.status).toBe(403);
      expect((custAdminRes.body as ApiErrorBody).error.code).toBe("FORBIDDEN");

      // Customer JWT calling requireRole('customer', 'admin') returns 200.
      const custAllowedRes = await request(rbacApp)
        .get("/rbac/customer-or-admin")
        .set("Authorization", `Bearer ${customerAccessToken}`);
      expect(custAllowedRes.status).toBe(200);
      expect(custAllowedRes.body as RbacRoleCheckResponse).toEqual({
        ok: true,
        role: "customer",
      });

      // Provision an ephemeral user and promote via service_role in profiles.
      const adminSignupRes = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: adminEmail,
          password: adminPassword,
          full_name: "Ephemeral Admin",
        });
      expect(adminSignupRes.status).toBe(201);
      const adminSignupBody = adminSignupRes.body as AuthSessionResponse;
      trackAccount(adminSignupBody.user.id, adminSignupBody.organization.id);

      const { error: promoteError } = await adminClient
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", adminSignupBody.user.id);
      expect(promoteError).toBeNull();

      const adminLoginRes = await request(app).post("/api/v1/auth/login").send({
        email: adminEmail,
        password: adminPassword,
      });
      expect(adminLoginRes.status).toBe(200);
      const adminLoginBody = adminLoginRes.body as AuthSessionResponse;
      expect(adminLoginBody.user.role).toBe("admin");

      const adminAccessToken = adminLoginBody.session.access_token;

      // Promoted ephemeral Admin calling requireRole('admin') returns 200.
      const adminOnlyRes = await request(rbacApp)
        .get("/rbac/admin-only")
        .set("Authorization", `Bearer ${adminAccessToken}`);
      expect(adminOnlyRes.status).toBe(200);
      expect(adminOnlyRes.body as RbacRoleCheckResponse).toEqual({
        ok: true,
        role: "admin",
      });

      const authCheckRes = await request(rbacApp)
        .get("/rbac/auth")
        .set("Authorization", `Bearer ${customerAccessToken}`);
      expect(authCheckRes.status).toBe(200);
      expect(authCheckRes.body as RbacAuthResponse).toEqual({
        userId: customerUserId,
        role: "customer",
      });

      // optionalAuth attaches req.user when valid Bearer JWT is provided.
      const optValidRes = await request(rbacApp)
        .get("/rbac/optional")
        .set("Authorization", `Bearer ${customerAccessToken}`);
      expect(optValidRes.status).toBe(200);
      expect(optValidRes.body as RbacOptionalResponse).toEqual({
        hasUser: true,
        userId: customerUserId,
        role: "customer",
      });

      // optionalAuth leaves req.user undefined for anonymous or invalid-token requests.
      const optAnonRes = await request(rbacApp).get("/rbac/optional");
      expect(optAnonRes.status).toBe(200);
      expect(optAnonRes.body as RbacOptionalResponse).toEqual({
        hasUser: false,
        userId: null,
        role: null,
      });

      const optInvalidRes = await request(rbacApp)
        .get("/rbac/optional")
        .set("Authorization", "Bearer invalid.jwt.token");
      expect(optInvalidRes.status).toBe(200);
      expect(optInvalidRes.body as RbacOptionalResponse).toEqual({
        hasUser: false,
        userId: null,
        role: null,
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    "POST /api/v1/auth/logout revokes active session and returns 401 when token is missing",
    async () => {
      const missingRes = await request(app).post("/api/v1/auth/logout");
      expect(missingRes.status).toBe(401);
      expect((missingRes.body as ApiErrorBody).error.code).toBe("UNAUTHORIZED");

      const logoutRes = await request(app)
        .post("/api/v1/auth/logout")
        .set("Authorization", `Bearer ${customerAccessToken}`);

      expect(logoutRes.status).toBe(200);
      expect(logoutRes.body).toEqual({ success: true });

      const meAfterLogoutRes = await request(app)
        .get("/api/v1/me")
        .set("Authorization", `Bearer ${customerAccessToken}`);
      expect(meAfterLogoutRes.status).toBe(401);
      expect((meAfterLogoutRes.body as ApiErrorBody).error.code).toBe(
        "UNAUTHORIZED"
      );
    },
    TEST_TIMEOUT_MS
  );
});
