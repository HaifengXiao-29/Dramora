/**
 * Interface languages (review item R-14). Client-safe: no copy here, only the
 * locale list, the cookie's name and the URL rules.
 *
 * - English is the default, at today's URLs. Simplified Chinese ("zh-CN")
 *   lives under /zh for the public site (indexable, hreflang alternates).
 * - The signed-in app, the auth pages and the checkout returns have no URL
 *   prefix: their language comes from the profile, else the NEXT_LOCALE
 *   cookie, else English (lib/i18n/request.ts).
 * - The UI language never changes the language of AI output.
 */

export const LOCALES = ["en", "zh-CN"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

/** The language cookie: set by the language switcher (lib/i18n/actions.ts) and on a first visit to /zh. */
export const LOCALE_COOKIE = "NEXT_LOCALE";
/** One year: a language choice is long-lived. */
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/** The public Chinese site's path prefix. */
export const ZH_PREFIX = "/zh";

/** The <html lang> / hreflang value of each locale (BCP 47). */
export const HTML_LANG: Readonly<Record<Locale, string>> = { en: "en", "zh-CN": "zh-CN" };

/** og:locale values (language_TERRITORY). */
export const OG_LOCALE: Readonly<Record<Locale, string>> = { en: "en_US", "zh-CN": "zh_CN" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** A cookie, profile or form value as a locale: anything unsupported counts as English. */
export function toLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/**
 * A public path in a locale: English keeps it, Chinese gets the /zh prefix.
 * "/" → "/zh", "/tools" → "/zh/tools", "/#pricing" → "/zh#pricing". Only for
 * the public pages (lib/seo.ts PUBLIC_ROUTES); app and auth paths never carry
 * a prefix.
 */
export function localizedPath(locale: Locale, path: string): string {
  if (locale === DEFAULT_LOCALE) return path;
  if (path === "/" || path === "") return ZH_PREFIX;
  if (path.startsWith("/#")) return `${ZH_PREFIX}${path.slice(1)}`;
  return `${ZH_PREFIX}${path}`;
}

/** A public path's locale and its path without the prefix ("/zh/tools" → zh-CN, "/tools"). */
export function splitLocalePath(path: string): { locale: Locale; path: string } {
  if (path === ZH_PREFIX) return { locale: "zh-CN", path: "/" };
  if (path.startsWith(`${ZH_PREFIX}/`) || path.startsWith(`${ZH_PREFIX}#`) || path.startsWith(`${ZH_PREFIX}?`)) {
    const rest = path.slice(ZH_PREFIX.length);
    return { locale: "zh-CN", path: rest.startsWith("/") ? rest : `/${rest}` };
  }
  return { locale: DEFAULT_LOCALE, path };
}
