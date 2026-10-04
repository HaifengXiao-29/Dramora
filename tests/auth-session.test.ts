import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Who counts as signed in (lib/auth/claims.ts, getAuthContext): a verified
 * session with a subject that isn't anonymous. Anonymous Supabase sessions
 * would otherwise get the free signup credits (getCreditSummary initializes
 * credits for any signed-in user) and the paid tools without an account.
 */

const mocks = vi.hoisted(() => ({ getClaims: vi.fn() }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: mocks.getClaims } }) }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/logger", () => ({ logger: log }));

import { isAnonymousSession, signedInUserId } from "@/lib/auth/claims";
import { getAuthContext } from "@/lib/auth/session";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

beforeEach(() => vi.clearAllMocks());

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
});

describe("Supabase Auth configuration", () => {
  const config = readFileSync("supabase/config.toml", "utf8");

  it("keeps anonymous sign-ins off", () => {
    expect(config).toMatch(/^enable_anonymous_sign_ins\s*=\s*false\s*$/m);
    expect(config).not.toMatch(/^enable_anonymous_sign_ins\s*=\s*true/m);
  });
});
