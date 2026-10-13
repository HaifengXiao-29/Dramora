"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  PASSWORD_RESET_MESSAGES,
  passwordUpdateErrorMessage,
  resetEmailSentMessage,
  resetRequestErrorMessage,
} from "@/lib/auth/password-errors";
import { RECOVERY_PATHS, clearRecovery, hasRecovery } from "@/lib/auth/recovery";
import { ROUTES } from "@/lib/auth/redirect";
import { getAuthContext } from "@/lib/auth/session";
import { endRequestSession } from "@/lib/auth/session-cookies";
import { checkResetRequest } from "@/lib/auth/throttle";
import { getAppUrl, isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";
import { getFormString, validationErrorState, type FormState } from "@/lib/forms";
import { syncLocaleAfterSignIn } from "@/lib/i18n/sync";
import { logger } from "@/lib/logger";
import { withNotice } from "@/lib/notices";
import { createClient } from "@/lib/supabase/server";
import { forgotPasswordSchema, resetPasswordSchema } from "@/lib/validation/password";

/**
 * Password reset: request a link (/forgot-password), then choose a new
 * password (/reset-password). Kept apart from lib/auth/actions.ts (sign in,
 * sign up, sign out). Messages come from lib/auth/password-errors.ts.
 */

export type ForgotPasswordField = "email";
export type ForgotPasswordState = FormState<ForgotPasswordField>;

export type ResetPasswordField = "password" | "confirmPassword";
export type ResetPasswordState = FormState<ResetPasswordField>;

function notConfigured<T extends string>(values?: Partial<Record<T, string>>): FormState<T> {
  logger.error("auth.not_configured");
  return { status: "error", message: ERROR_MESSAGES.NOT_CONFIGURED, values };
}

export async function requestPasswordReset(
  _prev: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  const email = getFormString(formData, "email");
  const parsed = forgotPasswordSchema.safeParse({ email });
  if (!parsed.success) {
    return validationErrorState<ForgotPasswordField>(parsed.error, { email });
  }
  if (!isSupabaseConfigured()) return notConfigured<ForgotPasswordField>({ email });

  // `values` prefills the form again if the user sends another link.
  const sent: ForgotPasswordState = {
    status: "success",
    message: resetEmailSentMessage(parsed.data.email),
    values: { email: parsed.data.email },
  };

  // Counted before Supabase is asked (lib/auth/throttle.ts). The per-client
  // limit doesn't depend on the address, so it may be shown; the per-address
  // limit is answered exactly like a sent email (no email is sent).
  const throttle = await checkResetRequest(parsed.data.email);
  if (throttle === "client_limited") {
    return { status: "error", message: PASSWORD_RESET_MESSAGES.RATE_LIMITED, values: { email } };
  }
  if (throttle === "email_limited") return sent;

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    // A fixed, same-origin target: the callback exchanges the code, then
    // opens the reset page. Never built from user input.
    redirectTo: `${getAppUrl()}/auth/callback?next=${RECOVERY_PATHS.reset}`,
  });

  if (error) {
    logger.warn("auth.password_reset_request_failed", { code: error.code, status: error.status });
    const visible = resetRequestErrorMessage(error);
    if (visible) return { status: "error", message: visible, values: { email } };
  }

  return sent;
}

export async function resetPassword(
  _prev: ResetPasswordState,
  formData: FormData,
): Promise<ResetPasswordState> {
  const parsed = resetPasswordSchema.safeParse({
    password: getFormString(formData, "password"),
    confirmPassword: getFormString(formData, "confirmPassword"),
  });
  // Passwords are never echoed back.
  if (!parsed.success) return validationErrorState<ResetPasswordField>(parsed.error);
  if (!isSupabaseConfigured()) return notConfigured<ResetPasswordField>();

  // Only the user who just followed a reset link, in this browser.
  const context = await getAuthContext();
  if (!context || !(await hasRecovery(context.user.id))) {
    return { status: "error", message: PASSWORD_RESET_MESSAGES.LINK_EXPIRED };
  }

  const { error } = await context.supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    logger.warn("auth.password_reset_failed", { userId: context.user.id, code: error.code, status: error.status });
    return { status: "error", message: passwordUpdateErrorMessage(error) };
  }

  await clearRecovery();
  logger.info("auth.password_reset_completed", { userId: context.user.id });
  await syncLocaleAfterSignIn(context.supabase, context.user.id);
  revalidatePath("/", "layout");
  redirect(withNotice(ROUTES.dashboard, "password-updated"));
}

/**
 * The reset page's only other way out: signs this browser out (local scope;
 * its session cookies are deleted directly if Supabase can't be reached, or
 * if the proxy couldn't verify the session — endRequestSession in
 * lib/auth/session-cookies.ts) and clears the recovery marker. A reset link
 * signs the browser in, and it confirms an address that wasn't confirmed
 * yet — whose password may have been set by someone else who registered it
 * first. So the recovery flow ends with a new password or signed out,
 * never signed in with the old password.
 */
export async function cancelPasswordReset(): Promise<void> {
  if (isSupabaseConfigured()) {
    const supabase = await createClient();
    const failure = await endRequestSession(supabase.auth);
    if (failure) logger.warn("auth.password_reset_cancel_sign_out_failed", { code: failure });
    await clearRecovery();
    logger.info("auth.password_reset_cancelled");
  }
  revalidatePath("/", "layout");
  redirect(withNotice(ROUTES.login, "password-reset-cancelled"));
}
