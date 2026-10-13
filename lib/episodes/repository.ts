import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure } from "@/lib/ai/paid-operation";

import type { EpisodeVersionKind } from "@/lib/config/episodes";
import { EPISODE_VERSION_CHAIN_MAX, type EpisodeVersionLink } from "@/lib/episodes/ancestor";
import type { Database, Json } from "@/types/database";

/**
 * Episode script persistence (service-role client). Users read episodes and
 * versions through RLS (lib/db/episodes.ts) and choose the current version
 * there; every other write happens here, always filtered by the user from the
 * session. State changes are guarded transitions (processing → completed |
 * failed), and the database refuses to change a settled version (trigger).
 */

export type EpisodeRecord = {
  id: string;
  user_id: string;
  story_id: string;
  episode_number: number;
  current_version_id: string | null;
};

export type EpisodeVersionRow = {
  id: string;
  episode_id: string;
  user_id: string;
  kind: EpisodeVersionKind;
  target: number | null;
  status: "processing" | "completed" | "failed";
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
};

export type NewEpisodeVersion = {
  userId: string;
  episodeId: string;
  requestId: string;
  kind: EpisodeVersionKind;
  target: number | null;
  baseVersionId: string | null;
  storyVersionId: string | null;
  direction: string | null;
  creditsCharged: number;
  /** Null for edits (no model involved). */
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  schemaVersion: string;
};

const EPISODE_COLUMNS = "id, user_id, story_id, episode_number, current_version_id" as const;
const VERSION_COLUMNS =
  "id, episode_id, user_id, kind, target, status, error_code, credits_charged, credits_refunded, created_at, updated_at" as const;

/** Another script change of the same episode is processing (one at a time per episode). */
export const EPISODE_BUSY = Symbol("episode-busy");
/** The episode has reached its version limit (EPISODE_LIMITS.versionsMax, enforced by the database). */
export const EPISODE_FULL = Symbol("episode-full");

export type EpisodeRepository = {
  findEpisode(userId: string, storyId: string, episodeNumber: number): Promise<EpisodeRecord | null>;
  /** The user's episode of the story, created if it doesn't exist yet. */
  ensureEpisode(userId: string, storyId: string, episodeNumber: number): Promise<EpisodeRecord>;
  /** A completed version's stored package (unvalidated) and screenplay, or null. */
  findVersionContent(
    userId: string,
    episodeId: string,
    versionId: string,
  ): Promise<{ content: unknown; scriptText: string | null } | null>;
  /**
   * Inserts the request; null when this user already submitted this requestId,
   * EPISODE_BUSY when the episode is busy, EPISODE_FULL at the version limit.
   */
  claimVersion(request: NewEpisodeVersion): Promise<EpisodeVersionRow | null | typeof EPISODE_BUSY | typeof EPISODE_FULL>;
  findByRequest(userId: string, requestId: string): Promise<EpisodeVersionRow | null>;
  findById(userId: string, id: string): Promise<EpisodeVersionRow | null>;
  /** Removes a request that never started (e.g. not enough credits). */
  deleteUnstarted(id: string): Promise<void>;
  /** processing → completed (the database numbers it and makes it current). False if no longer processing. */
  markCompleted(
    id: string,
    result: {
      content: Json;
      scriptText: string;
      model?: string;
      inputTokens?: number;
      outputTokens?: number;
      latencyMs?: number;
    },
  ): Promise<boolean>;
  /** processing → failed. False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
  /** Interrupted (processing since before `staleBefore`) or failed-but-unrefunded changes. */
  findUnsettled(userId: string, staleBefore: Date): Promise<EpisodeVersionRow[]>;
  /** How many of this user's paid script changes (edits aren't AI runs) are processing and started at or after `since` (counted up to `cap`). */
  countProcessing(userId: string, since: Date, cap: number): Promise<number>;
};

/**
 * Reads of a story's scripts for the other paid tools (the visual bible's
 * digest, R-15): the story's episodes and an episode's chain of completed
 * versions, to find the generated version a current edit derives from
 * (lib/episodes/ancestor.ts). Read-only; bounded.
 */
export type EpisodeScriptReads = {
  /** The user's episodes of the story (at most 20: episode_number is 1–20), by number. */
  listStoryEpisodes(userId: string, storyId: string): Promise<EpisodeRecord[]>;
  /**
   * The episode's completed versions, newest first, as chain links — all of
   * them: the database keeps at most EPISODE_VERSION_CHAIN_MAX non-failed
   * versions per episode, and failed ones are never a base.
   */
  listVersionLinks(userId: string, episodeId: string): Promise<EpisodeVersionLink[]>;
};

export function createEpisodeRepository(db: SupabaseClient<Database>): EpisodeRepository & EpisodeScriptReads {
  function fail(operation: string, error: { message?: string; code?: string; hint?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`episode repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  async function findEpisode(userId: string, storyId: string, episodeNumber: number) {
    const { data, error } = await db
      .from("episodes")
      .select(EPISODE_COLUMNS)
      .eq("user_id", userId)
      .eq("story_id", storyId)
      .eq("episode_number", episodeNumber)
      .maybeSingle();
    if (error) fail("findEpisode", error);
    return (data as EpisodeRecord | null) ?? null;
  }

  return {
    findEpisode,

    async listStoryEpisodes(userId, storyId) {
      const { data, error } = await db
        .from("episodes")
        .select(EPISODE_COLUMNS)
        .eq("user_id", userId)
        .eq("story_id", storyId)
        .order("episode_number", { ascending: true })
        .limit(20);
      if (error) fail("listStoryEpisodes", error);
      return (data as EpisodeRecord[] | null) ?? [];
    },

    async listVersionLinks(userId, episodeId) {
      const { data, error } = await db
        .from("episode_versions")
        .select("id, kind, base_version_id, status")
        .eq("user_id", userId)
        .eq("episode_id", episodeId)
        .eq("status", "completed")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(EPISODE_VERSION_CHAIN_MAX);
      if (error) fail("listVersionLinks", error);
      return ((data as { id: string; kind: EpisodeVersionKind; base_version_id: string | null; status: EpisodeVersionLink["status"] }[] | null) ?? []).map(
        (row) => ({ id: row.id, kind: row.kind, baseVersionId: row.base_version_id, status: row.status }),
      );
    },

    async ensureEpisode(userId, storyId, episodeNumber) {
      const { error } = await db
        .from("episodes")
        .upsert(
          { user_id: userId, story_id: storyId, episode_number: episodeNumber },
          { onConflict: "story_id,episode_number", ignoreDuplicates: true },
        );
      if (error) fail("ensureEpisode", error);
      const episode = await findEpisode(userId, storyId, episodeNumber);
      if (!episode) fail("ensureEpisode", { message: "episode not found after upsert" });
      return episode;
    },

    async findVersionContent(userId, episodeId, versionId) {
      const { data, error } = await db
        .from("episode_versions")
        .select("content, script_text")
        .eq("user_id", userId)
        .eq("episode_id", episodeId)
        .eq("id", versionId)
        .eq("status", "completed")
        .maybeSingle();
      if (error) fail("findVersionContent", error);
      return data ? { content: data.content, scriptText: data.script_text } : null;
    },

    async claimVersion(request) {
      const { data, error } = await db
        .from("episode_versions")
        .upsert(
          {
            user_id: request.userId,
            episode_id: request.episodeId,
            request_id: request.requestId,
            kind: request.kind,
            target: request.target,
            base_version_id: request.baseVersionId,
            story_version_id: request.storyVersionId,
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
        if (error.code === "23505" && error.message?.includes("episode_versions_one_processing_idx")) return EPISODE_BUSY;
        if (error.hint === "episode_version_limit") return EPISODE_FULL;
        fail("claimVersion", error);
      }
      return (data?.[0] as EpisodeVersionRow | undefined) ?? null;
    },

    async findByRequest(userId, requestId) {
      const { data, error } = await db
        .from("episode_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        // Read again after this request's own writes (its claim, the quota counters): never memoized.
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findByRequest", error);
      return (data as EpisodeVersionRow | null) ?? null;
    },

    async findById(userId, id) {
      const { data, error } = await db
        .from("episode_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .eq("id", id)
        .maybeSingle();
      if (error) fail("findById", error);
      return (data as EpisodeVersionRow | null) ?? null;
    },

    async deleteUnstarted(id) {
      const { error } = await db.from("episode_versions").delete().eq("id", id).eq("status", "processing");
      if (error) fail("deleteUnstarted", error);
    },

    async markCompleted(id, result) {
      const { data, error } = await db
        .from("episode_versions")
        .update({
          status: "completed",
          content: result.content,
          script_text: result.scriptText,
          ...(result.model === undefined ? {} : { model: result.model }),
          input_tokens: result.inputTokens ?? null,
          output_tokens: result.outputTokens ?? null,
          latency_ms: result.latencyMs ?? null,
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markCompleted", error);
      return (data?.length ?? 0) > 0;
    },

    async markFailed(id, failure) {
      const { data, error } = await db
        .from("episode_versions")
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
        .from("episode_versions")
        .update({ credits_refunded: true })
        .eq("id", id)
        .eq("status", "failed");
      if (error) fail("markRefunded", error);
    },

    async findUnsettled(userId, staleBefore) {
      const { data, error } = await db
        .from("episode_versions")
        .select(VERSION_COLUMNS)
        .eq("user_id", userId)
        .or(`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`)
        .limit(20);
      if (error) fail("findUnsettled", error);
      return (data as EpisodeVersionRow[] | null) ?? [];
    },

    async countProcessing(userId, since, cap) {
      // Bounded: at most `cap` ids (the unsettled index covers user + processing + updated_at).
      const { data, error } = await db
        .from("episode_versions")
        .select("id")
        .eq("user_id", userId)
        .eq("status", "processing")
        .neq("kind", "edit")
        .gte("updated_at", since.toISOString())
        .limit(cap);
      if (error) fail("countProcessing", error);
      return data?.length ?? 0;
    },
  };
}
