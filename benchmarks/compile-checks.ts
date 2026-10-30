import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { z } from "zod";

import { createAnthropicProvider } from "@/lib/ai/anthropic";
import { SUPPORTED_MODELS, type SupportedModel } from "@/lib/ai/config";
import { isAIError } from "@/lib/ai/errors";
import type { AIProvider } from "@/lib/ai/provider";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";

/**
 * The judge's provider schema (PROVIDER_SCHEMAS.judgeBenchmarkSeason) is new,
 * and Claude refuses a schema whose compiled grammar is too large (review item
 * R-13) — nothing predicts it. So the runner sends the judge nothing until a
 * max_tokens: 1 check of the exact schema the adapter sends was accepted on
 * the judge model, recorded in benchmarks/compile-checks.json by
 * `npm run bench:compile-check` (one tiny request per supported model; a
 * refusal costs nothing, an accepted check only its input tokens).
 */

export const COMPILE_CHECKS_PATH = "benchmarks/compile-checks.json";
export const JUDGE_OPERATION = "judgeBenchmarkSeason";

export type CompileCheck = {
  operation: string;
  sha256: string;
  model: SupportedModel;
  /** accepted = stopped at max_tokens (the grammar compiled); refused = HTTP 400; error = anything else. */
  result: "accepted" | "refused" | "error";
  /** Status and error type only, never a message. */
  detail: string | null;
  checkedAt: string;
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

export function readCompileChecks(path: string): CompileCheck[] {
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as CompileChecksFile;
  return Array.isArray(parsed.checks) ? parsed.checks : [];
}

/** Whether the judge schema, exactly as pinned, was accepted on `model`. */
export function judgeCompileCheck(path: string, model: SupportedModel): { ok: true } | { ok: false; reason: string } {
  const found = readCompileChecks(path).filter((check) => check.operation === JUDGE_OPERATION && check.sha256 === JUDGE_SCHEMA_SHA256 && check.model === model);
  const latest = found.at(-1);
  if (!latest) return { ok: false, reason: `no compile check of the judge schema on ${model} (npm run bench:compile-check)` };
  if (latest.result !== "accepted") return { ok: false, reason: `the judge schema was ${latest.result} on ${model}` };
  return { ok: true };
}

/** Sends the judge schema with max_tokens: 1 to every supported model and records each result. */
export async function runCompileChecks(options: { providerFor: (model: SupportedModel) => AIProvider; path: string; now: () => Date }): Promise<CompileCheck[]> {
  const schema = PROVIDER_SCHEMAS.judgeBenchmarkSeason;
  const sha256 = await schemaHash(schema);
  if (sha256 !== JUDGE_SCHEMA_SHA256) throw new Error("The judge schema changed: update its pin (tests/ai-provider-schemas.test.ts) and JUDGE_SCHEMA_SHA256 first.");
  const results: CompileCheck[] = [];
  for (const model of SUPPORTED_MODELS) {
    let result: CompileCheck["result"] = "accepted";
    let detail: string | null = null;
    try {
      await options.providerFor(model).generateStructured({
        operation: "compile_check",
        system: "Compile check.",
        prompt: "Reply.",
        schema,
        maxOutputTokens: 1,
        temperature: null,
        effort: null,
        timeoutMs: 60_000,
      });
    } catch (error) {
      if (isAIError(error) && error.code === "OUTPUT_TOO_LONG") {
        result = "accepted";
      } else {
        result = isAIError(error) && error.code === "REQUEST_REJECTED" ? "refused" : "error";
        detail = isAIError(error) ? [error.code, error.details?.status, error.details?.type].filter((part) => part !== undefined).join(" ") : "INTERNAL";
      }
    }
    results.push({ operation: JUDGE_OPERATION, sha256, model, result, detail, checkedAt: options.now().toISOString() });
  }
  const file: CompileChecksFile = { checks: [...readCompileChecks(options.path), ...results] };
  writeFileSync(options.path, `${JSON.stringify(file, null, 2)}\n`);
  return results;
}
