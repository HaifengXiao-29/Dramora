/**
 * Date formatting used across the app. Absolute dates are formatted in UTC so
 * server-rendered output is deterministic.
 */

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const relativeFormatter = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RELATIVE_LIMIT = 7 * DAY;

/** e.g. "Oct 2, 2026". */
export function formatDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

/** e.g. "Oct 2, 2026, 9:30 PM UTC". */
export function formatDateTime(iso: string): string {
  return `${dateTimeFormatter.format(new Date(iso))} UTC`;
}

/**
 * Human-friendly time: "just now", "5 minutes ago", "yesterday" for the last
 * 7 days, then an absolute date such as "Sep 28, 2026".
 */
export function formatRelativeDate(iso: string, now: Date = new Date()): string {
  const seconds = Math.round((now.getTime() - new Date(iso).getTime()) / 1000);

  if (seconds < 0 || seconds >= RELATIVE_LIMIT) return formatDate(iso);
  if (seconds < MINUTE) return "just now";
  if (seconds < HOUR) return relativeFormatter.format(-Math.floor(seconds / MINUTE), "minute");
  if (seconds < DAY) return relativeFormatter.format(-Math.floor(seconds / HOUR), "hour");
  return relativeFormatter.format(-Math.floor(seconds / DAY), "day");
}
