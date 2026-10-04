import type { AuthError } from "@supabase/supabase-js";

import { ERROR_MESSAGES } from "@/lib/errors";

/**
 * User-facing messages for password reset (lib/auth/password-actions.ts).
 * Supabase Auth errors are logged server-side and mapped to these; provider
 * messages never reach users.
 */
export const PASSWORD_RESET_MESSAGES = {
  /** Limits that are the same for every address (per client, or Supabase's own). */
  RATE_LIMITED: "Too many requests. Please try again later.",
  INVALID_EMAIL: "Enter a valid email address.",
  LINK_EXPIRED: "Your password reset link has expired. Request a new one to continue.",
  SAME_PASSWORD: "Choose a password that's different from your current one.",
  WEAK_PASSWORD: "That password is too weak. Please choose a stronger one.",
} as const;

/**
 * Shown for every accepted reset request — whether or not the account exists,
 * whether or not Supabase actually sent an email, and when the per-address
 * limit held the email back — so the form can't be used to find out which
 * addresses have accounts.
 */
export function resetEmailSentMessage(email: string): string {
  return (
    `If an account exists for ${email}, we've sent it a link to choose a new password. ` +
    "Open the link in this browser; it works once and expires after a while. " +
    "If nothing arrives in a few minutes, check your spam folder or send another link."
  );
}

type AuthErrorLike = Pick<AuthError, "code">;

/**
 * A reset *request* error to show, or null to answer exactly as if it worked.
 * Only errors that are the same for every address are shown: per-account
 * limits ("you can only request this after N seconds"), mail delivery
 * failures and the like happen only for existing accounts, so revealing them
 * would reveal the account.
 */
export function resetRequestErrorMessage(error: AuthErrorLike): string | null {
  switch (error.code) {
    // Supabase's per-IP request limit, applied before any account lookup. All
    // auth calls come from this server, so it counts the server's IP (every
    // user together): the app's own per-client limit (lib/auth/throttle.ts)
    // is what stops a single client.
    case "over_request_rate_limit":
      return PASSWORD_RESET_MESSAGES.RATE_LIMITED;
    // The address itself was refused (format/domain), before any lookup.
    case "email_address_invalid":
      return PASSWORD_RESET_MESSAGES.INVALID_EMAIL;
    default:
      return null;
  }
}

/** Message for a failed password update on the reset page. */
export function passwordUpdateErrorMessage(error: AuthErrorLike): string {
  switch (error.code) {
    case "same_password":
      return PASSWORD_RESET_MESSAGES.SAME_PASSWORD;
    case "weak_password":
      return PASSWORD_RESET_MESSAGES.WEAK_PASSWORD;
    case "over_request_rate_limit":
      return PASSWORD_RESET_MESSAGES.RATE_LIMITED;
    case "session_not_found":
    case "session_expired":
    case "bad_jwt":
    case "reauthentication_needed":
    case "reauthentication_not_valid":
      return PASSWORD_RESET_MESSAGES.LINK_EXPIRED;
    default:
      return ERROR_MESSAGES.DATABASE;
  }
}
