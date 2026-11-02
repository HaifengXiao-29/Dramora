import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "vitest";

import { liveProviders } from "@/benchmarks/cli/providers";
import { COMPILE_CHECKS_PATH, compileCheck } from "@/benchmarks/compile-checks";
import { renderDryRun, renderRunReport } from "@/benchmarks/continuity/report";
import { DEFAULT_CONTINUITY_CONFIG, estimateSubject, loadSubjects, runContinuity, type ContinuityConfig } from "@/benchmarks/continuity/runner";
import { WORKSTREAMS } from "@/benchmarks/plans/budget-plan";
import { readSpend, runIdFor, totalSpent } from "@/benchmarks/runner";
import { SUPPORTED_MODELS } from "@/lib/ai/config";

/**
 * `npm run bench:continuity:dry` (estimate and coverage, no API call) and
 * `npm run bench:continuity:live` (real Claude calls within the budget; only
 * after the PO approved the dry run). Settings: benchmarks/continuity/README.md.
 */
function number(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Expected a number from ${min} to ${max}, got "${raw}".`);
  return value;
}

function pick<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T, name: string): T {
  if (!raw?.trim()) return fallback;
  if (!(allowed as readonly string[]).includes(raw.trim())) throw new Error(`${name}: expected one of ${allowed.join(", ")}.`);
  return raw.trim() as T;
}

function configFromEnv(env: NodeJS.ProcessEnv): ContinuityConfig {
  const d = DEFAULT_CONTINUITY_CONFIG;
  const detector = pick(env.BENCH_DETECTOR, SUPPORTED_MODELS, d.detector, "BENCH_DETECTOR");
  return {
    ...d,
    detector,
    repairer: pick(env.BENCH_REPAIRER, SUPPORTED_MODELS, detector, "BENCH_REPAIRER"),
    evaluator: pick(env.BENCH_EVALUATOR, SUPPORTED_MODELS, d.evaluator, "BENCH_EVALUATOR"),
    repair: env.BENCH_REPAIR?.trim() !== "false",
    evaluation: pick(env.BENCH_EVALUATION, ["planned", "failures", "all", "none"] as const, d.evaluation, "BENCH_EVALUATION"),
    workstream: env.BENCH_WORKSTREAM?.trim() ? pick(env.BENCH_WORKSTREAM, WORKSTREAMS, "A", "BENCH_WORKSTREAM") : null,
    caseSource: pick(env.BENCH_CASES, ["seeded", "adversarial", "adversarial_ambiguous_v2", "long_context", "long_context_planted"] as const, d.caseSource, "BENCH_CASES"),
    sourceRuns: env.BENCH_SOURCE_RUNS?.trim() ? env.BENCH_SOURCE_RUNS.split(",").map((run) => run.trim()) : d.sourceRuns,
    dryRun: env.BENCH_LIVE?.trim() !== "true",
    runBudgetUsd: number(env.BENCH_RUN_BUDGET_USD, d.runBudgetUsd, 0, 80),
    hardCapUsd: number(env.BENCH_HARD_CAP_USD, d.hardCapUsd, 0, 1000),
    concurrency: Math.floor(number(env.BENCH_CONCURRENCY, d.concurrency, 1, 6)),
    maxRound: env.BENCH_MAX_ROUND?.trim() ? Math.floor(number(env.BENCH_MAX_ROUND, 1, 1, 100)) : null,
    outDir: env.BENCH_OUT_DIR?.trim() || d.outDir,
    only: env.BENCH_SUBJECTS?.trim() ? env.BENCH_SUBJECTS.split(",").map((id) => id.trim()).filter(Boolean) : null,
    naturalBaselineDir: env.BENCH_NATURAL_BASELINE?.trim() ? join(env.BENCH_OUT_DIR?.trim() || d.outDir, env.BENCH_NATURAL_BASELINE.trim()) : null,
  };
}

it("runs the Script Doctor benchmark", async () => {
  const config = configFromEnv(process.env);
  const now = () => new Date();
  const gate = (operation: "detectContinuity" | "repairContinuity" | "evaluateContinuity", model: Parameters<typeof compileCheck>[2]) => compileCheck(COMPILE_CHECKS_PATH, operation, model);

  if (config.dryRun) {
    const { catalog, subjects } = loadSubjects(config);
    const estimates = subjects.map((subject) => estimateSubject(subject, config));
    const spentBeforeUsd = totalSpent(readSpend(config.outDir));
    const pending = (
      [
        ["detectContinuity", config.detector],
        ["repairContinuity", config.detector],
        ["evaluateContinuity", config.evaluator],
      ] as const
    ).flatMap(([operation, model]) => {
      const check = gate(operation, model);
      return check.ok ? [] : [`${operation} on ${model}`];
    });
    const markdown = renderDryRun({ config, catalog, subjects, estimates, availableUsd: Math.max(0, config.hardCapUsd - spentBeforeUsd), spentBeforeUsd, compileChecks: pending });
    const dir = join(config.outDir, `${runIdFor(now(), "dry")}-continuity`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "dry-run.md"), markdown);
    writeFileSync(join(dir, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
    writeFileSync(join(dir, "estimates.json"), `${JSON.stringify(estimates, null, 2)}\n`);
    process.stdout.write(`\nDry run → ${dir}/dry-run.md\n${subjects.length} subjects, typical $${estimates.reduce((s, e) => s + e.typicalUsd, 0).toFixed(2)}, worst $${estimates.reduce((s, e) => s + e.worstUsd, 0).toFixed(2)}.\n`);
    return;
  }

  // Every live run from now on belongs to an approved next-stage workstream (fail closed).
  if (!config.workstream) throw new Error("A live run needs BENCH_WORKSTREAM (A, B, C or D) and the approved budget plan.");
  const run = await runContinuity(config, { providerFor: liveProviders(), gate, now, log: (line) => process.stdout.write(`${line}\n`) });
  writeFileSync(join(run.dir, "report.md"), renderRunReport({ results: run.results, catalog: run.catalog, spentUsd: run.summary.spentUsd, budgetStopped: run.summary.budgetStopped, runId: run.runId, config }));
  process.stdout.write(`\nRun ${run.runId} → ${run.dir}/report.md — spent $${run.summary.spentUsd.toFixed(4)}.\n`);
});
