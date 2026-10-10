import "server-only";

import { cookies, headers } from "next/headers";

import { unverifiedSession, type UnverifiedSession } from "@/lib/auth/stored-session";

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

type LocalSignOut = {
  signOut(options: { scope: "local" }): Promise<{ error: { code?: string } | null }>;
};

/**
 * Ends this browser's session: `scope: "local"` revokes that one session on
 * the auth server and clears its cookies through the cookie adapter. If the
 * call fails, auth-js may keep the stored session, so this browser's session
 * cookies are then deleted directly. Returns the failure's code (for the
 * caller's log), or null when Supabase signed the session out.
 */
export async function endLocalSession(auth: LocalSignOut): Promise<string | null> {
  let failure: { code?: string } | null;
  try {
    ({ error: failure } = await auth.signOut({ scope: "local" }));
  } catch {
    failure = { code: "exception" };
  }
  if (!failure) return null;
  await deleteSessionCookies();
  return failure.code ?? "unknown";
}

/**
 * Why the request proxy passed this request on without verifying its session
 * (SESSION_UNVERIFIED_HEADER, lib/supabase/proxy.ts), or null when it did
 * verify it. Such a request counts as signed out, and Supabase isn't asked
 * about its session again: for a cookie the proxy held back from a refresh,
 * that would be the refresh. Outside a request (no proxy ran) it is null.
 */
export async function sessionUnverified(): Promise<UnverifiedSession | null> {
  let requestHeaders: Headers;
  try {
    requestHeaders = await headers();
  } catch {
    return null;
  }
  return unverifiedSession(requestHeaders);
}

/**
 * Ends the session this request came with, in this browser (sign-out paths):
 * endLocalSession — unless the proxy couldn't verify that session
 * (sessionUnverified). Then Supabase isn't asked (signing out a session that
 * needs a refresh refreshes it first, the call the proxy held back), and this
 * browser's session cookies are deleted directly; the session itself stays
 * valid on the server until it expires, as when a sign-out fails. Returns
 * why Supabase didn't sign it out ("unverified", or the failure's code), or
 * null when it did.
 */
export async function endRequestSession(auth: LocalSignOut): Promise<string | null> {
  if (await sessionUnverified()) {
    await deleteSessionCookies();
    return "unverified";
  }
  return endLocalSession(auth);
}
