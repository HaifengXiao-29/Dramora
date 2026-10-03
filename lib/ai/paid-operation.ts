import "server-only";

import type { z } from "zod";

import { AIError, isAIError, type AIErrorCode } from "@/lib/ai/errors";
import type { AIOperationConfig } from "@/lib/ai/operations";
import type { AIProvider } from "@/lib/ai/provider";
import { isCreditError } from "@/lib/credits/errors";
import type { refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";

/**
 * Building blocks shared by every paid AI operation (Drama Analyzer, Story
 * Generator): generating with a bounded retry inside a time budget, and
 * settling a failed run — record the failure first (a guarded transition, so a
 * run that completed is never refunded), then refund through the credit
 * service with the run's stable reference.
 *
 * Log events are "<prefix>.<event>", e.g. "analyzer.refund_failed".
 */

/** Failures worth one more attempt: the next one may well succeed. */
const RETRYABLE: ReadonlySet<AIErrorCode> = new Set(["INVALID_OUTPUT", "UNAVAILABLE"]);

/** No retry with less time than this left in the budget. */
const MIN_ATTEMPT_MS = 20_000;

export type ValidatedGeneration<T> = {
  output: T;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
};

/**
 * Calls the provider and validates the result. Retries once on invalid output
 * or a transient provider failure, within the operation's time budget (so a
 * run ends well before the route's maxDuration). Throws AIError on failure.
 *
 * `schema` is what the provider is constrained to; `validate` may be stricter
 * (e.g. an exact episode count) — output that fails it counts as invalid.
 */
export async function generateValidated<T>(options: {
  provider: AIProvider;
  operation: string;
  config: AIOperationConfig;
  system: string;
  prompt: string;
  schema: z.ZodType;
  validate: (output: unknown) => z.ZodSafeParseResult<T>;
  now: () => Date;
  logPrefix: string;
}): Promise<ValidatedGeneration<T>> {
  const { provider, config, now, logPrefix } = options;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const deadline = now().getTime() + config.deadlineMs;
  let lastError: AIError | null = null;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    const remainingMs = deadline - now().getTime();
    if (attempt > 1 && remainingMs < MIN_ATTEMPT_MS) break;

    let response;
    try {
      response = await provider.generateStructured({
        operation: options.operation,
        system: options.system,
        prompt: options.prompt,
        schema: options.schema,
        maxOutputTokens: config.maxOutputTokens,
        temperature: config.temperature,
        effort: config.effort,
        timeoutMs: Math.min(config.timeoutMs, remainingMs),
      });
    } catch (error) {
      // Unparseable output and transient failures get the same single retry as schema-invalid output.
      if (isAIError(error) && RETRYABLE.has(error.code)) {
        logger.warn(`${logPrefix}.attempt_failed`, { attempt, code: error.code });
        lastError = error;
        continue;
      }
      throw error;
    }
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;

    const parsed = options.validate(response.output);
    if (parsed.success) return { output: parsed.data, model: response.model, usage };

    // Field paths only — never log the content.
    logger.warn(`${logPrefix}.invalid_output`, {
      attempt,
      issues: parsed.error.issues.slice(0, 5).map((issue) => issue.path.join(".") || issue.message),
    });
    lastError = new AIError("INVALID_OUTPUT", "The model's output did not match the schema.");
  }
  throw lastError ?? new AIError("INVALID_OUTPUT", "No valid output.");
}

/** The persistence a settlement needs: guarded transitions on the run's row. */
export type SettlementStore = {
  /** processing → failed (not yet refunded). False if the row was no longer processing. */
  markFailed(id: string, failure: { errorCode: string; refunded: boolean; latencyMs?: number }): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
};

export function createSettlement(options: {
  store: SettlementStore;
  refundCredits: typeof refundCredits;
  /** The credit reference the run was charged with, e.g. "analysis:{id}". */
  reference: (id: string) => string;
  /** Ledger description of the refund. */
  description: string;
  /** Ledger metadata key holding the run id, e.g. "analysis_id". */
  idKey: string;
  /** Log field holding the run id, e.g. "analysisId". */
  logKey: string;
  logPrefix: string;
  now: () => Date;
  /**
   * "No charge to refund" is final only for runs claimed at least this long
   * ago (the operation's stale threshold, beyond any route's maxDuration): a
   * charge request that failed ambiguously may still be landing until then.
   */
  chargeSettledAfterMs: number;
}) {
  const { store, logPrefix, logKey } = options;

  /**
   * Refunds a failed run (idempotent by reference) and marks it refunded.
   * Never throws: a refund that didn't go through stays pending (failed, not
   * refunded) for the next settle to retry. True when settled.
   */
  async function refund(
    userId: string,
    id: string,
    reason: string,
    failureEvent: string,
    claimedAt: string,
  ): Promise<boolean> {
    try {
      await options.refundCredits({
        userId,
        referenceId: options.reference(id),
        description: options.description,
        metadata: { [options.idKey]: id, reason },
      });
    } catch (error) {
      if (!(isCreditError(error) && error.code === "REFUND_NOT_ALLOWED")) {
        logger.error(`${logPrefix}.${failureEvent}`, { [logKey]: id, error });
        return false;
      }
      // No charge to refund: it never went through — unless it's still landing.
      const ageMs = options.now().getTime() - Date.parse(claimedAt);
      if (!(ageMs >= options.chargeSettledAfterMs)) {
        logger.info(`${logPrefix}.refund_deferred`, { [logKey]: id });
        return false;
      }
    }
    try {
      await store.markRefunded(id);
    } catch (error) {
      // The credits are back; the flag is set again on the next settle (the refund is idempotent).
      logger.error(`${logPrefix}.mark_refunded_failed`, { [logKey]: id, error });
    }
    return true;
  }

  /**
   * Records the failure, then refunds. Returns false when the row was no
   * longer processing (completed, or settled elsewhere) — nothing is refunded
   * then. Never throws: if the failure can't be recorded, the run stays
   * processing and the stale sweep fails and refunds it later.
   */
  async function settleFailure(
    userId: string,
    id: string,
    errorCode: string,
    claimedAt: string,
    latencyMs?: number,
  ): Promise<boolean> {
    let failed: boolean;
    try {
      failed = await store.markFailed(id, { errorCode, refunded: false, latencyMs });
    } catch (error) {
      logger.error(`${logPrefix}.mark_failed_failed`, { [logKey]: id, error });
      return false;
    }
    if (!failed) {
      logger.warn(`${logPrefix}.already_settled`, { [logKey]: id, errorCode });
      return false;
    }
    const refunded = await refund(userId, id, errorCode, "refund_failed", claimedAt);
    logger.warn(`${logPrefix}.failed`, { [logKey]: id, errorCode, refunded });
    return true;
  }

  return { refund, settleFailure };
}
