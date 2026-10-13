import { createRequire } from "node:module";

import type { MetadataRoute } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { PUBLISHED_TOOLS, toolPath } from "@/lib/content/tools";
import { PUBLIC_ROUTES } from "@/lib/seo";

/*
 * robots.txt and sitemap.xml as served: the route objects rendered to text by
 * Next.js's own serializer (internal API, pinned by the exact `next` version).
 */

const require = createRequire(import.meta.url);
const { resolveRouteData } = require("next/dist/build/webpack/loaders/metadata/resolve-route-data") as {
  resolveRouteData: (data: MetadataRoute.Robots | MetadataRoute.Sitemap, fileType: "robots" | "sitemap") => string;
};

const SITE = "https://example.com";

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE));
afterEach(() => vi.unstubAllEnvs());

/** Google's rule: the longest matching Allow/Disallow prefix wins; Allow wins a tie. */
function isCrawlable(path: string, text: string): boolean {
  const rules = text
    .split("\n")
    .map((line) => /^(Allow|Disallow):\s*(\S*)$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map(([, kind, prefix]) => ({ allow: kind === "Allow", prefix }))
    .filter((rule) => rule.prefix !== "" && path.startsWith(rule.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length || Number(b.allow) - Number(a.allow));
  return rules[0]?.allow ?? true;
}

describe("robots.txt", () => {
  it("renders one rule group for all crawlers and points to the sitemap", () => {
    expect(resolveRouteData(robots(), "robots")).toBe(
      [
        "User-Agent: *",
        "Allow: /",
        "Disallow: /dashboard",
        "Disallow: /billing/",
        "Disallow: /api/",
        "Disallow: /auth/",
        "",
        `Sitemap: ${SITE}/sitemap.xml`,
        "",
      ].join("\n"),
    );
  });

  it("lets crawlers reach every public page", () => {
    const text = resolveRouteData(robots(), "robots");
    for (const { path } of PUBLIC_ROUTES) expect(isCrawlable(path, text), path).toBe(true);
  });

  it("keeps auth pages crawlable so their noindex can be read", () => {
    const text = resolveRouteData(robots(), "robots");
    for (const path of ["/login", "/signup", "/forgot-password", "/reset-password"]) {
      expect(isCrawlable(path, text), path).toBe(true);
    }
  });

  it.each([
    "/dashboard",
    "/dashboard/projects",
    "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/1",
    "/billing/success",
    "/billing/cancel",
    "/api/stripe/webhook",
    "/auth/callback",
  ])("blocks %s", (path) => {
    expect(isCrawlable(path, resolveRouteData(robots(), "robots"))).toBe(false);
  });
});

describe("sitemap.xml", () => {
  it("lists exactly the home page, the tools index and each published tool page, in English and Chinese", () => {
    const xml = resolveRouteData(sitemap(), "sitemap");
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(locs).toEqual([
      SITE,
      `${SITE}/tools`,
      ...PUBLISHED_TOOLS.map((tool) => `${SITE}${toolPath(tool.slug)}`),
      // The same pages under /zh (R-14).
      `${SITE}/zh`,
      `${SITE}/zh/tools`,
      ...PUBLISHED_TOOLS.map((tool) => `${SITE}/zh${toolPath(tool.slug)}`),
    ]);
  });

  it("lists no duplicate, private or uncrawlable URL", () => {
    const robotsText = resolveRouteData(robots(), "robots");
    const urls = sitemap().map((entry) => entry.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) {
      const { origin, pathname } = new URL(url);
      expect(origin).toBe(SITE);
      expect(isCrawlable(pathname, robotsText), pathname).toBe(true);
      expect(pathname).not.toMatch(/^\/(login|signup|forgot-password|reset-password|dashboard|billing|auth|api)\b/);
    }
  });

  it("doesn't invent modification dates", () => {
    for (const entry of sitemap()) expect(entry.lastModified).toBeUndefined();
  });
});
