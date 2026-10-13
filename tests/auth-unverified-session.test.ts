import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Behind the request proxy, when it passes a request on without verifying
 * its session (lib/supabase/proxy.ts: SESSION_UNVERIFIED_HEADER): the real
 * proxy, server client (lib/supabase/server.ts), auth actions, callback
 * route and getAuthContext, with the real @supabase/ssr and auth-js and a
 * stubbed Supabase Auth API. The code behind the proxy gets exactly the
 * request the proxy passed on (its cookies and headers), through a cookie
 * store that behaves like Next's in server actions and route handlers
 * (writes are visible to later reads). The browser applies every cookie the
 * responses write.
 *
 * Such a request counts as signed out without Supabase being asked about its
 * session again (that would be the refresh the proxy held back), yet
 * whatever replaces or ends the session there removes every cookie of it —
 * so Cancel on the reset page signs the browser out, a sign-in never leaves
 * a stale chunk behind (which would lock the browser out), and a
 * confirmation link never replaces a session the proxy couldn't check.
 */

type Write = { name: string; value: string; options: Record<string, unknown> };

/** Next's cookie store in a server action or route handler: reads see earlier writes. */
class CookieStore {
  readonly writes: Write[] = [];
  private readonly jar: Map<string, string>;
  constructor(cookies: Iterable<[string, string]>) {
    this.jar = new Map(cookies);
  }
  getAll() {
    return [...this.jar].map(([name, value]) => ({ name, value }));
  }
  get(name: string) {
    const value = this.jar.get(name);
    return value === undefined ? undefined : { name, value };
  }
  set(name: string, value: string, options: Record<string, unknown> = {}) {
    this.writes.push({ name, value, options });
    if (value === "" || options.maxAge === 0) this.jar.delete(name);
    else this.jar.set(name, value);
  }
  delete(name: string) {
    this.writes.push({ name, value: "", options: { maxAge: 0 } });
    this.jar.delete(name);
  }
}

const limiter = vi.hoisted(() => ({ rpc: vi.fn() }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const downstream = vi.hoisted(() => ({ store: null as unknown, headers: new Headers() }));

vi.mock("next/headers", () => ({
  cookies: async () => downstream.store,
  headers: async () => downstream.headers,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/logger", () => ({ logger: log }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: limiter.rpc }) }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: vi.fn(async () => ({ applied: false })) }));

import { GET as callback } from "@/app/auth/callback/route";
import { login, logout } from "@/lib/auth/actions";
import { AUTH_CHECK_DEADLINE_MS } from "@/lib/auth/deadline";
import { cancelPasswordReset } from "@/lib/auth/password-actions";
import { RECOVERY_COOKIE } from "@/lib/auth/recovery";
import { getAuthContext } from "@/lib/auth/session";
import { SESSION_UNVERIFIED_HEADER, inspectStoredSession } from "@/lib/auth/stored-session";
import { proxy } from "@/proxy";

const SUPABASE_URL = "https://project.supabase.co";
const SESSION_COOKIE = "sb-project-auth-token";
const SITE = "https://app.example.com";
const CLIENT = "203.0.113.7";
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const base64url = (value: string) => Buffer.from(value).toString("base64url");
const nowSeconds = () => Math.floor(Date.now() / 1000);

function accessToken(expiresAt: number) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ sub: USER, exp: expiresAt, role: "authenticated", aud: "authenticated" }));
  return `${header}.${payload}.${base64url("signature")}`;
}

function user(bio = "") {
  return { id: USER, aud: "authenticated", role: "authenticated", email: "a@example.com", app_metadata: {}, user_metadata: { bio } };
}

function session(expiresAt: number, bio = "") {
  return {
    access_token: accessToken(expiresAt),
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: expiresAt - nowSeconds(),
    expires_at: expiresAt,
    user: user(bio),
  };
}

const cookieValue = (expiresAt: number, bio = "") => `base64-${base64url(JSON.stringify(session(expiresAt, bio)))}`;

/** A stored session split into `count` chunk cookies, as @supabase/ssr reads them. */
function chunked(value: string, count: number): Record<string, string> {
  const size = Math.ceil(value.length / count);
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`${SESSION_COOKIE}.${index}`, value.slice(index * size, (index + 1) * size)]),
  );
}

/** Every request the libraries send to the auth server (aborted ones never reach it). */
const calls: string[] = [];
const authApi = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (init?.signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
  const call = `${init?.method ?? "GET"} ${url.pathname}${url.searchParams.has("grant_type") ? `?grant_type=${url.searchParams.get("grant_type")}` : ""}`;
  calls.push(call);
  if (call === "POST /auth/v1/token?grant_type=refresh_token") return refreshEndpoint(init);
  // A new session two chunks long (shorter than the three-chunk one the browser has).
  if (call === "POST /auth/v1/token?grant_type=password" || call === "POST /auth/v1/token?grant_type=pkce") {
    return Response.json(session(nowSeconds() + 3600, "b".repeat(3000)));
  }
  if (call === "POST /auth/v1/verify") return Response.json(session(nowSeconds() + 3600));
  if (call === "POST /auth/v1/logout") return new Response(null, { status: 204 });
  if (call === "GET /auth/v1/user") return Response.json(user());
  return new Response("{}", { status: 404 });
});
let refreshEndpoint: (init: RequestInit | undefined) => Promise<Response>;

/** Buckets whose limit this client has used up. */
const exhausted = new Set<string>();

function browserRequest(path: string, cookies: Map<string, string>, method = "GET", headers: Record<string, string> = {}): NextRequest {
  const request = new NextRequest(new URL(path, SITE), { method, headers: { "x-forwarded-for": CLIENT, ...headers } });
  for (const [name, value] of cookies) request.cookies.set(name, value);
  return request;
}

/** Runs the proxy (past its deadline when Supabase hangs) and hands its request on to the code behind it. */
async function throughProxy(request: NextRequest, { hang = false } = {}): Promise<{ response: Response; store: CookieStore }> {
  let response: Response;
  if (hang) {
    vi.useFakeTimers();
    const pending = proxy(request);
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_DEADLINE_MS);
    response = await pending;
  } else {
    response = await proxy(request);
  }
  expect(response.headers.get("location"), "the proxy passes the request on").toBeNull();

  const headers = new Headers();
  for (const name of (response.headers.get("x-middleware-override-headers") ?? "").split(",").filter(Boolean)) {
    headers.set(name, response.headers.get(`x-middleware-request-${name}`) ?? "");
  }
  const cookies = (headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => [pair.slice(0, pair.indexOf("=")), decodeURIComponent(pair.slice(pair.indexOf("=") + 1))] as [string, string]);
  const store = new CookieStore(cookies);
  downstream.store = store;
  downstream.headers = headers;
  return { response, store };
}

/** What the browser keeps after the code behind the proxy wrote its cookies. */
function apply(browser: Map<string, string>, writes: Write[]): Map<string, string> {
  const next = new Map(browser);
  for (const { name, value, options } of writes) {
    if (value === "" || options.maxAge === 0) next.delete(name);
    else next.set(name, value);
  }
  return next;
}

const sessionCookies = (jar: Map<string, string>) => [...jar.keys()].filter((name) => name.startsWith(SESSION_COOKIE)).sort();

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

/** Lets background work (auth-js's initial session load) run before calls are counted. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  exhausted.clear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
  vi.stubGlobal("fetch", authApi);
  limiter.rpc.mockImplementation(async (_fn: string, args: { p_bucket: string }) => ({
    data: !exhausted.has(args.p_bucket),
    error: null,
  }));
  refreshEndpoint = async () => Response.json(session(nowSeconds() + 3600));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Cancel on the reset page after the proxy timed out", () => {
  it("signs this browser out and clears the marker, without asking Supabase", async () => {
    // Supabase Auth doesn't answer the refresh.
    refreshEndpoint = (init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const browser = new Map([
      [SESSION_COOKIE, cookieValue(nowSeconds() - 60)],
      [RECOVERY_COOKIE, USER],
    ]);
    const { response, store } = await throughProxy(browserRequest("/reset-password", browser, "POST"), { hang: true });
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe("timeout");
    calls.length = 0;

    expect(await redirectOf(cancelPasswordReset())).toBe("/login?notice=password-reset-cancelled");

    const after = apply(browser, store.writes);
    expect(sessionCookies(after)).toEqual([]);
    expect(after.has(RECOVERY_COOKIE)).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("signing in after the proxy held back a refresh", () => {
  it("leaves no stale chunk of the old session, so the browser is signed in afterwards", async () => {
    exhausted.add("session_refresh_per_client");
    // An expired session three chunks long; the new one is two chunks long.
    const browser = new Map(Object.entries(chunked(cookieValue(nowSeconds() - 60, "a".repeat(5000)), 3)));
    const { response, store } = await throughProxy(browserRequest("/login", browser, "POST"));
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe("throttled");

    const form = new FormData();
    form.set("email", "a@example.com");
    form.set("password", "correct horse battery");
    expect(await redirectOf(login({ status: "idle" }, form))).toBe("/dashboard");
    await settle();

    // The old session was never refreshed, not even by creating the client. The
    // one other call reads the account's language with the new session (R-14).
    expect(calls).toEqual(["POST /auth/v1/token?grant_type=password", "GET /rest/v1/profiles"]);
    const written = store.writes.filter(({ name, value }) => name.startsWith(SESSION_COOKIE) && value).map(({ name }) => name);
    expect(written).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`]);
    const after = apply(browser, store.writes);
    expect(sessionCookies(after)).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`]);
    expect(inspectStoredSession([...after].map(([name, value]) => ({ name, value })), SESSION_COOKIE)).toBe("current");

    // Next request: signed in, without asking the limiter.
    limiter.rpc.mockClear();
    const dashboard = await proxy(browserRequest("/dashboard", after));
    expect(dashboard.headers.get("location")).toBeNull();
    expect(limiter.rpc).not.toHaveBeenCalled();
  });

  it("also heals a cookie that isn't a session", async () => {
    const browser = new Map([
      [SESSION_COOKIE, "garbage"],
      [`${SESSION_COOKIE}.0`, "stale"],
    ]);
    const { store } = await throughProxy(browserRequest("/login", browser, "POST"));
    const form = new FormData();
    form.set("email", "a@example.com");
    form.set("password", "correct horse battery");
    await redirectOf(login({ status: "idle" }, form));
    const after = apply(browser, store.writes);
    expect(sessionCookies(after)).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`]);
    expect(inspectStoredSession([...after].map(([name, value]) => ({ name, value })), SESSION_COOKIE)).toBe("current");
  });
});

describe("a password reset link behind a held-back refresh", () => {
  it("keeps its new session (without a stale chunk of the old one) and opens the reset page", async () => {
    exhausted.add("session_refresh_per_client");
    const reset = "/auth/callback?code=abc&next=/reset-password";
    const browser = new Map([
      ...Object.entries(chunked(cookieValue(nowSeconds() - 60, "a".repeat(5000)), 3)),
      // The PKCE verifier resetPasswordForEmail stored in this browser (auth-js tags it "recovery").
      [`${SESSION_COOKIE}-code-verifier`, `base64-${base64url(JSON.stringify("verifier/recovery"))}`],
    ]);
    const { response, store } = await throughProxy(browserRequest(reset, browser));
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe("throttled");

    const answer = await callback(new NextRequest(new URL(reset, SITE), { headers: downstream.headers }));
    expect(answer.headers.get("location")).toBe(`${SITE}/reset-password`);
    await settle();
    // The code was exchanged; the old session was never refreshed.
    // Plus the account's language, read with the recovery session (R-14).
    expect(calls).toEqual(["POST /auth/v1/token?grant_type=pkce", "GET /rest/v1/profiles"]);

    const after = apply(browser, store.writes);
    expect(sessionCookies(after)).toEqual([`${SESSION_COOKIE}.0`, `${SESSION_COOKIE}.1`]);
    expect(inspectStoredSession([...after].map(([name, value]) => ({ name, value })), SESSION_COOKIE)).toBe("current");
    expect(after.get(RECOVERY_COOKIE)).toBe(USER);
  });
});

describe("confirmation links (token hash) behind an unverified session", () => {
  const confirmation = "/auth/callback?token_hash=hash&type=signup&next=/dashboard";

  it.each([
    ["over the refresh budget", "throttled", false],
    ["past the deadline", "timeout", true],
  ])("aren't used while the proxy couldn't tell whether this browser has a session (%s)", async (_label, reason, hang) => {
    if (reason === "throttled") exhausted.add("session_refresh_per_client");
    // Supabase Auth doesn't answer the refresh (reached only past the budget check).
    refreshEndpoint = (init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const browser = new Map([[SESSION_COOKIE, cookieValue(nowSeconds() - 60)]]);
    const request = browserRequest(confirmation, browser);
    const { response, store } = await throughProxy(request, { hang });
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe(reason);
    calls.length = 0;
    limiter.rpc.mockClear();

    const answer = await callback(new NextRequest(new URL(confirmation, SITE), { headers: downstream.headers }));
    expect(answer.headers.get("location")).toBe(`${SITE}/login?error=confirmation_failed`);
    expect(calls).toEqual([]);
    // Not counted against the link budget either: the link still works later.
    expect(limiter.rpc).not.toHaveBeenCalled();
    expect(store.writes).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith("auth.callback_otp_session_unverified", { reason });
  });

  it("are used when the cookie isn't a session at all, and leave no session behind", async () => {
    const browser = new Map([
      [SESSION_COOKIE, "garbage"],
      [`${SESSION_COOKIE}.0`, "stale"],
    ]);
    const { store } = await throughProxy(browserRequest(confirmation, browser));
    const answer = await callback(new NextRequest(new URL(confirmation, SITE), { headers: downstream.headers }));
    expect(new URL(answer.headers.get("location") ?? "").searchParams.get("notice")).toBe("email-confirmed");
    expect(calls).toEqual(["POST /auth/v1/verify", "POST /auth/v1/logout"]);
    expect(sessionCookies(apply(browser, store.writes))).toEqual([]);
  });
});

describe("sign-out and the signed-in check behind an unverified session", () => {
  beforeEach(() => exhausted.add("session_refresh_per_client"));
  const expiredBrowser = () => new Map(Object.entries(chunked(cookieValue(nowSeconds() - 60), 2)));

  it("logout (a Server Action on a protected page) still runs, and removes the session cookies without asking Supabase", async () => {
    const browser = expiredBrowser();
    // Sign-out is offered on the dashboard: the proxy lets the action run instead of redirecting it.
    const { response, store } = await throughProxy(
      browserRequest("/dashboard/settings", browser, "POST", { "next-action": "0123456789abcdef" }),
    );
    expect(response.headers.get(`x-middleware-request-${SESSION_UNVERIFIED_HEADER}`)).toBe("throttled");
    expect(await redirectOf(logout())).toBe("/login");
    await settle();
    expect(calls).toEqual([]);
    expect(sessionCookies(apply(browser, store.writes))).toEqual([]);
  });

  it("getAuthContext is signed out without asking Supabase (no refresh)", async () => {
    await throughProxy(browserRequest("/pricing", expiredBrowser()));
    expect(await getAuthContext()).toBeNull();
    await settle();
    expect(calls).toEqual([]);
  });
});
