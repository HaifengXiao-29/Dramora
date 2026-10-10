import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { safeRedirectPath } from "@/lib/auth/redirect";

import { HOSTILE_REDIRECTS } from "./support/auth-redirects";

/*
 * The request proxy (proxy.ts → lib/supabase/proxy.ts): redirects built from
 * user input, anonymous sessions, and what happens (and is logged) when the
 * session can't be verified. Route coverage lives in
 * tests/seo-private-routes.test.ts; cookie attributes in
 * tests/auth-cookies.test.ts.
 */

type ClaimsResult = { data: { claims: Record<string, unknown> } | null; error: unknown };
type CookieToSet = { name: string; value: string; options: Record<string, unknown> };
type ClientOptions = {
  cookies: { setAll: (cookies: CookieToSet[], headers: Record<string, string>) => void };
  global: { fetch: typeof fetch };
};

const auth = vi.hoisted(() => ({
  getClaims: vi.fn<() => Promise<ClaimsResult>>(),
  /** What the proxy passed to createServerClient (its cookie adapter and fetch). */
  options: null as unknown,
  /** Clients created: creating one already loads (and may refresh) the stored session. */
  created: 0,
}));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
/** The rate limiter's database (lib/rate-limit itself is real). */
const limiter = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, options: unknown) => {
    auth.options = options;
    auth.created += 1;
    return { auth: { getClaims: auth.getClaims } };
  },
}));
vi.mock("@/lib/logger", () => ({ logger: log }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: limiter.rpc }) }));

import { AUTH_CHECK_DEADLINE_MS, RATE_LIMIT_CHECK_DEADLINE_MS } from "@/lib/auth/deadline";
import { SESSION_UNVERIFIED_HEADER } from "@/lib/auth/stored-session";
import { hashSubject } from "@/lib/rate-limit";
import { proxy } from "@/proxy";

const SITE = "https://app.example.com";
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const request = (path: string) => proxy(new NextRequest(new URL(path, SITE)));

function locationOf(response: Response): URL | null {
  const location = response.headers.get("location");
  return location ? new URL(location) : null;
}

const signedIn = (claims: Record<string, unknown> = { sub: USER }) =>
  auth.getClaims.mockResolvedValue({ data: { claims }, error: null });
const signedOut = () => auth.getClaims.mockResolvedValue({ data: null, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  auth.created = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  signedOut();
  limiter.rpc.mockResolvedValue({ data: true, error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The session cookie @supabase/ssr reads for https://project.supabase.co, and the PKCE verifier next to it. */
const SESSION_COOKIE = "sb-project-auth-token";
const VERIFIER_COOKIE = "sb-project-auth-token-code-verifier";
const CLIENT = "203.0.113.7";

const base64url = (value: string) => Buffer.from(value).toString("base64url");
const encoded = (value: unknown) => `base64-${base64url(JSON.stringify(value))}`;
/** A stored session (as auth-js writes it) that expires in `seconds`. */
const sessionValue = (seconds: number) =>
  encoded({ access_token: "header.payload.signature", refresh_token: "refresh", expires_at: Math.floor(Date.now() / 1000) + seconds, token_type: "bearer" });

function requestWith(path: string, cookies: Record<string, string>): NextRequest {
  const incoming = new NextRequest(new URL(path, SITE), { headers: { "x-forwarded-for": `${CLIENT}, 10.0.0.1` } });
  for (const [name, value] of Object.entries({ theme: "dark", [VERIFIER_COOKIE]: "verifier", ...cookies })) {
    incoming.cookies.set(name, value);
  }
  return incoming;
}

/** Names of the cookies the page behind the proxy receives. */
function forwardedCookies(response: Response): string[] {
  const header = response.headers.get("x-middleware-request-cookie") ?? "";
  return header
    .split(";")
    .map((part) => part.trim().split("=")[0])
    .filter(Boolean)
    .sort();
}

/** Why the proxy told the page behind it that the session is unverified (SESSION_UNVERIFIED_HEADER), or null. */
const unverifiedMark = (response: Response) => response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`);
/** The request headers the page behind the proxy receives (names). */
const forwardedHeaders = (response: Response) => (response.headers.get("x-middleware-override-headers") ?? "").split(",");

const limiterCalls = () => limiter.rpc.mock.calls.filter(([fn]) => fn === "consume_rate_limit");
const clientOptions = () => auth.options as ClientOptions;

describe("signed-in visits to /login and /signup with a next target", () => {
  beforeEach(() => signedIn());

  it.each(HOSTILE_REDIRECTS)("sends next=%j to this origin's dashboard", async (next) => {
    for (const page of ["/login", "/signup"]) {
      const location = locationOf(await request(`${page}?next=${encodeURIComponent(next)}`));
      expect(location?.href).toBe(`${SITE}/dashboard`);
    }
  });

  it("also refuses raw (unencoded) dot-segment and encoded-slash payloads", async () => {
    for (const raw of ["/.//evil.com", "/a/..//evil.com", "/%2e//evil.com", "/dashboard/..//evil.com", "/%2F%2Fevil.com"]) {
      expect(locationOf(await request(`/login?next=${raw}`))?.href).toBe(`${SITE}/dashboard`);
    }
  });

  it("follows a safe next, normalized", async () => {
    expect(locationOf(await request("/login?next=%2Fdashboard%2Fstories%3Ftab%3Dx"))?.href).toBe(
      `${SITE}/dashboard/stories?tab=x`,
    );
    expect(locationOf(await request("/login?next=/dashboard/projects/../credits"))?.href).toBe(
      `${SITE}/dashboard/credits`,
    );
  });
});

describe("signed-out visits to protected pages", () => {
  it.each([
    "/dashboard",
    "/dashboard/projects?tab=overview",
    "/dashboard//evil.com",
    "/dashboard/%2F%2Fevil.com",
    "/dashboard/%5cevil.com",
    "/dashboard/x/..%2F..%2F/evil.com",
    "/dashboard/%252f%252fevil.com",
    "/billing/success?session_id=x&next=//evil.com",
    "/dashboard/caf%C3%A9",
  ])("sends %s to /login with a next that is already safe", async (path) => {
    const location = locationOf(await request(path));
    expect(location?.origin).toBe(SITE);
    expect(location?.pathname).toBe("/login");
    const next = location?.searchParams.get("next") ?? "";
    // What the login page and action will use is exactly this value.
    expect(safeRedirectPath(next)).toBe(next);
    expect(new URL(next, SITE).origin).toBe(SITE);
  });

  it("keeps the page to come back to when it is a plain path", async () => {
    const location = locationOf(await request("/dashboard/projects?tab=overview"));
    expect(location?.searchParams.get("next")).toBe("/dashboard/projects?tab=overview");
  });

  it("falls back to the dashboard for a path with empty or encoded separators", async () => {
    for (const path of ["/dashboard//evil.com", "/dashboard/%2F%2Fevil.com", "/dashboard/%5cevil.com"]) {
      expect(locationOf(await request(path))?.searchParams.get("next")).toBe("/dashboard");
    }
  });
});

describe("anonymous sessions", () => {
  beforeEach(() => signedIn({ sub: USER, is_anonymous: true, role: "authenticated" }));

  it("count as signed out on protected pages", async () => {
    const location = locationOf(await request("/dashboard/credits"));
    expect(location?.pathname).toBe("/login");
    expect(location?.searchParams.get("next")).toBe("/dashboard/credits");
  });

  it("may see the sign-in and sign-up pages", async () => {
    expect(locationOf(await request("/login"))).toBeNull();
    expect(locationOf(await request("/signup"))).toBeNull();
  });

  it("but a session that isn't anonymous is signed in", async () => {
    signedIn({ sub: USER, is_anonymous: false });
    expect(locationOf(await request("/dashboard/credits"))).toBeNull();
    expect(locationOf(await request("/login"))?.pathname).toBe("/dashboard");
  });
});

describe("when the session can't be verified", () => {
  it.each([
    ["a refresh rate limit", { name: "AuthApiError", code: "over_request_rate_limit", status: 429, message: "Request rate limit reached" }],
    ["an unreachable auth server", { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" }],
    ["a bad signature", { name: "AuthInvalidJwtError", code: "invalid_jwt", status: 400, message: "Invalid JWT signature" }],
    ["a reused refresh token", { name: "AuthApiError", code: "refresh_token_already_used", status: 400, message: "Invalid Refresh Token" }],
  ])("fails closed and logs %s once, without PII", async (_label, error) => {
    auth.getClaims.mockResolvedValue({ data: null, error });
    const location = locationOf(await request("/dashboard/projects?email=a@example.com"));
    expect(location?.pathname).toBe("/login");

    expect(log.warn).toHaveBeenCalledTimes(1);
    const [event, context] = log.warn.mock.calls[0];
    expect(event).toBe("auth.proxy_get_claims_failed");
    expect(context).toEqual({
      name: error.name,
      code: "code" in error ? error.code : undefined,
      status: error.status,
      protectedRoute: true,
    });
    // No message (provider text), path, query, cookie or token.
    expect(JSON.stringify(context)).not.toMatch(/example\.com|dashboard|Invalid (?:JWT|Refresh)|rate limit reached|fetch failed/);
  });

  it("logs failures on public pages too (refresh failures sign users out everywhere)", async () => {
    auth.getClaims.mockResolvedValue({ data: null, error: { name: "AuthApiError", code: "unexpected_failure", status: 500 } });
    expect(locationOf(await request("/pricing"))).toBeNull();
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_get_claims_failed", {
      name: "AuthApiError",
      code: "unexpected_failure",
      status: 500,
      protectedRoute: false,
    });
  });

  it("fails closed and logs when getClaims throws", async () => {
    auth.getClaims.mockRejectedValue(new TypeError("crypto.subtle unavailable"));
    expect(locationOf(await request("/billing/success"))?.pathname).toBe("/login");
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_get_claims_failed", {
      name: "TypeError",
      code: undefined,
      status: undefined,
      protectedRoute: true,
    });
  });

  it("doesn't log a request without a session (no cookies is not a failure)", async () => {
    signedOut();
    await request("/dashboard");
    auth.getClaims.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("Auth session missing!"), { name: "AuthSessionMissingError", __isAuthError: true, status: 400 }),
    });
    await request("/dashboard");
    await request("/");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("doesn't log a valid session", async () => {
    signedIn();
    await request("/dashboard");
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("session cookies Supabase would be asked to refresh", () => {
  it("doesn't consult the limiter for no session or one that isn't about to expire (no database call)", async () => {
    signedIn();
    await proxy(requestWith("/dashboard", {}));
    await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(3600) }));
    await proxy(requestWith("/", { [SESSION_COOKIE]: sessionValue(120) }));
    expect(limiter.rpc).not.toHaveBeenCalled();
    expect(auth.getClaims).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["has expired", -60],
    ["expires within auth-js's 90 s refresh margin", 60],
    ["expires within the deadline before that margin", 92],
  ])("counts this client's refresh before Supabase is asked, when the session %s", async (_label, seconds) => {
    limiter.rpc.mockImplementation(async () => {
      // The client (which loads the session) doesn't exist yet.
      expect(auth.created).toBe(0);
      return { data: true, error: null };
    });
    auth.getClaims.mockImplementation(async () => {
      expect(limiterCalls()).toHaveLength(1);
      return { data: { claims: { sub: USER } }, error: null };
    });
    const response = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(seconds) }));
    expect(locationOf(response)).toBeNull();
    expect(limiterCalls()[0][1]).toEqual({
      p_bucket: "session_refresh_per_client",
      p_subject: hashSubject("client", CLIENT),
      p_limit: 30,
      p_window_seconds: 300,
      p_cost: 1,
    });
    expect(auth.getClaims).toHaveBeenCalledTimes(1);
  });

  it("reads a chunked session cookie like @supabase/ssr", async () => {
    const value = sessionValue(-60);
    const half = Math.ceil(value.length / 2);
    await proxy(requestWith("/dashboard", { [`${SESSION_COOKIE}.0`]: value.slice(0, half), [`${SESSION_COOKIE}.1`]: value.slice(half) }));
    expect(limiterCalls()).toHaveLength(1);
  });

  describe("over this client's budget", () => {
    beforeEach(() => limiter.rpc.mockResolvedValue({ data: false, error: null }));

    it("signs the request out without asking Supabase, and leaves the browser's cookies alone", async () => {
      const response = await proxy(requestWith("/dashboard/projects", { [SESSION_COOKIE]: sessionValue(-60) }));
      expect(auth.getClaims).not.toHaveBeenCalled();
      // Not even a client: creating one would load the session, and refresh it.
      expect(auth.created).toBe(0);
      expect(locationOf(response)?.pathname).toBe("/login");
      expect(locationOf(response)?.searchParams.get("next")).toBe("/dashboard/projects");
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(log.warn).toHaveBeenCalledWith("auth.proxy_refresh_throttled", { protectedRoute: true });
    });

    it("passes public pages on marked unverified: the page gets every cookie, and is told not to ask Supabase", async () => {
      const value = sessionValue(-60);
      const half = Math.ceil(value.length / 2);
      const response = await proxy(
        requestWith("/pricing", { [`${SESSION_COOKIE}.0`]: value.slice(0, half), [`${SESSION_COOKIE}.1`]: value.slice(half) }),
      );
      expect(auth.getClaims).not.toHaveBeenCalled();
      expect(locationOf(response)).toBeNull();
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(unverifiedMark(response)).toBe("throttled");
      // Nothing is withheld: whatever replaces or ends the session behind the proxy must see all of its chunks.
      expect(forwardedCookies(response)).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`, VERIFIER_COOKIE, "theme"].sort());
    });

    it("lets a signed-in visitor of /login see the page", async () => {
      expect(locationOf(await proxy(requestWith("/login", { [SESSION_COOKIE]: sessionValue(-60) })))).toBeNull();
    });
  });

  it("fails open when the limiter can't be reached", async () => {
    limiter.rpc.mockRejectedValue(new Error("database unreachable"));
    signedIn();
    const response = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(-60) }));
    expect(auth.getClaims).toHaveBeenCalledTimes(1);
    expect(locationOf(response)).toBeNull();
    expect(log.error).toHaveBeenCalledWith("rate_limit.unavailable", expect.objectContaining({ limit: "sessionRefreshPerClient" }));
  });
});

describe("session cookies that aren't a session", () => {
  const now = () => Math.floor(Date.now() / 1000);
  it.each([
    ["base64 that isn't JSON", `base64-${base64url("not json")}`],
    ["an invalid base64 character", "base64-***"],
    ["plain text", "garbage"],
    ["a JSON array", encoded([1, 2])],
    ["JSON null", encoded(null)],
    ["no refresh token", encoded({ access_token: "a.b.c", expires_at: now() - 60 })],
    ["an empty access token", encoded({ access_token: "", refresh_token: "r", expires_at: now() - 60 })],
    // auth-js would compute "1" * 1000 and refresh it.
    ["an expiry that isn't a number", encoded({ access_token: "a.b.c", refresh_token: "r", expires_at: "1" })],
    ["a zero expiry", encoded({ access_token: "a.b.c", refresh_token: "r", expires_at: 0 })],
  ])("treats %s as signed out, without asking Supabase or the limiter", async (_label, value) => {
    const response = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: value }));
    expect(auth.getClaims).not.toHaveBeenCalled();
    expect(auth.created).toBe(0);
    expect(limiter.rpc).not.toHaveBeenCalled();
    expect(locationOf(response)?.pathname).toBe("/login");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_session_malformed", { protectedRoute: true });

    const page = await proxy(requestWith("/", { [SESSION_COOKIE]: value }));
    expect(locationOf(page)).toBeNull();
    expect(page.headers.getSetCookie()).toEqual([]);
    expect(unverifiedMark(page)).toBe("malformed");
    expect(forwardedCookies(page)).toEqual([SESSION_COOKIE, VERIFIER_COOKIE, "theme"].sort());
  });
});

describe("the unverified-session mark", () => {
  it.each([
    ["a verified session", { [SESSION_COOKIE]: sessionValue(3600) }, null],
    ["no session", {}, null],
    ["a malformed cookie", { [SESSION_COOKIE]: "garbage" }, "malformed"],
  ])("is set only by the proxy: a client's copy never reaches the page (%s)", async (_label, cookies, expected) => {
    signedIn();
    const incoming = requestWith("/pricing", cookies);
    incoming.headers.set(SESSION_UNVERIFIED_HEADER, "throttled");
    const response = await proxy(incoming);
    expect(unverifiedMark(response)).toBe(expected);
    expect(forwardedHeaders(response).includes(SESSION_UNVERIFIED_HEADER)).toBe(expected !== null);
  });

  it("lets a Server Action on a protected page run (marked) instead of redirecting it", async () => {
    limiter.rpc.mockResolvedValue({ data: false, error: null });
    const action = (cookies: Record<string, string>, headers: Record<string, string> = { "next-action": "abc123" }, method = "POST") => {
      const incoming = new NextRequest(new URL("/dashboard/settings", SITE), {
        method,
        headers: { "x-forwarded-for": CLIENT, ...headers },
      });
      for (const [name, value] of Object.entries(cookies)) incoming.cookies.set(name, value);
      return proxy(incoming);
    };

    // Unverified (over the refresh budget, or malformed): the action checks the user itself.
    for (const cookies of [{ [SESSION_COOKIE]: sessionValue(-60) }, { [SESSION_COOKIE]: "garbage" }]) {
      const response = await action(cookies);
      expect(locationOf(response)).toBeNull();
      expect(unverifiedMark(response)).not.toBeNull();
    }
    // Still redirected: an action without a session at all, a plain form POST and a page view.
    signedOut();
    expect(locationOf(await action({}))?.pathname).toBe("/login");
    expect(locationOf(await action({ [SESSION_COOKIE]: sessionValue(-60) }, {}))?.pathname).toBe("/login");
    expect(locationOf(await action({ [SESSION_COOKIE]: sessionValue(-60) }, { "next-action": "abc123" }, "GET"))?.pathname).toBe(
      "/login",
    );
  });

  it("is dropped when Supabase isn't configured, too", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const incoming = new NextRequest(new URL("/pricing", SITE), { headers: { [SESSION_UNVERIFIED_HEADER]: "timeout" } });
    const response = await proxy(incoming);
    expect(unverifiedMark(response)).toBeNull();
    expect(forwardedHeaders(response)).not.toContain(SESSION_UNVERIFIED_HEADER);
  });
});

describe("the deadline for verifying the session", () => {
  /** Runs the proxy with fake timers until it answers, and reports how long that took. */
  async function timed(incoming: NextRequest): Promise<{ response: Response; elapsed: number }> {
    let settled = false;
    const pending = proxy(incoming).finally(() => {
      settled = true;
    });
    const start = Date.now();
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    return { response: await pending, elapsed: Date.now() - start };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    auth.getClaims.mockReturnValue(new Promise(() => {}));
  });

  it("sends a protected page to sign-in once it passes, without touching cookies", async () => {
    const { response, elapsed } = await timed(requestWith("/dashboard/credits", { [SESSION_COOKIE]: sessionValue(-60) }));
    expect(elapsed).toBe(AUTH_CHECK_DEADLINE_MS);
    expect(locationOf(response)?.pathname).toBe("/login");
    expect(locationOf(response)?.searchParams.get("next")).toBe("/dashboard/credits");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_get_claims_timeout", {
      protectedRoute: true,
      stage: "get_claims",
      deadlineMs: AUTH_CHECK_DEADLINE_MS,
    });
  });

  it("passes a public page on marked unverified, with its cookies as they are", async () => {
    const { response } = await timed(requestWith("/pricing", { [SESSION_COOKIE]: sessionValue(3600) }));
    expect(locationOf(response)).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(unverifiedMark(response)).toBe("timeout");
    expect(forwardedCookies(response)).toEqual([SESSION_COOKIE, VERIFIER_COOKIE, "theme"].sort());
  });

  it("lets a limiter that doesn't answer fail open, and still verifies the session", async () => {
    limiter.rpc.mockReturnValue(new Promise(() => {}));
    signedIn();
    let settled = false;
    const pending = proxy(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(-60) })).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_CHECK_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    expect(auth.getClaims).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    const response = await pending;
    expect(locationOf(response)).toBeNull();
    expect(unverifiedMark(response)).toBeNull();
    expect(auth.getClaims).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith("rate_limit.unavailable", {
      limit: "sessionRefreshPerClient",
      reason: "timeout",
      timeoutMs: RATE_LIMIT_CHECK_DEADLINE_MS,
    });
    expect(log.warn).not.toHaveBeenCalledWith("auth.proxy_get_claims_timeout", expect.anything());
  });

  it("still bounds the whole check when the limiter and then Supabase hang", async () => {
    limiter.rpc.mockReturnValue(new Promise(() => {}));
    const { response } = await timed(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(-60) }));
    expect(locationOf(response)?.pathname).toBe("/login");
    expect(auth.getClaims).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_get_claims_timeout", expect.objectContaining({ stage: "get_claims" }));
  });

  it("ignores cookie writes auth-js makes after it, and aborts its remaining calls", async () => {
    const incoming = requestWith("/", { [SESSION_COOKIE]: sessionValue(-60) });
    const { response } = await timed(incoming);
    const { cookies, global } = clientOptions();

    // A refresh that finishes (or fails) late can't change this request any more.
    const original = incoming.cookies.get(SESSION_COOKIE)?.value;
    cookies.setAll([{ name: SESSION_COOKIE, value: "late", options: {} }], { "cache-control": "private, no-store" });
    expect(incoming.cookies.get(SESSION_COOKIE)?.value).toBe(original);
    expect(response.headers.getSetCookie()).toEqual([]);

    const network = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", network);
    await global.fetch("https://project.supabase.co/auth/v1/token?grant_type=refresh_token", { method: "POST" });
    expect(network.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("doesn't abort calls that finish in time", async () => {
    signedIn();
    const response = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: sessionValue(3600) }));
    expect(locationOf(response)).toBeNull();
    const network = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", network);
    await clientOptions().global.fetch("https://project.supabase.co/auth/v1/user");
    expect(network.mock.calls[0][1]?.signal?.aborted).toBe(false);
    // No timer is left behind.
    expect(vi.getTimerCount()).toBe(0);
  });
});
