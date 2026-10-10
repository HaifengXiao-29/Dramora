import type { AuthError } from "@supabase/supabase-js";

import { ERROR_MESSAGES } from "@/lib/errors";

/**
 * User-facing messages for sign in and sign up (lib/auth/actions.ts).
 * Supabase Auth errors are logged server-side (code and status only) and
 * mapped to these; provider messages never reach users. Password reset has
 * its own map (lib/auth/password-errors.ts).
 */
export const AUTH_MESSAGES = {
  INVALID_CREDENTIALS: "Incorrect email or password.",
  EMAIL_NOT_CONFIRMED: "Please confirm your email address before signing in.",
  WEAK_PASSWORD: "That password is too weak. Please choose a stronger one.",
  SIGNUP_DISABLED: "New sign-ups are currently disabled.",
  /** The address (or the form) was refused before Supabase looked for an account. */
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_SIGNUP: "Check your email address and password, then try again.",
  /** The app's sign-in throttle or a Supabase 429 — the same for every address. */
  LOGIN_RATE_LIMITED: "Too many sign-in attempts. Try again in a few minutes.",
  /**
   * The app's sign-up throttle (per client), or a Supabase limit that doesn't
   * depend on the address (its per-IP request limit, a bare 429). Supabase's
   * per-address email limit is never shown: signup answers it like a sent
   * confirmation (lib/auth/actions.ts), since only addresses without a
   * confirmed account can hit it.
   */
  SIGNUP_RATE_LIMITED: "Too many sign-up attempts. Please try again later.",
} as const;

type AuthErrorLike = Pick<AuthError, "code" | "status">;

/**
 * Supabase answers 429 for every rate limit (request, email send,
 * verification).
 */
function isRateLimited(error: AuthErrorLike): boolean {
  return (
    error.status === 429 ||
    error.code === "over_request_rate_limit" ||
    error.code === "over_email_send_rate_limit"
  );
}

export function loginErrorMessage(error: AuthErrorLike): string {
  if (isRateLimited(error)) return AUTH_MESSAGES.LOGIN_RATE_LIMITED;
  switch (error.code) {
    case "invalid_credentials":
      return AUTH_MESSAGES.INVALID_CREDENTIALS;
    case "email_not_confirmed":
      return AUTH_MESSAGES.EMAIL_NOT_CONFIRMED;
    default:
      return ERROR_MESSAGES.DATABASE;
  }
}

/**
 * A sign-up error to show, or null to answer exactly like a sent
 * confirmation (an allow-list, like resetRequestErrorMessage). Only errors
 * Supabase gives before it looks for an account — the same for every
 * address — may be shown. Everything else (a confirmation email that
 * couldn't be sent or isn't allowed, the per-address email limit, an
 * outage, "already registered" with confirmations off, an unknown code)
 * happens only for some addresses, so showing it would reveal which have
 * accounts: a confirmed address is answered like a new signup and sent
 * nothing, so it never sees those errors.
 */
export function signupErrorMessage(error: AuthErrorLike): string | null {
  switch (error.code) {
    // Supabase's per-address email limit (and its project-wide hourly email
    // budget, reported with the same code): only reachable for an address
    // without a confirmed account.
    case "over_email_send_rate_limit":
      return null;
    // Supabase's per-IP request limit, before any lookup (it counts this
    // server's IP; lib/auth/throttle.ts counts the client).
    case "over_request_rate_limit":
      return AUTH_MESSAGES.SIGNUP_RATE_LIMITED;
    case "weak_password":
      return AUTH_MESSAGES.WEAK_PASSWORD;
    case "email_address_invalid":
      return AUTH_MESSAGES.INVALID_EMAIL;
    case "validation_failed":
      return AUTH_MESSAGES.INVALID_SIGNUP;
    case "signup_disabled":
      return AUTH_MESSAGES.SIGNUP_DISABLED;
    default:
      // A bare 429 (no code) is Supabase's request limit too.
      return error.status === 429 && !error.code ? AUTH_MESSAGES.SIGNUP_RATE_LIMITED : null;
  }
}
