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
  ALREADY_REGISTERED: "An account with this email already exists. Try signing in.",
  WEAK_PASSWORD: "That password is too weak. Please choose a stronger one.",
  SIGNUP_DISABLED: "New sign-ups are currently disabled.",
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
 * verification). Sign-up checks isAddressEmailLimit first.
 */
function isRateLimited(error: AuthErrorLike): boolean {
  return (
    error.status === 429 ||
    error.code === "over_request_rate_limit" ||
    error.code === "over_email_send_rate_limit"
  );
}

/**
 * Supabase's per-address email limit (and its project-wide hourly email
 * budget, reported with the same code). On sign-up it is only reachable for
 * an address without a confirmed account — a confirmed one is sent nothing —
 * so the sign-up form must answer it exactly like a sent confirmation.
 */
export function isAddressEmailLimit(error: AuthErrorLike): boolean {
  return error.code === "over_email_send_rate_limit";
}

/** Messages that don't depend on which form was used. */
function commonMessage(error: AuthErrorLike): string {
  switch (error.code) {
    case "invalid_credentials":
      return AUTH_MESSAGES.INVALID_CREDENTIALS;
    case "email_not_confirmed":
      return AUTH_MESSAGES.EMAIL_NOT_CONFIRMED;
    // Only when "Confirm email" is off (local development): with it on, as
    // production requires, Supabase answers an existing address like a new one.
    case "user_already_exists":
    case "email_exists":
      return AUTH_MESSAGES.ALREADY_REGISTERED;
    case "weak_password":
      return AUTH_MESSAGES.WEAK_PASSWORD;
    case "signup_disabled":
      return AUTH_MESSAGES.SIGNUP_DISABLED;
    default:
      return ERROR_MESSAGES.DATABASE;
  }
}

export function loginErrorMessage(error: AuthErrorLike): string {
  return isRateLimited(error) ? AUTH_MESSAGES.LOGIN_RATE_LIMITED : commonMessage(error);
}

/** For a sign-up error that isn't the per-address email limit (see isAddressEmailLimit). */
export function signupErrorMessage(error: AuthErrorLike): string {
  return isRateLimited(error) ? AUTH_MESSAGES.SIGNUP_RATE_LIMITED : commonMessage(error);
}
