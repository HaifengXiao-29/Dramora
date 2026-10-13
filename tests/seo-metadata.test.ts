import Module, { createRequire } from "node:module";

import type { Metadata, ResolvedMetadata, ResolvingMetadata } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { brand } from "@/lib/config/brand";
import { PUBLISHED_TOOLS, TOOLS_INDEX, TOOLS_INDEX_PATH, toolPath } from "@/lib/content/tools";
import { HOME_SEO, PUBLIC_ROUTES, pageTitle } from "@/lib/seo";

/*
 * What each page puts in <head>, resolved by Next.js's own metadata resolver
 * from the real layout and page modules: shallow merging across segments,
 * title templates, the file-based Open Graph image of the root segment,
 * Twitter cards filled in from Open Graph, canonical URLs against
 * metadataBase, and robots. Every page module under app/ is checked: listed
 * public routes must be indexable with complete cards; everything else must
 * be noindex.
 */

// next/font only works under the Next.js compiler; the layouts just need class names.
vi.mock("next/font/google", () => {
  const font = () => ({ className: "font", variable: "--font", style: { fontFamily: "font" } });
  return { Geist: font, Geist_Mono: font, Instrument_Serif: font, Noto_Sans_SC: font, Noto_Serif_SC: font };
});

const require = createRequire(import.meta.url);

// The resolver is CommonJS and requires "server-only", which throws outside a
// React Server environment (the vitest alias only covers modules vite
// transforms), so register the empty module in Node's require cache first.
const serverOnlyPath = require.resolve("server-only");
if (!require.cache[serverOnlyPath]) {
  const stub = new Module(serverOnlyPath);
  stub.loaded = true;
  stub.exports = {};
  require.cache[serverOnlyPath] = stub;
}

type MetadataExport = Metadata | ((parent: ResolvingMetadata) => Promise<Metadata> | Metadata) | null;
type StaticFiles = { openGraph?: unknown[] } | null;
/** Internal API (next/dist), pinned by the exact `next` version in package.json. */
const { accumulateMetadata } = require("next/dist/lib/metadata/resolve-metadata") as {
  accumulateMetadata: (
    route: string,
    items: [MetadataExport, StaticFiles][],
    pathname: Promise<string>,
    context: { trailingSlash: boolean; isStaticMetadataRouteFile: boolean },
  ) => Promise<ResolvedMetadata>;
};

type SegmentModule = {
  metadata?: Metadata;
  generateMetadata?: (props: unknown, parent: ResolvingMetadata) => Promise<Metadata> | Metadata;
  generateStaticParams?: () => Promise<Record<string, string>[]> | Record<string, string>[];
};

type ModuleLoaders = Record<string, () => Promise<SegmentModule>>;
const layoutModules = import.meta.glob("/app/**/layout.tsx") as ModuleLoaders;
const pageModules = import.meta.glob("/app/**/page.tsx") as ModuleLoaders;

/** What app/opengraph-image.tsx contributes to the root segment (Next adds a content hash). */
const ROOT_IMAGE_URL = "/opengraph-image?content-hash";
const ROOT_STATIC_FILES: StaticFiles = {
  openGraph: [{ url: ROOT_IMAGE_URL, width: 1200, height: 630, type: "image/png", alt: `${brand.productName} — ${brand.category}` }],
};
const SITE = "https://example.com";

/** "/app/(site)/(shell)/tools/[slug]/page.tsx" → "/tools/[slug]". */
function routeOf(pageFile: string): string {
  const segments = pageFile
    .replace(/^\/app/, "")
    .replace(/\/page\.tsx$/, "")
    .split("/")
    .filter((segment) => segment && !/^\(.*\)$/.test(segment));
  return `/${segments.join("/")}`;
}

/** The metadata export the way Next.js passes it to the resolver (generateMetadata wrapped with its props). */
function toExport(mod: SegmentModule | null, params: Record<string, string>): MetadataExport {
  if (!mod) return null;
  const { generateMetadata } = mod;
  if (typeof generateMetadata === "function") {
    const props = { params: Promise.resolve(params), searchParams: Promise.resolve({}) };
    const wrapper = async (parent: ResolvingMetadata) => {
      try {
        return await generateMetadata(props, parent);
      } catch {
        // Private pages may read the signed-in user's data; robots still come from their layouts.
        return {};
      }
    };
    return Object.assign(wrapper, { $$original: generateMetadata });
  }
  return mod.metadata ?? null;
}

/**
 * Resolves a page's head: one item per directory from app/ down to the page's
 * own (its layout, if any), then the page — the same items Next.js builds.
 */
async function resolveHead(pageFile: string, pathname: string, params: Record<string, string> = {}) {
  const directories = pageFile.split("/").slice(1, -1); // ["app", "(site)", "tools", "[slug]"]
  const items: [MetadataExport, StaticFiles][] = [];
  for (let depth = 1; depth <= directories.length; depth++) {
    const layoutFile = `/${directories.slice(0, depth).join("/")}/layout.tsx`;
    const layout = layoutModules[layoutFile] ? await layoutModules[layoutFile]() : null;
    items.push([toExport(layout, params), depth === 1 ? ROOT_STATIC_FILES : null]);
  }
  items.push([toExport(await pageModules[pageFile](), params), null]);
  return accumulateMetadata(routeOf(pageFile), items, Promise.resolve(pathname), {
    trailingSlash: false,
    isStaticMetadataRouteFile: false,
  });
}

type ResolvedTitle = { absolute: string } | null | undefined;
const titleText = (title: ResolvedTitle) => title?.absolute;
const urlText = (url: unknown) => (url === null || url === undefined ? undefined : String(url));
const imageUrls = (images: unknown) => ((images ?? []) as { url: unknown }[]).map((image) => String(image.url));

/** A page that may be indexed: no noindex, a canonical URL, and complete Open Graph and Twitter cards. */
function expectIndexable(head: ResolvedMetadata, expected: { path: string; title: string; description: string }) {
  const canonical = expected.path === "/" ? [SITE, `${SITE}/`] : [`${SITE}${expected.path}`];

  expect(head.robots?.basic ?? "").not.toMatch(/noindex/);
  expect(titleText(head.title)).toBe(expected.title);
  expect(head.description).toBe(expected.description);
  expect(canonical).toContain(urlText(head.alternates?.canonical?.url));

  const og = head.openGraph as (typeof head.openGraph & { type?: string }) | null;
  expect(titleText(og?.title)).toBe(expected.title);
  expect(og?.description).toBe(expected.description);
  expect(canonical).toContain(urlText(og?.url));
  expect(og?.siteName).toBe(brand.productName);
  expect(og?.type).toBe("website");
  expect(imageUrls(og?.images)).toEqual([`${SITE}${ROOT_IMAGE_URL}`]);

  const twitter = head.twitter as (typeof head.twitter & { card?: string }) | null;
  expect(twitter?.card).toBe("summary_large_image");
  expect(titleText(twitter?.title)).toBe(expected.title);
  expect(twitter?.description).toBe(expected.description);
  expect(imageUrls(twitter?.images)).toEqual([`${SITE}${ROOT_IMAGE_URL}`]);
}

function expectNoindex(head: ResolvedMetadata) {
  expect(head.robots?.basic ?? "").toMatch(/noindex/);
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE));
afterEach(() => vi.unstubAllEnvs());

describe("public pages", () => {
  it("resolves the home page's title, description, canonical URL and cards", async () => {
    const head = await resolveHead("/app/(site)/(shell)/page.tsx", "/");
    expectIndexable(head, { path: "/", title: HOME_SEO.title, description: HOME_SEO.description });
  });

  it("resolves the tools index", async () => {
    const head = await resolveHead("/app/(site)/(shell)/tools/page.tsx", TOOLS_INDEX_PATH);
    expectIndexable(head, {
      path: TOOLS_INDEX_PATH,
      title: pageTitle(TOOLS_INDEX.seoTitle),
      description: TOOLS_INDEX.seoDescription,
    });
  });

  it.each(PUBLISHED_TOOLS.map((tool) => [tool.slug, tool] as const))("resolves the %s page", async (slug, tool) => {
    const head = await resolveHead("/app/(site)/(shell)/tools/[slug]/page.tsx", toolPath(slug), { slug });
    expectIndexable(head, { path: toolPath(slug), title: pageTitle(tool.seoTitle), description: tool.seoDescription });
  });

  it("gives every public page a distinct title and description", async () => {
    const heads = await Promise.all([
      resolveHead("/app/(site)/(shell)/page.tsx", "/"),
      resolveHead("/app/(site)/(shell)/tools/page.tsx", TOOLS_INDEX_PATH),
      ...PUBLISHED_TOOLS.map((tool) =>
        resolveHead("/app/(site)/(shell)/tools/[slug]/page.tsx", toolPath(tool.slug), { slug: tool.slug }),
      ),
    ]);
    const titles = heads.map((head) => titleText(head.title));
    const descriptions = heads.map((head) => head.description);
    expect(new Set(titles).size).toBe(heads.length);
    expect(new Set(descriptions).size).toBe(heads.length);
    for (const description of descriptions) expect(description?.length).toBeLessThanOrEqual(170);
  });

  it("builds a tool page for each published tool only, and none for unknown slugs", async () => {
    const mod = await pageModules["/app/(site)/(shell)/tools/[slug]/page.tsx"]();
    const params = await mod.generateStaticParams!();
    expect(params).toEqual(PUBLISHED_TOOLS.map((tool) => ({ slug: tool.slug })));
    expect((mod as { dynamicParams?: boolean }).dynamicParams).toBe(false);
  });
});

describe("404 page", () => {
  /**
   * A 404's head from the items Next.js builds: one per segment of the route
   * tree (its layout, or nothing), then the not-found module. An unmatched URL
   * renders app/global-not-found.tsx on its own (no layout: one root layout
   * per shell, experimental globalNotFound); notFound() or an ungenerated
   * param renders the matched route's segments down to its page segment, then
   * its shell's not-found with the root's static files.
   */
  async function resolveNotFoundHead(
    segments: string[],
    notFoundFiles: StaticFiles,
    pathname: string,
    notFound: () => Promise<SegmentModule>,
  ) {
    const items: [MetadataExport, StaticFiles][] = [];
    for (const directory of segments) {
      const layoutFile = `/${directory}/layout.tsx`;
      const layout = layoutModules[layoutFile] ? await layoutModules[layoutFile]() : null;
      items.push([toExport(layout, {}), directory === "app" ? ROOT_STATIC_FILES : null]);
    }
    items.push([toExport(await notFound(), {}), notFoundFiles]);
    return accumulateMetadata("/_not-found", items, Promise.resolve(pathname), {
      trailingSlash: false,
      isStaticMetadataRouteFile: false,
    });
  }

  const TOOL_SEGMENTS = ["app", "app/(site)", "app/(site)/(shell)", "app/(site)/(shell)/tools", "app/(site)/(shell)/tools/[slug]", "app/(site)/(shell)/tools/[slug]/__PAGE__"];
  const globalNotFound = () => import("@/app/global-not-found") as Promise<SegmentModule>;
  const siteNotFound = () => import("@/app/(site)/not-found") as Promise<SegmentModule>;

  it.each([
    // Next.js resolves it with the app/ folder's static files (the root opengraph-image), like any route.
    ["an unmatched URL", ["app"], null, "/no-such-page", globalNotFound],
    ["an unknown tool slug", TOOL_SEGMENTS, ROOT_STATIC_FILES, "/tools/no-such-tool", siteNotFound],
  ])("gives %s its own title, never the home page's, and keeps it out of the index", async (_, segments, files, pathname, notFound) => {
    const head = await resolveNotFoundHead(segments, files, pathname, notFound);
    expect(titleText(head.title)).toBe(pageTitle("Page not found"));
    expect(titleText(head.title)).not.toBe(HOME_SEO.title);
    expect(head.description).not.toBe(HOME_SEO.description);
    expect(head.robots?.basic).toMatch(/noindex/);
    expect(head.alternates?.canonical ?? null).toBeNull();
    // Its own link-preview titles, with the site-wide card defaults kept.
    expect(titleText(head.openGraph?.title)).toBe("Page not found");
    expect(titleText(head.twitter?.title)).toBe("Page not found");
    expect(head.twitter?.card).toBe("summary_large_image");
    expect(head.openGraph?.siteName).toBeTruthy();
    // An unmatched URL's 404 has no social image, as before the shells were split.
    if (pathname === "/no-such-page") {
      expect(imageUrls(head.openGraph?.images)).toEqual([]);
      expect(imageUrls(head.twitter?.images)).toEqual([]);
    }
  });

  it("sets no tool metadata for an unknown slug, so the 404's title applies", async () => {
    const mod = await pageModules["/app/(site)/(shell)/tools/[slug]/page.tsx"]();
    const props = { params: Promise.resolve({ slug: "no-such-tool" }), searchParams: Promise.resolve({}) };
    const parent = Promise.resolve({}) as unknown as ResolvingMetadata;
    expect(await mod.generateMetadata!(props, parent)).toEqual({});
  });
});

describe("indexing boundary", () => {
  const indexable = new Set(PUBLIC_ROUTES.map((route) => route.path));

  /** Concrete paths for each page module (a dynamic segment gets a placeholder or its static params). */
  async function pathsFor(pageFile: string): Promise<{ pathname: string; params: Record<string, string> }[]> {
    const route = routeOf(pageFile);
    const mod = await pageModules[pageFile]();
    if (route === "/tools/[slug]" || route === "/zh/tools/[slug]") {
      const params = await mod.generateStaticParams!();
      return params.map((p) => ({ pathname: route.replace("[slug]", p.slug), params: p }));
    }
    const params: Record<string, string> = {};
    const pathname = route.replace(/\[(\w+)\]/g, (_, name: string) => {
      params[name] = name === "number" ? "1" : "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
      return params[name];
    });
    return [{ pathname, params }];
  }

  it("finds the public and private pages", () => {
    const routes = Object.keys(pageModules).map(routeOf);
    for (const route of ["/", "/tools", "/tools/[slug]", "/login", "/signup", "/dashboard", "/billing/success"]) {
      expect(routes).toContain(route);
    }
  });

  it.each(Object.keys(pageModules))("%s is indexable only if it is a listed public route", async (pageFile) => {
    for (const { pathname, params } of await pathsFor(pageFile)) {
      const head = await resolveHead(pageFile, pathname, params);
      if (indexable.has(pathname)) {
        expect(head.robots?.basic ?? "").not.toMatch(/noindex/);
      } else {
        expectNoindex(head);
      }
    }
  });

  it("keeps sign-in, sign-up and password pages out of the index while letting crawlers follow links", async () => {
    const authPages = Object.keys(pageModules).filter((file) => file.startsWith("/app/(app)/(auth)/"));
    expect(authPages.length).toBeGreaterThanOrEqual(2);
    for (const pageFile of authPages) {
      const head = await resolveHead(pageFile, routeOf(pageFile));
      expect(head.robots?.basic).toBe("noindex, follow");
      // Titles keep the product-name suffix from the root template.
      expect(titleText(head.title)).toMatch(new RegExp(` · ${brand.productName}$`));
    }
  });

  it("keeps the app and checkout returns out of the index entirely", async () => {
    for (const pageFile of ["/app/(app)/dashboard/page.tsx", "/app/(app)/billing/success/page.tsx", "/app/(app)/billing/cancel/page.tsx"]) {
      const head = await resolveHead(pageFile, routeOf(pageFile));
      expect(head.robots?.basic).toBe("noindex, nofollow");
    }
  });
});
