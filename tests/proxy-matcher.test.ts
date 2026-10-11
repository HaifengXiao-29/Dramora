import { createRequire } from "node:module";

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { PROTECTED_PREFIXES } from "@/lib/auth/redirect";
import { config } from "@/proxy";

// Compile the exported matcher exactly as Next does, so the test sees the
// paths the proxy really runs on.
const require = createRequire(import.meta.url);
const { getMiddlewareMatchers } = require("next/dist/build/analysis/get-page-static-info");
const { getMiddlewareRouteMatcher } = require("next/dist/shared/lib/router/utils/middleware-route-matcher");

const matches: (pathname: string, req: object, query: object) => boolean = getMiddlewareRouteMatcher(
  getMiddlewareMatchers(config.matcher, {}),
);
const runsProxy = (pathname: string) => matches(pathname, { headers: {} }, {});

// The extensions the catch-all entry skips as static assets.
const ASSET_EXTENSIONS = ["svg", "png", "jpg", "jpeg", "gif", "webp", "ico", "txt", "xml"];

describe("proxy matcher", () => {
  it.each(PROTECTED_PREFIXES.flatMap((prefix) => ASSET_EXTENSIONS.flatMap((ext) => [`${prefix}/x.${ext}`, `${prefix}/a/b/x.${ext}`])))(
    "runs on %s: a dynamic protected route renders session-checked pages whatever its last segment",
    (pathname) => {
      expect(runsProxy(pathname)).toBe(true);
    },
  );

  it.each([
    "/dashboard",
    "/dashboard/projects/123",
    "/dashboard/stories/abc/episodes/1",
    "/billing",
    "/billing/success",
    "/login",
    "/signup",
    "/reset-password",
    "/forgot-password",
    "/auth/callback",
    "/",
    "/tools/drama-analyzer",
    // Cron routes (bearer token) and private media delivery (session-checked by the route itself).
    "/api/cron/maintenance",
    "/api/cron/media",
    "/api/media/assets/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b",
  ])("runs on %s", (pathname) => {
    expect(runsProxy(pathname)).toBe(true);
  });

  it.each([
    "/_next/static/chunks/app.js",
    "/_next/image",
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
    "/icon.svg",
    "/opengraph-image.png",
    "/api/stripe/webhook",
    "/api/analytics",
    "/api/media/callback/kling",
    "/api/media/callback/fake-video",
  ])("skips %s (static assets, the Stripe webhook, media provider callbacks and the cookieless page-view counter)", (pathname) => {
    expect(runsProxy(pathname)).toBe(false);
  });
});

describe("proxy matcher and media routes", () => {
  it("skips only the provider callbacks under /api/media, never the asset route", () => {
    expect(runsProxy("/api/media/callback/kling")).toBe(false);
    expect(runsProxy("/api/media/assets/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b")).toBe(true);
    // A look-alike outside the callback folder still gets the session refresh.
    expect(runsProxy("/api/media/callbacks")).toBe(true);
  });
});
