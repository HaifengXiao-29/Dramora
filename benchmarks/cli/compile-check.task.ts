import { it } from "vitest";

import { liveProviders } from "@/benchmarks/cli/providers";
import { CHECKED_OPERATIONS, COMPILE_CHECKS_PATH, runCompileChecks, type CheckedOperation } from "@/benchmarks/compile-checks";
import { SUPPORTED_MODELS, type SupportedModel } from "@/lib/ai/config";

/**
 * `npm run bench:compile-check`: one max_tokens: 1 request per operation and
 * model with its provider schema; results go to benchmarks/compile-checks.json
 * (commit it — it is the record the pins and the runners rely on).
 * BENCH_COMPILE_OPERATIONS / BENCH_COMPILE_MODELS (comma-separated) narrow it,
 * e.g. the Script Doctor's three operations on Sonnet and Opus only.
 */
function pick<T extends string>(raw: string | undefined, allowed: readonly T[]): T[] | undefined {
  if (!raw?.trim()) return undefined;
  const values = raw.split(",").map((value) => value.trim());
  for (const value of values) if (!(allowed as readonly string[]).includes(value)) throw new Error(`Unknown value "${value}".`);
  return values as T[];
}

it("checks that the benchmark's provider schemas compile", async () => {
  const results = await runCompileChecks({
    providerFor: liveProviders(),
    path: COMPILE_CHECKS_PATH,
    now: () => new Date(),
    operations: pick(process.env.BENCH_COMPILE_OPERATIONS, Object.keys(CHECKED_OPERATIONS) as CheckedOperation[]),
    models: pick<SupportedModel>(process.env.BENCH_COMPILE_MODELS, SUPPORTED_MODELS),
  });
  for (const result of results) process.stdout.write(`${result.operation} on ${result.model}: ${result.result}${result.detail ? ` (${result.detail})` : ""}\n`);
});
