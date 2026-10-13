import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import type { Locale } from "@/lib/i18n/config";

/**
 * Date formatting used across the app. Absolute dates are formatted in UTC so
 * server-rendered output is deterministic, and times say so (PO decision 6,
 * review item R-14): "Oct 2, 2026, 9:30 PM UTC" / "2026年10月2日 21:30 UTC".
 * English stays en-US.
 */

type Formatters = { date: Intl.DateTimeFormat; dateTime: Intl.DateTimeFormat; relative: Intl.RelativeTimeFormat };

const formatters = new Map<Locale, Formatters>();

function formattersFor(locale: Locale): Formatters {
  let found = formatters.get(locale);
  if (!found) {
    const tag = locale === "en" ? "en-US" : locale;
    found = {
      date: new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "UTC" }),
      dateTime: new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }),
      relative: new Intl.RelativeTimeFormat(tag, { numeric: "auto" }),
    };
    formatters.set(locale, found);
  }
  return found;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RELATIVE_LIMIT = 7 * DAY;

/** e.g. "Oct 2, 2026" / "2026年10月2日". */
export function formatDate(iso: string, locale: Locale = "en"): string {
  return formattersFor(locale).date.format(new Date(iso));
}

/** e.g. "Oct 2, 2026, 9:30 PM UTC" / "2026年10月2日 21:30 UTC". */
export function formatDateTime(iso: string, locale: Locale = "en"): string {
  return `${formattersFor(locale).dateTime.format(new Date(iso))} UTC`;
}

/**
 * Human-friendly time: "just now", "5 minutes ago", "yesterday" for the last
 * 7 days, then an absolute date such as "Sep 28, 2026" (Chinese: 刚刚,
 * 5 分钟前, 昨天, 2026年9月28日).
 */
export function formatRelativeDate(iso: string, now: Date = new Date(), i18n: AppI18n = EN_APP): string {
  const seconds = Math.round((now.getTime() - new Date(iso).getTime()) / 1000);
  const { relative } = formattersFor(i18n.locale);

  if (seconds < 0 || seconds >= RELATIVE_LIMIT) return formatDate(iso, i18n.locale);
  if (seconds < MINUTE) return i18n.m.common.justNow;
  const text =
    seconds < HOUR
      ? relative.format(-Math.floor(seconds / MINUTE), "minute")
      : seconds < DAY
        ? relative.format(-Math.floor(seconds / HOUR), "hour")
        : relative.format(-Math.floor(seconds / DAY), "day");
  // Chinese copy puts a space between numerals and Chinese ("5 分钟前", docs/i18n-glossary.md).
  return i18n.locale === "zh-CN" ? text.replace(/(\d)(?=[㐀-鿿])/g, "$1 ") : text;
}
