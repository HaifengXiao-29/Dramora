"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { AUTH_MESSAGES, loginErrorMessage, signupErrorMessage } from "@/lib/auth/errors";
import { clearRecovery } from "@/lib/auth/recovery";
import { ROUTES, safeRedirectPath } from "@/lib/auth/redirect";
import { deleteSessionCookies, sessionUnverified } from "@/lib/auth/session-cookies";
import { allowLoginAttempt, allowSignupAttempt } from "@/lib/auth/throttle";
import { initializeCredits } from "@/lib/credits/service";
import { getAppUrl, isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";
import {
  getFormString,
  validationErrorState,
  type FormState,
} from "@/lib/forms";
import { syncLocaleAfterSignIn } from "@/lib/i18n/sync";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { loginSchema, signupSchema } from "@/lib/validation/auth";

export type AuthField = "email" | "password";
export type AuthFormState = FormState<AuthField>;

/**
 * The answer to an accepted signup that is waiting for email confirmation.
 * It is the same for a new address, a still-unconfirmed one, and one that
 * already has a confirmed account (with "Confirm email" on, Supabase answers
 * that like a new signup and sends nothing), and it is also the answer to
 * every Supabase error that depends on the address (e.g. its per-address
 * email limit held the confirmation back, or the email couldn't be sent) —
 * so the form can't tell which addresses have accounts.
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
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    logger.warn("auth.login_failed", { code: error.code, status: error.status });
    return { status: "error", message: loginErrorMessage(error), values: { email } };
  }

  // The account's language wins on this device too (never fails the sign-in).
  if (data.user) await syncLocaleAfterSignIn(supabase, data.user.id);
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
    // Only errors that are the same for every address are shown (an
    // allow-list, lib/auth/errors.ts). Any other error — a confirmation email
    // that couldn't be sent or isn't allowed, Supabase's per-address email
    // limit, an outage — happens only for addresses without a confirmed
    // account (a confirmed one is answered like a new signup and sent
    // nothing), so it is answered exactly as if the confirmation was sent.
    // Supabase returns no user with an error: nothing to initialize or
    // record. Logged as an error, so a broken mailer stays visible although
    // the form says "check your email".
    const visible = signupErrorMessage(error);
    if (!visible) {
      logger.error("auth.signup_failed", { code: error.code, status: error.status, shown: false });
      return confirmationSentState(parsed.data.email);
    }
    logger.warn("auth.signup_failed", { code: error.code, status: error.status, shown: true });
    return { status: "error", message: visible, values: { email } };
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
    // The new account keeps the language this device is using.
    if (data.user) await syncLocaleAfterSignIn(supabase, data.user.id);
    revalidatePath("/", "layout");
    redirect(ROUTES.dashboard);
  }

  // Email confirmation enabled: the same answer whether the address is new,
  // unconfirmed or already confirmed (see confirmationSentState).
  return confirmationSentState(parsed.data.email);
}

export async function logout(): Promise<void> {
  if (isSupabaseConfigured()) {
    const unverified = await sessionUnverified();
    if (unverified) {
      // The proxy couldn't verify this session (lib/supabase/proxy.ts): a
      // sign-out would ask Supabase about it again — for a session held back
      // from a refresh, refresh it first. Remove this browser's session
      // cookies directly instead; other devices stay signed in until their
      // sessions expire.
      logger.warn("auth.logout_unverified_session", { reason: unverified });
      await deleteSessionCookies();
    } else {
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
    }
    // A pending password-reset marker never outlives the session that set it.
    await clearRecovery();
  }

  revalidatePath("/", "layout");
  redirect(ROUTES.login);
}
