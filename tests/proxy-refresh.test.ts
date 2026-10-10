import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The request proxy with the real @supabase/ssr and auth-js and a stubbed
 * Supabase Auth API: the local reading of the session cookie
 * (lib/auth/stored-session.ts) counts every call auth-js really makes to the
 * refresh endpoint (also with auth-js reading the clock later), a session
 * Supabase may not be asked about is never refreshed — not even by the
 * session load creating a client starts — a session cookie @supabase/ssr
 * wrote itself (chunked, non-ASCII) reads as a session, and a failing or
 * hanging refresh endpoint can't hold a request past the deadline
 * (lib/auth/deadline.ts). The limiter's database is stubbed; lib/rate-limit
 * itself is real.
 */

const limiter = vi.hoisted(() => ({ rpc: vi.fn() }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/logger", () => ({ logger: log }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: limiter.rpc }) }));

import { AUTH_CHECK_DEADLINE_MS } from "@/lib/auth/deadline";
import {
  REFRESH_BUDGET_MARGIN_MS,
  REFRESH_MARGIN_MS,
  SESSION_UNVERIFIED_HEADER,
  inspectStoredSession,
  sessionCookieName,
} from "@/lib/auth/stored-session";
import { proxy } from "@/proxy";

const SUPABASE_URL = "https://project.supabase.co";
const SESSION_COOKIE = "sb-project-auth-token";
const SITE = "https://app.example.com";
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const base64url = (value: string) => Buffer.from(value).toString("base64url");
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** An HS256-shaped access token: auth-js verifies it through the (stubbed) /user endpoint. */
function accessToken(expiresAt: number) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ sub: USER, exp: expiresAt, role: "authenticated", aud: "authenticated" }));
  return `${header}.${payload}.${base64url("signature")}`;
}

function user(metadata: Record<string, unknown> = {}) {
  return { id: USER, aud: "authenticated", role: "authenticated", email: "a@example.com", app_metadata: {}, user_metadata: metadata };
}

function session(expiresAt: number, metadata?: Record<string, unknown>) {
  return {
    access_token: accessToken(expiresAt),
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: expiresAt - nowSeconds(),
    expires_at: expiresAt,
    user: user(metadata),
  };
}

const cookieValue = (expiresAt: number) => `base64-${base64url(JSON.stringify(session(expiresAt)))}`;

type TokenEndpoint = (init: RequestInit | undefined) => Promise<Response>;
let tokenEndpoint: TokenEndpoint;
let refreshedMetadata: Record<string, unknown> | undefined;

/** Every request the libraries send; `live` = not already aborted (it would reach the auth server). */
const calls: { url: string; live: boolean }[] = [];
const authApi = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push({ url, live: !init?.signal?.aborted });
  // Like real fetch: an aborted request never reaches the network.
  if (init?.signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
  if (url.includes("/auth/v1/token")) return tokenEndpoint(init);
  if (url.includes("/auth/v1/user")) return Response.json(user());
  return new Response("{}", { status: 404 });
});
const tokenCalls = () => calls.filter((call) => call.url.includes("/auth/v1/token"));

function requestWith(path: string, cookies: Record<string, string>): NextRequest {
  const incoming = new NextRequest(new URL(path, SITE), { headers: { "x-forwarded-for": "203.0.113.7" } });
  for (const [name, value] of Object.entries(cookies)) incoming.cookies.set(name, value);
  return incoming;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  refreshedMetadata = undefined;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
  vi.stubGlobal("fetch", authApi);
  limiter.rpc.mockResolvedValue({ data: true, error: null });
  tokenEndpoint = async () => Response.json(session(nowSeconds() + 3600, refreshedMetadata));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("reading the session cookie locally", () => {
  it("uses the cookie name @supabase/ssr uses", () => {
    expect(sessionCookieName(SUPABASE_URL)).toBe(SESSION_COOKIE);
    expect(sessionCookieName("http://127.0.0.1:54321")).toBe("sb-127-auth-token");
  });

  it("mirrors auth-js's refresh margin, and counts from the deadline before it", () => {
    expect(REFRESH_MARGIN_MS).toBe(90_000);
    expect(REFRESH_BUDGET_MARGIN_MS).toBe(REFRESH_MARGIN_MS + AUTH_CHECK_DEADLINE_MS);
  });

  // Seconds until the stored session expires (integer expires_at, clear of the 90 s and 93.5 s edges).
  it.each([3600, 95, 93, 91, 89, 60, 0, -60, -86_400])(
    "says 'expiring' whenever auth-js refreshes, and only up to the deadline before (expires in %i s)",
    async (seconds) => {
      const value = cookieValue(nowSeconds() + seconds);
      const state = inspectStoredSession([{ name: SESSION_COOKIE, value }], SESSION_COOKIE);
      const response = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: value }));

      const refreshed = tokenCalls().length > 0;
      expect(refreshed).toBe(seconds < 90);
      expect(state).toBe(seconds * 1000 < REFRESH_BUDGET_MARGIN_MS ? "expiring" : "current");
      // Every refresh is counted first; the limiter is asked for nothing else.
      expect(limiter.rpc.mock.calls.length).toBe(state === "expiring" ? 1 : 0);
      // Either way the session is valid here.
      expect(response.headers.get("location")).toBeNull();
    },
  );

  it("counts every refresh although auth-js reads the clock later than the proxy", async () => {
    // Over budget: any refresh that reaches the auth server was never counted.
    limiter.rpc.mockResolvedValue({ data: false, error: null });
    // A clock that moves on with every reading, so auth-js's reading is
    // always later than the proxy's (in real time that gap is a fraction of a
    // millisecond, see REFRESH_BUDGET_MARGIN_MS).
    const start = Date.now();
    let readings = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => start + readings++);
    try {
      // Fractional expiries just past auth-js's margin, as a forged cookie may carry.
      for (let offset = 0; offset <= 50; offset += 0.25) {
        readings = 0;
        const value = { ...session(nowSeconds() + 60), expires_at: (start + REFRESH_MARGIN_MS + offset) / 1000 };
        await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: `base64-${base64url(JSON.stringify(value))}` }));
      }
    } finally {
      clock.mockRestore();
    }
    expect(tokenCalls()).toEqual([]);
    expect(limiter.rpc).toHaveBeenCalledTimes(201);
  });

  it("reads a session cookie @supabase/ssr wrote itself (chunked, non-ASCII), without a refresh", async () => {
    // A refresh whose session is large enough to be chunked, with UTF-8 text in it.
    refreshedMetadata = { full_name: "Zoë 林 🎬", bio: "ü".repeat(4000) };
    const first = await proxy(requestWith("/dashboard", { [SESSION_COOKIE]: cookieValue(nowSeconds() - 60) }));
    const written = first.headers
      .getSetCookie()
      .map((header) => header.split(";")[0])
      .map((pair) => [pair.slice(0, pair.indexOf("=")), decodeURIComponent(pair.slice(pair.indexOf("=") + 1))] as const)
      .filter(([name, value]) => name.startsWith(SESSION_COOKIE) && value);
    expect(written.length).toBeGreaterThan(1);
    expect(written.map(([name]) => name)).toEqual(written.map((_, index) => `${SESSION_COOKIE}.${index}`));

    const cookies = Object.fromEntries(written);
    expect(inspectStoredSession(Object.entries(cookies).map(([name, value]) => ({ name, value })), SESSION_COOKIE)).toBe(
      "current",
    );
    calls.length = 0;
    limiter.rpc.mockClear();
    const next = await proxy(requestWith("/dashboard", cookies));
    expect(next.headers.get("location")).toBeNull();
    expect(tokenCalls()).toEqual([]);
    expect(limiter.rpc).not.toHaveBeenCalled();
    // auth-js read it as a session: it verified the access token.
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/auth/v1/user"]);
  });
});

describe("a session cookie Supabase may not be asked about", () => {
  /** A protected and a public page with this cookie; then background work (auth-js loads the stored session as soon as a client exists) may finish. */
  async function visit(value: string) {
    for (const path of ["/dashboard", "/pricing"]) await proxy(requestWith(path, { [SESSION_COOKIE]: value }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it("is never refreshed over this client's refresh budget, not even in the background", async () => {
    limiter.rpc.mockResolvedValue({ data: false, error: null });
    await visit(cookieValue(nowSeconds() - 60));
    expect(limiter.rpc).toHaveBeenCalledTimes(2);
    expect(tokenCalls()).toEqual([]);
  });

  it("is never refreshed when it isn't a session (a string expiry, which auth-js would refresh)", async () => {
    await visit(`base64-${base64url(JSON.stringify({ ...session(nowSeconds() - 60), expires_at: String(nowSeconds() - 60) }))}`);
    expect(limiter.rpc).not.toHaveBeenCalled();
    expect(tokenCalls()).toEqual([]);
  });

  it("is refreshed once per request when the budget allows it", async () => {
    await visit(cookieValue(nowSeconds() - 60));
    expect(limiter.rpc).toHaveBeenCalledTimes(2);
    expect(tokenCalls()).toHaveLength(2);
  });
});

describe("a refresh endpoint that fails or hangs", () => {
  /** Runs the proxy with fake timers until it answers; fails if that takes longer than the deadline. */
  async function withinDeadline(incoming: NextRequest): Promise<Response> {
    let settled = false;
    const pending = proxy(incoming).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_DEADLINE_MS);
    expect(settled, "the proxy answered within the deadline").toBe(true);
    return pending;
  }

  beforeEach(() => vi.useFakeTimers());

  it.each([
    ["answers 500", async () => Response.json({ code: "unexpected_failure", message: "boom" }, { status: 500 })],
    [
      "can't be reached",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "never answers",
      (init: RequestInit | undefined) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    ],
  ])("when it %s, a protected page goes to sign-in within the deadline, with the cookies untouched", async (_label, endpoint) => {
    tokenEndpoint = endpoint;
    const response = await withinDeadline(requestWith("/dashboard", { [SESSION_COOKIE]: cookieValue(nowSeconds() - 60) }));
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/login");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith("auth.proxy_get_claims_timeout", expect.objectContaining({ protectedRoute: true }));

    // auth-js keeps retrying in the background, but nothing more reaches the auth server.
    const live = tokenCalls().filter((call) => call.live).length;
    expect(live).toBeGreaterThanOrEqual(1);
    expect(live).toBeLessThanOrEqual(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tokenCalls().filter((call) => call.live).length).toBe(live);
  });

  it("a public page renders signed out within the deadline", async () => {
    tokenEndpoint = async () => Response.json({ message: "unavailable" }, { status: 503 });
    const response = await withinDeadline(requestWith("/pricing", { [SESSION_COOKIE]: cookieValue(nowSeconds() - 60), theme: "dark" }));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    // Passed on unverified: the page counts it as signed out without asking Supabase, and gets every cookie.
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe("timeout");
    expect(response.headers.get("x-middleware-request-cookie")).toMatch(new RegExp(`^${SESSION_COOKIE}=base64-[^;]+; theme=dark$`));
  });
});
