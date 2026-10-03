import "server-only";

import { getAuthContext } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { OnboardingFacts } from "@/lib/onboarding";

/**
 * Existence checks for the dashboard's getting-started guide
 * (lib/onboarding.ts). Runs as the signed-in user (RLS) and never loads
 * content: every query selects ids only and is bounded, so the cost doesn't
 * grow with how much a user has made.
 */

/** Stories scanned for drafts / generated stories (the newest ones). */
const STORY_SCAN_LIMIT = 20;

type StoryRow = { id: string; current_version_id: string | null };

export async function getOnboardingFacts(): Promise<OnboardingFacts> {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");
  const { supabase, user } = context;

  const [projects, analyses, stories, episodes] = await Promise.all([
    supabase.from("projects").select("id").eq("user_id", user.id).limit(1),
    supabase.from("drama_analyses").select("id").eq("user_id", user.id).eq("status", "completed").limit(1),
    supabase
      .from("stories")
      .select("id, current_version_id")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(STORY_SCAN_LIMIT),
    supabase
      .from("episodes")
      .select("story_id")
      .eq("user_id", user.id)
      .not("current_version_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(1),
  ]);

  const failed = [projects, analyses, stories, episodes].find((result) => result.error);
  if (failed?.error) {
    logger.error("onboarding.facts_failed", { userId: user.id, error: failed.error });
    throw new AppError("DATABASE", { cause: failed.error });
  }

  const storyRows = (stories.data ?? []) as StoryRow[];
  const draftStoryId = storyRows.find((row) => row.current_version_id === null)?.id ?? null;
  const generatedIds = storyRows.filter((row) => row.current_version_id !== null).map((row) => row.id);
  const scriptedStoryId = (episodes.data?.[0] as { story_id: string } | undefined)?.story_id ?? null;

  // An episode script implies an outline; only look for one when needed — in
  // each story's CURRENT version (a regenerated story bible starts without
  // one, and episodes are written from the current outline).
  let outlinedStoryId = scriptedStoryId;
  const currentVersionIds = storyRows
    .map((row) => row.current_version_id)
    .filter((id): id is string => id !== null);
  if (!outlinedStoryId && currentVersionIds.length > 0) {
    const { data, error } = await supabase
      .from("story_versions")
      .select("story_id")
      .in("id", currentVersionIds)
      .eq("status", "completed")
      .not("content->>outline", "is", null)
      .limit(1);
    if (error) {
      logger.error("onboarding.outline_failed", { userId: user.id, error });
      throw new AppError("DATABASE", { cause: error });
    }
    outlinedStoryId = data?.[0]?.story_id ?? null;
  }

  return {
    hasProject: (projects.data?.length ?? 0) > 0,
    hasAnalysis: (analyses.data?.length ?? 0) > 0,
    draftStoryId,
    generatedStoryId: generatedIds[0] ?? null,
    outlinedStoryId,
    hasEpisodeScript: scriptedStoryId !== null,
  };
}
