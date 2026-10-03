"use server";

import type { AuthError } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { track } from "@/lib/analytics";
import { clearRecovery } from "@/lib/auth/recovery";
import { ROUTES, safeRedirectPath } from "@/lib/auth/redirect";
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

/** Maps Supabase Auth errors to safe, user-facing messages. */
function authErrorMessage(error: AuthError): string {
  switch (error.code) {
    case "invalid_credentials":
      return "Incorrect email or password.";
    case "email_not_confirmed":
      return "Please confirm your email address before signing in.";
    case "user_already_exists":
    case "email_exists":
      return "An account with this email already exists. Try signing in.";
    case "weak_password":
      return "That password is too weak. Please choose a stronger one.";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "Too many attempts. Please wait a moment and try again.";
    case "signup_disabled":
      return "New sign-ups are currently disabled.";
    default:
      return ERROR_MESSAGES.DATABASE;
  }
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

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    logger.warn("auth.login_failed", { code: error.code, status: error.status });
    return { status: "error", message: authErrorMessage(error), values: { email } };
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

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    options: {
      emailRedirectTo: `${getAppUrl()}/auth/callback?next=${ROUTES.dashboard}`,
    },
  });

  if (error) {
    logger.warn("auth.signup_failed", { code: error.code, status: error.status });
    return { status: "error", message: authErrorMessage(error), values: { email } };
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

  // Email confirmation enabled. The same message is shown whether or not the
  // address was already registered, so accounts cannot be enumerated.
  return {
    status: "success",
    message: `Check ${parsed.data.email} for a confirmation link to finish creating your account.`,
  };
}

/** Supabase SSR session cookies: sb-<ref>-auth-token (possibly chunked .0, .1…) and the PKCE verifier. */
const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(?:-code-verifier)?(?:\.\d+)?$/;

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
      const store = await cookies();
      for (const { name } of store.getAll()) {
        if (SUPABASE_AUTH_COOKIE.test(name)) store.delete(name);
      }
    }
    // A pending password-reset marker never outlives the session that set it.
    await clearRecovery();
  }

  revalidatePath("/", "layout");
  redirect(ROUTES.login);
}
