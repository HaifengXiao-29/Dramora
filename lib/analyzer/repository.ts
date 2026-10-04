import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure } from "@/lib/ai/paid-operation";

import type { SourceKind } from "@/lib/config/analyzer";
import type { Database, Json } from "@/types/database";

/**
 * drama_analyses persistence (service-role client). Users read their own
 * analyses through RLS (lib/db/analyses.ts); every write happens here, and
 * every state change is a guarded transition (processing → completed |
 * failed), so a late or repeated write can't overwrite a settled result.
 */

export type AnalysisRequestRow = {
  id: string;
  user_id: string;
  status: "processing" | "completed" | "failed";
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
};

export type NewAnalysisRequest = {
  userId: string;
  requestId: string;
  projectId: string | null;
  title: string;
  sourceKind: SourceKind;
  genre: string | null;
  sourceText: string;
  creditsCharged: number;
  provider: string;
  model: string;
  promptVersion: string;
  schemaVersion: string;
};

const ROW = "id, user_id, status, error_code, credits_charged, credits_refunded, created_at, updated_at" as const;

export type AnalyzerRepository = {
  /** Inserts the request; null when this user already submitted this requestId. */
  claimRequest(request: NewAnalysisRequest): Promise<AnalysisRequestRow | null>;
  findByRequest(userId: string, requestId: string): Promise<AnalysisRequestRow | null>;
  findById(userId: string, id: string): Promise<AnalysisRequestRow | null>;
  /** Removes a request that never started (e.g. not enough credits). */
  deleteUnstarted(id: string): Promise<void>;
  /** processing → completed. False if the row was no longer processing. */
  markCompleted(
    id: string,
    result: { analysis: Json; model: string; inputTokens: number; outputTokens: number; latencyMs: number },
  ): Promise<boolean>;
  /** processing → failed. False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
  /** Interrupted (processing since before `staleBefore`) or failed-but-unrefunded requests. */
  findUnsettled(userId: string, staleBefore: Date): Promise<AnalysisRequestRow[]>;
  /** How many of this user's analyses are processing and started at or after `since` (counted up to `cap`). */
  countProcessing(userId: string, since: Date, cap: number): Promise<number>;
  /** A completed analysis' stored result (unvalidated), or null. For other paid operations (stories). */
  findCompletedAnalysis(userId: string, id: string): Promise<unknown | null>;
};

export function createAnalyzerRepository(db: SupabaseClient<Database>): AnalyzerRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`analyzer repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  return {
    async claimRequest(request) {
      const { data, error } = await db
        .from("drama_analyses")
        .upsert(
          {
            user_id: request.userId,
            request_id: request.requestId,
            project_id: request.projectId,
            title: request.title,
            source_kind: request.sourceKind,
            genre: request.genre,
            source_text: request.sourceText,
            status: "processing",
            credits_charged: request.creditsCharged,
            provider: request.provider,
            model: request.model,
            prompt_version: request.promptVersion,
            schema_version: request.schemaVersion,
          },
          { onConflict: "user_id,request_id", ignoreDuplicates: true },
        )
        .select(ROW);
      if (error) fail("claimRequest", error);
      return (data?.[0] as AnalysisRequestRow | undefined) ?? null;
    },

    async findByRequest(userId, requestId) {
      const { data, error } = await db
        .from("drama_analyses")
        .select(ROW)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        // Read again after this request's own writes (its claim, the quota counters): never memoized.
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findByRequest", error);
      return (data as AnalysisRequestRow | null) ?? null;
    },

    async findById(userId, id) {
      const { data, error } = await db
        .from("drama_analyses")
        .select(ROW)
        .eq("user_id", userId)
        .eq("id", id)
        .maybeSingle();
      if (error) fail("findById", error);
      return (data as AnalysisRequestRow | null) ?? null;
    },

    async deleteUnstarted(id) {
      const { error } = await db.from("drama_analyses").delete().eq("id", id).eq("status", "processing");
      if (error) fail("deleteUnstarted", error);
    },

    async markCompleted(id, result) {
      const { data, error } = await db
        .from("drama_analyses")
        .update({
          status: "completed",
          analysis: result.analysis,
          model: result.model,
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
          latency_ms: result.latencyMs,
          completed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markCompleted", error);
      return (data?.length ?? 0) > 0;
    },

    async markFailed(id, failure) {
      const { data, error } = await db
        .from("drama_analyses")
        .update({
          status: "failed",
          error_code: failure.errorCode,
          credits_refunded: failure.refunded,
          latency_ms: failure.latencyMs,
          // What the provider billed for the failed run, when an answer arrived.
          ...(failure.inputTokens === undefined ? {} : { input_tokens: failure.inputTokens }),
          ...(failure.outputTokens === undefined ? {} : { output_tokens: failure.outputTokens }),
          completed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markFailed", error);
      return (data?.length ?? 0) > 0;
    },

    async markRefunded(id) {
      const { error } = await db
        .from("drama_analyses")
        .update({ credits_refunded: true })
        .eq("id", id)
        .eq("status", "failed");
      if (error) fail("markRefunded", error);
    },

    async findUnsettled(userId, staleBefore) {
      const { data, error } = await db
        .from("drama_analyses")
        .select(ROW)
        .eq("user_id", userId)
        .or(`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`)
        .limit(20);
      if (error) fail("findUnsettled", error);
      return (data as AnalysisRequestRow[] | null) ?? [];
    },

    async findCompletedAnalysis(userId, id) {
      const { data, error } = await db
        .from("drama_analyses")
        .select("analysis")
        .eq("user_id", userId)
        .eq("id", id)
        .eq("status", "completed")
        .maybeSingle();
      if (error) fail("findCompletedAnalysis", error);
      return data?.analysis ?? null;
    },

    async countProcessing(userId, since, cap) {
      // Bounded: at most `cap` ids (the unsettled index covers user + processing + updated_at).
      const { data, error } = await db
        .from("drama_analyses")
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
