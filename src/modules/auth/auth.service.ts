import type { Session } from "@supabase/supabase-js";
import type { OrgRole } from "../../contracts/domain";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import {
  createSupabaseAnonAuthClient,
  getSupabaseAdminClient,
} from "../../lib/supabase";
import type {
  AuthMeResponse,
  AuthOrganizationView,
  AuthProfileView,
  AuthSessionResponse,
  AuthSessionTokens,
  AuthUserRole,
  AuthenticatedUser,
  LoginWithPasswordInput,
  SignupCustomerInput,
  UpdateMeInput,
} from "./auth.types";

interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: AuthUserRole;
}

interface OrganizationMemberRow {
  organization_id: string;
  org_role: OrgRole;
}

interface OrganizationRow {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
  is_corporate: boolean;
}

interface LoadedAccountContext {
  profile: AuthProfileView;
  organization: AuthOrganizationView;
}

function toProfileView(row: ProfileRow): AuthProfileView {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    phone: row.phone,
    role: row.role,
  };
}

function toOrganizationView(
  row: OrganizationRow,
  orgRole: OrgRole
): AuthOrganizationView {
  return {
    id: row.id,
    name: row.name,
    billing_email: row.billing_email,
    tax_number: row.tax_number,
    is_corporate: row.is_corporate,
    org_role: orgRole,
  };
}

function mapSessionTokens(session: Session): AuthSessionTokens {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_in: session.expires_in,
    expires_at: session.expires_at ?? null,
    token_type: "bearer",
  };
}

function isDuplicateEmailError(error: {
  code?: string | undefined;
  status?: number | undefined;
  message: string;
}): boolean {
  if (error.code === "email_exists" || error.code === "user_already_exists") {
    return true;
  }
  if (error.status === 422 && /already|exists|registered/i.test(error.message)) {
    return true;
  }
  return /already\s+(been\s+)?registered|already\s+exists/i.test(error.message);
}

/**
 * Loads the persisted profile and primary organization membership for a verified auth user ID.
 * Always queries via service_role by verified `userId` only — never trusts client headers/payloads.
 */
async function loadUserProfileAndOrganization(
  userId: string
): Promise<LoadedAccountContext> {
  const adminClient = getSupabaseAdminClient();

  const [profileRes, membershipRes] = await Promise.all([
    adminClient
      .from("profiles")
      .select("id, email, full_name, phone, role")
      .eq("id", userId)
      .maybeSingle<ProfileRow>(),
    adminClient
      .from("organization_members")
      .select("organization_id, org_role")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle<OrganizationMemberRow>(),
  ]);

  if (profileRes.error) {
    logger.error(
      { userId, code: profileRes.error.code, message: profileRes.error.message },
      "Failed to query user profile"
    );
    throw new AppError(500, "AUTH_LOOKUP_FAILED", "Failed to load user account");
  }

  if (!profileRes.data) {
    throw new AppError(
      401,
      "PROFILE_NOT_FOUND",
      "Authenticated user profile was not found"
    );
  }

  if (membershipRes.error) {
    logger.error(
      {
        userId,
        code: membershipRes.error.code,
        message: membershipRes.error.message,
      },
      "Failed to query user organization membership"
    );
    throw new AppError(500, "AUTH_LOOKUP_FAILED", "Failed to load user account");
  }

  if (!membershipRes.data) {
    throw new AppError(
      401,
      "PROFILE_NOT_FOUND",
      "Authenticated user organization membership was not found"
    );
  }

  const orgRes = await adminClient
    .from("organizations")
    .select("id, name, billing_email, tax_number, is_corporate")
    .eq("id", membershipRes.data.organization_id)
    .maybeSingle<OrganizationRow>();

  if (orgRes.error) {
    logger.error(
      {
        userId,
        organizationId: membershipRes.data.organization_id,
        code: orgRes.error.code,
        message: orgRes.error.message,
      },
      "Failed to query user organization"
    );
    throw new AppError(500, "AUTH_LOOKUP_FAILED", "Failed to load user account");
  }

  if (!orgRes.data) {
    throw new AppError(
      401,
      "PROFILE_NOT_FOUND",
      "Authenticated user organization was not found"
    );
  }

  return {
    profile: toProfileView(profileRes.data),
    organization: toOrganizationView(orgRes.data, membershipRes.data.org_role),
  };
}

/**
 * Verifies a Supabase Bearer JWT using a stateless anon auth client and resolves
 * the user's persisted role and primary organization from Postgres.
 */
export async function resolveUserFromAccessToken(
  accessToken: string
): Promise<AuthenticatedUser> {
  const token = accessToken.trim();
  if (token.length === 0) {
    throw new AppError(
      401,
      "UNAUTHORIZED",
      "Invalid or expired authentication token"
    );
  }

  const authClient = createSupabaseAnonAuthClient();
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data.user) {
    throw new AppError(
      401,
      "UNAUTHORIZED",
      "Invalid or expired authentication token"
    );
  }

  const { profile, organization } = await loadUserProfileAndOrganization(
    data.user.id
  );

  return {
    id: profile.id,
    email: profile.email,
    full_name: profile.full_name,
    phone: profile.phone,
    role: profile.role,
    organization_id: organization.id,
    org_role: organization.org_role,
    access_token: token,
  };
}

/**
 * Registers a new customer account via Supabase Auth (`role` is never accepted from input;
 * Postgres `handle_new_user()` trigger enforces `role = 'customer'`) and signs in to return tokens.
 */
export async function signupCustomer(
  input: SignupCustomerInput
): Promise<AuthSessionResponse> {
  const email = input.email.trim().toLowerCase();
  const adminClient = getSupabaseAdminClient();

  const userMetadata: Record<string, string> = {};
  if (input.full_name !== undefined && input.full_name.trim().length > 0) {
    userMetadata.full_name = input.full_name.trim();
  }
  if (input.phone !== undefined && input.phone.trim().length > 0) {
    userMetadata.phone = input.phone.trim();
  }
  if (
    input.organization_name !== undefined &&
    input.organization_name.trim().length > 0
  ) {
    userMetadata.organization_name = input.organization_name.trim();
  }

  // Never pass `role` in user_metadata; handle_new_user() enforces 'customer'.
  const { data: created, error: createError } =
    await adminClient.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      user_metadata: userMetadata,
    });

  if (createError) {
    if (isDuplicateEmailError(createError)) {
      throw new AppError(
        409,
        "EMAIL_ALREADY_EXISTS",
        "An account with this email already exists"
      );
    }
    if (createError.status !== undefined && createError.status >= 400 && createError.status < 500) {
      throw new AppError(400, "SIGNUP_FAILED", createError.message);
    }
    logger.error(
      { code: createError.code, status: createError.status },
      "Supabase admin.createUser failed"
    );
    throw new AppError(500, "SIGNUP_FAILED", "Failed to create user account");
  }

  if (!created.user) {
    throw new AppError(500, "SIGNUP_FAILED", "Failed to create user account");
  }

  const authClient = createSupabaseAnonAuthClient();
  const { data: signInData, error: signInError } =
    await authClient.auth.signInWithPassword({
      email,
      password: input.password,
    });

  if (signInError || !signInData.session) {
    logger.error(
      { userId: created.user.id, code: signInError?.code },
      "Failed to sign in newly created customer"
    );
    throw new AppError(
      500,
      "SIGNUP_SESSION_FAILED",
      "Account created but failed to establish initial session"
    );
  }

  const { profile, organization } = await loadUserProfileAndOrganization(
    created.user.id
  );

  if (profile.role !== "customer") {
    throw new AppError(
      403,
      "FORBIDDEN",
      "Self-registration is restricted to customer accounts"
    );
  }

  return {
    session: mapSessionTokens(signInData.session),
    user: profile,
    organization,
  };
}

/**
 * Authenticates an existing customer or admin with email and password, returning JWT tokens
 * alongside their DB-resolved profile and organization.
 */
export async function loginWithPassword(
  input: LoginWithPasswordInput
): Promise<AuthSessionResponse> {
  const email = input.email.trim().toLowerCase();
  const authClient = createSupabaseAnonAuthClient();

  const { data, error } = await authClient.auth.signInWithPassword({
    email,
    password: input.password,
  });

  if (error || !data.session || !data.user) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const { profile, organization } = await loadUserProfileAndOrganization(
    data.user.id
  );

  return {
    session: mapSessionTokens(data.session),
    user: profile,
    organization,
  };
}

/**
 * Exchanges a valid Supabase refresh token for a fresh access/refresh token pair.
 */
export async function refreshAuthSession(
  refreshToken: string
): Promise<AuthSessionResponse> {
  const token = refreshToken.trim();
  if (token.length === 0) {
    throw new AppError(
      401,
      "INVALID_REFRESH_TOKEN",
      "Invalid or expired refresh token"
    );
  }

  const authClient = createSupabaseAnonAuthClient();
  const { data, error } = await authClient.auth.refreshSession({
    refresh_token: token,
  });

  if (error || !data.session || !data.user) {
    throw new AppError(
      401,
      "INVALID_REFRESH_TOKEN",
      "Invalid or expired refresh token"
    );
  }

  const { profile, organization } = await loadUserProfileAndOrganization(
    data.user.id
  );

  return {
    session: mapSessionTokens(data.session),
    user: profile,
    organization,
  };
}

/**
 * Revokes the active Supabase Auth session associated with the provided access token.
 */
export async function logoutSession(accessToken: string): Promise<void> {
  const token = accessToken.trim();
  if (token.length === 0) {
    throw new AppError(
      401,
      "UNAUTHORIZED",
      "Invalid or expired authentication token"
    );
  }

  const adminClient = getSupabaseAdminClient();
  const { error } = await adminClient.auth.admin.signOut(token);

  if (error) {
    if (
      error.status === 401 ||
      error.status === 403 ||
      error.code === "session_not_found" ||
      error.code === "bad_jwt"
    ) {
      throw new AppError(
        401,
        "UNAUTHORIZED",
        "Invalid or expired authentication token"
      );
    }

    logger.error(
      { code: error.code, status: error.status },
      "Failed to revoke user session"
    );
    throw new AppError(500, "LOGOUT_FAILED", "Failed to revoke user session");
  }
}

/**
 * Returns the authenticated user's profile and primary organization details.
 */
export async function getMe(userId: string): Promise<AuthMeResponse> {
  const { profile, organization } = await loadUserProfileAndOrganization(userId);
  return {
    user: profile,
    organization,
  };
}

/**
 * Updates allowed self-service profile fields (`full_name`, `phone` — never `role`) and
 * organization billing fields (`name`, `billing_email`, `tax_number` — never `is_corporate`)
 * when the caller is an organization owner or platform admin.
 */
export async function updateMe(
  user: AuthenticatedUser,
  input: UpdateMeInput
): Promise<AuthMeResponse> {
  const profilePatch: {
    full_name?: string | null;
    phone?: string | null;
  } = {};

  if (input.full_name !== undefined) {
    profilePatch.full_name = input.full_name;
  }
  if (input.phone !== undefined) {
    profilePatch.phone = input.phone;
  }

  const orgPatch: {
    name?: string;
    billing_email?: string | null;
    tax_number?: string | null;
  } = {};

  if (input.organization !== undefined) {
    if (input.organization.name !== undefined) {
      orgPatch.name = input.organization.name;
    }
    if (input.organization.billing_email !== undefined) {
      orgPatch.billing_email = input.organization.billing_email;
    }
    if (input.organization.tax_number !== undefined) {
      orgPatch.tax_number = input.organization.tax_number;
    }
  }

  const hasOrgUpdates = Object.keys(orgPatch).length > 0;
  if (hasOrgUpdates && user.org_role !== "owner" && user.role !== "admin") {
    throw new AppError(
      403,
      "FORBIDDEN",
      "Only organization owners can update billing details"
    );
  }

  const adminClient = getSupabaseAdminClient();

  if (Object.keys(profilePatch).length > 0) {
    const { error: profileUpdateError } = await adminClient
      .from("profiles")
      .update(profilePatch)
      .eq("id", user.id);

    if (profileUpdateError) {
      logger.error(
        {
          userId: user.id,
          code: profileUpdateError.code,
          message: profileUpdateError.message,
        },
        "Failed to update user profile"
      );
      throw new AppError(
        500,
        "PROFILE_UPDATE_FAILED",
        "Failed to update user profile"
      );
    }
  }

  if (hasOrgUpdates) {
    const { error: orgUpdateError } = await adminClient
      .from("organizations")
      .update(orgPatch)
      .eq("id", user.organization_id);

    if (orgUpdateError) {
      logger.error(
        {
          userId: user.id,
          organizationId: user.organization_id,
          code: orgUpdateError.code,
          message: orgUpdateError.message,
        },
        "Failed to update organization billing details"
      );
      throw new AppError(
        500,
        "ORGANIZATION_UPDATE_FAILED",
        "Failed to update organization details"
      );
    }
  }

  return getMe(user.id);
}
