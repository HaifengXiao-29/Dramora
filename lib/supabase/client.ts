import { createBrowserClient } from "@supabase/ssr";

import { requireSupabaseConfig } from "@/lib/env";
import type { Database } from "@/types/database";

/**
 * Supabase client for Client Components.
 *
 * Uses only the public anon key; every query is subject to Row Level Security.
 * Prefer server-side data access (lib/db) — use this only for browser-only
 * features such as realtime subscriptions.
 */
export function createClient() {
  const { url, anonKey } = requireSupabaseConfig();
  return createBrowserClient<Database>(url, anonKey);
}
