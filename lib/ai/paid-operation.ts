import "server-only";

import type { z } from "zod";

import { AIError, isAIError, type AIErrorCode, type AIErrorDetails, type AIUsage } from "@/lib/ai/errors";
import type { AIOperationConfig } from "@/lib/ai/operations";
import { INVALID_JSON_CORRECTION, buildSchemaCorrection, formatIssuePath, withCorrection } from "@/lib/ai/prompts/correction";
import type { AIProvider } from "@/lib/ai/provider";
import { isCreditError } from "@/lib/credits/errors";
import type { refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";

/**
 * Building blocks shared by every paid AI operation (Drama Analyzer, Story
 * Generator, Episode Generator):
 *
 * - generateValidated: generating with a bounded retry inside a time budget;
 *   a retry after rejected output carries a correction note.
 * - createSettlement: settling a failed run — record the failure first (a
 *   guarded transition, so a run that completed is never refunded), then
 *   refund through the credit service with the run's stable reference.
 * - repositoryError / ContentRejectedError: how the repositories report a
 *   write the database refused because of the content itself, so a result
 *   that can't be stored counts like invalid output (settleSaveFailure).
 * - createAIQuota: the per-user limits checked before a run is claimed, so a
 *   refused run is never charged or generated.
 *
 * Log events are "<prefix>.<event>", e.g. "analyzer.refund_failed".
 */

/** Failures worth one more attempt: the next one may well succeed. */
const RETRYABLE: ReadonlySet<AIErrorCode> = new Set(["INVALID_OUTPUT", "UNAVAILABLE"]);

/**
 * No retry with less time than this left in the budget — nor with less time
 * than the failed attempt took: the retry has to write about as much again,
 * and one cut off by the deadline costs tokens without a result.
 */
export const MIN_RETRY_MS = 45_000;

/**
 * Failures of the provider call itself (the request never produced an
 * answer): an outage, rate limiting, a rejected key/model/request or a
 * timeout. Logged at error level; the others (refusal, output too long or
 * invalid) are the model's answer to this request and are logged as warnings.
 */
const PROVIDER_FAILURES: ReadonlySet<AIErrorCode> = new Set([
  "NOT_CONFIGURED",
  "REQUEST_REJECTED",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "TIMEOUT",
]);

export type ValidatedGeneration<T> = {
  output: T;
  model: string;
  usage: AIUsage;
};

function addUsage(total: AIUsage | null, usage: AIUsage | undefined): AIUsage | null {
  if (!usage) return total;
  return {
    inputTokens: (total?.inputTokens ?? 0) + usage.inputTokens,
    outputTokens: (total?.outputTokens ?? 0) + usage.outputTokens,
  };
}

/** Log fields of a provider failure's safe diagnostics (status, error type, request id). */
function providerFields(details: AIErrorDetails | undefined) {
  return {
    ...(details?.status === undefined ? {} : { providerStatus: details.status }),
    ...(details?.type === undefined ? {} : { providerErrorType: details.type }),
    ...(details?.requestId === undefined ? {} : { providerRequestId: details.requestId }),
  };
}

/** Safe log fields of a failure: its provider diagnostics and token usage (never content). */
function failureFields(error: AIError, usage: AIUsage | null | undefined) {
  return {
    code: error.code,
    ...providerFields(error.details),
    ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
  };
}

/**
 * Ids that tie a run's log lines together, e.g. { analysisId, userId } — the
 * same keys as the tool's other lines (`<prefix>.failed`). Ids only.
 */
export type RunLogContext = Readonly<Record<string, string>>;

/**
 * Calls the provider and validates the result. Retries once on invalid output
 * or a transient provider failure, within the operation's time budget (so a
 * run ends well before the route's maxDuration). A retry after rejected
 * output adds a correction note (field paths and schema rules only) to the
 * prompt. Throws AIError on failure, carrying the tokens every attempt that
 * got an answer used (the provider billed them even though the run failed).
 *
 * `schema` is what the provider is constrained to; `validate` may be stricter
 * (e.g. an exact episode count) — output that fails it counts as invalid.
 * `logContext` (the run's id and the user id) goes on every log line, so a
 * provider failure's diagnostics can be matched to the run and the user.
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
  logContext?: RunLogContext;
}): Promise<ValidatedGeneration<T>> {
  const { provider, config, now, logPrefix, operation } = options;
  // Spread first on every line below, so the line's own fields always win.
  const ids = options.logContext ?? {};
  const deadline = now().getTime() + config.deadlineMs;
  /** Tokens of every answered attempt; null while no attempt got an answer. */
  let usage: AIUsage | null = null;
  let lastError: AIError | null = null;
  let correction: string | null = null;
  let lastAttemptMs = 0;
  let attempts = 0;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    const startedAt = now().getTime();
    const remainingMs = deadline - startedAt;
    if (attempt > 1 && remainingMs < Math.max(MIN_RETRY_MS, lastAttemptMs)) {
      logger.warn(`${logPrefix}.retry_skipped`, { ...ids, operation, attempt, remainingMs, lastAttemptMs });
      break;
    }
    attempts = attempt;

    let response;
    try {
      response = await provider.generateStructured({
        operation,
        system: options.system,
        prompt: withCorrection(options.prompt, correction),
        schema: options.schema,
        maxOutputTokens: config.maxOutputTokens,
        temperature: config.temperature,
        effort: config.effort,
        timeoutMs: Math.min(config.timeoutMs, remainingMs),
      });
    } catch (error) {
      // Anything but an AIError is a bug, not a provider failure: rethrow it as it is.
      if (!isAIError(error)) throw error;
      lastAttemptMs = now().getTime() - startedAt;
      usage = addUsage(usage, error.usage);
      lastError = error;
      if (!RETRYABLE.has(error.code)) break;
      // Unparseable output and transient failures get the same single retry as schema-invalid output.
      logger.warn(`${logPrefix}.attempt_failed`, { ...ids, operation, attempt, ...failureFields(error, error.usage) });
      correction = error.code === "INVALID_OUTPUT" ? INVALID_JSON_CORRECTION : null;
      continue;
    }
    lastAttemptMs = now().getTime() - startedAt;
    usage = addUsage(usage, response.usage);

    const parsed = options.validate(response.output);
    if (parsed.success) return { output: parsed.data, model: response.model, usage: usage ?? response.usage };

    // Field paths only — never log the content.
    logger.warn(`${logPrefix}.invalid_output`, {
      ...ids,
      operation,
      attempt,
      issues: parsed.error.issues.slice(0, 5).map((issue) => (issue.path.length ? formatIssuePath(issue.path) : issue.message)),
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
    });
    lastError = new AIError("INVALID_OUTPUT", "The model's output did not match the schema.");
    correction = buildSchemaCorrection(parsed.error.issues);
  }

  const base = lastError ?? new AIError("INVALID_OUTPUT", "No valid output.");
  const failure = usage ? base.withUsage(usage) : base;
  const level = PROVIDER_FAILURES.has(failure.code) ? "error" : "warn";
  logger[level](`${logPrefix}.generation_failed`, { ...ids, operation, attempts, ...failureFields(failure, usage) });
  throw failure;
}

// ------------------------------------------------------------------ saving

/**
 * Database error codes for a write refused because of the values it carried:
 * the same content is refused the same way every time, whatever the moment
 * (unlike an outage, a timeout or a lost race).
 *
 *   22P05     untranslatable character (U+0000 in text or jsonb)
 *   22021     character not in repertoire (invalid UTF-8)
 *   22P02     invalid text representation (e.g. a lone surrogate in jsonb)
 *   22001     value too long for its column
 *   23514     check violation (e.g. a size limit)
 *   PGRST102  PostgREST: invalid JSON body (e.g. a lone surrogate)
 */
export const CONTENT_REJECTION_CODES: ReadonlySet<string> = new Set(["22P05", "22021", "22P02", "22001", "23514", "PGRST102"]);

/** A repository write the database refused because of its content (CONTENT_REJECTION_CODES). */
export class ContentRejectedError extends Error {
  /** The database's error code. */
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "ContentRejectedError";
    this.code = code;
  }
}

/**
 * The error a repository throws for a failed database call — a
 * ContentRejectedError when the database refused the content itself. The
 * message names the call, the code and the database's message, never the
 * values (the error's details can quote the row).
 */
export function repositoryError(message: string, code: string | undefined): Error {
  return code !== undefined && CONTENT_REJECTION_CODES.has(code) ? new ContentRejectedError(message, code) : new Error(message);
}

// ------------------------------------------------------------------ settlement

/** What a failed run records: why, and what it cost the provider when that's known. */
export type RunFailure = {
  errorCode: string;
  refunded: boolean;
  latencyMs?: number;
  /** Tokens the provider billed for the run's answered attempts; absent when no answer arrived. */
  inputTokens?: number;
  outputTokens?: number;
};

/** The persistence a settlement needs: guarded transitions on the run's row. */
export type SettlementStore = {
  /** processing → failed (not yet refunded). False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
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
  /** Counts failed runs toward the user's daily failure budget (createAIQuota). */
  quota?: Pick<AIQuota, "recordFailure">;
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

  async function settle(
    userId: string,
    id: string,
    errorCode: string,
    claimedAt: string,
    latencyMs: number | undefined,
    usage: AIUsage | undefined,
    contentRejected: boolean,
    details: AIErrorDetails | undefined,
  ): Promise<boolean> {
    const tokens = usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {};
    let failed: boolean;
    try {
      failed = await store.markFailed(id, { errorCode, refunded: false, latencyMs, ...tokens });
    } catch (error) {
      logger.error(`${logPrefix}.mark_failed_failed`, { [logKey]: id, error });
      return false;
    }
    if (!failed) {
      logger.warn(`${logPrefix}.already_settled`, { [logKey]: id, errorCode });
      return false;
    }
    await options.quota?.recordFailure(userId, errorCode, { contentRejected });
    const refunded = await refund(userId, id, errorCode, "refund_failed", claimedAt);
    logger.warn(`${logPrefix}.failed`, {
      [logKey]: id,
      userId,
      errorCode,
      refunded,
      ...(contentRejected ? { contentRejected } : {}),
      ...(latencyMs === undefined ? {} : { latencyMs }),
      ...tokens,
      ...providerFields(details),
    });
    return true;
  }

  /**
   * Records the failure (with the tokens it used, when known), then refunds.
   * `details`: the provider failure's safe diagnostics (AIError.details), for
   * the `<prefix>.failed` line. Returns false when the row was no longer
   * processing (completed, or settled elsewhere) — nothing is refunded then.
   * Never throws: if the failure can't be recorded, the run stays processing
   * and the stale sweep fails and refunds it later.
   */
  function settleFailure(
    userId: string,
    id: string,
    errorCode: string,
    claimedAt: string,
    latencyMs?: number,
    usage?: AIUsage,
    details?: AIErrorDetails,
  ): Promise<boolean> {
    return settle(userId, id, errorCode, claimedAt, latencyMs, usage, false, details);
  }

  /**
   * Settles a run whose validated result wasn't saved (SAVE_FAILED: marked
   * failed, refunded — settleFailure), given what saving threw (null when it
   * updated no row). It counts toward the user's failure budget only when the
   * database refused the content itself (ContentRejectedError): output the
   * request may have provoked, retried for free otherwise. An outage, a
   * timeout or a run settled elsewhere never counts.
   */
  function settleSaveFailure(
    userId: string,
    id: string,
    saveError: unknown,
    claimedAt: string,
    latencyMs: number,
    usage: AIUsage,
  ): Promise<boolean> {
    return settle(userId, id, "SAVE_FAILED", claimedAt, latencyMs, usage, saveError instanceof ContentRejectedError, undefined);
  }

  return { refund, settleFailure, settleSaveFailure };
}

// ------------------------------------------------------------------ quota

/**
 * Why a new paid run was refused before anything was claimed or charged.
 * The tools' error modules have a code (and message) for each.
 */
export type AIQuotaRefusal = "RUNNING_LIMIT" | "FAILURE_LIMIT" | "ATTEMPT_LIMIT";

/** The per-user counters the quota uses (lib/rate-limit, keyed by user id). */
export type AIQuotaLimiter = {
  /** Whether the limit is used up (nothing counted). */
  isLimited(limit: "aiFailures", userId: string): Promise<boolean>;
  /** Counts one use if the limit allows it; false when it's used up. */
  consume(limit: "aiAttempts" | "aiFailures" | "episodeEdits", userId: string): Promise<boolean>;
};

export type AIQuotaDeps = {
  /**
   * The user's paid AI runs processing right now across every tool (runs
   * past their stale threshold excluded), counted up to `cap`.
   */
  countRunning(userId: string, cap: number): Promise<number>;
  limiter: AIQuotaLimiter;
  /** At most this many runs of one user at the same time (RATE_LIMITS.aiInFlight). */
  maxRunning: number;
};

/**
 * Failures that count toward the daily failure budget: those the request
 * itself can cause and that cost provider tokens — a refusal, output that's
 * too long or invalid even after the retry, a run that ran out of time (and a
 * result the database refused to store: recordFailure's `contentRejected`).
 * Outages, rate limiting, configuration problems and our own failures
 * (credits, saving, crashes, interruptions) don't: they'd pause users who did
 * nothing wrong.
 */
export const COUNTED_FAILURES: ReadonlySet<string> = new Set(["REFUSED", "OUTPUT_TOO_LONG", "INVALID_OUTPUT", "TIMEOUT"]);

/**
 * Per-user limits on paid AI runs, shared by every tool. Refunds mean
 * credits don't cap provider spend on failing runs, and a balance alone
 * would allow hundreds of runs at once; these do:
 *
 *   admit()   before a new run is claimed (replays never get here):
 *             refuses when the user already has maxRunning runs processing,
 *             when today's failure budget is used up, or when the hourly
 *             attempt limit is reached (otherwise counts the attempt).
 *   confirm() right after the claim, with the run's own row counted:
 *             refuses when concurrent requests got past admit() together, so
 *             the running limit holds under a burst (the claim is then undone).
 *   recordFailure()  a failed (refunded) run the request may have caused
 *             (COUNTED_FAILURES, or a result the database refused to store)
 *             uses one unit of the failure budget.
 *   admitEdit()      free screenplay edits per day (episodes).
 *
 * The counters fail open (lib/rate-limit) and so does counting the running
 * runs: an outage of the limiter must not lock users out.
 */
export function createAIQuota(deps: AIQuotaDeps) {
  async function running(userId: string): Promise<number> {
    try {
      return await deps.countRunning(userId, deps.maxRunning + 1);
    } catch (error) {
      logger.error("ai_quota.count_failed", { userId, error });
      return 0;
    }
  }

  function refused<R extends AIQuotaRefusal | "EDIT_LIMIT">(userId: string, reason: R): R {
    logger.warn("ai_quota.refused", { userId, reason });
    return reason;
  }

  return {
    async admit(userId: string): Promise<AIQuotaRefusal | null> {
      if ((await running(userId)) >= deps.maxRunning) return refused(userId, "RUNNING_LIMIT");
      if (await deps.limiter.isLimited("aiFailures", userId)) return refused(userId, "FAILURE_LIMIT");
      if (!(await deps.limiter.consume("aiAttempts", userId))) return refused(userId, "ATTEMPT_LIMIT");
      return null;
    },

    async confirm(userId: string): Promise<"RUNNING_LIMIT" | null> {
      if ((await running(userId)) > deps.maxRunning) return refused(userId, "RUNNING_LIMIT");
      return null;
    },

    /** `contentRejected`: the run's validated result was refused by the database (ContentRejectedError). */
    async recordFailure(userId: string, errorCode: string, options: { contentRejected?: boolean } = {}): Promise<void> {
      if (!options.contentRejected && !COUNTED_FAILURES.has(errorCode)) return;
      try {
        await deps.limiter.consume("aiFailures", userId);
      } catch (error) {
        logger.error("ai_quota.record_failure_failed", { userId, error });
      }
    },

    async admitEdit(userId: string): Promise<"EDIT_LIMIT" | null> {
      if (await deps.limiter.consume("episodeEdits", userId)) return null;
      return refused(userId, "EDIT_LIMIT");
    },
  };
}

export type AIQuota = ReturnType<typeof createAIQuota>;
