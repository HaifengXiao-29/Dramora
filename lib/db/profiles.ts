import "server-only";

import { cache } from "react";

import { getAuthContext } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { isLocale, type Locale } from "@/lib/i18n/config";
import { logger } from "@/lib/logger";
import type { createClient } from "@/lib/supabase/server";

export type Profile = {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  /** The interface language the user chose; null = never chosen (lib/i18n/request.ts). */
  locale: Locale | null;
  createdAt: string;
};

/**
 * Returns the signed-in user's profile, or null when signed out. Returns null
 * (and logs) on database errors so the dashboard shell can still render.
 * Memoized per request: the layout and the page share one query.
 */
export const getCurrentProfile = cache(async (): Promise<Profile | null> => {
  const context = await getAuthContext();
  if (!context) return null;

  const { supabase, user } = context;
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email, display_name, avatar_url, locale, created_at")
    .eq("id", user.id)
    .maybeSingle();

  if (error) {
    logger.error("profiles.get_failed", { userId: user.id, error });
    return null;
  }
  if (!data) return null;

  return {
    id: data.id,
    email: data.email,
    displayName: data.display_name,
    avatarUrl: data.avatar_url,
    locale: isLocale(data.locale) ? data.locale : null,
    createdAt: data.created_at,
  };
});

/**
 * Updates the signed-in user's display name. Only `display_name` is written:
 * id, email and other columns cannot be changed through this path (and the
 * database grants UPDATE on display_name/avatar_url only).
 */
export async function updateDisplayName(displayName: string | null): Promise<void> {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");

  const { supabase, user } = context;
  const { data, error } = await supabase
    .from("profiles")
    .update({ display_name: displayName })
    .eq("id", user.id)
    .select("id")
    .maybeSingle();

  if (error) {
    logger.error("profiles.update_failed", { userId: user.id, error });
    throw new AppError("DATABASE", { cause: error });
  }
  if (!data) {
    logger.error("profiles.update_missing_row", { userId: user.id });
    throw new AppError("DATABASE");
  }

  logger.info("profile.updated", { userId: user.id });
}

/**
 * Saves the signed-in user's interface language (review item R-14). Only
 * `locale` is written (column-level UPDATE grant; the CHECK constraint allows
 * en and zh-CN only).
 */
export async function updateLocale(locale: Locale): Promise<void> {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");
  await writeLocale(context.supabase, context.user.id, locale);
}

type UserClient = Awaited<ReturnType<typeof createClient>>;

async function writeLocale(supabase: UserClient, userId: string, locale: Locale): Promise<void> {
  const { data, error } = await supabase
    .from("profiles")
    .update({ locale })
    .eq("id", userId)
    .select("id")
    .maybeSingle();

  if (error) {
    logger.error("profiles.locale_update_failed", { userId, error });
    throw new AppError("DATABASE", { cause: error });
  }
  if (!data) {
    logger.error("profiles.update_missing_row", { userId });
    throw new AppError("DATABASE");
  }
  logger.info("profile.locale_updated", { userId, locale });
}

/**
 * The profile language of a user who has just signed in, read with the
 * client that signed them in (getAuthContext() is memoized per request and
 * still reflects the signed-out state). null when unset or unreadable.
 */
export async function readLocaleAfterSignIn(supabase: UserClient, userId: string): Promise<Locale | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("locale")
    .eq("id", userId)
    .abortSignal(new AbortController().signal)
    .maybeSingle();
  if (error) {
    logger.warn("profiles.locale_read_failed", { userId, error });
    return null;
  }
  return isLocale(data?.locale) ? data.locale : null;
}

/** Saves a just-signed-in user's first language choice (the device's cookie), with the client that signed them in. */
export async function saveLocaleAfterSignIn(supabase: UserClient, userId: string, locale: Locale): Promise<void> {
  await writeLocale(supabase, userId, locale);
}
