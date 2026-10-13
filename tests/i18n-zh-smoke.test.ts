import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * The Chinese public pages render in Chinese (review item R-14): each page,
 * with the site header and footer, carries no English sentence and no
 * English dictionary string, and its structured data says zh-CN. Proper
 * nouns (TikTok, YouTube Shorts…), the product placeholder and the
 * screenplay format's own markers may stay as they are.
 */

vi.mock("server-only", () => ({}));
// next/font only works under the Next.js compiler; the shell just needs class names.
vi.mock("next/font/google", () => {
  const font = () => ({ className: "font", variable: "--font", style: { fontFamily: "font" } });
  return { Geist: font, Geist_Mono: font, Instrument_Serif: font, Noto_Sans_SC: font, Noto_Serif_SC: font };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/zh",
}));

import { MarketingShell } from "@/components/marketing/marketing-shell";
import { HomePageContent } from "@/components/marketing/pages/home-page";
import { ToolPageContent } from "@/components/marketing/pages/tool-page-content";
import { ToolsIndexPageContent } from "@/components/marketing/pages/tools-index-page";
import { PUBLISHED_TOOLS } from "@/lib/content/tools";
import { MessagesProvider } from "@/lib/i18n/client";
import { en } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";

beforeAll(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com"));
afterAll(() => vi.unstubAllEnvs());

function render(page: ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      MessagesProvider,
      { locale: "zh-CN", messages: zhCN.client } as Parameters<typeof MessagesProvider>[0],
      createElement(MarketingShell, { locale: "zh-CN" } as Parameters<typeof MarketingShell>[0], page),
    ),
  );
}

/** The text a reader sees: no tags, scripts or styles; entities decoded. */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ");
}

/** Words that may appear in Chinese copy as they are. */
const KEPT = [
  "TikTok",
  "YouTube Shorts",
  "Instagram Reels",
  "Stripe",
  "AI",
  "PDF",
  ".txt",
  ".json",
];

/** Three or more English words in a row: a sentence left untranslated. */
const ENGLISH_RUN = /\b[A-Za-z][a-z']+(?:[ ,]+[A-Za-z][a-z']+){2,}\b/g;

function englishRuns(text: string): string[] {
  let stripped = text;
  for (const word of KEPT) stripped = stripped.split(word).join(" ");
  return [...stripped.matchAll(ENGLISH_RUN)].map((match) => match[0]);
}

/** English dictionary strings (at least two words) that differ from their Chinese counterpart. */
function englishMessages(): string[] {
  const out: string[] = [];
  const walk = (enNode: unknown, zhNode: unknown) => {
    if (typeof enNode === "string") {
      const plain = enNode.replace(/\{[^}]+\}/g, "").replace(/<\/?[a-z]+>/g, "").trim();
      if (enNode !== zhNode && /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(plain) && plain.length >= 12) out.push(plain);
      return;
    }
    if (enNode && typeof enNode === "object") {
      for (const [key, child] of Object.entries(enNode)) walk(child, (zhNode as Record<string, unknown> | undefined)?.[key]);
    }
  };
  walk(en, zhCN);
  return out;
}

const PAGES: [string, () => ReactElement][] = [
  ["/zh", () => createElement(HomePageContent, { locale: "zh-CN" })],
  ["/zh/tools", () => createElement(ToolsIndexPageContent, { locale: "zh-CN" })],
  ...PUBLISHED_TOOLS.map((tool): [string, () => ReactElement] => [
    `/zh/tools/${tool.slug}`,
    () => createElement(ToolPageContent, { slug: tool.slug, locale: "zh-CN" }),
  ]),
];

describe.each(PAGES)("%s", (_path, page) => {
  it("has no English sentence left", () => {
    expect(englishRuns(visibleText(render(page())))).toEqual([]);
  });

  it("shows no English dictionary string", () => {
    const text = visibleText(render(page()));
    expect(englishMessages().filter((message) => text.includes(message))).toEqual([]);
  });

  it("says zh-CN in its structured data", () => {
    const html = render(page());
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.join("")).not.toContain('"inLanguage":"en"');
    // The tools index's graph (breadcrumbs and an ItemList) has no node that takes a language.
    if (_path !== "/zh/tools") expect(blocks.join("")).toContain('"inLanguage":"zh-CN"');
  });
});
