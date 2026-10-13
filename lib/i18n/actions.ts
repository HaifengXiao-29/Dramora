"use server";

import { getAuthContext } from "@/lib/auth/session";
import { updateLocale } from "@/lib/db/profiles";
import { setLocaleCookie } from "@/lib/i18n/cookie";
import { localeSchema } from "@/lib/validation/locale";

export type SetLocaleResult = { ok: true; saved: boolean } | { ok: false };

/**
 * The language switcher (header, mobile menu, Settings; review item R-14):
 * for a signed-in user, saves the choice on their profile (so it applies on
 * every device), then sets the NEXT_LOCALE cookie; signed out, sets the
 * cookie only (`saved: false`). The user comes from the session, never from
 * the input; the input is only the locale (Zod enum).
 *
 * A profile that can't be written refuses the switch (`ok: false`, the cookie
 * untouched; the writer logs the error): the profile's language wins on the
 * next page, so reporting success would reload into the old language.
 */
export async function setLocaleAction(locale: unknown): Promise<SetLocaleResult> {
  const parsed = localeSchema.safeParse(locale);
  if (!parsed.success) return { ok: false };

  const context = await getAuthContext();
  if (context) {
    try {
      await updateLocale(parsed.data);
    } catch {
      return { ok: false };
    }
  }

  await setLocaleCookie(parsed.data);
  return { ok: true, saved: context !== null };
}
