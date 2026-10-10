import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Who counts as signed in (lib/auth/claims.ts, getAuthContext): a verified
 * session with a subject that isn't anonymous. Anonymous Supabase sessions
 * would otherwise get the free signup credits (getCreditSummary initializes
 * credits for any signed-in user) and the paid tools without an account.
 */

const mocks = vi.hoisted(() => ({ getClaims: vi.fn(), createClient: vi.fn(), headers: new Headers() }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("next/headers", () => ({ headers: async () => mocks.headers }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/logger", () => ({ logger: log }));

import { isAnonymousSession, signedInUserId } from "@/lib/auth/claims";
import { AUTH_CHECK_DEADLINE_MS } from "@/lib/auth/deadline";
import { getAuthContext } from "@/lib/auth/session";
import { SESSION_UNVERIFIED_HEADER } from "@/lib/auth/stored-session";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers = new Headers();
  mocks.createClient.mockImplementation(async () => ({ auth: { getClaims: mocks.getClaims } }));
});

describe("signedInUserId", () => {
  it.each([
    [{ sub: USER }, USER],
    [{ sub: USER, is_anonymous: false }, USER],
    [{ sub: USER, is_anonymous: true }, null],
    // Only the boolean claim auth-js documents counts; anything else isn't anonymous.
    [{ sub: USER, is_anonymous: "true" }, USER],
    [{ sub: "" }, null],
    [{ sub: 42 }, null],
    [{}, null],
    [null, null],
    [undefined, null],
  ])("%j → %s", (claims, expected) => {
    expect(signedInUserId(claims)).toBe(expected);
  });

  it("recognizes anonymous sessions", () => {
    expect(isAnonymousSession({ sub: USER, is_anonymous: true })).toBe(true);
    expect(isAnonymousSession({ sub: USER })).toBe(false);
    expect(isAnonymousSession(null)).toBe(false);
  });
});

describe("getAuthContext", () => {
  it("returns the verified user", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: USER, email: "a@example.com", is_anonymous: false } }, error: null });
    expect((await getAuthContext())?.user).toEqual({ id: USER, email: "a@example.com" });
  });

  it("treats an anonymous session as signed out (and logs it, without PII)", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: USER, is_anonymous: true, role: "authenticated" } }, error: null });
    expect(await getAuthContext()).toBeNull();
    expect(log.warn).toHaveBeenCalledWith("auth.anonymous_session_ignored");
  });

  it("is signed out without a session or when verification fails", async () => {
    mocks.getClaims.mockResolvedValue({ data: null, error: null });
    expect(await getAuthContext()).toBeNull();
    mocks.getClaims.mockResolvedValue({ data: null, error: { code: "bad_jwt" } });
    expect(await getAuthContext()).toBeNull();
    expect(log.warn).toHaveBeenCalledWith("auth.get_claims_failed", expect.anything());
  });

  it.each(["malformed", "throttled", "timeout"])(
    "is signed out without asking Supabase when the proxy passed the request on unverified (%s)",
    async (reason) => {
      mocks.getClaims.mockResolvedValue({ data: { claims: { sub: USER } }, error: null });
      mocks.headers = new Headers({ [SESSION_UNVERIFIED_HEADER]: reason });
      expect(await getAuthContext()).toBeNull();
      // Not even a client: creating one loads the stored session, and refreshes it when it is about to expire.
      expect(mocks.createClient).not.toHaveBeenCalled();
      expect(mocks.getClaims).not.toHaveBeenCalled();
    },
  );

  describe("when Supabase Auth doesn't answer in time", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("is signed out once the deadline passes, instead of waiting for auth-js's retries", async () => {
      mocks.getClaims.mockReturnValue(new Promise(() => {}));
      let settled = false;
      const pending = getAuthContext().finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(AUTH_CHECK_DEADLINE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBeNull();
      expect(log.warn).toHaveBeenCalledWith("auth.get_claims_timeout", { deadlineMs: AUTH_CHECK_DEADLINE_MS });
    });

    it("keeps an answer that comes in time (and leaves no timer behind)", async () => {
      mocks.getClaims.mockResolvedValue({ data: { claims: { sub: USER } }, error: null });
      expect((await getAuthContext())?.user.id).toBe(USER);
      expect(vi.getTimerCount()).toBe(0);
      expect(log.warn).not.toHaveBeenCalled();
    });
  });
});

describe("Supabase Auth configuration", () => {
  const config = readFileSync("supabase/config.toml", "utf8");

  it("keeps anonymous sign-ins off", () => {
    expect(config).toMatch(/^enable_anonymous_sign_ins\s*=\s*false\s*$/m);
    expect(config).not.toMatch(/^enable_anonymous_sign_ins\s*=\s*true/m);
  });
});
