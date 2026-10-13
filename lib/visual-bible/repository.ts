import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure } from "@/lib/ai/paid-operation";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";
import type { Database, Json } from "@/types/database";

/**
 * Visual bible persistence (service-role client handed over by the service,
 * lib/visual-bible/service.ts; this module creates none). Users read their
 * own runs through RLS (lib/db/visual-bible.ts); every write happens here,
 * always filtered by the user from the session. State changes are guarded
 * transitions (processing → completed | failed), and the database refuses to
 * change a settled run or what a run read (visual_bible_runs_guard), so a
 * late or repeated write can't overwrite a result.
 *
 * A run never writes a character profile: its drafts stay in its result
 * until the user saves them through the profile's own compare-and-swap.
 */

export type VisualBibleRunRow = {
  id: string;
  story_id: string;
  user_id: string;
  kind: VisualBibleRunKind;
  target_name_key: string | null;
  status: "processing" | "completed" | "failed";
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
};

/** One generated script version a run's digest read (visual_bible_runs.episode_versions). */
export type PinnedEpisodeVersion = { episodeNumber: number; episodeId: string; episodeVersionId: string };

export type NewVisualBibleRun = {
  userId: string;
  storyId: string;
  requestId: string;
  kind: VisualBibleRunKind;
  /** A redraft's bible name key (lower(trim(name))); null for a whole-cast draft. */
  targetNameKey: string | null;
  /** The story version whose bible the run reads (the story's current, completed version). */
  storyVersionId: string;
  episodeVersions: readonly PinnedEpisodeVersion[];
  direction: string | null;
  creditsCharged: number;
  provider: string;
  model: string;
  promptVersion: string;
  schemaVersion: string;
};

const RUN_COLUMNS =
  "id, story_id, user_id, kind, target_name_key, status, error_code, credits_charged, credits_refunded, created_at, updated_at" as const;

/** Another visual-bible run of the same story is processing (one at a time per story, all kinds). */
export const VISUAL_BIBLE_BUSY = Symbol("visual-bible-busy");

export type VisualBibleRepository = {
  /** Inserts the request; null when this user already submitted this requestId, VISUAL_BIBLE_BUSY when the story has a run in progress. */
  claimRun(request: NewVisualBibleRun): Promise<VisualBibleRunRow | null | typeof VISUAL_BIBLE_BUSY>;
  findByRequest(userId: string, requestId: string): Promise<VisualBibleRunRow | null>;
  findById(userId: string, id: string): Promise<VisualBibleRunRow | null>;
  /** Removes a request that never started (e.g. not enough credits). */
  deleteUnstarted(id: string): Promise<void>;
  /** processing → completed with the validated result. False if no longer processing. */
  markCompleted(
    id: string,
    result: { result: Json; model: string; inputTokens: number; outputTokens: number; latencyMs: number },
  ): Promise<boolean>;
  /** processing → failed. False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
  /** Interrupted (processing since before `staleBefore`) or failed-but-unrefunded runs. */
  findUnsettled(userId: string, staleBefore: Date): Promise<VisualBibleRunRow[]>;
  /** How many of this user's runs are processing and started at or after `since` (counted up to `cap`). */
  countProcessing(userId: string, since: Date, cap: number): Promise<number>;
};

export function createVisualBibleRepository(db: SupabaseClient<Database>): VisualBibleRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`visual bible repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  return {
    async claimRun(request) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .upsert(
          {
            user_id: request.userId,
            story_id: request.storyId,
            request_id: request.requestId,
            kind: request.kind,
            target_name_key: request.targetNameKey,
            story_version_id: request.storyVersionId,
            episode_versions: request.episodeVersions.map((pin) => ({
              episodeNumber: pin.episodeNumber,
              episodeId: pin.episodeId,
              episodeVersionId: pin.episodeVersionId,
            })),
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
        .select(RUN_COLUMNS);
      if (error) {
        // The one-processing-per-story unique index (not the request key, which is ignored above).
        if (error.code === "23505" && error.message?.includes("visual_bible_runs_one_processing_idx")) return VISUAL_BIBLE_BUSY;
        fail("claimRun", error);
      }
      return (data?.[0] as VisualBibleRunRow | undefined) ?? null;
    },

    async findByRequest(userId, requestId) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        // Read again after this request's own writes (its claim, the quota counters): never memoized.
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findByRequest", error);
      return (data as VisualBibleRunRow | null) ?? null;
    },

    async findById(userId, id) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .eq("id", id)
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findById", error);
      return (data as VisualBibleRunRow | null) ?? null;
    },

    async deleteUnstarted(id) {
      const { error } = await db.from("visual_bible_runs").delete().eq("id", id).eq("status", "processing");
      if (error) fail("deleteUnstarted", error);
    },

    async markCompleted(id, result) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .update({
          status: "completed",
          result: result.result,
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
        .from("visual_bible_runs")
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
        .from("visual_bible_runs")
        .update({ credits_refunded: true })
        .eq("id", id)
        .eq("status", "failed");
      if (error) fail("markRefunded", error);
    },

    async findUnsettled(userId, staleBefore) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .or(`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`)
        .limit(20);
      if (error) fail("findUnsettled", error);
      return (data as VisualBibleRunRow[] | null) ?? [];
    },

    async countProcessing(userId, since, cap) {
      // Bounded: at most `cap` ids (the unsettled index covers user + processing + updated_at).
      const { data, error } = await db
        .from("visual_bible_runs")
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
