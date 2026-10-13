import "server-only";

import { normalizePageViewPath } from "@/lib/analytics/paths";
import { PUBLISHED_TOOLS, TOOLS_INDEX_PATH, toolPath } from "@/lib/content/tools";
import { LOCALES, localizedPath } from "@/lib/i18n/config";

/**
 * The server's exact page-view allow-list: the public pages that exist — the
 * home page, the tools index and one page per published tool
 * (lib/content/tools.ts, the same routes the sitemap lists), in English and
 * under /zh in Chinese.
 *
 * The browser pre-filters by path shape (lib/analytics/paths.ts, client-safe),
 * but anyone can POST a made-up path that merely looks right
 * ("/tools/anything"). Counting only pages that exist keeps such paths out of
 * the database, so they can't fill its distinct-paths-per-day cap and stop
 * real pages being counted. A path must pass both checks.
 */
const COUNTED_PAGE_PATHS: ReadonlySet<string> = new Set(
  LOCALES.flatMap((locale) =>
    ["/", TOOLS_INDEX_PATH, ...PUBLISHED_TOOLS.map((tool) => toolPath(tool.slug))].map((path) => localizedPath(locale, path)),
  ).filter((path) => normalizePageViewPath(path) === path),
);

/** The normalized path if it is a public page whose visits are counted, else null. */
export function countedPagePath(input: unknown): string | null {
  const path = normalizePageViewPath(input);
  return path !== null && COUNTED_PAGE_PATHS.has(path) ? path : null;
}

/** Every counted path (for tests and documentation). */
export const COUNTED_PAGES: readonly string[] = [...COUNTED_PAGE_PATHS];
