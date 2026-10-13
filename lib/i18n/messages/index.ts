import "server-only";

import type { AppI18n } from "@/lib/i18n/app";
import type { Locale } from "@/lib/i18n/config";
import { en, type Messages } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";

/**
 * Server-side dictionaries (the Next.js internationalization guide's pattern;
 * review item R-14). Synchronous so a page can load its strings once and pass
 * them down: nested async components don't render in the test harness. Only
 * the `client` slice (lib/i18n/client.tsx) and, in the app, the `app` slice
 * (lib/i18n/app-client.tsx) ever reach the browser.
 */
const MESSAGES: Readonly<Record<Locale, Messages>> = { en, "zh-CN": zhCN };

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale];
}

const APP: Readonly<Record<Locale, AppI18n>> = {
  en: { locale: "en", m: en.app },
  "zh-CN": { locale: "zh-CN", m: zhCN.app },
};

/**
 * The app's strings in `locale` (lib/i18n/app.ts) for server components: a
 * page calls it with getRequestLocale() and passes the result down as `i18n`.
 */
export function getAppI18n(locale: Locale): AppI18n {
  return APP[locale];
}

export type { Messages };
