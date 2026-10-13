/**
 * Shapes of the public pages whose anonymous visits are counted (aggregate
 * daily counts per path — no identifiers). Only marketing pages: never auth,
 * dashboard, billing or API paths. Client-safe.
 *
 * This is the browser's pre-filter only (it can't import the tool catalog
 * without shipping it to every visitor). The server counts a path only if it
 * also is a page that exists — lib/analytics/pages.ts — so a slug-shaped
 * made-up path is never stored.
 *
 * Add a pattern here (and the page to lib/analytics/pages.ts) when a new
 * public marketing page should be counted.
 */

export const PAGE_VIEW_PATH_MAX_LENGTH = 100;

const PAGE_VIEW_PATTERNS: readonly RegExp[] = [
  /^\/$/,
  // Free SEO tools: the index and one page per tool slug (lowercase, hyphenated).
  /^\/tools$/,
  /^\/tools\/[a-z0-9]+(?:-[a-z0-9]+){0,9}$/,
  // The same pages in Chinese under /zh (review item R-14).
  /^\/zh$/,
  /^\/zh\/tools$/,
  /^\/zh\/tools\/[a-z0-9]+(?:-[a-z0-9]+){0,9}$/,
];

/**
 * Returns the path if its visits may be counted, else null. Accepts only a
 * bare pathname (no query string or fragment, which could carry personal
 * data); a trailing slash is ignored.
 */
export function normalizePageViewPath(input: unknown): string | null {
  if (typeof input !== "string" || input.length === 0 || input.length > PAGE_VIEW_PATH_MAX_LENGTH) return null;
  const path = input.length > 1 && input.endsWith("/") ? input.slice(0, -1) : input;
  return PAGE_VIEW_PATTERNS.some((pattern) => pattern.test(path)) ? path : null;
}

export function isCountedPagePath(input: unknown): boolean {
  return normalizePageViewPath(input) !== null;
}
