import { readFileSync } from "node:fs";

import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * One root layout per shell (review item R-14): the English public site
 * (static, lang="en"), the Chinese public site (static, lang="zh-CN", with
 * the Chinese font fallbacks) and the app (the request's language). The
 * "切换到中文？" prompt is decided in the browser, so no server HTML carries
 * it; only the Chinese site remembers Chinese for a first-time visitor.
 */

const mocks = vi.hoisted(() => ({ locale: "en" as "en" | "zh-CN" }));

vi.mock("server-only", () => ({}));
vi.mock("next/font/google", () => {
  const font = (name: string) => () => ({ className: name, variable: `var-${name}`, style: { fontFamily: name } });
  return {
    Geist: font("geist"),
    Geist_Mono: font("geist-mono"),
    Instrument_Serif: font("instrument"),
    Noto_Sans_SC: font("noto-sans-sc"),
    Noto_Serif_SC: font("noto-serif-sc"),
  };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/",
}));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale }));

import AppRootLayout from "@/app/(app)/layout";
import SiteZhLayout from "@/app/(site-zh)/layout";
import ZhPagesLayout from "@/app/(site-zh)/zh/layout";
import SiteLayout from "@/app/(site)/layout";

beforeAll(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com"));
afterAll(() => vi.unstubAllEnvs());

const child = createElement("p", null, "page");
const htmlTag = (html: string) => /<html[^>]*>/.exec(html)?.[0] ?? "";

describe("root layouts", () => {
  it("English public site: lang=\"en\", no Chinese fonts, the prompt only in the browser", () => {
    const html = renderToStaticMarkup(SiteLayout({ children: child, params: Promise.resolve({}) } as never) as ReactElement);
    expect(htmlTag(html)).toContain('lang="en"');
    expect(htmlTag(html)).not.toContain("noto");
    expect(html).not.toContain('data-slot="locale-prompt"');
  });

  it("Chinese public site: lang=\"zh-CN\", the Chinese web fonts on its pages' wrapper", () => {
    const pages = ZhPagesLayout({ children: child, params: Promise.resolve({}) } as never) as ReactElement;
    const html = renderToStaticMarkup(SiteZhLayout({ children: pages }) as ReactElement);
    expect(htmlTag(html)).toContain('lang="zh-CN"');
    const wrapper = /<div class="[^"]*font-cjk[^"]*">/.exec(html)?.[0] ?? "";
    expect(wrapper).toContain("var-noto-sans-sc");
    expect(wrapper).toContain("var-noto-serif-sc");
    expect(html).not.toContain('data-slot="locale-prompt"');
  });

  it.each([
    ["en", 'lang="en"'],
    ["zh-CN", 'lang="zh-CN"'],
  ] as const)("app shell: the request's language (%s), without the Chinese web fonts", async (locale, lang) => {
    mocks.locale = locale;
    const html = renderToStaticMarkup((await AppRootLayout({ children: child })) as ReactElement);
    expect(htmlTag(html)).toContain(lang);
    // One layout serves both languages: its CSS would reach English pages (system Chinese fonts instead).
    expect(htmlTag(html)).not.toContain("noto");
  });

  it("loads the Chinese web fonts only where no English page can share their CSS", () => {
    // Measured on the production build: imported in a root layout, or after the shell, Turbopack merged
    // their CSS into the chunk every page loads. Only the nested /zh layout imports them, before the shell.
    const importers = ["app/(site)/layout.tsx", "app/(site-zh)/layout.tsx", "app/(app)/layout.tsx", "components/layout/root-document.tsx", "components/marketing/marketing-shell.tsx"];
    for (const file of importers) expect(readFileSync(file, "utf8"), file).not.toMatch(/cjk-(serif-)?fonts?"/);
    const zh = readFileSync("app/(site-zh)/zh/layout.tsx", "utf8");
    const shell = zh.indexOf('from "@/components/marketing/marketing-shell"');
    expect(zh.indexOf('from "@/lib/cjk-fonts"')).toBeGreaterThan(-1);
    expect(zh.indexOf('from "@/lib/cjk-fonts"')).toBeLessThan(shell);
    expect(zh.indexOf('from "@/lib/cjk-serif-font"')).toBeLessThan(shell);
  });
});
