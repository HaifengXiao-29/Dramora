import "server-only";

import { cache } from "react";

import { getAuthContext } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

export type Profile = {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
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
    .select("id, email, display_name, avatar_url, created_at")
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
