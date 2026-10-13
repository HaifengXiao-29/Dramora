import { globSync } from "node:fs";

import type { ResolvingMetadata } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import sitemap from "@/app/sitemap";
import { COUNTED_PAGES, countedPagePath } from "@/lib/analytics/pages";
import { normalizePageViewPath } from "@/lib/analytics/paths";
import type { PublicPricing } from "@/lib/billing/public-pricing";
import { PUBLISHED_TOOLS, TOOLS_INDEX_PATH, getPublishedTools, getToolsIndex, toolPath } from "@/lib/content/tools";
import { homePageMetadata } from "@/components/marketing/pages/home-page";
import { toolPageMetadata } from "@/components/marketing/pages/tool-page-content";
import { toolsIndexMetadata } from "@/components/marketing/pages/tools-index-page";
import { PUBLIC_ROUTES, buildHomeJsonLd, buildPageMetadata, buildToolJsonLd, languageAlternates } from "@/lib/seo";

/*
 * Public pages in two languages (review item R-14): English at today's URLs,
 * Chinese under /zh, each with its own canonical, hreflang alternates for
 * both plus x-default (English), og:locale, the sitemap listing both with
 * alternates, and page-view counting for both. Private pages have no /zh
 * version and stay noindex (tests/seo-metadata.test.ts walks every page).
 */

const SITE = "https://example.com";
const parent = Promise.resolve({ openGraph: { images: [{ url: `${SITE}/opengraph-image?h` }] } }) as unknown as ResolvingMetadata;
const pricing: PublicPricing = {
  billingLive: false,
  plans: [{ id: "free", name: "Free", description: "d", priceLabel: "$0", allowanceLabel: "a", purchasable: false }],
};

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE));
afterEach(() => vi.unstubAllEnvs());

const BASES = ["/", TOOLS_INDEX_PATH, ...PUBLISHED_TOOLS.map((tool) => toolPath(tool.slug))];
const zh = (base: string) => (base === "/" ? "/zh" : `/zh${base}`);

describe("hreflang alternates", () => {
  it.each(BASES)("%s: both languages and x-default (English)", (base) => {
    expect(languageAlternates(base)).toEqual({ en: base, "zh-CN": zh(base), "x-default": base });
  });

  it("set the canonical of each language's own page, with og:locale", () => {
    const page = { path: "/tools", title: "T", description: "D" };
    expect(buildPageMetadata(page, undefined, "en")).toMatchObject({
      alternates: { canonical: "/tools", languages: { en: "/tools", "zh-CN": "/zh/tools", "x-default": "/tools" } },
      openGraph: { url: "/tools", locale: "en_US", alternateLocale: ["zh_CN"] },
    });
    expect(buildPageMetadata(page, undefined, "zh-CN")).toMatchObject({
      alternates: { canonical: "/zh/tools", languages: { en: "/tools", "zh-CN": "/zh/tools", "x-default": "/tools" } },
      openGraph: { url: "/zh/tools", locale: "zh_CN", alternateLocale: ["en_US"] },
    });
  });

  it("are on every public page's metadata, in both languages", async () => {
    for (const locale of ["en", "zh-CN"] as const) {
      const pages = [
        await homePageMetadata(locale)({}, parent),
        await toolsIndexMetadata(locale)({}, parent),
        ...(await Promise.all(
          PUBLISHED_TOOLS.map((tool) => toolPageMetadata(locale)({ params: Promise.resolve({ slug: tool.slug }) }, parent)),
        )),
      ];
      pages.forEach((metadata, index) => {
        const base = BASES[index];
        expect(metadata.alternates?.canonical).toBe(locale === "en" ? base : zh(base));
        expect(metadata.alternates?.languages).toEqual(languageAlternates(base));
        expect(metadata.robots).toBeUndefined();
      });
    }
  });
});

describe("sitemap", () => {
  it("lists every public page in both languages, each with absolute alternates", () => {
    const entries = sitemap();
    const absolute = (path: string) => (path === "/" ? SITE : `${SITE}${path}`);
    expect(entries.map((entry) => entry.url)).toEqual([...BASES.map(absolute), ...BASES.map((base) => absolute(zh(base)))]);
    for (const entry of entries) {
      const base = BASES.find((candidate) => absolute(candidate) === entry.url || absolute(zh(candidate)) === entry.url)!;
      expect(entry.alternates?.languages).toEqual({
        en: absolute(base),
        "zh-CN": absolute(zh(base)),
        "x-default": absolute(base),
      });
    }
  });

  it("is exactly the public routes", () => {
    expect(PUBLIC_ROUTES.map((route) => route.path)).toEqual([...BASES, ...BASES.map(zh)]);
    expect(PUBLIC_ROUTES.filter((route) => route.locale === "zh-CN").map((route) => route.base)).toEqual(BASES);
  });
});

describe("page views", () => {
  it("count the Chinese pages too, and only real ones", () => {
    expect([...COUNTED_PAGES].sort()).toEqual(PUBLIC_ROUTES.map((route) => route.path).sort());
    for (const base of BASES) expect(countedPagePath(zh(base))).toBe(zh(base));
    for (const path of ["/zh/tools/no-such-tool", "/zh/dashboard", "/zh/login", "/zh/signup", "/zhx", "/ZH", "/zh/tools/a/b"]) {
      expect(countedPagePath(path), path).toBeNull();
    }
    expect(normalizePageViewPath("/zh/")).toBe("/zh");
  });
});

describe("structured data", () => {
  it("gives the Chinese site its own website and app nodes, sharing the organization", () => {
    const english = buildHomeJsonLd(pricing, SITE, "en")["@graph"];
    const chinese = buildHomeJsonLd(pricing, SITE, "zh-CN")["@graph"];
    expect(english.map((node) => node["@id"])).toEqual([`${SITE}/#organization`, `${SITE}/#website`, `${SITE}/#app`]);
    expect(chinese.map((node) => node["@id"])).toEqual([`${SITE}/#organization`, `${SITE}/zh#website`, `${SITE}/zh#app`]);
    expect(chinese[1]).toMatchObject({ url: `${SITE}/zh`, inLanguage: "zh-CN" });
    expect(english[1]).toMatchObject({ url: SITE, inLanguage: "en" });
    // One organization: the same node, the same name, in both languages.
    expect(chinese[0]).toEqual(english[0]);
  });

  it("puts Chinese tool pages and their breadcrumbs under /zh", () => {
    const tool = PUBLISHED_TOOLS[0];
    const graph = buildToolJsonLd(tool, pricing, SITE, "zh-CN")["@graph"] as Record<string, unknown>[];
    const crumbs = (graph[0] as { itemListElement: { item: string }[] }).itemListElement.map((crumb) => crumb.item);
    expect(crumbs).toEqual([`${SITE}/zh`, `${SITE}/zh/tools`, `${SITE}/zh${toolPath(tool.slug)}`]);
    expect(graph[1]).toMatchObject({ url: `${SITE}/zh${toolPath(tool.slug)}`, inLanguage: "zh-CN", isPartOf: { "@id": `${SITE}/zh#app` } });
  });
});

describe("the Chinese tools index", () => {
  it("states how many tools are published, like the English one (tests/seo-content.test.ts)", () => {
    const numerals = ["零", "一", "两", "三", "四", "五", "六", "七", "八", "九"];
    const count = getPublishedTools("zh-CN").length;
    expect(count).toBe(PUBLISHED_TOOLS.length);
    const index = getToolsIndex("zh-CN");
    expect(index.headline).toContain(`${numerals[count]}款`);
    expect(index.seoDescription).toContain(`${numerals[count]}款`);
  });
});

describe("private pages", () => {
  it("have no /zh version: only the public pages exist under /zh", () => {
    const zhPages = globSync("app/(site-zh)/**/page.tsx").sort();
    expect(zhPages).toEqual([
      "app/(site-zh)/zh/page.tsx",
      "app/(site-zh)/zh/tools/[slug]/page.tsx",
      "app/(site-zh)/zh/tools/page.tsx",
    ]);
  });
});
