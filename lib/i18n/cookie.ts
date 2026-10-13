import "server-only";

import { cookies } from "next/headers";

import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE_SECONDS, type Locale } from "@/lib/i18n/config";
import { secureCookies } from "@/lib/supabase/cookies";

/**
 * Sets the NEXT_LOCALE cookie (Server Actions and Route Handlers only).
 * Readable by scripts on purpose: it holds no secret, and the
 * "切换到中文？" prompt and the /zh pages check it in the browser.
 * SameSite=Lax, Secure where the app's cookies are, one year.
 */
export async function setLocaleCookie(locale: Locale): Promise<void> {
  (await cookies()).set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE_SECONDS,
    sameSite: "lax",
    secure: secureCookies(),
    httpOnly: false,
  });
}
