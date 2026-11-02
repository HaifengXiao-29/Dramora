import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "vitest";

import type { SubjectResult } from "@/benchmarks/continuity/runner";
import { crossModelSummary, longContextSummary, renderCrossModel, renderLongContext } from "@/benchmarks/continuity/workstream-reports";

/**
 * Offline reports (no API call) into the run's directory; report.md stays as run.
 * - `BENCH_REPORT=cross-model BENCH_CONTINUITY_RUN=<B run> BENCH_BASELINE_RUN=<run with the other side>`
 *   → report-cross-model.md (cases: the B run's completed and not-run subjects).
 * - `BENCH_REPORT=long-context BENCH_CONTINUITY_RUN=<D run>` → report-long-context.md.
 */
function readResults(dir: string): SubjectResult[] {
  // A re-scored run's results (results-rescored.json) win over the subjects it saved as run.
  if (existsSync(join(dir, "results-rescored.json"))) return (JSON.parse(readFileSync(join(dir, "results-rescored.json"), "utf8")) as { results: SubjectResult[] }).results;
  return readdirSync(join(dir, "subjects")).map((name) => JSON.parse(readFileSync(join(dir, "subjects", name), "utf8")) as SubjectResult);
}

it("writes a workstream report", () => {
  const outDir = process.env.BENCH_OUT_DIR?.trim() || "benchmarks/runs";
  const kind = process.env.BENCH_REPORT?.trim();
  const run = process.env.BENCH_CONTINUITY_RUN?.trim();
  if (!run || (kind !== "cross-model" && kind !== "long-context")) throw new Error("Set BENCH_REPORT (cross-model | long-context) and BENCH_CONTINUITY_RUN.");
  const dir = join(outDir, run);
  const saved = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { summary: { spentUsd: number; config: { detector: string; evaluator: string; sourceRuns: string[] } }; results: SubjectResult[] };
  const results = readResults(dir);
  if (kind === "long-context") {
    writeFileSync(join(dir, "report-long-context.md"), renderLongContext(longContextSummary(results), { title: `Workstream D — long-context degradation — ${run}`, spentUsd: saved.summary.spentUsd, source: saved.summary.config.sourceRuns.join(", ") }));
    process.stdout.write(`\n${dir}/report-long-context.md\n`);
    return;
  }
  const baseline = process.env.BENCH_BASELINE_RUN?.trim();
  if (!baseline) throw new Error("Set BENCH_BASELINE_RUN to the run holding the other side.");
  const baseDir = join(outDir, baseline);
  const baseSaved = JSON.parse(readFileSync(join(baseDir, "results.json"), "utf8")) as { summary: { config: { detector: string; evaluator: string } } };
  const ids = results.filter((r) => r.kind === "case").map((r) => r.id).sort();
  const a = { label: "run 1", detector: baseSaved.summary.config.detector, evaluator: baseSaved.summary.config.evaluator, results: readResults(baseDir) };
  const b = { label: "B", detector: saved.summary.config.detector, evaluator: saved.summary.config.evaluator, results };
  writeFileSync(join(dir, "report-cross-model.md"), renderCrossModel(a, b, crossModelSummary(a, b, ids), { title: `Workstream B — cross-model — ${baseline} vs ${run}`, spentUsd: saved.summary.spentUsd }));
  process.stdout.write(`\n${dir}/report-cross-model.md\n`);
});
