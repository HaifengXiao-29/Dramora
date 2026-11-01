import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "vitest";

import { readBlindResults, readHumanLabels, renderBlindReport, summarizeBlind } from "@/benchmarks/continuity/blind";

/**
 * `BENCH_BLIND_RUN=<run id> npm run bench:blind:report` — re-renders a blind
 * run's report from its saved seasons (and human-labels.json, when present)
 * into report-rescored.md. No API call; the original report.md is never
 * overwritten.
 */
it("re-renders a blind run's report", () => {
  const runId = process.env.BENCH_BLIND_RUN?.trim();
  if (!runId) throw new Error("Set BENCH_BLIND_RUN to the blind run's id.");
  const dir = join(process.env.BENCH_OUT_DIR?.trim() || "benchmarks/runs", runId);
  const results = readBlindResults(dir);
  const spentUsd = results.reduce((sum, r) => sum + r.calls.reduce((s, c) => s + c.costUsd, 0), 0);
  writeFileSync(join(dir, "report-rescored.md"), renderBlindReport(summarizeBlind(results, readHumanLabels(dir)), { runId, spentUsd, budgetStopped: false, seasonsPlanned: results.length }));
  process.stdout.write(`\n${dir}/report-rescored.md\n`);
});
