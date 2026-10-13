import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE_SECONDS, isLocale, type Locale } from "@/lib/i18n/config";

/**
 * The language cookie in the browser (client components only), for the two
 * places that act before any server round trip: the /zh pages remembering
 * Chinese on a first visit, and the "切换到中文？" prompt checking whether a
 * choice exists. The switcher itself sets the cookie on the server
 * (lib/i18n/actions.ts).
 */
export function readLocaleCookie(): Locale | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === LOCALE_COOKIE) {
      const value = decodeURIComponent(rest.join("="));
      return isLocale(value) ? value : null;
    }
  }
  return null;
}

/** Whether any NEXT_LOCALE cookie is set (even an unsupported value counts as a choice not to overwrite). */
export function hasLocaleCookie(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split(";").some((part) => part.trim().startsWith(`${LOCALE_COOKIE}=`));
}

export function writeLocaleCookie(locale: Locale): void {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE_SECONDS}; samesite=lax${secure}`;
}

/** Whether the browser's languages put Chinese before English (navigator.languages, in order). */
export function prefersChinese(languages: readonly string[]): boolean {
  for (const language of languages) {
    const tag = language.toLowerCase();
    if (tag === "zh" || tag.startsWith("zh-")) return true;
    if (tag === "en" || tag.startsWith("en-")) return false;
  }
  return false;
}
