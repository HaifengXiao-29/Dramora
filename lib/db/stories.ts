import "server-only";

import { cache } from "react";

import { parseStoryContent, type StoryContent } from "@/lib/ai/schemas/story";
import { requireUser } from "@/lib/auth/session";
import { USER_ROW_LIMIT_HINTS } from "@/lib/config/limits";
import { STORY_LIST_PAGE_SIZE, STORY_VERSION_HISTORY_LIMIT, type StoryOperation } from "@/lib/config/stories";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { storyCursorSchema, storyIdSchema, type CreateStoryInput, type StoryBriefInput } from "@/lib/validation/story";

/**
 * The signed-in user's stories and story versions, through their RLS client
 * (users only ever see their own rows; internal columns aren't granted).
 * Users create and edit briefs and choose the current version here; generated
 * versions are written only by the Story Generator (lib/stories/*).
 */

export type StoryVersionStatus = "processing" | "completed" | "failed";

export type StorySummary = {
  id: string;
  title: string;
  premisePreview: string;
  genre: string | null;
  platform: string | null;
  episodeCount: number;
  projectId: string | null;
  /** False while the story is only a brief (nothing generated yet). */
  hasVersion: boolean;
  createdAt: string;
  updatedAt: string;
};

export type StoryDetail = StorySummary & {
  premise: string;
  tone: string | null;
  targetAudience: string | null;
  episodeLengthSeconds: number;
  sourceAnalysisId: string | null;
  currentVersionId: string | null;
};

export type StoryVersionSummary = {
  id: string;
  kind: StoryOperation;
  /** Character index (0-based) or episode number. */
  target: number | null;
  versionNumber: number | null;
  baseVersionId: string | null;
  status: StoryVersionStatus;
  errorCode: string | null;
  direction: string | null;
  creditsCharged: number;
  creditsRefunded: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type StoryVersionDetail = StoryVersionSummary & {
  /** The validated story, or null when not completed (or the stored JSON is unreadable). */
  content: StoryContent | null;
};

export type StoryPage = { items: StorySummary[]; nextCursor: string | null };

const SUMMARY_COLUMNS =
  "id, title, premise_preview, genre, platform, episode_count, project_id, current_version_id, created_at, updated_at" as const;
const DETAIL_COLUMNS =
  `${SUMMARY_COLUMNS}, premise, tone, target_audience, episode_length_seconds, source_analysis_id` as const;
const VERSION_COLUMNS =
  "id, kind, target, version_number, base_version_id, status, error_code, direction, credits_charged, credits_refunded, created_at, updated_at, completed_at" as const;

type SummaryRow = {
  id: string;
  title: string;
  premise_preview: string | null;
  genre: string | null;
  platform: string | null;
  episode_count: number;
  project_id: string | null;
  current_version_id: string | null;
  created_at: string;
  updated_at: string;
};

type DetailRow = SummaryRow & {
  premise: string;
  tone: string | null;
  target_audience: string | null;
  episode_length_seconds: number;
  source_analysis_id: string | null;
};

type VersionRow = {
  id: string;
  kind: string;
  target: number | null;
  version_number: number | null;
  base_version_id: string | null;
  status: string;
  error_code: string | null;
  direction: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function toSummary(row: SummaryRow): StorySummary {
  return {
    id: row.id,
    title: row.title,
    premisePreview: row.premise_preview ?? "",
    genre: row.genre,
    platform: row.platform,
    episodeCount: row.episode_count,
    projectId: row.project_id,
    hasVersion: row.current_version_id !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDetail(row: DetailRow): StoryDetail {
  return {
    ...toSummary(row),
    premise: row.premise,
    tone: row.tone,
    targetAudience: row.target_audience,
    episodeLengthSeconds: row.episode_length_seconds,
    sourceAnalysisId: row.source_analysis_id,
    currentVersionId: row.current_version_id,
  };
}

function toVersion(row: VersionRow): StoryVersionSummary {
  return {
    id: row.id,
    kind: row.kind as StoryOperation,
    target: row.target,
    versionNumber: row.version_number,
    baseVersionId: row.base_version_id,
    status: row.status as StoryVersionStatus,
    errorCode: row.error_code,
    direction: row.direction,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/**
 * Hint of the error the database raises when a user already has the maximum
 * number of stories (stories_enforce_user_limit,
 * supabase/migrations/20261009120000_hardening.sql; lib/config/limits.ts).
 */
export const STORY_LIMIT_HINT = USER_ROW_LIMIT_HINTS.stories;

function databaseError(operation: string, error: unknown, context: Record<string, unknown>): AppError {
  logger.error(`stories.${operation}_failed`, { ...context, error });
  return new AppError("DATABASE", { cause: error });
}

/** One page of the user's stories, newest first (optionally for one project). */
export async function listStories(
  options: { projectId?: string; cursor?: string; limit?: number } = {},
): Promise<StoryPage> {
  const { supabase, user } = await requireUser();
  const limit = Math.min(options.limit ?? STORY_LIST_PAGE_SIZE, STORY_LIST_PAGE_SIZE);

  let query = supabase
    .from("stories")
    .select(SUMMARY_COLUMNS)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (options.projectId) query = query.eq("project_id", options.projectId);
  // Callers validate the cursor (an invalid one is an error there); this re-checks before it reaches the filter.
  const cursor = options.cursor ? (storyCursorSchema.safeParse(options.cursor).data ?? null) : null;
  if (cursor) {
    query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
  }

  const { data, error } = await query;
  if (error) throw databaseError("list", error, { userId: user.id });

  const rows = data as SummaryRow[];
  const items = rows.slice(0, limit).map(toSummary);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? `${last.createdAt}|${last.id}` : null };
}

/**
 * The story, or null if it doesn't exist or isn't the user's. Not memoized:
 * use after a write in the same request.
 */
export async function readStory(id: string): Promise<StoryDetail | null> {
  if (!storyIdSchema.safeParse(id).success) return null;
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("stories")
    .select(DETAIL_COLUMNS)
    .eq("id", id)
    .eq("user_id", user.id)
    .abortSignal(new AbortController().signal)
    .maybeSingle();

  if (error) throw databaseError("get", error, { userId: user.id, storyId: id });
  return data ? toDetail(data as DetailRow) : null;
}

/** readStory, memoized per request (metadata and page share one query). */
export const getStory = cache(readStory);

/** The story's generations, newest first (bounded). */
export async function listStoryVersions(storyId: string): Promise<StoryVersionSummary[]> {
  if (!storyIdSchema.safeParse(storyId).success) return [];
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("story_versions")
    .select(VERSION_COLUMNS)
    .eq("story_id", storyId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(STORY_VERSION_HISTORY_LIMIT)
    .abortSignal(new AbortController().signal);

  if (error) throw databaseError("list_versions", error, { userId: user.id, storyId });
  return (data as VersionRow[]).map(toVersion);
}

/** One version of the story with its validated content, or null. */
export async function readStoryVersion(storyId: string, versionId: string): Promise<StoryVersionDetail | null> {
  if (!storyIdSchema.safeParse(storyId).success || !storyIdSchema.safeParse(versionId).success) return null;
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("story_versions")
    .select(`${VERSION_COLUMNS}, content`)
    .eq("id", versionId)
    .eq("story_id", storyId)
    .eq("user_id", user.id)
    .abortSignal(new AbortController().signal)
    .maybeSingle();

  if (error) throw databaseError("get_version", error, { userId: user.id, storyId, versionId });
  if (!data) return null;

  const row = data as VersionRow & { content: unknown };
  let content: StoryContent | null = null;
  if (row.status === "completed") {
    const parsed = parseStoryContent(row.content);
    if (parsed.success) content = parsed.data;
    else logger.error("stories.stored_content_invalid", { storyId, versionId });
  }
  return { ...toVersion(row), content };
}

function briefColumns(input: StoryBriefInput) {
  return {
    project_id: input.projectId,
    source_analysis_id: input.sourceAnalysisId,
    title: input.title,
    premise: input.premise,
    genre: input.genre,
    tone: input.tone,
    target_audience: input.targetAudience,
    platform: input.platform,
    episode_count: input.episodeCount,
    episode_length_seconds: input.episodeLengthSeconds,
  };
}

type UserContext = Awaited<ReturnType<typeof requireUser>>;

/** The id of the story this user created with `requestId`, if any. */
async function storyIdByRequest({ supabase, user }: UserContext, requestId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("stories")
    .select("id")
    .eq("user_id", user.id)
    .eq("request_id", requestId)
    // Read again after this request's own writes (the create, the limit counter): never memoized.
    .abortSignal(new AbortController().signal)
    .maybeSingle();
  if (error) throw databaseError("create_lookup", error, { userId: user.id });
  return data?.id ?? null;
}

/**
 * The story an earlier submission of the create form (same, validated
 * requestId) created, if any — a replay gets it back without creating or
 * counting anything. Null when no submission with this id created one.
 */
export async function findStoryIdByRequest(input: Pick<CreateStoryInput, "requestId">): Promise<string | null> {
  return storyIdByRequest(await requireUser(), input.requestId);
}

/**
 * Creates the user's story from a brief. Idempotent per requestId: a retried
 * or double-submitted form gets the same story back.
 */
export async function createStory(input: CreateStoryInput): Promise<{ id: string; created: boolean }> {
  const context = await requireUser();
  const { supabase, user } = context;

  const { data, error } = await supabase
    .from("stories")
    .insert({ user_id: user.id, request_id: input.requestId, ...briefColumns(input) })
    .select("id")
    .single();

  if (!error) return { id: data.id, created: true };

  if (error.code === "23505") {
    // Same submission again: return the story it created.
    const existing = await storyIdByRequest(context, input.requestId);
    if (existing) return { id: existing, created: false };
  }
  if (error.hint === STORY_LIMIT_HINT) {
    // The user is at the cap (stories_enforce_user_limit): expected, not a server failure.
    logger.warn("stories.limit_reached", { userId: user.id });
    throw new AppError("STORY_LIMIT", { cause: error });
  }
  throw databaseError("create", error, { userId: user.id });
}

/** Updates the brief; false if the story doesn't exist or isn't the user's. */
export async function updateStoryBrief(storyId: string, input: StoryBriefInput): Promise<boolean> {
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("stories")
    .update(briefColumns(input))
    .eq("id", storyId)
    .eq("user_id", user.id)
    .select("id");

  if (error) throw databaseError("update", error, { userId: user.id, storyId });
  return data.length > 0;
}

/**
 * Makes a completed version of the story current (the database rejects any
 * other version, and any change while a generation runs).
 */
export async function setCurrentVersion(
  storyId: string,
  versionId: string,
): Promise<"restored" | "not_found" | "generation_running"> {
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("stories")
    .update({ current_version_id: versionId })
    .eq("id", storyId)
    .eq("user_id", user.id)
    .select("id");

  if (error) {
    if (error.hint === "story_generation_running") return "generation_running";
    // Not a completed version of this story (trigger) or not one at all (foreign key).
    if (error.code === "23514" || error.code === "23503") return "not_found";
    throw databaseError("restore_version", error, { userId: user.id, storyId, versionId });
  }
  return data.length > 0 ? "restored" : "not_found";
}
