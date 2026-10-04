import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure } from "@/lib/ai/paid-operation";

import type { StoryOperation } from "@/lib/config/stories";
import type { Database, Json } from "@/types/database";

/**
 * Story generation persistence (service-role client). Users read stories and
 * versions through RLS (lib/db/stories.ts) and edit their briefs there; every
 * generation write happens here, always filtered by the user from the session.
 * State changes are guarded transitions (processing → completed | failed),
 * and the database refuses to change a settled version (trigger), so a late
 * or repeated write can't overwrite a result.
 */

export type StoryRecord = {
  id: string;
  user_id: string;
  title: string;
  premise: string;
  genre: string | null;
  tone: string | null;
  target_audience: string | null;
  platform: string | null;
  episode_count: number;
  episode_length_seconds: number;
  source_analysis_id: string | null;
  current_version_id: string | null;
};

export type StoryVersionRow = {
  id: string;
  story_id: string;
  user_id: string;
  kind: StoryOperation;
  target: number | null;
  status: "processing" | "completed" | "failed";
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
};

export type NewStoryVersion = {
  userId: string;
  storyId: string;
  requestId: string;
  kind: StoryOperation;
  target: number | null;
  baseVersionId: string | null;
  brief: { [key: string]: Json | undefined };
  direction: string | null;
  creditsCharged: number;
  provider: string;
  model: string;
  promptVersion: string;
  schemaVersion: string;
};

const STORY_COLUMNS =
  "id, user_id, title, premise, genre, tone, target_audience, platform, episode_count, episode_length_seconds, source_analysis_id, current_version_id" as const;
const VERSION_COLUMNS =
  "id, story_id, user_id, kind, target, status, error_code, credits_charged, credits_refunded, created_at, updated_at" as const;

/** Another generation of the same story is processing (one at a time per story). */
export const STORY_BUSY = Symbol("story-busy");

export type StoryRepository = {
  findStory(userId: string, storyId: string): Promise<StoryRecord | null>;
  /** A completed version's stored content (unvalidated), or null. */
  findVersionContent(userId: string, storyId: string, versionId: string): Promise<unknown | null>;
  /** Inserts the request; null when this user already submitted this requestId, STORY_BUSY when the story is generating. */
  claimVersion(request: NewStoryVersion): Promise<StoryVersionRow | null | typeof STORY_BUSY>;
  findByRequest(userId: string, requestId: string): Promise<StoryVersionRow | null>;
  findById(userId: string, id: string): Promise<StoryVersionRow | null>;
  /** Removes a request that never started (e.g. not enough credits). */
  deleteUnstarted(id: string): Promise<void>;
  /** processing → completed (the database numbers it and makes it current). False if no longer processing. */
  markCompleted(
    id: string,
    result: { content: Json; model: string; inputTokens: number; outputTokens: number; latencyMs: number },
  ): Promise<boolean>;
  /** processing → failed. False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
  /** Interrupted (processing since before `staleBefore`) or failed-but-unrefunded generations. */
  findUnsettled(userId: string, staleBefore: Date): Promise<StoryVersionRow[]>;
  /** How many of this user's generations are processing and started at or after `since` (counted up to `cap`). */
  countProcessing(userId: string, since: Date, cap: number): Promise<number>;
};

export function createStoryRepository(db: SupabaseClient<Database>): StoryRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`story repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  return {
    async findStory(userId, storyId) {
      const { data, error } = await db
        .from("stories")
        .select(STORY_COLUMNS)
        .eq("user_id", userId)
        .eq("id", storyId)
        .maybeSingle();
      if (error) fail("findStory", error);
      return (data as StoryRecord | null) ?? null;
    },

    async findVersionContent(userId, storyId, versionId) {
      const { data, error } = await db
        .from("story_versions")
        .select("content")
        .eq("user_id", userId)
        .eq("story_id", storyId)
        .eq("id", versionId)
        .eq("status", "completed")
        .maybeSingle();
      if (error) fail("findVersionContent", error);
      return data?.content ?? null;
    },

    async claimVersion(request) {
      const { data, error } = await db
        .from("story_versions")
        .upsert(
          {
            user_id: request.userId,
            story_id: request.storyId,
            request_id: request.requestId,
            kind: request.kind,
            target: request.target,
            base_version_id: request.baseVersionId,
            brief: request.brief,
            direction: request.direction,
            status: "processing",
            credits_charged: request.creditsCharged,
            provider: request.provider,
            model: request.model,
            prompt_version: request.promptVersion,
            schema_version: request.schemaVersion,
          },
          { onConflict: "user_id,request_id", ignoreDuplicates: true },
        )
        .select(VERSION_COLUMNS);
      if (error) {
        // The one-processing-per-story unique index (not the request key, which is ignored above).
        if (error.code === "23505" && error.message?.includes("story_versions_one_processing_idx")) return STORY_BUSY;
        fail("claimVersion", error);
      }
      return (data?.[0] as StoryVersionRow | undefined) ?? null;
    },

    async findByRequest(userId, requestId) {
      const { data, error } = await db
        .from("story_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        // Read again after this request's own writes (its claim, the quota counters): never memoized.
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findByRequest", error);
      return (data as StoryVersionRow | null) ?? null;
    },

    async findById(userId, id) {
      const { data, error } = await db
        .from("story_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .eq("id", id)
        .maybeSingle();
      if (error) fail("findById", error);
      return (data as StoryVersionRow | null) ?? null;
    },

    async deleteUnstarted(id) {
      const { error } = await db.from("story_versions").delete().eq("id", id).eq("status", "processing");
      if (error) fail("deleteUnstarted", error);
    },

    async markCompleted(id, result) {
      const { data, error } = await db
        .from("story_versions")
        .update({
          status: "completed",
          content: result.content,
          model: result.model,
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
          latency_ms: result.latencyMs,
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markCompleted", error);
      return (data?.length ?? 0) > 0;
    },

    async markFailed(id, failure) {
      const { data, error } = await db
        .from("story_versions")
        .update({
          status: "failed",
          error_code: failure.errorCode,
          credits_refunded: failure.refunded,
          latency_ms: failure.latencyMs,
          // What the provider billed for the failed run, when an answer arrived.
          ...(failure.inputTokens === undefined ? {} : { input_tokens: failure.inputTokens }),
          ...(failure.outputTokens === undefined ? {} : { output_tokens: failure.outputTokens }),
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markFailed", error);
      return (data?.length ?? 0) > 0;
    },

    async markRefunded(id) {
      const { error } = await db
        .from("story_versions")
        .update({ credits_refunded: true })
        .eq("id", id)
        .eq("status", "failed");
      if (error) fail("markRefunded", error);
    },

    async findUnsettled(userId, staleBefore) {
      const { data, error } = await db
        .from("story_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .or(`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`)
        .limit(20);
      if (error) fail("findUnsettled", error);
      return (data as StoryVersionRow[] | null) ?? [];
    },

    async countProcessing(userId, since, cap) {
      // Bounded: at most `cap` ids (the unsettled index covers user + processing + updated_at).
      const { data, error } = await db
        .from("story_versions")
        .select("id")
        .eq("user_id", userId)
        .eq("status", "processing")
        .gte("updated_at", since.toISOString())
        .limit(cap);
      if (error) fail("countProcessing", error);
      return data?.length ?? 0;
    },
  };
}
