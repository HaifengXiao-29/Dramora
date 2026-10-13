import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { joinWithAnd } from "@/lib/config/release";
import { hasLocaleCookie, prefersChinese, readLocaleCookie, writeLocaleCookie } from "@/lib/i18n/browser";
import {
  DEFAULT_LOCALE,
  HTML_LANG,
  LOCALES,
  LOCALE_COOKIE,
  isLocale,
  localizedPath,
  splitLocalePath,
  toLocale,
} from "@/lib/i18n/config";
import { formatNumber, joinList, plural, t } from "@/lib/i18n/format";
import { rich, richTags } from "@/lib/i18n/rich";

/* The language core (review item R-14): locales and URLs, message helpers, the browser cookie helpers. */

describe("locales and public URLs", () => {
  it("supports exactly English (default) and Simplified Chinese", () => {
    expect(LOCALES).toEqual(["en", "zh-CN"]);
    expect(DEFAULT_LOCALE).toBe("en");
    expect(LOCALE_COOKIE).toBe("NEXT_LOCALE");
    expect(HTML_LANG).toEqual({ en: "en", "zh-CN": "zh-CN" });
  });

  it("accepts only supported values, exactly as written", () => {
    for (const value of ["en", "zh-CN"]) expect(isLocale(value)).toBe(true);
    for (const value of ["zh", "ZH-CN", "zh-TW", "en-US", "", " en", null, undefined, 1, {}]) {
      expect(isLocale(value)).toBe(false);
      expect(toLocale(value)).toBe("en");
    }
  });

  it.each([
    ["/", "/zh"],
    ["/tools", "/zh/tools"],
    ["/tools/drama-analyzer", "/zh/tools/drama-analyzer"],
    ["/#pricing", "/zh#pricing"],
  ])("puts %s under /zh in Chinese and leaves English as it is", (path, zh) => {
    expect(localizedPath("en", path)).toBe(path);
    expect(localizedPath("zh-CN", path)).toBe(zh);
    expect(splitLocalePath(zh)).toEqual({ locale: "zh-CN", path });
    expect(splitLocalePath(path)).toEqual({ locale: "en", path });
  });

  it("doesn't mistake a path that merely starts with zh for the Chinese site", () => {
    expect(splitLocalePath("/zhongwen")).toEqual({ locale: "en", path: "/zhongwen" });
  });
});

describe("message helpers", () => {
  it("fills placeholders and leaves unknown ones as written", () => {
    expect(t("{count} credits per {unit}", { count: 10, unit: "analysis" })).toBe("10 credits per analysis");
    expect(t("Hello {name}", {})).toBe("Hello {name}");
    // Values are inserted as they are: no second round of placeholders.
    expect(t("{a}", { a: "{b}", b: "x" })).toBe("{b}");
  });

  it("chooses English plural forms like the copy did, and one form in Chinese", () => {
    const credits = { one: "{count} credit", other: "{count} credits" };
    expect(plural(credits, 1, "en")).toBe("1 credit");
    expect(plural(credits, 0, "en")).toBe("0 credits");
    expect(plural(credits, 2, "en")).toBe("2 credits");
    const zh = { one: "{count} 积分", other: "{count} 积分" };
    for (const count of [0, 1, 2]) expect(plural(zh, count, "zh-CN")).toBe(`${count} 积分`);
  });

  it("joins lists in English exactly as before (no Oxford comma), and with 、和 / 或 in Chinese", () => {
    for (const items of [[], ["A"], ["A", "B"], ["A", "B", "C"], ["A", "B", "C", "D"]]) {
      expect(joinList(items, "and", "en")).toBe(joinWithAnd(items));
    }
    expect(joinList(["A", "B", "C"], "or", "en")).toBe("A, B or C");
    expect(joinList(["剧集拆解", "故事生成", "分集编剧"], "and", "zh-CN")).toBe("剧集拆解、故事生成和分集编剧");
    expect(joinList(["TikTok", "其他"], "or", "zh-CN")).toBe("TikTok或其他");
  });

  it("formats numbers with grouping in both languages (English as en-US)", () => {
    expect(formatNumber(1000, "en")).toBe("1,000");
    expect(formatNumber(1000, "zh-CN")).toBe("1,000");
  });

  it("renders tagged words with their renderer and keeps the rest as text", () => {
    const html = renderToStaticMarkup(
      createElement("p", null, rich("Read the <terms>terms</terms> ({n} pages).", { terms: (text) => createElement("a", { href: "/terms" }, text) }, { n: 3 })),
    );
    expect(html).toBe('<p>Read the <a href="/terms">terms</a> (3 pages).</p>');
    expect(richTags("<a>x</a> and <b>y</b>")).toEqual(["a", "b"]);
    expect(() => rich("<x>y</x>", {})).toThrow(/No renderer for <x>/);
  });
});

describe("the language cookie in the browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubBrowser(cookie: string, protocol = "https:") {
    const doc = { cookie };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { location: { protocol } });
    return doc;
  }

  it("reads only a supported value", () => {
    stubBrowser("a=1; NEXT_LOCALE=zh-CN; b=2");
    expect(readLocaleCookie()).toBe("zh-CN");
    stubBrowser("NEXT_LOCALE=fr");
    expect(readLocaleCookie()).toBeNull();
    expect(hasLocaleCookie()).toBe(true); // any value is a choice not to overwrite
    stubBrowser("other=1");
    expect(readLocaleCookie()).toBeNull();
    expect(hasLocaleCookie()).toBe(false);
  });

  it("writes it for the whole site for a year, Secure on https", () => {
    const doc = stubBrowser("");
    writeLocaleCookie("zh-CN");
    expect(doc.cookie).toBe("NEXT_LOCALE=zh-CN; path=/; max-age=31536000; samesite=lax; secure");
    const plain = stubBrowser("", "http:");
    writeLocaleCookie("en");
    expect(plain.cookie).toBe("NEXT_LOCALE=en; path=/; max-age=31536000; samesite=lax");
  });

  it("prefers Chinese only when the browser lists it before English", () => {
    expect(prefersChinese(["zh-CN", "en"])).toBe(true);
    expect(prefersChinese(["zh"])).toBe(true);
    expect(prefersChinese(["zh-TW"])).toBe(true);
    expect(prefersChinese(["fr", "zh-Hans-CN", "en"])).toBe(true);
    expect(prefersChinese(["en-US", "zh-CN"])).toBe(false);
    expect(prefersChinese(["fr", "de"])).toBe(false);
    expect(prefersChinese([])).toBe(false);
  });
});
