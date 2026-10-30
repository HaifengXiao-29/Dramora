import { z } from "zod";

import { BudgetExhaustedError, BudgetGuard, ConcurrencyLimiter, costUsd, estimateTokens, worstCaseUsd } from "@/benchmarks/budget";
import type { SupportedModel } from "@/lib/ai/config";
import { isAIError, type AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS, type AIOperationName } from "@/lib/ai/operations";
import { generateValidated } from "@/lib/ai/paid-operation";
import type { AIProvider } from "@/lib/ai/provider";

/**
 * One benchmark request, end to end: reserve its worst case in the budget,
 * wait for a slot in the global concurrency limit, generate and validate
 * through the app's own generateValidated (the same retries, deadline and
 * validation as the product), settle the budget with the billed tokens, and
 * record what happened. Nothing is stored anywhere but the returned record.
 */

/** What can end a request: success, an AI failure, a refused budget or a bug. */
export type CallOutcome = "ok" | AIErrorCode | "BUDGET" | "INTERNAL";

/** A stage name: the season benchmark's (BenchStage) or the Script Doctor's ("detect", "repair", "verify", "evaluate"). */
export type StageName = string;

export type CallRecord = {
  datasetId: string;
  stage: StageName;
  /** Which episode, for scripts; null otherwise. */
  episode: number | null;
  model: SupportedModel;
  operation: AIOperationName;
  outcome: CallOutcome;
  /** Provider calls made (1 = no retry). */
  attempts: number;
  /** Each attempt's wall time, ms. */
  attemptMs: number[];
  /** From the first attempt to the validated answer or the failure, ms (queue time excluded). */
  totalMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** What was reserved before sending (the worst case), USD. */
  reservedUsd: number;
  estimatedInputTokens: number;
};

export type CallRequest<T> = {
  datasetId: string;
  stage: StageName;
  episode?: number | null;
  model: SupportedModel;
  operation: AIOperationName;
  system: string;
  prompt: string;
  schema: z.ZodType;
  validate: (output: unknown) => z.ZodSafeParseResult<T>;
};

export type CallResult<T> = { ok: true; output: T; record: CallRecord } | { ok: false; record: CallRecord };

export type EngineDeps = {
  providerFor: (model: SupportedModel) => AIProvider;
  budget: BudgetGuard;
  limiter: ConcurrencyLimiter;
  now: () => Date;
  /** Lower output caps per stage (never above the operation's own). */
  outputCaps: Partial<Record<StageName, number>>;
  /** Called once per finished request (the runner appends it to the spend ledger). */
  onRecord?: (record: CallRecord) => void;
};

/** Room for a retry's correction note and the provider's structured-output preamble. */
const INPUT_MARGIN_TOKENS = 600;

/** The input tokens a request may take: system prompt, prompt and output schema, rounded up. */
export function estimateRequestTokens(system: string, prompt: string, schema: z.ZodType): number {
  const schemaText = JSON.stringify(z.toJSONSchema(schema));
  return Math.ceil((estimateTokens(system) + estimateTokens(prompt) + estimateTokens(schemaText)) * 1.1) + INPUT_MARGIN_TOKENS;
}

export function operationConfig(operation: AIOperationName, cap: number | undefined) {
  const base = AI_OPERATIONS[operation];
  return { ...base, maxOutputTokens: cap ? Math.min(cap, base.maxOutputTokens) : base.maxOutputTokens };
}

export function createEngine(deps: EngineDeps) {
  async function call<T>(request: CallRequest<T>): Promise<CallResult<T>> {
    const config = operationConfig(request.operation, deps.outputCaps[request.stage]);
    const estimatedInputTokens = estimateRequestTokens(request.system, request.prompt, request.schema);
    const worst = worstCaseUsd(request.model, estimatedInputTokens, config.maxOutputTokens, config.maxAttempts);
    const record: CallRecord = {
      datasetId: request.datasetId,
      stage: request.stage,
      episode: request.episode ?? null,
      model: request.model,
      operation: request.operation,
      outcome: "BUDGET",
      attempts: 0,
      attemptMs: [],
      totalMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      reservedUsd: worst,
      estimatedInputTokens,
    };
    const finish = (result: CallResult<T>) => {
      deps.onRecord?.(result.record);
      return result;
    };

    return deps.limiter.run(async () => {
      // Reserved only once a slot is free, so requests waiting in line hold no budget.
      let reservation;
      try {
        reservation = deps.budget.reserve(worst);
      } catch (error) {
        if (error instanceof BudgetExhaustedError) return finish({ ok: false, record });
        throw error;
      }

      const provider = deps.providerFor(request.model);
      const measured: AIProvider = {
        name: provider.name,
        model: provider.model,
        async generateStructured(structured) {
          const startedAt = deps.now().getTime();
          record.attempts += 1;
          try {
            return await provider.generateStructured(structured);
          } finally {
            record.attemptMs.push(deps.now().getTime() - startedAt);
          }
        },
      };

      const startedAt = deps.now().getTime();
      let output: { value: T } | null = null;
      try {
        const result = await generateValidated({
          provider: measured,
          operation: request.operation,
          config,
          system: request.system,
          prompt: request.prompt,
          schema: request.schema,
          validate: request.validate,
          now: deps.now,
          logPrefix: "benchmark",
          logContext: { datasetId: request.datasetId, stage: request.stage },
        });
        Object.assign(record, { outcome: "ok", inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens });
        output = { value: result.output };
      } catch (error) {
        record.outcome = isAIError(error) ? error.code : "INTERNAL";
        const usage = isAIError(error) ? error.usage : undefined;
        if (usage) Object.assign(record, { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
      }
      record.totalMs = deps.now().getTime() - startedAt;
      // A crash after sending, with no usage known, may still have been billed: count its worst case.
      const unknown = record.outcome === "INTERNAL" && record.attempts > 0 && record.inputTokens === 0;
      record.costUsd = unknown ? worst : costUsd(request.model, record);
      deps.budget.settle(reservation, record.costUsd);
      return finish(output ? { ok: true, output: output.value, record } : { ok: false, record });
    });
  }

  return { call };
}

export type BenchEngine = ReturnType<typeof createEngine>;
