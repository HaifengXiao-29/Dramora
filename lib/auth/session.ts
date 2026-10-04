import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { isAnonymousSession, signedInUserId } from "@/lib/auth/claims";
import { ROUTES } from "@/lib/auth/redirect";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

export type AuthUser = {
  id: string;
  email: string | null;
};

export type AuthContext = {
  user: AuthUser;
  supabase: Awaited<ReturnType<typeof createClient>>;
};

/**
 * Returns the verified user and a request-scoped Supabase client, or null.
 *
 * `getClaims()` verifies the session JWT (it does not trust the cookie
 * blindly). Memoized per request with React `cache`, so layouts, pages and
 * data functions can all call it without extra round-trips. Anonymous
 * sessions count as signed out.
 */
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  // Auth is per-request by definition: never let a page that depends on the
  // user be prerendered or cached, even when Supabase is not configured.
  await connection();

  if (!isSupabaseConfigured()) {
    return null;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();

  if (error) {
    logger.warn("auth.get_claims_failed", { error });
    return null;
  }

  const claims = data?.claims;
  const userId = signedInUserId(claims);
  if (!userId) {
    // An anonymous session is treated as signed out (lib/auth/claims.ts).
    if (isAnonymousSession(claims)) logger.warn("auth.anonymous_session_ignored");
    return null;
  }

  return {
    supabase,
    user: {
      id: userId,
      email: typeof claims?.email === "string" ? claims.email : null,
    },
  };
});

export async function getCurrentUser(): Promise<AuthUser | null> {
  const context = await getAuthContext();
  return context?.user ?? null;
}

/**
 * For Server Components: returns the auth context or redirects to /login.
 * Server actions should use the data layer instead, which reports a
 * user-facing "Please sign in" error rather than redirecting mid-form.
 */
export async function requireUser(): Promise<AuthContext> {
  const context = await getAuthContext();
  if (!context) {
    redirect(ROUTES.login);
  }
  return context;
}
