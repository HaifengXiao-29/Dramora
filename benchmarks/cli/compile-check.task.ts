import { writeFileSync } from "node:fs";

import { it } from "vitest";

import { costUsd } from "@/benchmarks/budget";
import { WORKSTREAMS, readBudgetPlan, workstreamBudget, workstreamTag, type Workstream } from "@/benchmarks/plans/budget-plan";
import { readSpend, runIdFor } from "@/benchmarks/runner";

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
  // Live calls: only within an approved next-stage workstream, and recorded in the spend ledger.
  const workstream = process.env.BENCH_WORKSTREAM?.trim() as Workstream | undefined;
  if (!workstream || !WORKSTREAMS.includes(workstream)) throw new Error("Set BENCH_WORKSTREAM (A, B, C or D): compile checks are live calls under the approved budget plan.");
  const granted = workstreamBudget(readBudgetPlan("benchmarks/plans/next-stage-budget.json"), workstream, "benchmarks/runs");
  if (granted.runBudgetUsd < 0.25) throw new Error("Not enough budget left for compile checks.");
  const results = await runCompileChecks({
    providerFor: liveProviders(),
    path: COMPILE_CHECKS_PATH,
    now: () => new Date(),
    operations: pick(process.env.BENCH_COMPILE_OPERATIONS, Object.keys(CHECKED_OPERATIONS) as CheckedOperation[]),
    models: pick<SupportedModel>(process.env.BENCH_COMPILE_MODELS, SUPPORTED_MODELS),
  });
  for (const result of results) process.stdout.write(`${result.operation} on ${result.model}: ${result.result}${result.detail ? ` (${result.detail})` : ""}\n`);
  // A refusal bills nothing; an accepted check bills its input. Unknown usage counts as 2,000 input tokens.
  const spent = results.reduce((sum, r) => sum + costUsd(r.model, r.usage ?? { inputTokens: r.result === "accepted" ? 2_000 : 0, outputTokens: r.result === "accepted" ? 1 : 0 }), 0);
  const ledger = readSpend("benchmarks/runs");
  ledger.runs[`${runIdFor(new Date(), "live")}-compile-check${workstreamTag(workstream)}`] = { spentUsd: spent, updatedAt: new Date().toISOString() };
  writeFileSync("benchmarks/runs/spend.json", `${JSON.stringify(ledger, null, 2)}\n`);
  process.stdout.write(`Recorded $${spent.toFixed(4)} in the spend ledger.\n`);
});
