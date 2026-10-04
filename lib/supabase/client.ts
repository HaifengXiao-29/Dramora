import { createBrowserClient } from "@supabase/ssr";

import { requireSupabaseConfig } from "@/lib/env";
import type { Database } from "@/types/database";

/**
 * Supabase client for Client Components. Currently unused.
 *
 * Uses only the public anon key; every query is subject to Row Level Security.
 * The session cookies are HttpOnly (lib/supabase/cookies.ts), so this client
 * never sees the signed-in user: it acts as anon, and nothing that needs the
 * user may use it. Supabase auth calls (sign-in, refresh, sign-out) must stay
 * on the server. Using it for a signed-in browser feature (e.g. realtime)
 * means revisiting that decision first (tests/auth-cookies.test.ts keeps it
 * unimported until then).
 */
export function createClient() {
  const { url, anonKey } = requireSupabaseConfig();
  return createBrowserClient<Database>(url, anonKey);
}
