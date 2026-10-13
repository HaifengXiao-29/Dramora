import "server-only";

import { readLocaleAfterSignIn, saveLocaleAfterSignIn } from "@/lib/db/profiles";
import { setLocaleCookie } from "@/lib/i18n/cookie";
import { getCookieLocale } from "@/lib/i18n/request";
import { logger } from "@/lib/logger";
import type { createClient } from "@/lib/supabase/server";

type UserClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Brings this device's language in line with the account right after a
 * sign-in (password sign-in, a sign-up with an immediate session, a password
 * reset, the recovery callback): a language saved on the profile wins and is
 * written to the NEXT_LOCALE cookie; a profile without one adopts this
 * device's cookie (the user's first choice). Uses the client that just
 * signed the user in. Never throws: a failure here must never fail the
 * sign-in — the page then follows the cookie until the next sync.
 */
export async function syncLocaleAfterSignIn(supabase: UserClient, userId: string): Promise<void> {
  try {
    const saved = await readLocaleAfterSignIn(supabase, userId);
    if (saved) {
      await setLocaleCookie(saved);
      return;
    }
    const device = await getCookieLocale();
    if (device) await saveLocaleAfterSignIn(supabase, userId, device);
  } catch (error) {
    logger.warn("i18n.sign_in_sync_failed", { userId, error });
  }
}
