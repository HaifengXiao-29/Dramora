import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getAuthContext: vi.fn(),
  isSupabaseConfigured: vi.fn(() => true),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  cookieGet: vi.fn(),
  cookieSet: vi.fn(),
  cookieDelete: vi.fn(),
  cookieJar: [] as { name: string; value: string }[],
  signOut: vi.fn(),
  consumeRateLimit: vi.fn<(name: string, subject: string) => Promise<boolean>>(),
  requestHeaders: new Headers(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet, set: mocks.cookieSet, getAll: () => mocks.cookieJar, delete: mocks.cookieDelete }),
  headers: async () => mocks.requestHeaders,
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  consumeRateLimit: mocks.consumeRateLimit,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: mocks.isSupabaseConfigured,
  getAppUrl: () => "https://app.example.com",
}));

import { cancelPasswordReset, requestPasswordReset, resetPassword } from "@/lib/auth/password-actions";
import {
  PASSWORD_RESET_MESSAGES,
  passwordUpdateErrorMessage,
  resetEmailSentMessage,
  resetRequestErrorMessage,
} from "@/lib/auth/password-errors";
import { RECOVERY_COOKIE, RECOVERY_PATHS } from "@/lib/auth/recovery";
import { SESSION_UNVERIFIED_HEADER } from "@/lib/auth/stored-session";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { ERROR_MESSAGES } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getNoticeMessage } from "@/lib/notices";
import { forgotPasswordSchema, resetPasswordSchema } from "@/lib/validation/password";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const idle = { status: "idle" } as const;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

const authError = (code: string, status = 400) => Object.assign(new Error("provider detail"), { code, status });

function signedIn({ recovery }: { recovery: boolean }) {
  mocks.getAuthContext.mockResolvedValue({
    user: { id: USER, email: "a@example.com" },
    supabase: { auth: { updateUser: mocks.updateUser } },
  });
  mocks.cookieGet.mockImplementation((name: string) =>
    recovery && name === RECOVERY_COOKIE ? { name, value: USER } : undefined,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestHeaders = new Headers({ "x-forwarded-for": "203.0.113.7" });
  mocks.isSupabaseConfigured.mockReturnValue(true);
  mocks.createClient.mockResolvedValue({ auth: { resetPasswordForEmail: mocks.resetPasswordForEmail } });
  mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  mocks.updateUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  mocks.getAuthContext.mockResolvedValue(null);
  mocks.cookieGet.mockReturnValue(undefined);
  mocks.consumeRateLimit.mockResolvedValue(true);
  mocks.cookieJar = [];
  mocks.signOut.mockResolvedValue({ error: null });
});

describe("password reset validation", () => {
  it("normalizes the email like signup and rejects invalid ones", () => {
    expect(forgotPasswordSchema.parse({ email: "  A@Example.COM " })).toEqual({ email: "a@example.com" });
    expect(forgotPasswordSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
    expect(forgotPasswordSchema.safeParse({ email: "" }).success).toBe(false);
  });

  it("applies the signup password rules", () => {
    expect(resetPasswordSchema.safeParse({ password: "short", confirmPassword: "short" }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ password: "a".repeat(73), confirmPassword: "a".repeat(73) }).success).toBe(
      false,
    );
    expect(resetPasswordSchema.safeParse({ password: "long enough", confirmPassword: "long enough" }).success).toBe(
      true,
    );
  });

  it("requires a matching confirmation, reported on that field", () => {
    const result = resetPasswordSchema.safeParse({ password: "long enough", confirmPassword: "long enougH" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ["confirmPassword"], message: "Passwords don't match." });
    expect(resetPasswordSchema.safeParse({ password: "long enough", confirmPassword: "" }).success).toBe(false);
  });
});

describe("requestPasswordReset", () => {
  it("returns field errors without calling Supabase", async () => {
    const result = await requestPasswordReset(idle, form({ email: "nope" }));
    expect(result.status).toBe("error");
    expect(result.fieldErrors?.email).toBeDefined();
    expect(result.values).toEqual({ email: "nope" });
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("sends a link to the callback with a fixed same-origin next path", async () => {
    const result = await requestPasswordReset(idle, form({ email: "A@example.com", next: "//evil.example" }));
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith("a@example.com", {
      redirectTo: "https://app.example.com/auth/callback?next=/reset-password",
    });
    // The normalized address comes back so "Send another link" can prefill it.
    expect(result).toEqual({
      status: "success",
      message: resetEmailSentMessage("a@example.com"),
      values: { email: "a@example.com" },
    });
  });

  it("points the confirmation at the 'Send another link' control instead of an unexplained 'try again'", () => {
    const message = resetEmailSentMessage("a@example.com");
    expect(message).toContain("send another link");
    expect(message).not.toMatch(/try again/i);
  });

  it.each([
    ["over_email_send_rate_limit", 429],
    ["user_not_found", 404],
    ["unexpected_failure", 500],
    ["email_provider_disabled", 400],
  ])("answers %s exactly like a sent email, so accounts can't be enumerated", async (code, status) => {
    mocks.resetPasswordForEmail.mockResolvedValue({ data: null, error: authError(code, status) });
    const failed = await requestPasswordReset(idle, form({ email: "a@example.com" }));
    mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    const sent = await requestPasswordReset(idle, form({ email: "a@example.com" }));
    expect(failed).toEqual(sent);
  });

  it("shows the per-IP rate limit, which doesn't depend on the account", async () => {
    mocks.resetPasswordForEmail.mockResolvedValue({ data: null, error: authError("over_request_rate_limit", 429) });
    expect(await requestPasswordReset(idle, form({ email: "a@example.com" }))).toEqual({
      status: "error",
      message: PASSWORD_RESET_MESSAGES.RATE_LIMITED,
      values: { email: "a@example.com" },
    });
  });

  describe("app-level throttle", () => {
    const exhausted = (...names: string[]) =>
      mocks.consumeRateLimit.mockImplementation(async (name: string) => !names.includes(name));

    it("is consumed (per client, then per email) before Supabase is asked", async () => {
      mocks.resetPasswordForEmail.mockImplementation(async () => {
        expect(mocks.consumeRateLimit.mock.calls.map(([name]) => name)).toEqual(["resetPerClient", "resetPerEmail"]);
        return { data: {}, error: null };
      });
      await requestPasswordReset(idle, form({ email: "a@example.com" }));
      expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    });

    it("answers the per-email limit exactly like a sent email, and sends nothing", async () => {
      const sent = await requestPasswordReset(idle, form({ email: "a@example.com" }));
      vi.clearAllMocks();
      exhausted("resetPerEmail");
      expect(await requestPasswordReset(idle, form({ email: "a@example.com" }))).toEqual(sent);
      expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
    });

    it("answers the per-client limit with a generic 'too many requests', and sends nothing", async () => {
      exhausted("resetPerClient");
      expect(await requestPasswordReset(idle, form({ email: "a@example.com" }))).toEqual({
        status: "error",
        message: "Too many requests. Please try again later.",
        values: { email: "a@example.com" },
      });
      expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
      // The same for every address: it can't tell accounts apart.
      expect(PASSWORD_RESET_MESSAGES.RATE_LIMITED).not.toMatch(/account|exists|email|address/i);
    });

    it("isn't consumed by an invalid address", async () => {
      await requestPasswordReset(idle, form({ email: "nope" }));
      expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    });
  });

  it("never shows provider messages", () => {
    expect(resetRequestErrorMessage({ code: "unexpected_failure" })).toBeNull();
    expect(passwordUpdateErrorMessage({ code: "unexpected_failure" })).toBe(ERROR_MESSAGES.DATABASE);
    expect(passwordUpdateErrorMessage({ code: undefined })).toBe(ERROR_MESSAGES.DATABASE);
  });

  it("explains when auth isn't configured", async () => {
    mocks.isSupabaseConfigured.mockReturnValue(false);
    const result = await requestPasswordReset(idle, form({ email: "a@example.com" }));
    expect(result).toMatchObject({ status: "error", message: ERROR_MESSAGES.NOT_CONFIGURED });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});

describe("resetPassword", () => {
  const valid = { password: "a new password", confirmPassword: "a new password" };

  it("validates before touching the session, and never echoes passwords", async () => {
    signedIn({ recovery: true });
    const result = await resetPassword(idle, form({ password: "short", confirmPassword: "other" }));
    expect(result.status).toBe("error");
    expect(result.fieldErrors?.password).toBeDefined();
    expect(result.values).toBeUndefined();
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("refuses without a session", async () => {
    const result = await resetPassword(idle, form(valid));
    expect(result).toEqual({ status: "error", message: PASSWORD_RESET_MESSAGES.LINK_EXPIRED });
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("refuses an ordinary session that didn't come from a reset link", async () => {
    signedIn({ recovery: false });
    const result = await resetPassword(idle, form(valid));
    expect(result).toEqual({ status: "error", message: PASSWORD_RESET_MESSAGES.LINK_EXPIRED });
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("refuses a recovery marker that belongs to another user", async () => {
    signedIn({ recovery: false });
    mocks.cookieGet.mockReturnValue({ name: RECOVERY_COOKIE, value: "someone-else" });
    expect(await resetPassword(idle, form(valid))).toMatchObject({ message: PASSWORD_RESET_MESSAGES.LINK_EXPIRED });
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("updates the password, clears the marker and redirects to the dashboard with a notice", async () => {
    signedIn({ recovery: true });
    const error = await resetPassword(idle, form(valid)).catch((caught: unknown) => caught as { url: string });
    expect(mocks.updateUser).toHaveBeenCalledWith({ password: "a new password" });
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      RECOVERY_COOKIE,
      "",
      expect.objectContaining({ maxAge: 0, path: RECOVERY_PATHS.reset, httpOnly: true }),
    );
    expect(error).toMatchObject({ message: "NEXT_REDIRECT", url: "/dashboard?notice=password-updated" });
    // The redirect target is a safe same-origin path with a known notice.
    expect(safeRedirectPath(error && "url" in error ? error.url : "")).toBe("/dashboard?notice=password-updated");
    expect(getNoticeMessage("password-updated")).toBeTruthy();
  });

  it.each([
    ["same_password", PASSWORD_RESET_MESSAGES.SAME_PASSWORD],
    ["weak_password", PASSWORD_RESET_MESSAGES.WEAK_PASSWORD],
    ["session_expired", PASSWORD_RESET_MESSAGES.LINK_EXPIRED],
    ["over_request_rate_limit", PASSWORD_RESET_MESSAGES.RATE_LIMITED],
    ["unexpected_failure", ERROR_MESSAGES.DATABASE],
  ])("maps %s to a safe message and keeps the marker", async (code, message) => {
    signedIn({ recovery: true });
    mocks.updateUser.mockResolvedValue({ data: { user: null }, error: authError(code) });
    expect(await resetPassword(idle, form(valid))).toEqual({ status: "error", message });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("cancelPasswordReset", () => {
  beforeEach(() => {
    mocks.createClient.mockResolvedValue({ auth: { signOut: mocks.signOut } });
  });

  async function cancel(): Promise<string> {
    const error = await cancelPasswordReset().catch((caught: unknown) => caught as { url?: string });
    if (!error?.url) throw new Error("expected a redirect");
    return error.url;
  }

  it("signs this browser out, clears the marker and goes to sign-in with a notice", async () => {
    signedIn({ recovery: true });
    const url = await cancel();
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      RECOVERY_COOKIE,
      "",
      expect.objectContaining({ maxAge: 0, path: RECOVERY_PATHS.reset, httpOnly: true }),
    );
    expect(url).toBe("/login?notice=password-reset-cancelled");
    expect(safeRedirectPath(url)).toBe(url);
    expect(getNoticeMessage("password-reset-cancelled")).toMatch(/signed out/);
    // Never changes the password, and never leads into the app signed in.
    expect(mocks.updateUser).not.toHaveBeenCalled();
    expect(url).not.toMatch(/dashboard/);
  });

  it.each([
    ["an error", async () => ({ error: { code: "unexpected_failure" } })],
    [
      "a thrown exception",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("deletes this browser's session cookies when the sign-out fails with %s", async (_label, failure) => {
    mocks.signOut.mockImplementation(failure);
    mocks.cookieJar = [
      { name: "sb-127-auth-token.0", value: "x" },
      { name: "sb-127-auth-token.1", value: "x" },
      { name: "theme", value: "dark" },
    ];
    expect(await cancel()).toBe("/login?notice=password-reset-cancelled");
    expect(mocks.cookieDelete.mock.calls.map(([name]) => name)).toEqual(["sb-127-auth-token.0", "sb-127-auth-token.1"]);
    expect(mocks.cookieSet).toHaveBeenCalledWith(RECOVERY_COOKIE, "", expect.objectContaining({ maxAge: 0 }));
    expect(logger.warn).toHaveBeenCalledWith("auth.password_reset_cancel_sign_out_failed", { code: expect.any(String) });
  });

  it.each(["malformed", "throttled", "timeout"])(
    "deletes this browser's session cookies without asking Supabase when the proxy couldn't verify the session (%s)",
    async (reason) => {
      mocks.requestHeaders = new Headers({ [SESSION_UNVERIFIED_HEADER]: reason });
      mocks.cookieJar = [
        { name: "sb-127-auth-token", value: "x" },
        { name: "sb-127-auth-token.0", value: "x" },
        { name: "theme", value: "dark" },
      ];
      expect(await cancel()).toBe("/login?notice=password-reset-cancelled");
      // Signing out would load the session — and refresh one the proxy held back from a refresh.
      expect(mocks.signOut).not.toHaveBeenCalled();
      expect(mocks.cookieDelete.mock.calls.map(([name]) => name)).toEqual(["sb-127-auth-token", "sb-127-auth-token.0"]);
      expect(mocks.cookieSet).toHaveBeenCalledWith(RECOVERY_COOKIE, "", expect.objectContaining({ maxAge: 0 }));
    },
  );
});
