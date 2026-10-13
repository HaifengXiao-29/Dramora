"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { useAppI18n } from "@/lib/i18n/app-client";
import { readLocaleCookie } from "@/lib/i18n/browser";
import type { Locale } from "@/lib/i18n/config";

/**
 * Keeps a page in one language when the language changes in another tab
 * (review item R-14). The app's root layout, its providers and <html lang>
 * render once per document, but every page asks for the language again — so
 * after another tab set NEXT_LOCALE (the /zh pages remembering Chinese, the
 * switcher, Settings), the next client-side navigation here would put a
 * Chinese page inside an English shell. When the cookie has changed since
 * this document loaded and no longer matches its language, the navigation
 * becomes a full reload.
 *
 * Only a change made after load counts, so a cookie that differs from the
 * language the server chose (the profile wins on any device) never reloads
 * in a loop. A choice saved on another device shows on the next full load.
 */
/** Whether the cookie changed since load to a language other than the page's. */
export function changedElsewhere(atLoad: Locale | null, now: Locale | null, pageLocale: Locale): boolean {
  return now !== null && now !== atLoad && now !== pageLocale;
}

export function LocaleChangeGuard() {
  const { locale } = useAppI18n();
  const pathname = usePathname();
  const atLoad = useRef<Locale | null | undefined>(undefined);

  useEffect(() => {
    const now = readLocaleCookie();
    if (atLoad.current === undefined) {
      atLoad.current = now;
      return;
    }
    if (changedElsewhere(atLoad.current, now, locale)) window.location.reload();
  }, [pathname, locale]);

  return null;
}
