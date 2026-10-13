import "server-only";

import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";

import { getCurrentProfile } from "@/lib/db/profiles";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "@/lib/i18n/config";

/**
 * The interface language of an app, auth or checkout-return request (and of
 * every server action): the signed-in user's profile choice wins on any
 * device; otherwise the NEXT_LOCALE cookie; otherwise English. Values are
 * checked against the supported list (the cookie is client-controlled).
 * Memoized per request, so the root layout, the page and its metadata agree.
 * It never throws: whatever can't be read counts as not chosen.
 *
 * Public pages never call this: their language comes from the URL (/zh), so
 * they stay static and crawlers see the same page as everyone.
 */
export const getRequestLocale = cache(async (): Promise<Locale> => {
  try {
    const profile = await getCurrentProfile();
    if (profile?.locale) return profile.locale;
  } catch (error) {
    // The language never fails a page: getCurrentProfile logs its own read
    // failures; anything else (no request to read, auth unavailable) falls
    // back to the cookie, then English.
    unstable_rethrow(error);
  }
  return (await getCookieLocale()) ?? DEFAULT_LOCALE;
});

/**
 * The NEXT_LOCALE cookie's locale, or null when it is missing or not a
 * supported value — or when there is no request to read it from (e.g. a
 * component rendered outside Next.js). Next.js's own signals (a route found
 * to be dynamic while prerendering) are rethrown, never swallowed.
 */
export async function getCookieLocale(): Promise<Locale | null> {
  let store: Awaited<ReturnType<typeof cookies>>;
  try {
    store = await cookies();
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
  let value: string | undefined;
  try {
    value = store.get(LOCALE_COOKIE)?.value;
  } catch {
    return null;
  }
  return isLocale(value) ? value : null;
}
