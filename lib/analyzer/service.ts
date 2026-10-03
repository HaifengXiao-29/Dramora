import "server-only";

import { getAIProvider } from "@/lib/ai";
import { AIError, isAIError, type AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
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
 */

const OPERATION = AI_OPERATIONS.analyzeDrama;

/** Failures worth one more attempt: the next one may well succeed. */
const RETRYABLE: ReadonlySet<AIErrorCode> = new Set(["INVALID_OUTPUT", "UNAVAILABLE"]);

/** No retry with less time than this left in the budget. */
const MIN_ATTEMPT_MS = 20_000;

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

  /**
   * Refunds a failed analysis (idempotent by reference) and marks it
   * refunded. Never throws: a refund that didn't go through stays pending
   * (failed, not refunded) and settleUnfinished() retries it.
   */
  async function refund(userId: string, analysisId: string, reason: string, failureEvent: string): Promise<boolean> {
    try {
      await deps.refundCredits({
        userId,
        referenceId: creditReference(analysisId),
        description: "Refund: drama analysis did not complete",
        metadata: { analysis_id: analysisId, reason },
      });
    } catch (error) {
      // No charge to refund (it never went through) counts as settled.
      if (!(isCreditError(error) && error.code === "REFUND_NOT_ALLOWED")) {
        logger.error(failureEvent, { analysisId, error });
        return false;
      }
    }
    try {
      await repo.markRefunded(analysisId);
    } catch (error) {
      // The credits are back; the flag is set again on the next settle (the refund is idempotent).
      logger.error("analyzer.mark_refunded_failed", { analysisId, error });
    }
    return true;
  }

  /**
   * Records the failure, then refunds. The guarded processing → failed
   * transition comes first, so a run that did complete (or was settled
   * elsewhere) is never refunded. Returns false when the row was no longer
   * processing. Never throws.
   */
  async function settleFailure(
    userId: string,
    analysisId: string,
    errorCode: AnalysisFailureCode,
    latencyMs?: number,
  ): Promise<boolean> {
    let failed: boolean;
    try {
      failed = await repo.markFailed(analysisId, { errorCode, refunded: false, latencyMs });
    } catch (error) {
      // Still processing: settleUnfinished() fails and refunds it once it's stale.
      logger.error("analyzer.mark_failed_failed", { analysisId, error });
      return false;
    }
    if (!failed) {
      logger.warn("analyzer.already_settled", { analysisId, errorCode });
      return false;
    }
    const refunded = await refund(userId, analysisId, errorCode, "analyzer.refund_failed");
    logger.warn("analyzer.failed", { analysisId, errorCode, refunded });
    return true;
  }

  /**
   * Calls the provider and validates the result. Retries once on invalid
   * output or a transient provider failure, within the operation's time
   * budget (so a run ends well before the page's maxDuration).
   */
  async function generate(provider: AIProvider, request: AnalyzeRequest) {
    const prompt = buildAnalyzerPrompt({
      title: request.title,
      sourceKind: request.sourceKind,
      genre: request.genre,
      sourceText: request.sourceText,
    });
    const usage = { inputTokens: 0, outputTokens: 0 };
    const deadline = deps.now().getTime() + OPERATION.deadlineMs;
    let lastError: AIError | null = null;

    for (let attempt = 1; attempt <= OPERATION.maxAttempts; attempt++) {
      const remainingMs = deadline - deps.now().getTime();
      if (attempt > 1 && remainingMs < MIN_ATTEMPT_MS) break;

      let response;
      try {
        response = await provider.generateStructured({
          operation: "analyzeDrama",
          system: ANALYZER_SYSTEM_PROMPT,
          prompt,
          schema: dramaAnalysisSchema,
          maxOutputTokens: OPERATION.maxOutputTokens,
          temperature: OPERATION.temperature,
          effort: OPERATION.effort,
          timeoutMs: Math.min(OPERATION.timeoutMs, remainingMs),
        });
      } catch (error) {
        // Unparseable output and transient failures get the same single retry as schema-invalid output.
        if (isAIError(error) && RETRYABLE.has(error.code)) {
          logger.warn("analyzer.attempt_failed", { attempt, code: error.code });
          lastError = error;
          continue;
        }
        throw error;
      }
      usage.inputTokens += response.usage.inputTokens;
      usage.outputTokens += response.usage.outputTokens;

      const parsed = parseDramaAnalysis(response.output);
      if (parsed.success) return { analysis: parsed.data, model: response.model, usage };

      // Field paths only — never log the content.
      logger.warn("analyzer.invalid_output", {
        attempt,
        issues: parsed.error.issues.slice(0, 5).map((issue) => issue.path.join(".")),
      });
      lastError = new AIError("INVALID_OUTPUT", "The model's output did not match the analysis schema.");
    }
    throw lastError ?? new AIError("INVALID_OUTPUT", "No valid output.");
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
      if (row.status === "processing") await settleFailure(userId, row.id, "INTERRUPTED");
      else await refund(userId, row.id, row.error_code ?? "unknown", "analyzer.settle_refund_failed");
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
      await settleFailure(request.userId, analysisId, "CREDITS_FAILED");
      throw new AnalyzerError("ANALYSIS_FAILED", { cause: error });
    }

    const startedAt = deps.now().getTime();
    let result: { analysis: DramaAnalysis; model: string; usage: { inputTokens: number; outputTokens: number } };
    try {
      result = await generate(provider, request);
    } catch (error) {
      const code: AnalysisFailureCode = isAIError(error) ? error.code : "INTERNAL";
      if (!isAIError(error)) logger.error("analyzer.generate_crashed", { analysisId, error });
      await settleFailure(request.userId, analysisId, code, deps.now().getTime() - startedAt);
      throw new AnalyzerError(code === "RATE_LIMITED" || code === "UNAVAILABLE" ? "ANALYZER_BUSY" : "ANALYSIS_FAILED", {
        cause: error,
      });
    }

    const latencyMs = deps.now().getTime() - startedAt;
    let saved = false;
    try {
      saved = await repo.markCompleted(analysisId, {
        analysis: result.analysis as unknown as Json,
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
      const settled = await settleFailure(request.userId, analysisId, "SAVE_FAILED", latencyMs);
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
