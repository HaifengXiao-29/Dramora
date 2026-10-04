/**
 * Who a verified session belongs to, for the proxy, getAuthContext() and the
 * auth callback.
 *
 * Anonymous Supabase sessions (`is_anonymous: true`, from signInAnonymously)
 * are never users of this app: they would otherwise get the free signup
 * credits and the paid tools without an account. Anonymous sign-ins are off
 * (supabase/config.toml `enable_anonymous_sign_ins = false`, and the same in
 * the production dashboard); this keeps it safe if that is ever switched on.
 */

type SessionClaims = { sub?: unknown; is_anonymous?: unknown };

/** The signed-in user's id, or null for no session, a session without a subject, or an anonymous one. */
export function signedInUserId(claims: SessionClaims | null | undefined): string | null {
  if (!claims || typeof claims.sub !== "string" || claims.sub.length === 0) return null;
  if (claims.is_anonymous === true) return null;
  return claims.sub;
}

export function isAnonymousSession(claims: SessionClaims | null | undefined): boolean {
  return claims?.is_anonymous === true;
}
