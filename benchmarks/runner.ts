import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runAdversarialSuite } from "@/benchmarks/adversarial";
import { BudgetGuard, ConcurrencyLimiter } from "@/benchmarks/budget";
import { checkDataset } from "@/benchmarks/checks";
import type { BenchConfig } from "@/benchmarks/config";
import { deriveExports } from "@/benchmarks/derive";
import { createEngine, type CallRecord } from "@/benchmarks/engine";
import { STAGE_OPERATIONS, estimateRun, type Observed } from "@/benchmarks/estimate";
import { datasetId, runDataset, type DatasetPlan } from "@/benchmarks/pipeline";
import { REPORT_FORMAT, compareWithBaseline, modelMetrics, renderMarkdown, type CheckedDataset, type RunReport } from "@/benchmarks/report";
import { seedBrief } from "@/benchmarks/seeds";
import type { SupportedModel } from "@/lib/ai/config";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import type { AIProvider } from "@/lib/ai/provider";
import { renderScreenplay } from "@/lib/episodes/screenplay";

/**
 * Runs a benchmark (benchmarks/README.md). A dry run sends nothing: it
 * estimates the cost of the configuration and runs the robustness suite. A
 * live run generates every dataset through the real provider within the
 * budget; a demo run does the same over the fixture provider (no cost).
 * Everything is written under <outDir>/<runId>/ as versioned JSON (plus the
 * screenplay, shot list, TTS lines and SRT of every script); real spend is
 * also appended to <outDir>/spend.json, which the hard cap counts across runs.
 */

export type RunMode = "dry" | "live" | "demo";

export type RunnerDeps = {
  mode: RunMode;
  /** The provider per model: the real adapter (live) or the demo provider. Unused in a dry run. */
  providerFor: ((model: SupportedModel) => AIProvider) | null;
  judgeGate: (model: SupportedModel) => { ok: true } | { ok: false; reason: string };
  now: () => Date;
  log: (line: string) => void;
  /** Appended to the run id (a next-stage workstream's tag, e.g. "-wsA"), so the ledger attributes the spend. */
  runIdSuffix?: string;
};

type SpendLedger = { runs: Record<string, { spentUsd: number; updatedAt: string }> };

export function readSpend(outDir: string): SpendLedger {
  const path = join(outDir, "spend.json");
  if (!existsSync(path)) return { runs: {} };
  const parsed = JSON.parse(readFileSync(path, "utf8")) as SpendLedger;
  return parsed && typeof parsed.runs === "object" ? parsed : { runs: {} };
}

export function totalSpent(ledger: SpendLedger): number {
  return Object.values(ledger.runs).reduce((sum, run) => sum + run.spentUsd, 0);
}

function writeJson(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** The token sizes the latest live run measured, per model and stage (for the estimate). */
export function observedSizes(outDir: string): { runId: string; observed: Observed } | null {
  if (!existsSync(outDir)) return null;
  const runs = readdirSync(outDir)
    .filter((name) => /-live(-\d+)?$/.test(name) && existsSync(join(outDir, name, "report.json")))
    .sort();
  const latest = runs.at(-1);
  if (!latest) return null;
  const report = JSON.parse(readFileSync(join(outDir, latest, "report.json"), "utf8")) as RunReport;
  const observed: Observed = {};
  for (const metrics of report.models ?? []) {
    for (const [stage, stats] of Object.entries(metrics.stages)) {
      if (!stats || stats.ok === 0) continue;
      const answered = stats.calls - (stats.failureCodes.BUDGET ?? 0);
      if (answered <= 0) continue;
      observed[`${metrics.model}/${stage}`] = {
        inputTokens: Math.ceil(stats.inputTokens / answered),
        outputTokens: Math.ceil(stats.outputTokens / answered),
      };
    }
  }
  return { runId: latest, observed };
}

export function runIdFor(now: Date, mode: RunMode): string {
  return `${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${mode}`;
}

export async function runBenchmark(config: BenchConfig, deps: RunnerDeps): Promise<{ report: RunReport; dir: string }> {
  const startedAt = deps.now();
  // Two runs started in the same second get distinct directories.
  const base = `${runIdFor(startedAt, deps.mode)}${deps.runIdSuffix ?? ""}`;
  let runId = base;
  for (let n = 2; existsSync(join(config.outDir, runId)); n += 1) runId = `${base}-${n}`;
  const dir = join(config.outDir, runId);
  mkdirSync(dir, { recursive: true });

  const calibration = observedSizes(config.outDir);
  const estimate = estimateRun(config, calibration?.observed ?? {});
  if (calibration) deps.log(`Estimate calibrated from ${calibration.runId}.`);
  const adversarial = await runAdversarialSuite();

  const ledger = readSpend(config.outDir);
  const spentBefore = totalSpent(ledger);
  const budget = new BudgetGuard(config.runBudgetUsd, config.hardCapUsd, deps.mode === "live" ? spentBefore : 0);
  const datasets: CheckedDataset[] = [];

  if (deps.mode !== "dry") {
    const providerFor = deps.providerFor;
    if (!providerFor) throw new Error("A live or demo run needs a provider.");
    if (deps.mode === "live" && budget.available() <= 0) throw new Error(`The hard cap ($${config.hardCapUsd}) is spent: $${spentBefore.toFixed(4)} recorded.`);

    const callsPath = join(dir, "calls.jsonl");
    let spent = 0;
    const engine = createEngine({
      providerFor,
      budget,
      limiter: new ConcurrencyLimiter(config.concurrency),
      now: deps.now,
      outputCaps: config.maxOutputTokens,
      onRecord: (record: CallRecord) => {
        appendFileSync(callsPath, `${JSON.stringify(record)}\n`);
        deps.log(`${record.datasetId} ${record.stage}${record.episode ? ` ep${record.episode}` : ""}: ${record.outcome} (${record.attempts} attempt(s), ${(record.totalMs / 1000).toFixed(1)} s, $${record.costUsd.toFixed(4)})`);
        if (deps.mode !== "live") return;
        // Written after every request, so a crashed run still counts toward the hard cap.
        spent += record.costUsd;
        const latest = readSpend(config.outDir);
        latest.runs[runId] = { spentUsd: spent, updatedAt: deps.now().toISOString() };
        writeJson(join(config.outDir, "spend.json"), latest);
      },
    });

    const plans: DatasetPlan[] = config.models.flatMap((model) =>
      config.genres.map((genre) => ({ id: datasetId(model, genre), genre, model, brief: seedBrief(genre, config.episodeCount, config.episodeLengthSeconds, config.seedSet) })),
    );
    const results = await Promise.all(plans.map((plan) => runDataset(engine, config, plan, { judgeGate: deps.judgeGate })));

    for (const result of results) {
      const checks = result.bible
        ? checkDataset({
            bible: result.bible,
            outline: result.outline,
            scripts: result.scripts,
            looks: result.looks,
            targetSeconds: config.episodeLengthSeconds,
            premise: result.brief.premise,
          })
        : null;
      datasets.push({ ...result, checks });

      const datasetDir = join(dir, "datasets", result.model, result.genre);
      mkdirSync(datasetDir, { recursive: true });
      writeJson(join(datasetDir, "brief.json"), result.brief);
      if (result.bible) writeJson(join(datasetDir, "bible.json"), result.bible);
      if (result.outline) writeJson(join(datasetDir, "outline.json"), result.outline);
      for (const { number, script } of result.scripts) {
        const base = join(datasetDir, `episode-${String(number).padStart(2, "0")}`);
        const exports = deriveExports(script);
        writeJson(`${base}.json`, script);
        writeFileSync(`${base}.screenplay.txt`, `${renderScreenplay(script, { episodeNumber: number })}\n`);
        writeJson(`${base}.shots.json`, { runningSeconds: exports.runningSeconds, shots: exports.shots });
        writeJson(`${base}.tts.json`, exports.tts);
        writeFileSync(`${base}.srt`, exports.srt);
      }
      if (result.looks) writeJson(join(datasetDir, "character-profiles.json"), result.looks);
      if (result.judgement) writeJson(join(datasetDir, "judgement.json"), result.judgement);
      if (checks) writeJson(join(datasetDir, "checks.json"), checks);
      writeJson(join(datasetDir, "calls.json"), result.calls);
    }
  }

  const stageOperations = Object.fromEntries(
    Object.values(STAGE_OPERATIONS).map((operation) => [operation, { promptVersion: AI_OPERATIONS[operation].promptVersion, schemaVersion: AI_OPERATIONS[operation].schemaVersion }]),
  );
  const report: RunReport = {
    format: REPORT_FORMAT,
    runId,
    mode: deps.mode,
    startedAt: startedAt.toISOString(),
    finishedAt: deps.now().toISOString(),
    config,
    versions: { seeds: config.seedSet, operations: stageOperations },
    estimate,
    spentUsd: deps.mode === "live" ? Math.round(budget.spentUsd * 10_000) / 10_000 : 0,
    budgetStopped: budget.isStopped,
    models: deps.mode === "dry" ? [] : config.models.map((model) => modelMetrics(model, datasets, config.stages)),
    datasets: datasets.map((dataset) => ({
      id: dataset.id,
      stoppedAt: dataset.stoppedAt,
      judgeSkipped: dataset.judgeSkipped,
      scripts: dataset.scripts.length,
      costUsd: Math.round(dataset.calls.reduce((sum, record) => sum + record.costUsd, 0) * 10_000) / 10_000,
      overall: dataset.judgement
        ? Math.round(((dataset.judgement.coherence.score + dataset.judgement.characters.score + dataset.judgement.dialogue.score + dataset.judgement.tension.score + dataset.judgement.hooks.score) / 5) * 100) / 100
        : null,
    })),
    adversarial,
    baseline: null,
  };
  if (config.baselineRunId) {
    const path = join(config.outDir, config.baselineRunId, "report.json");
    if (!existsSync(path)) throw new Error(`No report for the baseline run ${config.baselineRunId}.`);
    report.baseline = compareWithBaseline(report, JSON.parse(readFileSync(path, "utf8")) as RunReport);
  }

  writeJson(join(dir, "report.json"), report);
  writeFileSync(join(dir, "report.md"), renderMarkdown(report));
  return { report, dir };
}
