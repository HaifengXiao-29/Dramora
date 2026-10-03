import "server-only";

import { parseStoredEpisodeScript, type EpisodeScript } from "@/lib/ai/schemas/episode";
import { requireUser } from "@/lib/auth/session";
import { EPISODE_VERSION_HISTORY_LIMIT, type EpisodeVersionKind } from "@/lib/config/episodes";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { storyIdSchema } from "@/lib/validation/story";

/**
 * The signed-in user's episode scripts, through their RLS client (users only
 * ever see their own rows; internal columns aren't granted). Users choose the
 * current version here; scripts are written only by the Episode Generator
 * (lib/episodes/*).
 */

export type EpisodeVersionStatus = "processing" | "completed" | "failed";

export type EpisodeSummary = {
  id: string;
  storyId: string;
  episodeNumber: number;
  currentVersionId: string | null;
  /** A script change of this episode is running. */
  processing: boolean;
  updatedAt: string;
};

export type EpisodeVersionSummary = {
  id: string;
  kind: EpisodeVersionKind;
  /** Scene number for a regenerated scene. */
  target: number | null;
  versionNumber: number | null;
  baseVersionId: string | null;
  storyVersionId: string | null;
  status: EpisodeVersionStatus;
  errorCode: string | null;
  direction: string | null;
  creditsCharged: number;
  creditsRefunded: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type EpisodeVersionDetail = EpisodeVersionSummary & {
  /** The validated package, or null when not completed (or unreadable). */
  script: EpisodeScript | null;
  scriptText: string | null;
};

const VERSION_COLUMNS =
  "id, kind, target, version_number, base_version_id, story_version_id, status, error_code, direction, credits_charged, credits_refunded, created_at, updated_at, completed_at" as const;

type VersionRow = {
  id: string;
  kind: string;
  target: number | null;
  version_number: number | null;
  base_version_id: string | null;
  story_version_id: string | null;
  status: string;
  error_code: string | null;
  direction: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function toVersion(row: VersionRow): EpisodeVersionSummary {
  return {
    id: row.id,
    kind: row.kind as EpisodeVersionKind,
    target: row.target,
    versionNumber: row.version_number,
    baseVersionId: row.base_version_id,
    storyVersionId: row.story_version_id,
    status: row.status as EpisodeVersionStatus,
    errorCode: row.error_code,
    direction: row.direction,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function databaseError(operation: string, error: unknown, context: Record<string, unknown>): AppError {
  logger.error(`episodes.${operation}_failed`, { ...context, error });
  return new AppError("DATABASE", { cause: error });
}

const isEpisodeNumber = (value: number) => Number.isInteger(value) && value >= 1 && value <= 20;

/** The story's episodes that have (or are getting) a script, by number. */
export async function listStoryEpisodes(storyId: string): Promise<EpisodeSummary[]> {
  return (await listEpisodesForStories([storyId])).get(storyId) ?? [];
}

/**
 * The episodes of several of the user's stories (at most 20 stories, 20
 * episodes each), by story id, in two queries however many stories there are.
 */
export async function listEpisodesForStories(storyIds: readonly string[]): Promise<Map<string, EpisodeSummary[]>> {
  const ids = [...new Set(storyIds)].filter((id) => storyIdSchema.safeParse(id).success).slice(0, 20);
  const byStory = new Map<string, EpisodeSummary[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return byStory;
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("episodes")
    .select("id, story_id, episode_number, current_version_id, updated_at")
    .in("story_id", ids)
    .eq("user_id", user.id)
    .order("episode_number")
    .limit(ids.length * 20)
    .abortSignal(new AbortController().signal);
  if (error) throw databaseError("list", error, { userId: user.id, storyIds: ids });
  if (data.length === 0) return byStory;

  const { data: running, error: runningError } = await supabase
    .from("episode_versions")
    .select("episode_id")
    .in(
      "episode_id",
      data.map((row) => row.id),
    )
    .eq("user_id", user.id)
    .eq("status", "processing")
    .abortSignal(new AbortController().signal);
  if (runningError) throw databaseError("list_running", runningError, { userId: user.id, storyIds: ids });
  const processing = new Set(running.map((row) => row.episode_id));

  for (const row of data) {
    byStory.get(row.story_id)?.push({
      id: row.id,
      storyId: row.story_id,
      episodeNumber: row.episode_number,
      currentVersionId: row.current_version_id,
      processing: processing.has(row.id),
      updatedAt: row.updated_at,
    });
  }
  return byStory;
}

/** The user's episode of the story, or null if it has no script yet (or isn't theirs). */
export async function readEpisode(storyId: string, episodeNumber: number): Promise<EpisodeSummary | null> {
  if (!storyIdSchema.safeParse(storyId).success || !isEpisodeNumber(episodeNumber)) return null;
  const episodes = await listStoryEpisodes(storyId);
  return episodes.find((episode) => episode.episodeNumber === episodeNumber) ?? null;
}

/** The episode's script changes, newest first (bounded). */
export async function listEpisodeVersions(episodeId: string): Promise<EpisodeVersionSummary[]> {
  if (!storyIdSchema.safeParse(episodeId).success) return [];
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("episode_versions")
    .select(VERSION_COLUMNS)
    .eq("episode_id", episodeId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(EPISODE_VERSION_HISTORY_LIMIT)
    .abortSignal(new AbortController().signal);
  if (error) throw databaseError("list_versions", error, { userId: user.id, episodeId });
  return (data as VersionRow[]).map(toVersion);
}

/** One version of the episode with its validated package and screenplay, or null. */
export async function readEpisodeVersion(episodeId: string, versionId: string): Promise<EpisodeVersionDetail | null> {
  if (!storyIdSchema.safeParse(episodeId).success || !storyIdSchema.safeParse(versionId).success) return null;
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("episode_versions")
    .select(`${VERSION_COLUMNS}, content, script_text`)
    .eq("id", versionId)
    .eq("episode_id", episodeId)
    .eq("user_id", user.id)
    .abortSignal(new AbortController().signal)
    .maybeSingle();
  if (error) throw databaseError("get_version", error, { userId: user.id, episodeId, versionId });
  if (!data) return null;

  const row = data as VersionRow & { content: unknown; script_text: string | null };
  let script: EpisodeScript | null = null;
  if (row.status === "completed") {
    const parsed = parseStoredEpisodeScript(row.content);
    if (parsed.success) script = parsed.data;
    else logger.error("episodes.stored_content_invalid", { episodeId, versionId });
  }
  return { ...toVersion(row), script, scriptText: row.script_text };
}

/**
 * Makes a completed version of the episode current (the database rejects any
 * other version, and any change while a script change runs).
 */
export async function setCurrentEpisodeVersion(
  episodeId: string,
  versionId: string,
): Promise<"restored" | "not_found" | "generation_running"> {
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("episodes")
    .update({ current_version_id: versionId })
    .eq("id", episodeId)
    .eq("user_id", user.id)
    .select("id");

  if (error) {
    if (error.hint === "episode_generation_running") return "generation_running";
    if (error.code === "23514" || error.code === "23503") return "not_found";
    throw databaseError("restore_version", error, { userId: user.id, episodeId, versionId });
  }
  return data.length > 0 ? "restored" : "not_found";
}
