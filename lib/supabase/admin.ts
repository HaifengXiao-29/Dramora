import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { requireSupabaseConfig } from "@/lib/env";
import { getServiceRoleKey } from "@/lib/env.server";
import type { Database } from "@/types/database";

/**
 * Supabase client with the service-role key. It BYPASSES Row Level Security,
 * so it is reserved for trusted, narrowly scoped server-only modules: the
 * credit service, billing, the AI tools' repositories (analyzer, stories,
 * episodes), the AI quota, analytics, rate limits and the maintenance sweep
 * (the list in AGENTS.md). Those take the user id from the session or a
 * verified webhook, never from input. For anything done on behalf of a user
 * request otherwise, use lib/supabase/server.ts (RLS).
 */

let adminClient: SupabaseClient<Database> | null = null;

export class MissingServiceRoleKeyError extends Error {
  constructor() {
    super("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    this.name = "MissingServiceRoleKeyError";
  }
}

export function isAdminClientConfigured(): boolean {
  return getServiceRoleKey() !== null;
}

export function createAdminClient(): SupabaseClient<Database> {
  if (adminClient) return adminClient;

  const { url } = requireSupabaseConfig();
  const serviceRoleKey = getServiceRoleKey();
  if (!serviceRoleKey) throw new MissingServiceRoleKeyError();

  // Stateless: no session, no token refresh — safe to reuse across requests.
  adminClient = createClient<Database>(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return adminClient;
}
