import { createRequire } from "node:module";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PUBLIC_ROUTES } from "@/lib/seo";

/*
 * Private route behaviour at the request proxy (proxy.ts → lib/supabase/proxy.ts):
 * which paths it runs on (its matcher, compiled the way Next.js compiles it),
 * and what it does with signed-out and signed-in requests. Pages, server
 * actions and RLS re-check the user; this is the first, optimistic gate.
 */

const auth = vi.hoisted(() => ({ claims: null as { sub: string } | null, calls: 0 }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => {
        auth.calls += 1;
        return { data: auth.claims ? { claims: auth.claims } : null, error: null };
      },
    },
  }),
}));

import { config, proxy } from "@/proxy";

const require = createRequire(import.meta.url);
/** Internal API (next/dist), pinned by the exact `next` version in package.json. */
const { getMiddlewareMatchers } = require("next/dist/build/analysis/get-page-static-info") as {
  getMiddlewareMatchers: (matcher: string[], nextConfig: object) => { regexp: string }[];
};

const SITE = "https://example.com";
const matchers = getMiddlewareMatchers(config.matcher, {}).map((matcher) => new RegExp(matcher.regexp));
const runsOn = (path: string) => matchers.some((matcher) => matcher.test(path));

const request = (path: string) => proxy(new NextRequest(new URL(path, SITE)));

function redirectOf(response: Response): URL | null {
  const location = response.headers.get("location");
  return location ? new URL(location) : null;
}

const PRIVATE_PATHS = [
  "/dashboard",
  "/dashboard/projects",
  "/dashboard/analyzer/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b",
  "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/1",
  "/dashboard/billing",
  "/dashboard/settings",
  "/billing/success",
  "/billing/cancel",
];

describe("proxy matcher", () => {
  it.each([...PRIVATE_PATHS, ...PUBLIC_ROUTES.map((route) => route.path), "/login", "/signup", "/api/analyses"])(
    "runs on %s",
    (path) => expect(runsOn(path)).toBe(true),
  );

  it.each([
    "/_next/static/chunks/app.js",
    "/_next/image",
    "/api/stripe/webhook",
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
    "/icon.svg",
  ])("skips %s (framework files, public assets and the signed webhook)", (path) => {
    expect(runsOn(path)).toBe(false);
  });

  it("also runs on client-side navigation payloads for private pages", () => {
    expect(runsOn("/dashboard.rsc")).toBe(true);
  });
});

describe("signed-out requests", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
    auth.claims = null;
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(PRIVATE_PATHS)("redirects %s to /login with the page to come back to", async (path) => {
    const location = redirectOf(await request(`${path}?tab=overview`));
    expect(location?.origin).toBe(SITE);
    expect(location?.pathname).toBe("/login");
    expect(location?.searchParams.get("next")).toBe(`${path}?tab=overview`);
  });

  it.each([...PUBLIC_ROUTES.map((route) => route.path), "/login", "/signup"])("lets %s through", async (path) => {
    const response = await request(path);
    expect(redirectOf(response)).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("doesn't treat look-alike paths as private or public prefixes", async () => {
    expect(redirectOf(await request("/dashboards"))).toBeNull();
    expect(redirectOf(await request("/billing-faq"))).toBeNull();
  });
});

describe("signed-in requests", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
    auth.claims = { sub: "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b" };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    auth.claims = null;
  });

  it.each(PRIVATE_PATHS)("lets %s through", async (path) => {
    expect(redirectOf(await request(path))).toBeNull();
  });

  it("sends the auth pages on to the app, honouring only a same-origin next", async () => {
    expect(redirectOf(await request("/login"))?.pathname).toBe("/dashboard");
    expect(redirectOf(await request("/signup"))?.pathname).toBe("/dashboard");
    expect(redirectOf(await request("/login?next=/dashboard/stories"))?.pathname).toBe("/dashboard/stories");
    const offsite = redirectOf(await request("/login?next=//evil.example"));
    expect(offsite?.origin).toBe(SITE);
    expect(offsite?.pathname).toBe("/dashboard");
  });

  it("lets public pages through", async () => {
    for (const { path } of PUBLIC_ROUTES) expect(redirectOf(await request(path))).toBeNull();
  });
});

describe("without Supabase configured", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    auth.calls = 0;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("still sends private pages to /login and serves public pages", async () => {
    for (const path of PRIVATE_PATHS) expect(redirectOf(await request(path))?.pathname).toBe("/login");
    for (const { path } of PUBLIC_ROUTES) expect(redirectOf(await request(path))).toBeNull();
    expect(auth.calls).toBe(0);
  });
});
