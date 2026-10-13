import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ locale: "en" as "en" | "zh-CN" }));

vi.mock("server-only", () => ({}));
vi.mock("next/font/google", () => {
  const font = (name: string) => () => ({ className: name, variable: `var-${name}`, style: { fontFamily: name } });
  return { Geist: font("geist"), Geist_Mono: font("geist-mono"), Instrument_Serif: font("instrument") };
});
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale }));

import AppRootLayout from "@/app/(app)/layout";
import { LocaleChangeGuard, changedElsewhere } from "@/components/i18n/locale-change-guard";
import { SOURCE_KINDS, sourceKindLabel } from "@/lib/config/analyzer";
import { formatCredits } from "@/lib/config/credits";
import { TIMES_OF_DAY, timeOfDayLabel } from "@/lib/config/episodes";
import { EPISODE_LENGTHS, STORY_PLATFORMS, episodeLengthLabel, platformLabel } from "@/lib/config/stories";
import { formatDate, formatDateTime, formatRelativeDate } from "@/lib/format";
import {
  EN_APP,
  creditsLabel,
  episodeLengthDisplay,
  genreDisplay,
  platformDisplay,
  projectStatusDisplay,
  sourceKindDisplay,
  timeOfDayDisplay,
} from "@/lib/i18n/app";
import { AppMessagesProvider, useAppI18n } from "@/lib/i18n/app-client";
import { plural } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { getAppI18n } from "@/lib/i18n/messages";
import { PROJECT_GENRES, PROJECT_STATUSES, genreLabel, statusLabel } from "@/lib/projects/constants";

/*
 * The app's shared i18n helpers (review item R-14, phase 2): the app slice
 * and its provider, credit amounts, display names of configuration values
 * and dates. In English every helper returns exactly what the code showed
 * before (the config helpers, which the AI prompts keep using); in Chinese
 * it returns Chinese.
 */

const ZH = getAppI18n("zh-CN");
const CJK = /[㐀-鿿]/;
const UNKNOWN = ["unknown_value", "Romance", "toString", "__proto__", ""];

describe("the app slice", () => {
  it("is English by default and per language on the server", () => {
    expect(getAppI18n("en")).toEqual(EN_APP);
    expect(ZH.locale).toBe("zh-CN");
    expect(ZH.m.common.justNow).toBe("刚刚");
  });

  it("reaches client components through the provider, English without one", () => {
    function Probe() {
      const { locale, m } = useAppI18n();
      return createElement("p", null, `${locale}:${m.common.justNow}`);
    }
    expect(renderToStaticMarkup(createElement(Probe))).toBe("<p>en:just now</p>");
    const tree = createElement(AppMessagesProvider, { locale: "zh-CN", messages: ZH.m } as Parameters<typeof AppMessagesProvider>[0], createElement(Probe));
    expect(renderToStaticMarkup(tree)).toBe("<p>zh-CN:刚刚</p>");
  });
});

describe("the app's root layout", () => {
  /** The elements of a tree whose type is `type`, with their props. */
  function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>>[] {
    if (Array.isArray(node)) return node.flatMap((child) => find(child, type));
    if (!isValidElement(node)) return [];
    const element = node as ReactElement<Record<string, unknown>>;
    return [...(element.type === type ? [element] : []), ...find(element.props.children as ReactNode, type)];
  }

  it("hands client components the Chinese app slice, and English none (the bundle holds it)", async () => {
    mocks.locale = "zh-CN";
    const zh = find(await AppRootLayout({ children: null }), AppMessagesProvider);
    expect(zh.map((element) => [element.props.locale, element.props.messages])).toEqual([["zh-CN", ZH.m]]);
    mocks.locale = "en";
    const en = find(await AppRootLayout({ children: null }), AppMessagesProvider);
    expect(en.map((element) => [element.props.locale, element.props.messages])).toEqual([["en", undefined]]);
    expect(find(await AppRootLayout({ children: null }), LocaleChangeGuard)).toHaveLength(1);
  });

  it("reloads a page only for a language chosen in another tab since it loaded", () => {
    // Another tab (or the /zh pages) set Chinese while this English page was open.
    expect(changedElsewhere(null, "zh-CN", "en")).toBe(true);
    expect(changedElsewhere("en", "zh-CN", "en")).toBe(true);
    // Unchanged since load — even when it differs from the page (the profile won): never a reload loop.
    expect(changedElsewhere("zh-CN", "zh-CN", "en")).toBe(false);
    expect(changedElsewhere(null, null, "en")).toBe(false);
    // Changed, but to the page's own language (e.g. back again).
    expect(changedElsewhere("zh-CN", "en", "en")).toBe(false);
  });
});

describe("credit amounts", () => {
  it("read as before in English (plural only for exactly one)", () => {
    for (const amount of [0, 1, 2, 10, 1000, 25000, -1, -20]) {
      expect(creditsLabel(amount)).toBe(`${formatCredits(amount)} ${amount === 1 ? "credit" : "credits"}`);
    }
  });

  it("use 积分 in Chinese", () => {
    expect(creditsLabel(1, ZH)).toBe("1 积分");
    expect(creditsLabel(1000, ZH)).toBe("1,000 积分");
  });

  it("follow today's English rule in plural(): one only for exactly 1", () => {
    const entry = { one: "{count} item", other: "{count} items" };
    expect([1, 0, -1, 2].map((count) => plural(entry, count, "en"))).toEqual(["1 item", "0 items", "-1 items", "2 items"]);
    expect(plural({ one: "{count} 项", other: "{count} 项" }, 1, "zh-CN")).toBe("1 项");
  });
});

describe("rich messages around data", () => {
  it("never turn a value into markup (titles and names are data)", () => {
    const link = (text: string) => createElement("a", { href: "/x" }, text);
    const render = (title: string) =>
      renderToStaticMarkup(createElement("p", null, rich("Open <link>{title}</link> or {title}.", { link }, { title })));
    expect(render("Plain")).toBe('<p>Open <a href="/x">Plain</a> or Plain.</p>');
    // Before: a title with tags was parsed as markup (and an unknown tag threw).
    expect(render("<em>Love</em>")).toBe('<p>Open <a href="/x">&lt;em&gt;Love&lt;/em&gt;</a> or &lt;em&gt;Love&lt;/em&gt;.</p>');
    expect(render("<link>x</link>")).toBe('<p>Open <a href="/x">&lt;link&gt;x&lt;/link&gt;</a> or &lt;link&gt;x&lt;/link&gt;.</p>');
  });
});

describe("display names of configuration values", () => {
  it("equal the config labels in English, for every value and unknown ones", () => {
    for (const { value } of PROJECT_GENRES) expect(genreDisplay(value)).toBe(genreLabel(value));
    for (const { value } of PROJECT_STATUSES) expect(projectStatusDisplay(value)).toBe(statusLabel(value));
    for (const { value } of STORY_PLATFORMS) expect(platformDisplay(value)).toBe(platformLabel(value));
    for (const { value } of SOURCE_KINDS) expect(sourceKindDisplay(value)).toBe(sourceKindLabel(value));
    for (const { value } of EPISODE_LENGTHS) expect(episodeLengthDisplay(value)).toBe(episodeLengthLabel(value));
    for (const { value } of TIMES_OF_DAY) expect(timeOfDayDisplay(value)).toBe(timeOfDayLabel(value));
    for (const value of UNKNOWN) {
      expect(genreDisplay(value)).toBe(genreLabel(value));
      expect(platformDisplay(value)).toBe(platformLabel(value));
      expect(sourceKindDisplay(value)).toBe(sourceKindLabel(value));
      expect(timeOfDayDisplay(value)).toBe(timeOfDayLabel(value));
      if (value) expect(projectStatusDisplay(value)).toBe(statusLabel(value as never));
    }
    expect(genreDisplay(null)).toBe(genreLabel(null));
    expect(platformDisplay(null)).toBe(platformLabel(null));
    for (const seconds of [45, 150, 300]) expect(episodeLengthDisplay(seconds)).toBe(episodeLengthLabel(seconds));
  });

  it("are Chinese in Chinese (proper nouns kept)", () => {
    const names = [
      ...PROJECT_GENRES.map(({ value }) => genreDisplay(value, ZH)),
      ...PROJECT_STATUSES.map(({ value }) => projectStatusDisplay(value, ZH)),
      ...SOURCE_KINDS.map(({ value }) => sourceKindDisplay(value, ZH)),
      ...EPISODE_LENGTHS.map(({ value }) => episodeLengthDisplay(value, ZH)),
      ...TIMES_OF_DAY.map(({ value }) => timeOfDayDisplay(value, ZH)),
      sourceKindDisplay("unknown_value", ZH),
      episodeLengthDisplay(300, ZH),
    ];
    for (const name of names) expect(name, String(name)).toMatch(CJK);
    expect(platformDisplay("tiktok", ZH)).toBe("TikTok");
    expect(platformDisplay("short_drama_app", ZH)).toMatch(CJK);
  });
});

describe("dates", () => {
  const ISO = "2026-10-02T21:30:00Z";
  const NOW = new Date("2026-10-13T12:00:00Z");

  it("read as before in English (UTC)", () => {
    expect(formatDate(ISO)).toBe("Oct 2, 2026");
    expect(formatDateTime(ISO)).toBe("Oct 2, 2026, 9:30 PM UTC");
    expect(formatRelativeDate("2026-10-13T11:59:30Z", NOW)).toBe("just now");
    expect(formatRelativeDate("2026-10-13T11:55:00Z", NOW)).toBe("5 minutes ago");
    expect(formatRelativeDate("2026-10-13T09:00:00Z", NOW)).toBe("3 hours ago");
    expect(formatRelativeDate("2026-10-12T09:00:00Z", NOW)).toBe("yesterday");
    expect(formatRelativeDate(ISO, NOW)).toBe("Oct 2, 2026");
  });

  it("are Chinese in Chinese, still UTC and labelled", () => {
    expect(formatDate(ISO, "zh-CN")).toBe("2026年10月2日");
    expect(formatDateTime(ISO, "zh-CN")).toBe("2026年10月2日 21:30 UTC");
    expect(formatRelativeDate("2026-10-13T11:59:30Z", NOW, ZH)).toBe("刚刚");
    expect(formatRelativeDate("2026-10-13T11:55:00Z", NOW, ZH)).toBe("5 分钟前");
    expect(formatRelativeDate("2026-10-13T09:00:00Z", NOW, ZH)).toBe("3 小时前");
    expect(formatRelativeDate("2026-10-12T09:00:00Z", NOW, ZH)).toBe("昨天");
    expect(formatRelativeDate(ISO, NOW, ZH)).toBe("2026年10月2日");
  });
});
