import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Attributes of the Supabase session cookies and the password-recovery
 * marker: HttpOnly always, Secure on https / in production, SameSite=Lax.
 * Uses the real @supabase/ssr clients (proxy and server) with a stubbed
 * Supabase Auth API: an expired session is refreshed, which makes them write
 * the session cookie.
 */

const store = vi.hoisted(() => ({
  cookies: [] as { name: string; value: string }[],
  set: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => store.cookies,
    get: (name: string) => store.cookies.find((cookie) => cookie.name === name),
    set: store.set,
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// The proxy counts the expired session's refresh first (lib/auth/throttle.ts): allowed.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: async () => ({ data: true, error: null }) }) }));

import { RECOVERY_COOKIE, clearRecovery, markRecovery } from "@/lib/auth/recovery";
import { authCookieOptions, secureCookies } from "@/lib/supabase/cookies";
import { createClient } from "@/lib/supabase/server";
import { proxy } from "@/proxy";

const SUPABASE_URL = "https://project.supabase.co";
const SESSION_COOKIE = "sb-project-auth-token";
const SITE = "https://app.example.com";
const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const base64url = (value: string) => Buffer.from(value).toString("base64url");

/** An HS256-shaped access token (verified through the stubbed /user endpoint, as auth-js does for HS256). */
function accessToken(expiresAt: number) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ sub: USER, exp: expiresAt, role: "authenticated", aud: "authenticated", is_anonymous: false }),
  );
  return `${header}.${payload}.${base64url("signature")}`;
}

const user = { id: USER, aud: "authenticated", role: "authenticated", email: "a@example.com", app_metadata: {}, user_metadata: {} };

function session(expiresAt: number, refreshToken: string) {
  return {
    access_token: accessToken(expiresAt),
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: expiresAt - Math.floor(Date.now() / 1000),
    expires_at: expiresAt,
    user,
  };
}

/** The cookie value @supabase/ssr reads (base64url encoding, its default). */
const expiredSessionCookie = () =>
  `base64-${base64url(JSON.stringify(session(Math.floor(Date.now() / 1000) - 60, "old-refresh-token")))}`;

const authApi = vi.fn(async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/auth/v1/token")) {
    return Response.json(session(Math.floor(Date.now() / 1000) + 3600, "new-refresh-token"));
  }
  if (url.includes("/auth/v1/user")) return Response.json(user);
  return new Response("{}", { status: 404 });
});

function environment(env: Record<string, string | undefined>) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

/** Attributes of a Set-Cookie header, lower-cased, without the value. */
function attributes(header: string): string[] {
  return header
    .split(";")
    .slice(1)
    .map((part) => part.trim().toLowerCase());
}

function sessionSetCookie(response: Response): string[] {
  const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  expect(header, "the refreshed session cookie is written").toBeDefined();
  return attributes(header ?? "");
}

const proxyRequest = (path: string) => {
  const request = new NextRequest(new URL(path, SITE));
  request.cookies.set(SESSION_COOKIE, expiredSessionCookie());
  return proxy(request);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", authApi);
  store.cookies = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("secureCookies", () => {
  it.each([
    // [NODE_ENV, NEXT_PUBLIC_APP_URL, VERCEL_ENV, secure]
    ["development", "http://localhost:3000", undefined, false],
    ["development", undefined, undefined, false],
    ["test", "http://127.0.0.1:3000", undefined, false],
    ["development", "https://app.example.com", undefined, true],
    ["development", "HTTPS://app.example.com", undefined, true],
    ["development", "http://localhost:3000", "development", false],
    ["production", "https://app.example.com", undefined, true],
    ["production", "http://app.example.com", undefined, true],
    ["production", undefined, undefined, true],
    ["production", "not a url", undefined, true],
    ["production", "http://localhost:3000", undefined, false],
    ["production", "http://127.0.0.1:3000", undefined, false],
    ["production", "http://app.localhost:3000", undefined, false],
    ["production", "http://localhost:3000", "production", true],
    ["production", "http://localhost:3000", "preview", true],
  ])("NODE_ENV=%s, app URL %s, VERCEL_ENV=%s → secure %s", (nodeEnv, appUrl, vercelEnv, secure) => {
    environment({ NODE_ENV: nodeEnv, NEXT_PUBLIC_APP_URL: appUrl, VERCEL_ENV: vercelEnv });
    expect(secureCookies()).toBe(secure);
    expect(authCookieOptions()).toEqual({ path: "/", sameSite: "lax", httpOnly: true, secure });
  });
});

describe("session cookies written by the proxy", () => {
  it("are Secure, HttpOnly and SameSite=Lax in production", async () => {
    environment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: SITE });
    const response = await proxyRequest("/dashboard");
    expect(response.headers.get("location")).toBeNull();
    expect(authApi).toHaveBeenCalledWith(expect.stringContaining("/auth/v1/token?grant_type=refresh_token"), expect.anything());
    const cookie = sessionSetCookie(response);
    expect(cookie).toEqual(expect.arrayContaining(["path=/", "secure", "httponly", "samesite=lax"]));
    expect(cookie.some((attribute) => attribute.startsWith("domain="))).toBe(false);
  });

  it("keep the same attributes on a redirect (signed in, visiting /login)", async () => {
    environment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: SITE });
    const response = await proxyRequest("/login?next=%2F.%2F%2Fevil.com");
    expect(response.headers.get("location")).toBe(`${SITE}/dashboard`);
    expect(sessionSetCookie(response)).toEqual(expect.arrayContaining(["secure", "httponly", "samesite=lax"]));
  });

  it("are HttpOnly but not Secure for local http development", async () => {
    environment({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
    const cookie = sessionSetCookie(await proxyRequest("/dashboard"));
    expect(cookie).toEqual(expect.arrayContaining(["httponly", "samesite=lax", "path=/"]));
    expect(cookie).not.toContain("secure");
  });
});

describe("session cookies written by the server client", () => {
  it("get the same attributes as the proxy's", async () => {
    environment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: SITE });
    store.cookies = [{ name: SESSION_COOKIE, value: expiredSessionCookie() }];
    const supabase = await createClient();
    const { data } = await supabase.auth.getClaims();
    expect(data?.claims.sub).toBe(USER);

    const written = store.set.mock.calls.find(([name]) => name === SESSION_COOKIE);
    expect(written).toBeDefined();
    expect(written?.[2]).toMatchObject({ path: "/", sameSite: "lax", httpOnly: true, secure: true });
  });
});

describe("password-recovery marker", () => {
  it("follows the same Secure rule", async () => {
    environment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: SITE });
    await markRecovery(USER);
    expect(store.set).toHaveBeenLastCalledWith(
      RECOVERY_COOKIE,
      USER,
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: "lax", path: "/reset-password" }),
    );

    environment({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
    await clearRecovery();
    expect(store.set).toHaveBeenLastCalledWith(RECOVERY_COOKIE, "", expect.objectContaining({ httpOnly: true, secure: false, maxAge: 0 }));
  });
});

describe("browser Supabase client", () => {
  /** Source files outside node_modules/.next/tests. */
  function sourceFiles(dir: string, root: string, found: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || ["node_modules", "tests", "public", "supabase", "docs"].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(path, root, found);
      else if (/\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name)) found.push(relative(root, path));
    }
    return found;
  }

  it("has no importers: the HttpOnly session is invisible to it, so nothing that needs the user may use it", () => {
    const root = process.cwd();
    const browserClient = join("lib", "supabase", "client.ts");
    const importers = sourceFiles(root, root).filter((file) => {
      if (file === browserClient) return false;
      const source = readFileSync(join(root, file), "utf8");
      const sibling = file.startsWith(join("lib", "supabase")) && /["']\.\/client(?:\.ts)?["']/.test(source);
      return sibling || /["'](?:@\/|(?:\.\.\/)+)(?:lib\/)?supabase\/client(?:\.ts)?["']|createBrowserClient/.test(source);
    });
    expect(importers).toEqual([]);
  });
});
