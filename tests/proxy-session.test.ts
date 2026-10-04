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

const auth = vi.hoisted(() => ({
  getClaims: vi.fn<() => Promise<ClaimsResult>>(),
}));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: auth.getClaims } }),
}));
vi.mock("@/lib/logger", () => ({ logger: log }));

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
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  signedOut();
});
afterEach(() => vi.unstubAllEnvs());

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
