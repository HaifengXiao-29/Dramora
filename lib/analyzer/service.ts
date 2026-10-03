import "server-only";

import { getAIProvider } from "@/lib/ai";
import { isAIError } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { createSettlement, generateValidated } from "@/lib/ai/paid-operation";
import { ANALYZER_SYSTEM_PROMPT, buildAnalyzerPrompt } from "@/lib/ai/prompts/analyze-drama";
import type { AIProvider } from "@/lib/ai/provider";
import { dramaAnalysisSchema, parseDramaAnalysis, type DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { AnalyzerError, type AnalysisFailureCode } from "@/lib/analyzer/errors";
import { createAnalyzerRepository, type AnalyzerRepository } from "@/lib/analyzer/repository";
import { ANALYSIS_STALE_AFTER_MS, type SourceKind } from "@/lib/config/analyzer";
import { isCreditError } from "@/lib/credits/errors";
import { deductCredits, refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

/**
 * Drama Analyzer service — runs one paid AI operation safely:
 *
 *   claim the request (unique per user + requestId: a retry or double submit
 *   finds the existing analysis instead of charging again)
 *     → deduct credits (reference "analysis:{id}", server-controlled cost)
 *     → generate with the configured provider (one retry if the output is
 *       invalid or the provider failed transiently, within a time budget)
 *     → validate with the schema → save as completed
 *   on any failure → mark failed (guarded: only a run still processing)
 *     → refund (idempotent by reference) → mark refunded
 *
 * A request that was interrupted mid-way (process crash) stays "processing";
 * settleUnfinished() fails and refunds it later, as it does a refund that
 * didn't go through. Credits only ever move through the credit service.
 * The generation and settlement steps are shared with other paid AI
 * operations (lib/ai/paid-operation.ts).
 */

const OPERATION = AI_OPERATIONS.analyzeDrama;

export type AnalyzeRequest = {
  userId: string;
  requestId: string;
  projectId: string | null;
  title: string;
  sourceKind: SourceKind;
  genre: string | null;
  sourceText: string;
};

export type AnalyzeOutcome = {
  analysisId: string;
  status: "processing" | "completed" | "failed";
  /** True when this request had already been submitted (nothing was charged again). */
  replayed: boolean;
};

export type AnalyzerDeps = {
  provider: () => AIProvider | null;
  repo: AnalyzerRepository;
  deductCredits: typeof deductCredits;
  refundCredits: typeof refundCredits;
  now: () => Date;
};

const creditReference = (analysisId: string) => `analysis:${analysisId}`;

export function createAnalyzerService(deps: AnalyzerDeps) {
  const { repo } = deps;
  const { refund, settleFailure } = createSettlement({
    store: repo,
    refundCredits: deps.refundCredits,
    reference: creditReference,
    description: "Refund: drama analysis did not complete",
    idKey: "analysis_id",
    logKey: "analysisId",
    logPrefix: "analyzer",
    now: deps.now,
    chargeSettledAfterMs: ANALYSIS_STALE_AFTER_MS,
  });

  /** Calls the provider and validates the result (bounded retry, time budget). */
  function generate(provider: AIProvider, request: AnalyzeRequest) {
    return generateValidated<DramaAnalysis>({
      provider,
      operation: "analyzeDrama",
      config: OPERATION,
      system: ANALYZER_SYSTEM_PROMPT,
      prompt: buildAnalyzerPrompt({
        title: request.title,
        sourceKind: request.sourceKind,
        genre: request.genre,
        sourceText: request.sourceText,
      }),
      schema: dramaAnalysisSchema,
      validate: parseDramaAnalysis,
      now: deps.now,
      logPrefix: "analyzer",
    });
  }

  /**
   * Fails and refunds this user's interrupted analyses, and retries refunds
   * that didn't go through. Safe to call any time (idempotent).
   */
  async function settleUnfinished(userId: string): Promise<void> {
    const staleBefore = new Date(deps.now().getTime() - ANALYSIS_STALE_AFTER_MS);
    let rows;
    try {
      rows = await repo.findUnsettled(userId, staleBefore);
    } catch (error) {
      logger.error("analyzer.settle_lookup_failed", { userId, error });
      return;
    }
    for (const row of rows) {
      if (row.status === "processing") await settleFailure(userId, row.id, "INTERRUPTED", row.created_at);
      else await refund(userId, row.id, row.error_code ?? "unknown", "settle_refund_failed", row.created_at);
    }
  }

  async function analyze(request: AnalyzeRequest): Promise<AnalyzeOutcome> {
    const provider = deps.provider();
    if (!provider) throw new AnalyzerError("ANALYZER_UNAVAILABLE");

    await settleUnfinished(request.userId);

    const claimed = await repo.claimRequest({
      userId: request.userId,
      requestId: request.requestId,
      projectId: request.projectId,
      title: request.title,
      sourceKind: request.sourceKind,
      genre: request.genre,
      sourceText: request.sourceText,
      creditsCharged: OPERATION.creditCost,
      provider: provider.name,
      model: provider.model,
      promptVersion: OPERATION.promptVersion,
      schemaVersion: OPERATION.schemaVersion,
    });

    if (!claimed) {
      // Same submission again (double click, retry, refresh): no second charge.
      const existing = await repo.findByRequest(request.userId, request.requestId);
      if (!existing) throw new AnalyzerError("ANALYSIS_FAILED");
      logger.info("analyzer.replayed", { analysisId: existing.id, status: existing.status });
      return { analysisId: existing.id, status: existing.status, replayed: true };
    }

    const analysisId = claimed.id;
    const claimedAt = claimed.created_at;
    try {
      await deps.deductCredits({
        userId: request.userId,
        amount: OPERATION.creditCost,
        referenceId: creditReference(analysisId),
        type: "generation",
        description: "Drama analysis",
        metadata: { analysis_id: analysisId, operation: "analyze_drama" },
      });
    } catch (error) {
      if (isCreditError(error) && error.code === "INSUFFICIENT_CREDITS") {
        await repo.deleteUnstarted(analysisId).catch((deleteError: unknown) => {
          logger.error("analyzer.delete_unstarted_failed", { analysisId, error: deleteError });
        });
        throw new AnalyzerError("INSUFFICIENT_CREDITS");
      }
      logger.error("analyzer.charge_failed", { analysisId, error });
      await settleFailure(request.userId, analysisId, "CREDITS_FAILED", claimedAt);
      throw new AnalyzerError("ANALYSIS_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let result: Awaited<ReturnType<typeof generate>>;
    try {
      result = await generate(provider, request);
    } catch (error) {
      const code: AnalysisFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("analyzer.generate_crashed", { analysisId, error });
      await settleFailure(request.userId, analysisId, code, claimedAt, deps.now().getTime() - startedAt);
      throw new AnalyzerError(code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "ANALYZER_BUSY" : "ANALYSIS_FAILED", {
        cause: error,
      });
    }

    const latencyMs = deps.now().getTime() - startedAt;
    let saved = false;
    try {
      saved = await repo.markCompleted(analysisId, {
        analysis: result.output as unknown as Json,
        model: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        latencyMs,
      });
    } catch (error) {
      logger.error("analyzer.save_failed", { analysisId, error });
    }
    if (!saved) {
      // The user didn't get a result, so they don't pay for it — unless the
      // save did go through and only its response was lost.
      const settled = await settleFailure(request.userId, analysisId, "SAVE_FAILED", claimedAt, latencyMs);
      if (!settled) {
        const row = await repo.findById(request.userId, analysisId).catch(() => null);
        if (row?.status === "completed") return { analysisId, status: "completed", replayed: false };
      }
      throw new AnalyzerError("ANALYSIS_FAILED");
    }

    logger.info("analyzer.completed", {
      analysisId,
      userId: request.userId,
      provider: provider.name,
      model: result.model,
      credits: OPERATION.creditCost,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      latencyMs,
    });
    return { analysisId, status: "completed", replayed: false };
  }

  return { analyze, settleUnfinished };
}

export type AnalyzerService = ReturnType<typeof createAnalyzerService>;

let defaultService: AnalyzerService | null = null;

/** The production analyzer: configured AI provider, service-role DB, credit service. */
export function getAnalyzerService(): AnalyzerService {
  if (!defaultService) {
    defaultService = createAnalyzerService({
      provider: getAIProvider,
      repo: createAnalyzerRepository(createAdminClient()),
      deductCredits,
      refundCredits,
      now: () => new Date(),
    });
  }
  return defaultService;
}
