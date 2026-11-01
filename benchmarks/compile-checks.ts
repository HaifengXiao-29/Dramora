import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { z } from "zod";

import { createAnthropicProvider } from "@/lib/ai/anthropic";
import { SUPPORTED_MODELS, type SupportedModel } from "@/lib/ai/config";
import type { AIOperationName } from "@/lib/ai/operations";
import { isAIError } from "@/lib/ai/errors";
import type { AIProvider } from "@/lib/ai/provider";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";

/**
 * The benchmark-only provider schemas (the judge, the Script Doctor's three)
 * are new, and Claude refuses a schema whose compiled grammar is too large
 * (review item R-13) — nothing predicts it. So the runners send an operation
 * nothing until a max_tokens: 1 check of the exact schema the adapter sends
 * was accepted on that model, recorded in benchmarks/compile-checks.json by
 * `npm run bench:compile-check` (a refusal costs nothing, an accepted check
 * only its input tokens).
 */

export const COMPILE_CHECKS_PATH = "benchmarks/compile-checks.json";

export type CompileCheck = {
  operation: string;
  sha256: string;
  model: SupportedModel;
  /** accepted = stopped at max_tokens (the grammar compiled); refused = HTTP 400; error = anything else. */
  result: "accepted" | "refused" | "error";
  /** Status and error type only, never a message. */
  detail: string | null;
  checkedAt: string;
  /** Tokens the check was billed for (an accepted check: its input and one output token). */
  usage?: { inputTokens: number; outputTokens: number };
};

type CompileChecksFile = { checks: CompileCheck[] };

/** The JSON schema the Anthropic adapter sends for `schema` — captured over a fake client, no network. */
export async function sentSchema(schema: z.ZodType): Promise<unknown> {
  let sent: unknown = null;
  const client = {
    messages: {
      create: async (body: { output_config: { format: { schema: unknown } } }) => {
        sent = body.output_config.format.schema;
        return {
          id: "msg_capture",
          type: "message",
          role: "assistant",
          model: "capture",
          content: [{ type: "text", text: "{}", citations: null }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        };
      },
    },
  } as unknown as NonNullable<Parameters<typeof createAnthropicProvider>[1]>;
  const provider = createAnthropicProvider({ provider: "anthropic", model: "capture", apiKey: "sk-ant-capture" }, client);
  await provider.generateStructured({ operation: "capture", system: "s", prompt: "p", schema, maxOutputTokens: 1, temperature: null, effort: "low", timeoutMs: 1_000 });
  return sent;
}

export async function schemaHash(schema: z.ZodType): Promise<string> {
  return createHash("sha256").update(JSON.stringify(await sentSchema(schema))).digest("hex");
}

/** The judge schema's hash as pinned in tests/ai-provider-schemas.test.ts (VERIFIED.judgeBenchmarkSeason). */
export const JUDGE_SCHEMA_SHA256 = "cb0de5a11e87aaf63795ca0d58d052002c9b9491788b6d650c811dad9cd7c771";

/**
 * Every benchmark-only operation and its schema hash as pinned in
 * tests/ai-provider-schemas.test.ts. A schema is used only while the newest
 * check of that exact hash on the model was accepted.
 */
export const CHECKED_OPERATIONS = {
  judgeBenchmarkSeason: JUDGE_SCHEMA_SHA256,
  detectContinuity: "d79ccf5d93c09eaf8bc1dd99007955a5fae9e9b30af4f3eea5d003f61054a22e",
  repairContinuity: "f0e262bc2b2a14c83f3bd57ea1d9a79ca5b9f453bf6bb8fc158900029933f66c",
  evaluateContinuity: "3cfab885e629288a3023efaaa68e8c14b2fa1f24c5ba8f9fbe6d757c7083a106",
  adjudicateContinuity: "1ba04ee1849c5716031f4d41b79e4e8e1c9b118e823b3cd572d2bac3324aa6b9",
} as const satisfies Partial<Record<AIOperationName, string>>;

export type CheckedOperation = keyof typeof CHECKED_OPERATIONS;

export function readCompileChecks(path: string): CompileCheck[] {
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as CompileChecksFile;
  return Array.isArray(parsed.checks) ? parsed.checks : [];
}

/** Whether `operation`'s schema, exactly as pinned, was accepted on `model` (its newest check). */
export function compileCheck(path: string, operation: CheckedOperation, model: SupportedModel): { ok: true } | { ok: false; reason: string } {
  const sha256 = CHECKED_OPERATIONS[operation];
  const latest = readCompileChecks(path)
    .filter((check) => check.operation === operation && check.sha256 === sha256 && check.model === model)
    .at(-1);
  if (!latest) return { ok: false, reason: `no compile check of ${operation} on ${model} (npm run bench:compile-check)` };
  if (latest.result !== "accepted") return { ok: false, reason: `${operation} was ${latest.result} on ${model}` };
  return { ok: true };
}

/** Whether the judge schema, exactly as pinned, was accepted on `model`. */
export function judgeCompileCheck(path: string, model: SupportedModel): { ok: true } | { ok: false; reason: string } {
  return compileCheck(path, "judgeBenchmarkSeason", model);
}

/**
 * Sends each operation's schema with max_tokens: 1 to each model and records
 * the results (a refusal is free; an accepted check bills only its input).
 */
export async function runCompileChecks(options: {
  providerFor: (model: SupportedModel) => AIProvider;
  path: string;
  now: () => Date;
  operations?: readonly CheckedOperation[];
  models?: readonly SupportedModel[];
}): Promise<CompileCheck[]> {
  const operations = options.operations ?? (Object.keys(CHECKED_OPERATIONS) as CheckedOperation[]);
  const results: CompileCheck[] = [];
  for (const operation of operations) {
    const schema = PROVIDER_SCHEMAS[operation];
    const sha256 = await schemaHash(schema);
    if (sha256 !== CHECKED_OPERATIONS[operation]) throw new Error(`${operation}'s schema changed: update its pin (tests/ai-provider-schemas.test.ts) and CHECKED_OPERATIONS first.`);
    for (const model of options.models ?? SUPPORTED_MODELS) {
      let result: CompileCheck["result"] = "accepted";
      let detail: string | null = null;
      let usage: CompileCheck["usage"];
      try {
        const answered = await options.providerFor(model).generateStructured({
          operation: "compile_check",
          system: "Compile check.",
          prompt: "Reply.",
          schema,
          maxOutputTokens: 1,
          temperature: null,
          effort: null,
          timeoutMs: 60_000,
        });
        usage = answered.usage;
      } catch (error) {
        if (isAIError(error) && error.usage) usage = error.usage;
        if (!(isAIError(error) && error.code === "OUTPUT_TOO_LONG")) {
          result = isAIError(error) && error.code === "REQUEST_REJECTED" ? "refused" : "error";
          detail = isAIError(error) ? [error.code, error.details?.status, error.details?.type].filter((part) => part !== undefined).join(" ") : "INTERNAL";
        }
      }
      results.push({ operation, sha256, model, result, detail, checkedAt: options.now().toISOString(), ...(usage ? { usage } : {}) });
    }
  }
  const file: CompileChecksFile = { checks: [...readCompileChecks(options.path), ...results] };
  writeFileSync(options.path, `${JSON.stringify(file, null, 2)}\n`);
  return results;
}
