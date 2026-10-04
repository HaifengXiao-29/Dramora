import "server-only";

import { cookies } from "next/headers";

import { secureCookies } from "@/lib/supabase/cookies";

/**
 * Password recovery marker. A reset link (browser-bound PKCE `?code=` only)
 * signs the user in and lands on /reset-password via /auth/callback, which
 * sets this short-lived, httpOnly cookie bound to that user — only when the
 * exchanged session really is a recovery (auth-js `redirectType`). The reset
 * page and its action require it.
 *
 * What it does: /reset-password and its action require a signed-in session for
 * the same user as this (unsigned, httpOnly) marker, which is set only after a
 * recovery exchange, lasts 30 minutes and is cleared on sign-out and after a
 * successful reset. It is a convenience guard, not a server-side control: the
 * marker is just the user id, and Supabase itself lets any signed-in session
 * change its password with `updateUser`, without the current one
 * (`secure_password_change` is off, the Supabase default; turning it on is the
 * product owner's decision).
 */

export const RECOVERY_PATHS = {
  forgot: "/forgot-password",
  reset: "/reset-password",
} as const;

/** Where the reset link sends users when it can't be used. */
export const RECOVERY_LINK_EXPIRED = `${RECOVERY_PATHS.forgot}?error=link_expired`;

export const RECOVERY_COOKIE = "password_recovery";
/** Long enough to choose a password; the reset link itself expires sooner or later per Supabase config. */
export const RECOVERY_MAX_AGE_SECONDS = 30 * 60;

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    // The same rule as the session cookies (Secure on https and in production).
    secure: secureCookies(),
    // Sent only to the reset page (and its server action, which posts there).
    path: RECOVERY_PATHS.reset,
    maxAge,
  };
}

/** Call after a reset link's code has been exchanged for this user's recovery session. */
export async function markRecovery(userId: string): Promise<void> {
  const store = await cookies();
  store.set(RECOVERY_COOKIE, userId, cookieOptions(RECOVERY_MAX_AGE_SECONDS));
}

/** True when this browser arrived through a reset link for this user. */
export async function hasRecovery(userId: string): Promise<boolean> {
  const store = await cookies();
  return store.get(RECOVERY_COOKIE)?.value === userId;
}

export async function clearRecovery(): Promise<void> {
  const store = await cookies();
  store.set(RECOVERY_COOKIE, "", cookieOptions(0));
}
