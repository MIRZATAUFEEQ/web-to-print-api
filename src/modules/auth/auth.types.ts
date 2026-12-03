import type { OrgRole } from "../../contracts/domain";

/**
 * Persisted application roles allowed for authenticated users.
 */
export type AuthUserRole = "customer" | "admin";

/**
 * Authenticated user context attached to `req.user` after JWT verification
 * and database profile/organization lookup.
 */
export interface AuthenticatedUser {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: AuthUserRole;
  organization_id: string;
  org_role: OrgRole;
  access_token: string;
}

/**
 * Public-safe user profile representation returned by auth endpoints.
 */
export interface AuthProfileView {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: AuthUserRole;
}

/**
 * Organization/account representation returned alongside user profile data.
 */
export interface AuthOrganizationView {
  id: string;
  name: string;
  billing_email: string | null;
  tax_number: string | null;
  is_corporate: boolean;
  org_role: OrgRole;
}

/**
 * Bearer JWT session payload returned on signup, login, and token refresh.
 */
export interface AuthSessionTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number | null;
  token_type: "bearer";
}

/**
 * Combined session, profile, and organization response for auth endpoints.
 */
export interface AuthSessionResponse {
  session: AuthSessionTokens;
  user: AuthProfileView;
  organization: AuthOrganizationView;
}

/**
 * Current authenticated user profile and organization response (`GET/PATCH /api/v1/me`).
 */
export interface AuthMeResponse {
  user: AuthProfileView;
  organization: AuthOrganizationView;
}

/**
 * Input payload for registering a new customer account.
 */
export interface SignupCustomerInput {
  email: string;
  password: string;
  full_name?: string | undefined;
  phone?: string | undefined;
  organization_name?: string | undefined;
}

/**
 * Input payload for email/password authentication.
 */
export interface LoginWithPasswordInput {
  email: string;
  password: string;
}

/**
 * Editable organization billing/display fields for `PATCH /api/v1/me`.
 */
export interface UpdateMeOrganizationInput {
  name?: string | undefined;
  billing_email?: string | null | undefined;
  tax_number?: string | null | undefined;
}

/**
 * Editable profile and organization fields for `PATCH /api/v1/me`.
 */
export interface UpdateMeInput {
  full_name?: string | null | undefined;
  phone?: string | null | undefined;
  organization?: UpdateMeOrganizationInput | undefined;
}
