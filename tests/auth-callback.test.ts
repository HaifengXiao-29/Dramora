import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The cookie jar stands in for this browser's cookies: using a link stores a
 * session in it (as auth-js does through the cookie adapter), a working
 * signOut removes it, and the fallback deletes cookies from it directly.
 * `cookieSet` only records writes (the password-reset marker).
 */
const mocks = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    exchangeCodeForSession: vi.fn(),
    verifyOtp: vi.fn(),
    getClaims: vi.fn(),
    signOut: vi.fn(),
    cookieSet: vi.fn(),
    cookieDelete: vi.fn((name: string) => jar.delete(name)),
    consume: vi.fn<(name: string, subject: string) => Promise<boolean>>(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: mocks.cookieSet,
    get: vi.fn(),
    getAll: () => [...mocks.jar.entries()].map(([name, value]) => ({ name, value })),
    delete: mocks.cookieDelete,
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  consumeRateLimit: mocks.consume,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      verifyOtp: mocks.verifyOtp,
      getClaims: mocks.getClaims,
      signOut: mocks.signOut,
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
import { safeRedirectPath } from "@/lib/auth/redirect";
import { SESSION_UNVERIFIED_HEADER } from "@/lib/auth/stored-session";
import { logger } from "@/lib/logger";
import { getNoticeMessage } from "@/lib/notices";
import { hashSubject } from "@/lib/rate-limit";

import { HOSTILE_REDIRECTS } from "./support/auth-redirects";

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
const verified = { data: { user: { id: USER }, session: {} }, error: null };

/** The session cookies auth-js writes for a new session (chunked). */
const SESSION_COOKIES = ["sb-127-auth-token", "sb-127-auth-token.0", "sb-127-auth-token.1"];
const sessionCookies = () => [...mocks.jar.keys()].filter((name) => SESSION_COOKIES.includes(name));

/** A link that works: the new session lands in this browser's cookies. */
const signsIn =
  <T,>(result: T) =>
  async () => {
    for (const name of SESSION_COOKIES) mocks.jar.set(name, "session");
    return result;
  };

/** A working local sign-out: auth-js removes the session (and verifier) through the adapter. */
async function signsOut() {
  for (const name of [...SESSION_COOKIES, "sb-127-auth-token-code-verifier"]) mocks.jar.delete(name);
  return { error: null };
}

/** The sign-in page with the fixed notice and the sanitized next. */
const confirmed = (next = "/dashboard") =>
  `${ORIGIN}/login?${new URLSearchParams({ next, notice: "email-confirmed" })}`;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jar.clear();
  // Unrelated cookies, and a verifier the fallback must also remove.
  for (const name of ["theme", "sb-other-thing", "sb-127-auth-token-code-verifier"]) mocks.jar.set(name, "x");
  mocks.exchangeCodeForSession.mockImplementation(signsIn(exchanged(null)));
  mocks.verifyOtp.mockImplementation(signsIn(verified));
  mocks.signOut.mockImplementation(signsOut);
  // No session in this browser.
  mocks.getClaims.mockResolvedValue({ data: null, error: null });
  mocks.consume.mockResolvedValue(true);
});

describe("/auth/callback throttle", () => {
  const supabaseCalls = () =>
    mocks.exchangeCodeForSession.mock.calls.length + mocks.verifyOtp.mock.calls.length + mocks.getClaims.mock.calls.length;

  it.each([
    ["a code", "code=abc&next=/dashboard"],
    ["a reset code", "code=abc&next=/reset-password"],
    ["a signup token hash", "token_hash=t&type=signup&next=/dashboard"],
  ])("counts this client's link checks before %s is sent to Supabase", async (_label, query) => {
    mocks.exchangeCodeForSession.mockImplementation(async () => {
      expect(mocks.consume).toHaveBeenCalledWith("callbackPerClient", hashSubject("client", "203.0.113.7"));
      return exchanged(null);
    });
    mocks.getClaims.mockImplementation(async () => {
      expect(mocks.consume).toHaveBeenCalledTimes(1);
      return { data: null, error: null };
    });
    await call(query);
    expect(mocks.consume).toHaveBeenCalledTimes(1);
    expect(supabaseCalls()).toBeGreaterThan(0);
  });

  it.each([
    ["a code", "code=abc&next=/dashboard", `${ORIGIN}/login?error=confirmation_failed`],
    ["a reset code", "code=abc&next=/reset-password", `${ORIGIN}/forgot-password?error=link_expired`],
    ["a signup token hash", "token_hash=t&type=signup&next=/dashboard", `${ORIGIN}/login?error=confirmation_failed`],
  ])("over the limit, answers %s like an unusable link without asking Supabase", async (_label, query, target) => {
    mocks.consume.mockResolvedValue(false);
    const response = await call(query);
    expect(location(response)).toBe(target);
    expect(supabaseCalls()).toBe(0);
    // The link isn't used and nothing in this browser changes.
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.cookieDelete).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("auth.callback_throttled", expect.objectContaining({ isRecovery: query.includes("reset") }));
  });

  it("doesn't count links it refuses anyway (never sent to Supabase)", async () => {
    for (const query of ["token_hash=t&type=recovery&next=/reset-password", "token_hash=t&type=email&next=/dashboard", "token_hash=t&type=signup&next=/reset-password", "next=/dashboard"]) {
      await call(query);
    }
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(supabaseCalls()).toBe(0);
  });
});

describe("/auth/callback behind a session the proxy couldn't verify", () => {
  const unverified = (query: string, reason: string) =>
    GET(new NextRequest(`${ORIGIN}/auth/callback?${query}`, { headers: { [SESSION_UNVERIFIED_HEADER]: reason } }));

  it.each(["throttled", "timeout", "anything else"])(
    "doesn't use a signup token hash (it could replace this browser's session), nor count it (%s)",
    async (reason) => {
      const response = await unverified("token_hash=t&type=signup&next=/dashboard", reason);
      expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
      expect(mocks.getClaims).not.toHaveBeenCalled();
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(mocks.consume).not.toHaveBeenCalled();
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith("auth.callback_otp_session_unverified", {
        reason: reason === "throttled" ? "throttled" : "timeout",
      });
    },
  );

  it("uses it when the cookie isn't a session at all (malformed)", async () => {
    const response = await unverified("token_hash=t&type=signup&next=/dashboard", "malformed");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "t" });
    expect(location(response)).toBe(confirmed());
  });

  it.each(["malformed", "throttled", "timeout"])("still exchanges a code (bound to this browser) (%s)", async (reason) => {
    const response = await unverified("code=abc&next=/dashboard", reason);
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(location(response)).toBe(confirmed());
  });
});

describe("/auth/callback", () => {
  it("opens the reset page and marks this browser after a reset link, keeping its session", async () => {
    mocks.exchangeCodeForSession.mockImplementation(signsIn(exchanged("recovery")));
    const response = await call("code=abc&next=/reset-password");
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(location(response)).toBe(`${ORIGIN}/reset-password`);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      RECOVERY_COOKIE,
      USER,
      expect.objectContaining({ httpOnly: true, path: "/reset-password" }),
    );
    // The reset page needs the recovery session.
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.cookieDelete).not.toHaveBeenCalled();
    expect(sessionCookies()).toEqual(SESSION_COOKIES);
  });

  it("doesn't mark a code exchange that isn't a recovery, even with next=/reset-password, and ends its session", async () => {
    const response = await call("code=abc&next=/reset-password");
    expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(sessionCookies()).toEqual([]);
  });

  it("doesn't mark other sign-ins", async () => {
    const response = await call("code=abc&next=/dashboard");
    expect(location(response)).toBe(confirmed());
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    // Only the reset page is marked, even for a recovery exchange.
    mocks.exchangeCodeForSession.mockImplementation(signsIn(exchanged("recovery")));
    expect(location(await call("code=abc&next=/dashboard"))).toBe(confirmed());
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  describe("a successful confirmation never leaves this browser signed in", () => {
    it("ends the session of a signup confirmation (code) and sends the user to sign in, keeping next", async () => {
      const response = await call(`code=abc&next=${encodeURIComponent("/dashboard/credits?x=1")}`);
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mocks.signOut.mock.invocationCallOrder[0]).toBeGreaterThan(
        mocks.exchangeCodeForSession.mock.invocationCallOrder[0],
      );
      expect(location(response)).toBe(confirmed("/dashboard/credits?x=1"));
      expect(sessionCookies()).toEqual([]);
      // Supabase cleared the cookies itself: no fallback needed.
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
      expect(mocks.cookieSet).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith("auth.callback_confirmed", { userId: USER });
    });

    it("ends the session of a signup confirmation (token hash) and sends the user to sign in, keeping next", async () => {
      const response = await call(`token_hash=t&type=signup&next=${encodeURIComponent("/dashboard/stories")}`);
      expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "t" });
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mocks.signOut.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.verifyOtp.mock.invocationCallOrder[0]);
      expect(location(response)).toBe(confirmed("/dashboard/stories"));
      expect(sessionCookies()).toEqual([]);
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith("auth.callback_confirmed", { userId: USER });
    });

    it("ends a recovery session that isn't going to the reset page", async () => {
      mocks.exchangeCodeForSession.mockImplementation(signsIn(exchanged("recovery")));
      const response = await call("code=abc&next=/dashboard");
      expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
      expect(location(response)).toBe(confirmed());
      expect(sessionCookies()).toEqual([]);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it.each([
      ["an error", async () => ({ error: { code: "unexpected_failure", status: 502 } })],
      [
        "a thrown exception",
        async () => {
          throw new TypeError("fetch failed");
        },
      ],
    ])("deletes this browser's Supabase cookies when signOut fails with %s (code)", async (_label, failure) => {
      // auth-js may keep the stored session when it can't reach the server.
      mocks.signOut.mockImplementation(failure);
      const response = await call("code=abc&next=/dashboard");
      expect(location(response)).toBe(confirmed());
      expect([...mocks.jar.keys()].sort()).toEqual(["sb-other-thing", "theme"]);
      expect(logger.warn).toHaveBeenCalledWith("auth.callback_sign_out_failed", expect.any(Object));
    });

    it("deletes this browser's Supabase cookies when signOut fails (token hash)", async () => {
      mocks.signOut.mockResolvedValue({ error: { code: "unexpected_failure", status: 500 } });
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(location(response)).toBe(confirmed());
      expect([...mocks.jar.keys()].sort()).toEqual(["sb-other-thing", "theme"]);
    });

    it("hands the sign-in page a next it keeps and a notice it knows", async () => {
      const target = new URL(location(await call(`code=abc&next=${encodeURIComponent("/dashboard/credits?x=1")}`)) ?? "");
      expect(target.origin).toBe(ORIGIN);
      expect(target.pathname).toBe("/login");
      expect(safeRedirectPath(target.searchParams.get("next"))).toBe("/dashboard/credits?x=1");
      expect(getNoticeMessage(target.searchParams.get("notice"))).toBe("Your email is confirmed. Sign in to continue.");
    });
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
      expect(location(response)).toBe(confirmed());
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it("never uses a recovery token hash: reset works only through the code flow", async () => {
      const response = await call("token_hash=t&type=recovery&next=/reset-password");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(mocks.signOut).not.toHaveBeenCalled();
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
        expect(mocks.signOut).not.toHaveBeenCalled();
        expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
      },
    );

    it("never replaces the session this browser already has (login CSRF)", async () => {
      mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OTHER } }, error: null });
      const response = await call("token_hash=t&type=signup&next=/dashboard%3Ftab%3Dx");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/dashboard?notice=already-signed-in`);
      expect(mocks.cookieSet).not.toHaveBeenCalled();
      // The existing session is left alone.
      expect(mocks.signOut).not.toHaveBeenCalled();
      expect(mocks.cookieDelete).not.toHaveBeenCalled();
    });

    it("doesn't use the link when it can't tell whether this browser is signed in", async () => {
      mocks.getClaims.mockResolvedValue({ data: null, error: { code: "unexpected_failure" } });
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
      expect(mocks.signOut).not.toHaveBeenCalled();
      expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
    });

    it("sends a failed confirmation to sign-in", async () => {
      mocks.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { code: "otp_expired" } });
      const response = await call("token_hash=t&type=signup&next=/dashboard");
      expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
      expect(mocks.signOut).not.toHaveBeenCalled();
    });
  });

  it.each(["//evil.example/reset-password", "https://evil.example/reset-password", "/\\evil.example"])(
    "never redirects off-site (next=%s)",
    async (next) => {
      const response = await call(`code=abc&next=${encodeURIComponent(next)}`);
      expect(location(response)).toBe(confirmed());
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    },
  );

  describe.each(HOSTILE_REDIRECTS)("hostile next=%j", (next) => {
    const query = `next=${encodeURIComponent(next)}`;

    it("lands on sign-in, continuing to the dashboard, after a code exchange", async () => {
      expect(location(await call(`code=abc&${query}`))).toBe(confirmed());
    });

    it("lands on sign-in, continuing to the dashboard, after a signup confirmation", async () => {
      expect(location(await call(`token_hash=t&type=signup&${query}`))).toBe(confirmed());
    });

    it("stays on this origin when the link can't be used", async () => {
      mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "otp_expired" } });
      expect(new URL(location(await call(`code=abc&${query}`)) ?? "").origin).toBe(ORIGIN);
    });
  });

  it("also refuses a hostile next given raw (unencoded) in the link", async () => {
    for (const raw of ["/.//evil.com", "/a/..//evil.com", "/%2e//evil.com", "/%2F%2Fevil.com", "/%5cevil.com"]) {
      expect(location(await call(`code=abc&next=${raw}`))).toBe(confirmed());
    }
  });

  it("keeps a safe next, normalized", async () => {
    expect(location(await call(`code=abc&next=${encodeURIComponent("/dashboard/projects/../credits?x=1")}`))).toBe(
      confirmed("/dashboard/credits?x=1"),
    );
  });

  it("treats an anonymous session as no session: a signup confirmation may still be used", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OTHER, is_anonymous: true } }, error: null });
    const response = await call("token_hash=t&type=signup&next=/dashboard");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "t" });
    expect(location(response)).toBe(confirmed());
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("sends an unusable reset link back to 'forgot password'", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "flow_state_not_found" } });
    const response = await call("code=abc&next=/reset-password");
    expect(location(response)).toBe(`${ORIGIN}/forgot-password?error=link_expired`);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("keeps sending other failed links to sign-in", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: null }, error: { code: "otp_expired" } });
    const response = await call("code=abc&next=/dashboard");
    expect(location(response)).toBe(`${ORIGIN}/login?error=confirmation_failed`);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});
