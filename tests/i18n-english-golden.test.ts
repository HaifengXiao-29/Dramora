import { createElement, Fragment, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * Golden English renders for the i18n migration (review item R-14, PO
 * decision 7). Their fingerprints ("en/…" in tests/golden/fingerprints.json,
 * tests/support/golden-fingerprint.ts) were captured from the code BEFORE
 * any i18n change and are never regenerated during the migration: every
 * phase must render English byte-identically. The renders themselves aren't
 * committed — scripts/golden-renders.sh regenerates them for a diff.
 *
 * The only differences allowed are the additions the plan names, removed by
 * normalize*() below before comparing:
 * - the language switcher and the "切换到中文？" prompt (data-slot
 *   "language-switcher" / "locale-prompt");
 * - hreflang alternates and og:locale in metadata, inLanguage in JSON-LD;
 * - the /zh entries and hreflang alternates in the sitemap.
 *
 * To be deleted before the marketing redesign (PO, 2026-10-11).
 */

const mocks = vi.hoisted(() => ({ pathname: "/dashboard/settings" }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth/actions", () => ({ logout: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => ({ user: { id: "u1", email: "a@example.com" } }),
}));
vi.mock("@/lib/db/profiles", () => ({
  getCurrentProfile: async () => ({
    id: "u1",
    email: "a@example.com",
    displayName: "Ada",
    avatarUrl: null,
    createdAt: "2026-01-02T00:00:00Z",
  }),
}));
vi.mock("@/lib/profile/actions", () => ({ updateProfileAction: vi.fn() }));
// Render the user menu's items inline: the real content only mounts when opened.
vi.mock("@/components/ui/dropdown-menu", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const item = ({ children }: { children?: ReactNode }) => createElement("div", { role: "menuitem" }, children);
  return {
    DropdownMenu: passThrough,
    DropdownMenuTrigger: passThrough,
    DropdownMenuContent: passThrough,
    DropdownMenuLabel: passThrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: item,
  };
});

import HomePage, { generateMetadata as homeMetadata } from "@/app/(site)/(shell)/page";
import ToolPage, { generateMetadata as toolMetadata } from "@/app/(site)/(shell)/tools/[slug]/page";
import ToolsPage, { generateMetadata as toolsMetadata } from "@/app/(site)/(shell)/tools/page";
import SettingsPage, * as settingsModule from "@/app/(app)/dashboard/settings/page";
import RootError from "@/app/(site)/error";
import { NotFoundContent, metadata as notFoundMetadata } from "@/app/(site)/not-found";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { AppHeader } from "@/components/dashboard/app-header";
import { SidebarNav } from "@/components/dashboard/sidebar-nav";
import { UserMenu } from "@/components/dashboard/user-menu";
import { SiteFooter } from "@/components/marketing/site-footer";
import { SiteHeader } from "@/components/marketing/site-header";
import { PUBLISHED_TOOLS } from "@/lib/content/tools";
import { buildRootMetadata } from "@/lib/seo";
import { checkGolden } from "@/tests/support/golden-fingerprint";

const SITE = "https://example.com";
const USER = { email: "a@example.com", displayName: "Ada", avatarUrl: null };
const PARENT_IMAGES = [{ url: "https://example.com/opengraph-image.png" }];
const parent = Promise.resolve({ openGraph: { images: PARENT_IMAGES } }) as never;

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
  // The day the golden files were captured: the footer prints the current year.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-11T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Removes every element carrying `data-slot="<slot>"`, nested children included. */
export function removeSlot(html: string, slot: string): string {
  const marker = `data-slot="${slot}"`;
  let out = html;
  for (let at = out.indexOf(marker); at !== -1; at = out.indexOf(marker)) {
    const open = out.lastIndexOf("<", at);
    const tag = /^<([a-zA-Z0-9-]+)/.exec(out.slice(open))?.[1];
    if (!tag) throw new Error(`No element around ${marker}`);
    const pattern = new RegExp(`<${tag}[\\s>/]|</${tag}>`, "g");
    pattern.lastIndex = open + 1;
    let depth = 1;
    let end = -1;
    for (let match = pattern.exec(out); match; match = pattern.exec(out)) {
      depth += match[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        end = match.index + match[0].length;
        break;
      }
    }
    if (end === -1) throw new Error(`Unclosed <${tag}> around ${marker}`);
    out = out.slice(0, open) + out.slice(end);
  }
  return out;
}

/** JSON-LD blocks without the inLanguage the i18n work adds. */
function withoutInLanguage(html: string): string {
  return html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g, (_all, start: string, json: string, end: string) => {
    const strip = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(strip);
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "inLanguage").map(([key, item]) => [key, strip(item)]));
      }
      return value;
    };
    // Re-serialized the same way the pages do (JSON.stringify with </ escaped).
    return `${start}${JSON.stringify(strip(JSON.parse(json))).replace(/</g, "\\u003c")}${end}`;
  });
}

function normalizeHtml(html: string): string {
  return withoutInLanguage(removeSlot(removeSlot(html, "language-switcher"), "locale-prompt"));
}

/** Metadata without the hreflang alternates and og:locale the i18n work adds. */
function normalizeMetadata(metadata: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(metadata ?? null)) as Record<string, Record<string, unknown> | undefined> | null;
  if (copy?.alternates) delete copy.alternates.languages;
  if (copy?.openGraph) {
    delete copy.openGraph.locale;
    delete copy.openGraph.alternateLocale;
  }
  return copy;
}

function golden(name: string, actual: string) {
  checkGolden(`en/${name}`, actual);
}

/** The settings page's metadata: static until phase 2 made it per language (generateMetadata); the English is the same. */
async function settingsMetadata(): Promise<unknown> {
  const page = settingsModule as { metadata?: unknown; generateMetadata?: () => Promise<unknown> };
  return page.generateMetadata ? await page.generateMetadata() : page.metadata;
}

const html = (element: ReactElement) => normalizeHtml(renderToStaticMarkup(element));
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("English renders are unchanged by the i18n migration", () => {
  it("home page", () => golden("home.html", html(createElement(HomePage))));
  it("tools index", () => golden("tools.html", html(createElement(ToolsPage))));

  it.each(PUBLISHED_TOOLS.map((tool) => tool.slug))("tool page %s", async (slug) => {
    const element = await ToolPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) } as never);
    golden(`tool-${slug}.html`, html(element as ReactElement));
  });

  // What an unmatched URL shows (app/global-not-found.tsx renders it as the whole page).
  it("404 page", () => golden("not-found.html", html(createElement(NotFoundContent, { locale: "en" }))));
  it("public error page", () => {
    const error = Object.assign(new Error("boom"), { digest: "digest-1" });
    golden("error.html", html(createElement(RootError, { error, retry: () => undefined })));
  });

  it("site header and footer", () => {
    golden("site-header.html", html(createElement(SiteHeader)));
    golden("site-footer.html", html(createElement(SiteFooter)));
  });

  it("app header, sidebar and user menu", () => {
    mocks.pathname = "/dashboard/settings";
    golden("app-header.html", html(createElement(AppHeader, { user: USER })));
    golden("sidebar-nav.html", html(createElement(SidebarNav)));
    golden("user-menu.html", html(createElement(UserMenu, { user: USER })));
  });

  it("settings page", async () => golden("settings.html", html(await SettingsPage())));

  it("metadata", async () => {
    const pages: Record<string, unknown> = {
      root: buildRootMetadata(),
      home: await homeMetadata({} as never, parent),
      tools: await toolsMetadata({} as never, parent),
      notFound: notFoundMetadata,
      settings: await settingsMetadata(),
    };
    for (const tool of PUBLISHED_TOOLS) {
      pages[`tool:${tool.slug}`] = await toolMetadata({ params: Promise.resolve({ slug: tool.slug }) } as never, parent);
    }
    golden("metadata.json", json(Object.fromEntries(Object.entries(pages).map(([key, value]) => [key, normalizeMetadata(value)]))));
  });

  it("sitemap and robots", () => {
    const english = sitemap()
      .filter((entry) => !new URL(entry.url).pathname.startsWith("/zh"))
      .map(({ url, changeFrequency, priority }) => ({ url, changeFrequency, priority }));
    golden("sitemap.json", json(english));
    golden("robots.json", json(robots()));
  });
});

describe("the normalizers", () => {
  it("remove only the named element, nested children included", () => {
    expect(removeSlot('<div><nav data-slot="language-switcher"><nav>x</nav><a>y</a></nav><p>keep</p></div>', "language-switcher")).toBe(
      "<div><p>keep</p></div>",
    );
    expect(removeSlot("<p>none</p>", "language-switcher")).toBe("<p>none</p>");
  });
});
