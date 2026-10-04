"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { AUTH_MESSAGES, isAddressEmailLimit, loginErrorMessage, signupErrorMessage } from "@/lib/auth/errors";
import { clearRecovery } from "@/lib/auth/recovery";
import { ROUTES, safeRedirectPath } from "@/lib/auth/redirect";
import { deleteSessionCookies } from "@/lib/auth/session-cookies";
import { allowLoginAttempt, allowSignupAttempt } from "@/lib/auth/throttle";
import { initializeCredits } from "@/lib/credits/service";
import { getAppUrl, isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";
import {
  getFormString,
  validationErrorState,
  type FormState,
} from "@/lib/forms";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { loginSchema, signupSchema } from "@/lib/validation/auth";

export type AuthField = "email" | "password";
export type AuthFormState = FormState<AuthField>;

/**
 * The answer to an accepted signup that is waiting for email confirmation.
 * It is the same for a new address, a still-unconfirmed one, and one that
 * already has a confirmed account (with "Confirm email" on, Supabase answers
 * that like a new signup and sends nothing), and it is also the answer when
 * Supabase's per-address email limit held the confirmation back — so the
 * form can't tell which addresses have accounts.
 */
function confirmationSentState(email: string): AuthFormState {
  return {
    status: "success",
    message: `Check ${email} for a confirmation link to finish creating your account.`,
  };
}

function notConfiguredState(email: string): AuthFormState {
  logger.error("auth.not_configured");
  return {
    status: "error",
    message: ERROR_MESSAGES.NOT_CONFIGURED,
    values: { email },
  };
}

export async function login(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = getFormString(formData, "email");
  const parsed = loginSchema.safeParse({
    email,
    password: getFormString(formData, "password"),
  });
  if (!parsed.success) {
    return validationErrorState<AuthField>(parsed.error, { email });
  }
  if (!isSupabaseConfigured()) return notConfiguredState(email);

  // Counted before Supabase is asked (lib/auth/throttle.ts); the same answer
  // whether or not the account exists.
  if (!(await allowLoginAttempt(parsed.data.email))) {
    return { status: "error", message: AUTH_MESSAGES.LOGIN_RATE_LIMITED, values: { email } };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    logger.warn("auth.login_failed", { code: error.code, status: error.status });
    return { status: "error", message: loginErrorMessage(error), values: { email } };
  }

  revalidatePath("/", "layout");
  redirect(safeRedirectPath(getFormString(formData, "next")));
}

export async function signup(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const email = getFormString(formData, "email");
  const parsed = signupSchema.safeParse({
    email,
    password: getFormString(formData, "password"),
  });
  if (!parsed.success) {
    return validationErrorState<AuthField>(parsed.error, { email });
  }
  if (!isSupabaseConfigured()) return notConfiguredState(email);

  // Counted per client before Supabase is asked (lib/auth/throttle.ts). The
  // limit doesn't depend on the address, so showing it reveals nothing.
  if (!(await allowSignupAttempt())) {
    return { status: "error", message: AUTH_MESSAGES.SIGNUP_RATE_LIMITED, values: { email } };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    options: {
      emailRedirectTo: `${getAppUrl()}/auth/callback?next=${ROUTES.dashboard}`,
    },
  });

  if (error) {
    logger.warn("auth.signup_failed", { code: error.code, status: error.status });
    // Supabase's per-address email limit is only reachable for an address
    // without a confirmed account (for a confirmed one it sends nothing, so
    // nothing is limited): showing it would reveal which addresses have
    // accounts. Answer exactly as if the confirmation was sent; Supabase
    // returns no user with the error, so there is nothing to initialize or
    // record.
    // Supabase reports its project-wide hourly email budget with the same
    // code, so while that is used up new signups get this answer without an
    // email arriving — the warning above logs the code.
    if (isAddressEmailLimit(error)) return confirmationSentState(parsed.data.email);
    return { status: "error", message: signupErrorMessage(error), values: { email } };
  }

  // Grant the signup credits now. Best-effort: if this fails, the dashboard
  // initializes them on first visit (the operation is idempotent). An empty
  // `identities` list is Supabase's placeholder for an already-registered
  // email (enumeration protection) — there is no new user to initialize.
  if (data.user && data.user.identities?.length !== 0) {
    const credits = await initializeCredits(data.user.id).catch((creditError: unknown) => {
      logger.warn("auth.signup_credit_init_failed", { error: creditError });
      return null;
    });
    // Count the signup once: only when this call set the account up. An
    // unconfirmed user resubmitting the form gets applied: false; if
    // initialization failed, the dashboard's first visit records it instead
    // (getCreditSummary in lib/db/credits.ts).
    if (credits?.applied) await track("signup", { userId: data.user.id, properties: { method: "email" } });
  }

  // Email confirmation disabled: the user is signed in immediately.
  if (data.session) {
    logger.info("auth.signup_completed", { userId: data.user?.id });
    revalidatePath("/", "layout");
    redirect(ROUTES.dashboard);
  }

  // Email confirmation enabled: the same answer whether the address is new,
  // unconfirmed or already confirmed (see confirmationSentState).
  return confirmationSentState(parsed.data.email);
}

export async function logout(): Promise<void> {
  if (isSupabaseConfigured()) {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      logger.error("auth.logout_failed", { code: error.code, error });
      // The sign-out couldn't reach the auth server. auth-js keeps the session
      // in some of those cases (e.g. an expired access token it can't refresh),
      // and any other signOut call needs the server too — so remove this
      // browser's session cookies directly. Other devices stay signed in until
      // their sessions expire.
      await deleteSessionCookies();
    }
    // A pending password-reset marker never outlives the session that set it.
    await clearRecovery();
  }

  revalidatePath("/", "layout");
  redirect(ROUTES.login);
}
