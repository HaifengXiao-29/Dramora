import type { Locale } from "@/lib/i18n/config";

/**
 * Message helpers (review item R-14). Pure and client-safe, no dependency:
 * the dictionaries hold plain strings with `{name}` placeholders, plural
 * entries hold one string per plural category, and lists are joined per
 * language. English output must stay byte-identical to the copy these
 * strings replace, so the English rules repeat today's exactly (e.g. no
 * Oxford comma — Intl.ListFormat("en") would add one).
 */

export type Params = Readonly<Record<string, string | number>>;

/** A message whose wording depends on a count: `one` and `other` (Chinese uses `other` for every count). */
export type Plural = { one: string; other: string };

/** Fills `{name}` placeholders; a placeholder without a value is left as written (the dictionary tests catch it). */
export function t(template: string, params: Params = {}): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

const pluralRules = new Map<Locale, Intl.PluralRules>();

/**
 * The plural form for `count`, with its placeholders filled; `{count}`
 * defaults to the number. English keeps the rule the copy always used —
 * `one` exactly when count === 1 (Intl.PluralRules would also say "one" for
 * -1) — and other languages follow Intl.PluralRules (Chinese: always `other`).
 */
export function plural(entry: Plural, count: number, locale: Locale, params: Params = {}): string {
  let one: boolean;
  if (locale === "en") {
    one = count === 1;
  } else {
    let rules = pluralRules.get(locale);
    if (!rules) {
      rules = new Intl.PluralRules(locale);
      pluralRules.set(locale, rules);
    }
    one = rules.select(count) === "one";
  }
  return t(one ? entry.one : entry.other, { count, ...params });
}

/**
 * Joins list items in a sentence. English: "A", "A and B", "A, B and C"
 * (and "or" alike). Chinese: "A、B和C" / "A、B或C".
 */
export function joinList(items: readonly string[], kind: "and" | "or", locale: Locale): string {
  if (items.length < 2) return items[0] ?? "";
  const head = items.slice(0, -1);
  const last = items[items.length - 1];
  if (locale === "zh-CN") return `${head.join("、")}${kind === "and" ? "和" : "或"}${last}`;
  return `${head.join(", ")} ${kind} ${last}`;
}

const numberFormats = new Map<Locale, Intl.NumberFormat>();

/** A count with the locale's grouping ("1,000" in both languages; English stays en-US). */
export function formatNumber(value: number, locale: Locale): string {
  let format = numberFormats.get(locale);
  if (!format) {
    format = new Intl.NumberFormat(locale === "en" ? "en-US" : locale);
    numberFormats.set(locale, format);
  }
  return format.format(value);
}
