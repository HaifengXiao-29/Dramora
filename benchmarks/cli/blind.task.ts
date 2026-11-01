import { it } from "vitest";

import { liveProviders } from "@/benchmarks/cli/providers";
import { COMPILE_CHECKS_PATH, compileCheck } from "@/benchmarks/compile-checks";
import { DEFAULT_BLIND_CONFIG, runBlind } from "@/benchmarks/continuity/blind";

/**
 * `BENCH_SOURCE_RUNS=<generation run> npm run bench:blind:live` — the blind
 * natural-script benchmark (workstream A). Live only, after the PO approved
 * the budget plan; the dry run is `npm run bench:next-stage:dry`.
 */
it("runs the blind natural-script benchmark", async () => {
  const sourceRuns = process.env.BENCH_SOURCE_RUNS?.split(",").map((run) => run.trim()).filter(Boolean) ?? [];
  if (sourceRuns.length === 0) throw new Error("Set BENCH_SOURCE_RUNS to the run(s) holding the unseen seasons.");
  const run = await runBlind(
    { ...DEFAULT_BLIND_CONFIG, sourceRuns },
    {
      providerFor: liveProviders(),
      gate: (operation, model) => compileCheck(COMPILE_CHECKS_PATH, operation, model),
      now: () => new Date(),
      log: (line) => process.stdout.write(`${line}\n`),
    },
  );
  process.stdout.write(`\nBlind run ${run.runId} → ${run.dir}/report.md — spent $${run.spentUsd.toFixed(4)}.\n`);
});
