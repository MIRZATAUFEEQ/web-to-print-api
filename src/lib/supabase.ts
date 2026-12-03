import { SupabaseClient, createClient } from "@supabase/supabase-js";
import { assertSupabaseEnvPresent, env } from "../config/env";

let anonClient: SupabaseClient | null = null;
let adminClient: SupabaseClient | null = null;

/**
 * Returns a singleton Supabase client configured with the public anon key.
 * Suitable for auth operations and RLS-enforced queries.
 */
export function getSupabaseAnonClient(): SupabaseClient {
  if (anonClient) {
    return anonClient;
  }

  const { SUPABASE_URL, SUPABASE_ANON_KEY } = assertSupabaseEnvPresent(env);
  anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return anonClient;
}

/**
 * Creates a fresh, stateless Supabase anon client per request for concurrent auth calls
 * (`getUser`, `signInWithPassword`, `refreshSession`) so in-memory session state never leaks across requests.
 */
export function createSupabaseAnonAuthClient(): SupabaseClient {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = assertSupabaseEnvPresent(env);
  return new SupabaseClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Returns a singleton Supabase client configured with the privileged service_role key.
 * Backend-only: MUST NEVER be exposed to frontend or client bundles.
 */
export function getSupabaseAdminClient(): SupabaseClient {
  if (adminClient) {
    return adminClient;
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } =
    assertSupabaseEnvPresent(env);
  adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return adminClient;
}
