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
  ])("skips %s (static assets, the Stripe webhook and the cookieless page-view counter)", (pathname) => {
    expect(runsProxy(pathname)).toBe(false);
  });
});
