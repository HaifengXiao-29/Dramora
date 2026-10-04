import "server-only";

import { cookies } from "next/headers";

/**
 * Supabase SSR auth cookies: sb-<ref>-auth-token (possibly chunked .0, .1…)
 * and the PKCE verifiers (sb-<ref>-auth-token-code-verifier, and the
 * per-flow sb-<ref>-auth-token-flow-<id>-code-verifier /
 * sb-<ref>-auth-token-flows-code-verifier newer auth-js versions write).
 */
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(?:-(?:flow-.+-|flows-)?code-verifier)?(?:\.\d+)?$/;

/**
 * Removes this browser's Supabase session cookies directly, without asking
 * the auth server: the fallback when a `signOut` call fails. auth-js can keep
 * the stored session when it can't reach the server (e.g. an access token it
 * has to refresh first), and every other signOut variant needs the server
 * too. The session itself stays valid on the server until it expires; only
 * this browser stops presenting it. Server Actions and Route Handlers only
 * (cookies are read-only while a Server Component renders).
 */
export async function deleteSessionCookies(): Promise<void> {
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (SUPABASE_AUTH_COOKIE.test(name)) store.delete(name);
  }
}
