import "server-only";

import type { Locale } from "@/lib/i18n/config";
import { en, type Messages } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";

/**
 * Server-side dictionaries (the Next.js internationalization guide's pattern;
 * review item R-14). Synchronous so a page can load its strings once and pass
 * them down: nested async components don't render in the test harness. Only
 * the `client` slice ever reaches the browser (lib/i18n/client.tsx).
 */
const MESSAGES: Readonly<Record<Locale, Messages>> = { en, "zh-CN": zhCN };

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale];
}

export type { Messages };
