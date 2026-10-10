import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Sign in and sign up (lib/auth/actions.ts): the app-level throttles are
 * consumed before Supabase is called, their messages don't depend on whether
 * an account exists, Supabase's address-independent 429s map to the same
 * messages, sign-up answers Supabase's per-address email limit exactly like
 * a sent confirmation, and the post-sign-in redirect only ever follows a
 * safe `next`.
 */

const mocks = vi.hoisted(() => ({
  headers: new Headers({ "x-forwarded-for": "203.0.113.7" }),
  consume: vi.fn<(name: string, subject: string) => Promise<boolean>>(),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  initializeCredits: vi.fn(),
  track: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => mocks.headers, cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  consumeRateLimit: mocks.consume,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithPassword: mocks.signInWithPassword, signUp: mocks.signUp } }),
}));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: mocks.initializeCredits }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
  getAppUrl: () => "https://app.example.com",
}));

import { login, signup, type AuthFormState } from "@/lib/auth/actions";
import { AUTH_MESSAGES, loginErrorMessage, signupErrorMessage } from "@/lib/auth/errors";
import { ERROR_MESSAGES } from "@/lib/errors";
import { logger } from "@/lib/logger";

import { HOSTILE_REDIRECTS } from "./support/auth-redirects";

const idle: AuthFormState = { status: "idle" };
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const credentials = (extra: Record<string, string> = {}) =>
  form({ email: "writer@example.com", password: "correct horse battery", ...extra });

const authError = (code: string | undefined, status: number) =>
  Object.assign(new Error("provider detail: writer@example.com"), { code, status, name: "AuthApiError" });

const exhausted = (...names: string[]) =>
  mocks.consume.mockImplementation(async (name: string) => !names.includes(name));

async function redirectOf(action: Promise<unknown>): Promise<string> {
  try {
    await action;
  } catch (error) {
    const url = (error as { url?: string }).url;
    if (url !== undefined) return url;
    throw error;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  vi.clearAllMocks();
  exhausted();
  mocks.signInWithPassword.mockResolvedValue({ data: { user: { id: USER }, session: {} }, error: null });
  mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [{}] }, session: null }, error: null });
  mocks.initializeCredits.mockResolvedValue({ applied: true });
});

describe("login throttle", () => {
  it("is consumed before Supabase is asked", async () => {
    mocks.signInWithPassword.mockImplementation(async () => {
      expect(mocks.consume.mock.calls.map(([name]) => name)).toEqual(["loginPerClient", "loginPerEmail"]);
      return { data: {}, error: null };
    });
    await redirectOf(login(idle, credentials()));
    expect(mocks.signInWithPassword).toHaveBeenCalledTimes(1);
  });

  it.each(["loginPerClient", "loginPerEmail"])(
    "answers %s with a generic message, without calling Supabase",
    async (limit) => {
      exhausted(limit);
      expect(await login(idle, credentials())).toEqual({
        status: "error",
        message: "Too many sign-in attempts. Try again in a few minutes.",
        values: { email: "writer@example.com" },
      });
      expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    },
  );

  it("answers the same whether or not the account exists", async () => {
    exhausted("loginPerEmail");
    const existing = await login(idle, credentials());
    mocks.signInWithPassword.mockResolvedValue({ data: {}, error: authError("invalid_credentials", 400) });
    const unknown = await login(idle, credentials());
    expect(unknown).toEqual(existing);
  });

  it("isn't consumed by input that fails validation", async () => {
    const result = await login(idle, form({ email: "nope", password: "" }));
    expect(result.status).toBe("error");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    ["over_request_rate_limit", 429],
    [undefined, 429],
    ["over_email_send_rate_limit", 429],
  ])("maps Supabase's %s (%i) to the same message", async (code, status) => {
    mocks.signInWithPassword.mockResolvedValue({ data: {}, error: authError(code, status) });
    expect(await login(idle, credentials())).toMatchObject({ message: AUTH_MESSAGES.LOGIN_RATE_LIMITED });
  });

  it("keeps the other sign-in messages, and never shows provider text", async () => {
    mocks.signInWithPassword.mockResolvedValue({ data: {}, error: authError("invalid_credentials", 400) });
    expect(await login(idle, credentials())).toMatchObject({ message: "Incorrect email or password." });
    mocks.signInWithPassword.mockResolvedValue({ data: {}, error: authError("unexpected_failure", 500) });
    const result = await login(idle, credentials());
    expect(result.message).toBe(ERROR_MESSAGES.DATABASE);
    expect(JSON.stringify(result)).not.toContain("provider detail");
    expect(logger.warn).toHaveBeenCalledWith("auth.login_failed", { code: "unexpected_failure", status: 500 });
  });
});

describe("login redirect", () => {
  it.each(HOSTILE_REDIRECTS)("goes to the dashboard for next=%j", async (next) => {
    expect(await redirectOf(login(idle, credentials({ next })))).toBe("/dashboard");
  });

  it("follows a safe next, normalized", async () => {
    expect(await redirectOf(login(idle, credentials({ next: "/dashboard/stories?tab=x" })))).toBe("/dashboard/stories?tab=x");
    expect(await redirectOf(login(idle, credentials({ next: "/dashboard/x/../credits" })))).toBe("/dashboard/credits");
    expect(await redirectOf(login(idle, credentials()))).toBe("/dashboard");
  });
});

describe("signup redirect", () => {
  it("always goes to the dashboard when signed in right away, whatever next says", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [{}] }, session: {} }, error: null });
    for (const next of ["/.//evil.com", "//evil.com", "https://evil.com", "/dashboard/credits"]) {
      expect(await redirectOf(signup(idle, credentials({ next })))).toBe("/dashboard");
    }
  });

  it("sends the confirmation link only to this app's callback", async () => {
    await signup(idle, credentials({ next: "/.//evil.com" }));
    expect(mocks.signUp).toHaveBeenCalledWith(
      expect.objectContaining({ options: { emailRedirectTo: "https://app.example.com/auth/callback?next=/dashboard" } }),
    );
  });
});

describe("signup throttle", () => {
  it("is consumed per client before Supabase is asked", async () => {
    mocks.signUp.mockImplementation(async () => {
      expect(mocks.consume.mock.calls.map(([name]) => name)).toEqual(["signupPerClient"]);
      return { data: { user: null, session: null }, error: null };
    });
    await signup(idle, credentials());
    expect(mocks.signUp).toHaveBeenCalledTimes(1);
  });

  it("answers a used-up limit with a generic message, without calling Supabase", async () => {
    exhausted("signupPerClient");
    expect(await signup(idle, credentials())).toEqual({
      status: "error",
      message: AUTH_MESSAGES.SIGNUP_RATE_LIMITED,
      values: { email: "writer@example.com" },
    });
    expect(mocks.signUp).not.toHaveBeenCalled();
    expect(mocks.initializeCredits).not.toHaveBeenCalled();
  });

  // Limits that don't depend on the address: Supabase's per-IP request limit and a bare 429.
  it.each([
    ["over_request_rate_limit", 429],
    [undefined, 429],
  ])("maps Supabase's %s (%i) to the same message", async (code, status) => {
    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: authError(code, status) });
    expect(await signup(idle, credentials())).toEqual({
      status: "error",
      message: AUTH_MESSAGES.SIGNUP_RATE_LIMITED,
      values: { email: "writer@example.com" },
    });
    expect(mocks.initializeCredits).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("answers Supabase's per-address email limit exactly like a sent confirmation", async () => {
    // Only an address without a confirmed account can hit it: a confirmed
    // one is answered like a new signup and sent nothing.
    const sent = await signup(idle, credentials());
    expect(sent).toEqual({
      status: "success",
      message: "Check writer@example.com for a confirmation link to finish creating your account.",
    });
    vi.clearAllMocks();

    mocks.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("over_email_send_rate_limit", 429),
    });
    expect(await signup(idle, credentials())).toEqual(sent);
    expect(mocks.initializeCredits).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  // An allow-list: errors Supabase gives only for an address without a
  // confirmed account (a confirmed one is answered like a new signup and sent
  // nothing) must look exactly like a sent confirmation, or the form would
  // enumerate accounts.
  it.each([
    ["unexpected_failure", 500], // "Error sending confirmation email" (SMTP outage)
    ["email_address_not_authorized", 400], // built-in mailer: recipient not allowed
    ["hook_timeout", 422], // Send Email hook
    ["hook_payload_invalid_content_type", 500],
    ["user_already_exists", 422], // "Confirm email" off
    ["email_exists", 422],
    [undefined, 500],
    ["some_future_code", 400],
    ["over_email_send_rate_limit", 429],
  ])("answers Supabase's %s (%s) exactly like a sent confirmation, and logs it as an error", async (code, status) => {
    const sent = await signup(idle, credentials());
    vi.clearAllMocks();

    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: authError(code, status) });
    const answer = await signup(idle, credentials());
    expect(answer).toEqual(sent);
    expect(JSON.stringify(answer)).not.toContain("provider detail");
    expect(mocks.initializeCredits).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("auth.signup_failed", { code, status, shown: false });
  });

  it.each([
    ["over_request_rate_limit", 429, AUTH_MESSAGES.SIGNUP_RATE_LIMITED],
    [undefined, 429, AUTH_MESSAGES.SIGNUP_RATE_LIMITED],
    ["weak_password", 422, AUTH_MESSAGES.WEAK_PASSWORD],
    ["email_address_invalid", 400, AUTH_MESSAGES.INVALID_EMAIL],
    ["validation_failed", 400, AUTH_MESSAGES.INVALID_SIGNUP],
    ["signup_disabled", 422, AUTH_MESSAGES.SIGNUP_DISABLED],
  ])("shows %s (%s), which is the same for every address", async (code, status, message) => {
    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: authError(code, status) });
    expect(await signup(idle, credentials())).toEqual({ status: "error", message, values: { email: "writer@example.com" } });
    expect(logger.warn).toHaveBeenCalledWith("auth.signup_failed", { code, status, shown: true });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("only ever shows messages that don't depend on the address", () => {
    const shown = [AUTH_MESSAGES.SIGNUP_RATE_LIMITED, AUTH_MESSAGES.WEAK_PASSWORD, AUTH_MESSAGES.INVALID_EMAIL, AUTH_MESSAGES.INVALID_SIGNUP, AUTH_MESSAGES.SIGNUP_DISABLED];
    for (const message of shown) expect(message).not.toMatch(/account|exists|registered|confirm/i);
    expect(signupErrorMessage({ code: "user_already_exists", status: 422 })).toBeNull();
    expect(signupErrorMessage({ code: "unexpected_failure", status: 500 })).toBeNull();
  });

  it("answers a confirmed address (Supabase's obfuscated user) exactly like a sent confirmation", async () => {
    const sent = await signup(idle, credentials());
    mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [] }, session: null }, error: null });
    expect(await signup(idle, credentials())).toEqual(sent);
  });

  it("isn't consumed by input that fails validation", async () => {
    await signup(idle, form({ email: "writer@example.com", password: "short" }));
    expect(mocks.consume).not.toHaveBeenCalled();
  });
});

describe("auth error messages", () => {
  it.each([
    ["invalid_credentials", 400, AUTH_MESSAGES.INVALID_CREDENTIALS],
    ["email_not_confirmed", 400, AUTH_MESSAGES.EMAIL_NOT_CONFIRMED],
    ["user_already_exists", 422, ERROR_MESSAGES.DATABASE],
    ["unexpected_failure", 500, ERROR_MESSAGES.DATABASE],
  ])("maps the sign-in error %s (%i) to its message, and anything else to the generic one", (code, status, message) => {
    expect(loginErrorMessage({ code, status })).toBe(message);
  });

  it("never say whether an account exists when rate limited", () => {
    for (const map of [loginErrorMessage, signupErrorMessage]) {
      const limited = map({ code: "over_request_rate_limit", status: 429 });
      expect(limited).not.toMatch(/account|exists|registered|incorrect/i);
    }
  });
});
