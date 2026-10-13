"use client";

import { useEffect } from "react";

import { hasLocaleCookie, writeLocaleCookie } from "@/lib/i18n/browser";

/**
 * On the Chinese public pages: a visitor with no language cookie yet gets
 * NEXT_LOCALE=zh-CN, so the sign-up and sign-in pages they reach from here
 * are Chinese too (PO decision, R-14). Never overwrites an existing cookie,
 * never redirects; runs in the browser, so the static page is the same for
 * everyone, crawlers included.
 */
export function RememberLocale() {
  useEffect(() => {
    if (!hasLocaleCookie()) writeLocaleCookie("zh-CN");
  }, []);
  return null;
}
