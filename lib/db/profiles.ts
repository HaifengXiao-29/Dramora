import "server-only";

import { getAuthContext } from "@/lib/auth/session";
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
 */
export async function getCurrentProfile(): Promise<Profile | null> {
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
}
