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
  it("never say whether an account exists when rate limited", () => {
    for (const map of [loginErrorMessage, signupErrorMessage]) {
      const limited = map({ code: "over_request_rate_limit", status: 429 });
      expect(limited).not.toMatch(/account|exists|registered|incorrect/i);
    }
  });
});
