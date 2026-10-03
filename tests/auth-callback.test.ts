import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  getClaims: vi.fn(),
  cookieSet: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.cookieSet, get: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      verifyOtp: mocks.verifyOtp,
      getClaims: mocks.getClaims,
    },
  }),
}));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/auth/callback/route";
import { RECOVERY_COOKIE } from "@/lib/auth/recovery";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const ORIGIN = "https://app.example.com";

const call = (query: string) => GET(new NextRequest(`${ORIGIN}/auth/callback?${query}`));
const location = (response: Response) => response.headers.get("location");

const OTHER = "9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

/** What auth-js resolves: `redirectType` is "recovery" only for a reset requested in this browser. */
const exchanged = (redirectType: "recovery" | null) => ({
  data: { user: { id: USER }, session: {}, redirectType },
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.exchangeCodeForSession.mockResolvedValue(exchanged(null));
  mocks.verifyOtp.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  // No session in this browser.
  mocks.getClaims.mockResolvedValue({ data: null, error: null });
});

describe("/auth/callback", () => {
  it("opens the reset page and marks this browser after a reset link", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue(exchanged("recovery"));
    const response = await call("code=abc&next=/reset-password");
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(location(response)).toBe(`${ORIGIN}/reset-password`);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      RECOVERY_COOKIE,
      USER,
      expect.objectContaining({ httpOnly: true, path: "/reset-password" }),
    );
  });

  it("doesn't mark a code exchange that isn't a recovery, even with next=/reset-password", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue(exchanged(null));
    const response = await call("code=abc&next=/reset-password");
    expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("doesn't mark other sign-ins", async () => {
    const response = await call("code=abc&next=/dashboard");
    expect(location(response)).toBe(`${ORIGIN}/dashboard`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    // Only the reset page is marked, even for a recovery exchange.
    mocks.exchangeCodeForSession.mockResolvedValue(exchanged("recovery"));
    expect(location(await call("code=abc&next=/dashboard"))).toBe(`${ORIGIN}/dashboard`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("keeps the browser-bound code flow working for a browser that is already signed in", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OTHER } }, error: null });
    mocks.exchangeCodeForSession.mockResolvedValue(exchanged("recovery"));
    const response = await call("code=abc&next=/reset-password");
    expect(location(response)).toBe(`${ORIGIN}/reset-password`);
    expect(mocks.cookieSet).toHaveBeenCalledWith(RECOVERY_COOKIE, USER, expect.anything());
  });

  describe("token-hash links", () => {
    it("confirms a signup (type=signup) in a browser without a session", async () => {
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "t" });
      expect(location(response)).toBe(`${ORIGIN}/dashboard`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it("never uses a recovery token hash: reset works only through the code flow", async () => {
      const response = await call("token_hash=t&type=recovery&next=/reset-password");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it("never opens the reset page from a token hash, whatever its type", async () => {
      const response = await call("token_hash=t&type=signup&next=/reset-password");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    // "email" too: GoTrue's email type also accepts recovery and magic-link token hashes.
    it.each(["email", "recovery", "magiclink", "invite", "email_change", "sms", ""])(
      "refuses type=%s without using the link",
      async (type) => {
        const response = await call(`token_hash=t&type=${type}&next=/dashboard`);
        expect(mocks.verifyOtp).not.toHaveBeenCalled();
        expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
      },
    );

    it("never replaces the session this browser already has (login CSRF)", async () => {
      mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OTHER } }, error: null });
      const response = await call("token_hash=t&type=signup&next=/dashboard%3Ftab%3Dx");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/dashboard?notice=already-signed-in`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it("doesn't use the link when it can't tell whether this browser is signed in", async () => {
      mocks.getClaims.mockResolvedValue({ data: null, error: { code: "unexpected_failure" } });
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
    });

    it("sends a failed confirmation to sign-in", async () => {
      mocks.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { code: "otp_expired" } });
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
    });
  });

  it.each(["//evil.example/reset-password", "https://evil.example/reset-password", "/\\evil.example"])(
    "never redirects off-site (next=%s)",
    async (next) => {
      const response = await call(`code=abc&next=${encodeURIComponent(next)}`);
      expect(location(response)).toBe(`${ORIGIN}/dashboard`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    },
  );

  it("sends an unusable reset link back to 'forgot password'", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "flow_state_not_found" } });
    const response = await call("code=abc&next=/reset-password");
    expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("keeps sending other failed links to sign-in", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "otp_expired" } });
    const response = await call("code=abc&next=/dashboard");
    expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
  });
});
