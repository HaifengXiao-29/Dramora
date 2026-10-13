import { readFileSync } from "node:fs";
import { globSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { en } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";
import { richTags } from "@/lib/i18n/rich";

/*
 * The English and Chinese dictionaries (lib/i18n/messages; review item R-14):
 * the same keys, the same placeholders and markup tags in every message,
 * nothing empty, nothing left in English, the glossary's terms
 * (docs/i18n-glossary.md) and Chinese punctuation.
 */

type Leaf = { path: string; value: string };

function leaves(node: unknown, path: string[] = []): Leaf[] {
  if (typeof node === "string") return [{ path: path.join("."), value: node }];
  if (node && typeof node === "object" && !Array.isArray(node)) {
    return Object.entries(node).flatMap(([key, child]) => leaves(child, [...path, key]));
  }
  if (Array.isArray(node)) return node.flatMap((child, index) => leaves(child, [...path, String(index)]));
  throw new Error(`Unexpected ${typeof node} at ${path.join(".")}`);
}

const EN = leaves(en);
const ZH = leaves(zhCN);
const zhByPath = new Map(ZH.map((leaf) => [leaf.path, leaf.value]));

const placeholders = (text: string) => [...text.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((match) => match[1]).sort();
const CJK = /[㐀-鿿]/;

/**
 * Messages that are rightly the same in both languages: a language's own
 * name, proper nouns, templates without words. Anything else equal to the
 * English is untranslated.
 */
const SAME_IN_BOTH: readonly RegExp[] = [
  /^client\.i18n\.languageNames\./,
];
/** Proper nouns kept as they are (docs/i18n-glossary.md): "TikTok", "YouTube Shorts". */
const PROPER_NOUN = /^(?:[A-Z][A-Za-z0-9]*|AI|\.txt|\.json)(?: (?:[A-Z][A-Za-z0-9]*|AI))*$/;
/** Placeholders, numbers and symbols only. */
const NO_WORDS = /^[^A-Za-z㐀-鿿]*$/;

/** docs/i18n-glossary.md: a wrong term → the glossary's. */
const WRONG_TERMS: readonly [RegExp, string][] = [
  [/点数|信用点|学分/, "积分 (credits)"],
  [/分集剧本生成器|分集生成器|剧集生成器/, "分集编剧 (Episode Generator)"],
  [/剧集分析器|剧本分析器|拆解器/, "剧集拆解 (Drama Analyzer)"],
  [/故事生成器/, "故事生成 (Story Generator)"],
  [/故事设定集|故事大全|故事百科/, "故事圣经 (story bible)"],
  [/版本历史|历史版本记录/, "版本记录 (version history)"],
  [/订阅方案|价格方案|付费方案/, "套餐 (plan)"],
  [/人民币|¥|￥/, "US$ (prices stay in US dollars)"],
];

describe("the dictionaries", () => {
  it("have the same keys in both languages", () => {
    expect(ZH.map((leaf) => leaf.path).sort()).toEqual(EN.map((leaf) => leaf.path).sort());
  });

  it.each(EN.map((leaf) => [leaf.path, leaf.value] as const))("%s: same placeholders and tags", (path, value) => {
    const zh = zhByPath.get(path) ?? "";
    expect(placeholders(zh), `${path} placeholders`).toEqual(placeholders(value));
    expect(richTags(zh), `${path} tags`).toEqual(richTags(value));
  });

  it("have no empty or padded messages", () => {
    for (const { path, value } of [...EN, ...ZH]) {
      expect(value.trim(), `${path} is empty`).not.toBe("");
      expect(value, `${path} has outer whitespace`).toBe(value.trim());
    }
  });

  it("leave nothing in English in the Chinese dictionary", () => {
    const untranslated = EN.filter(({ path, value }) => {
      const zh = zhByPath.get(path);
      if (zh !== value) return false;
      if (SAME_IN_BOTH.some((pattern) => pattern.test(path))) return false;
      return !PROPER_NOUN.test(value) && !NO_WORDS.test(value.replace(/\{[^}]+\}/g, ""));
    });
    expect(untranslated.map((leaf) => leaf.path)).toEqual([]);
  });

  it("use the glossary's terms", () => {
    const wrong = ZH.flatMap(({ path, value }) =>
      WRONG_TERMS.filter(([pattern]) => pattern.test(value)).map(([, term]) => `${path}: use ${term}`),
    );
    expect(wrong).toEqual([]);
  });

  it("use Chinese punctuation in Chinese sentences", () => {
    const halfWidth = ZH.filter(({ value }) => CJK.test(value)).flatMap(({ path, value }) => {
      const problems: string[] = [];
      // A Chinese character followed by half-width punctuation (not inside Latin text or numbers).
      if (/[㐀-鿿][,.!?;:](?![\d A-Za-z])/.test(value) || /[㐀-鿿][,.!?;:]$/.test(value)) problems.push("half-width punctuation after Chinese");
      if (/[㐀-鿿]\.\.\./.test(value)) problems.push('"..." (use …)');
      return problems.map((problem) => `${path}: ${problem}`);
    });
    expect(halfWidth).toEqual([]);
  });
});

describe("strings marked for the Product Owner's review", () => {
  it("say what to review", () => {
    const marks = globSync("lib/i18n/messages/zh-CN/**/*.ts").flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ file, line: index + 1, text: line }))
        .filter(({ text }) => text.includes("PO-REVIEW")),
    );
    for (const mark of marks) {
      expect(mark.text.replace(/.*PO-REVIEW:?/, "").trim().length, `${mark.file}:${mark.line} says what to review`).toBeGreaterThan(3);
    }
  });
});
