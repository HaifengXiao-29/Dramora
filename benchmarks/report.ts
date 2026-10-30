import type { AdversarialResult } from "@/benchmarks/adversarial";
import type { DatasetChecks } from "@/benchmarks/checks";
import { BENCH_STAGES, type BenchConfig, type BenchStage } from "@/benchmarks/config";
import type { CallRecord } from "@/benchmarks/engine";
import type { RunEstimate } from "@/benchmarks/estimate";
import type { RunMode } from "@/benchmarks/runner";
import type { DatasetResult } from "@/benchmarks/pipeline";
import type { SupportedModel } from "@/lib/ai/config";
import { JUDGE_DIMENSIONS, type JudgeDimension } from "@/lib/ai/schemas/benchmark";

/**
 * The run's report: report.json (machine-readable, the baseline of later
 * runs) and report.md (for people). Metrics are grouped by the model that
 * generated the dataset; the judge's own calls count toward the dataset they
 * reviewed (their cost under the judge model's price).
 */

export const REPORT_FORMAT = 1;

export type StageMetrics = {
  calls: number;
  ok: number;
  /** Valid on the first attempt. */
  firstTry: number;
  failed: number;
  failureCodes: Record<string, number>;
  p50Ms: number | null;
  p95Ms: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
};

export type ModelMetrics = {
  model: SupportedModel;
  datasets: number;
  /** Datasets that reached every configured stage. */
  completed: number;
  stages: Partial<Record<BenchStage, StageMetrics>>;
  costUsd: number;
  /** Failed requests / requests sent (budget refusals excluded). */
  failureRate: number;
  judge: {
    judged: number;
    scores: Record<JudgeDimension, number | null>;
    overall: number | null;
    /** Share of transitions the judge called picked up ("yes"), partially ("partial") or not ("no"). */
    pickedUp: { yes: number; partial: number; no: number } | null;
    issues: number;
  };
  checks: {
    scripts: number;
    nameMismatches: number;
    newSpeakers: number;
    languageMixLines: number;
    halfWidthPunctuation: number;
    avgLengthRatio: number | null;
    avgTransitionOverlap: number | null;
    looksDrafted: number;
    looksSkipped: number;
    looksDroppedAsMinor: number;
  };
};

export type Regression = { model: SupportedModel; metric: string; baseline: number; current: number; regression: boolean };

export type RunReport = {
  format: typeof REPORT_FORMAT;
  runId: string;
  mode: RunMode;
  startedAt: string;
  finishedAt: string;
  config: BenchConfig;
  versions: { seeds: string; operations: Record<string, { promptVersion: string; schemaVersion: string }> };
  estimate: RunEstimate;
  spentUsd: number;
  budgetStopped: boolean;
  models: ModelMetrics[];
  datasets: { id: string; stoppedAt: DatasetResult["stoppedAt"]; judgeSkipped: string | null; scripts: number; costUsd: number; overall: number | null }[];
  adversarial: AdversarialResult[];
  baseline: { runId: string; comparable: boolean; note: string | null; regressions: Regression[] } | null;
};

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

const avg = (values: readonly number[]) => (values.length === 0 ? null : Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100);
const sum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0);
const money = (usd: number) => Math.round(usd * 10_000) / 10_000;

export function stageMetrics(records: readonly CallRecord[]): StageMetrics {
  const sent = records.filter((record) => record.outcome !== "BUDGET");
  const failureCodes: Record<string, number> = {};
  for (const record of records) if (record.outcome !== "ok") failureCodes[record.outcome] = (failureCodes[record.outcome] ?? 0) + 1;
  const ok = sent.filter((record) => record.outcome === "ok");
  return {
    calls: records.length,
    ok: ok.length,
    firstTry: ok.filter((record) => record.attempts === 1).length,
    failed: sent.length - ok.length,
    failureCodes,
    p50Ms: percentile(ok.map((record) => record.totalMs), 50),
    p95Ms: percentile(ok.map((record) => record.totalMs), 95),
    inputTokens: sum(records.map((record) => record.inputTokens)),
    outputTokens: sum(records.map((record) => record.outputTokens)),
    costUsd: money(sum(records.map((record) => record.costUsd))),
  };
}

export type CheckedDataset = DatasetResult & { checks: DatasetChecks | null };

function overallOf(dataset: DatasetResult): number | null {
  const judgement = dataset.judgement;
  return judgement ? avg(JUDGE_DIMENSIONS.map((dimension) => judgement[dimension].score)) : null;
}

export function modelMetrics(model: SupportedModel, datasets: readonly CheckedDataset[], stages: readonly BenchStage[]): ModelMetrics {
  const mine = datasets.filter((dataset) => dataset.model === model);
  const calls = mine.flatMap((dataset) => dataset.calls);
  const sent = calls.filter((record) => record.outcome !== "BUDGET");
  const judged = mine.filter((dataset) => dataset.judgement !== null);
  const transitions = judged.flatMap((dataset) => dataset.judgement!.transitions);
  const scripts = mine.flatMap((dataset) => dataset.checks?.scripts ?? []);
  const looks = mine.map((dataset) => dataset.checks?.looks).filter((entry) => entry != null);

  const byStage: Partial<Record<BenchStage, StageMetrics>> = {};
  for (const stage of BENCH_STAGES) {
    const records = calls.filter((record) => record.stage === stage);
    if (records.length > 0) byStage[stage] = stageMetrics(records);
  }
  const share = (pick: string) => (transitions.length === 0 ? 0 : Math.round((transitions.filter((t) => t.pickedUp === pick).length / transitions.length) * 100) / 100);

  return {
    model,
    datasets: mine.length,
    completed: mine.filter((dataset) => dataset.stoppedAt === null && (!stages.includes("judge") || dataset.judgement !== null)).length,
    stages: byStage,
    costUsd: money(sum(calls.map((record) => record.costUsd))),
    failureRate: sent.length === 0 ? 0 : Math.round((sent.filter((record) => record.outcome !== "ok").length / sent.length) * 1000) / 1000,
    judge: {
      judged: judged.length,
      scores: Object.fromEntries(JUDGE_DIMENSIONS.map((dimension) => [dimension, avg(judged.map((dataset) => dataset.judgement![dimension].score))])) as Record<
        JudgeDimension,
        number | null
      >,
      overall: avg(judged.map(overallOf).filter((value): value is number => value !== null)),
      pickedUp: transitions.length === 0 ? null : { yes: share("yes"), partial: share("partial"), no: share("no") },
      issues: sum(judged.map((dataset) => dataset.judgement!.issues.length)),
    },
    checks: {
      scripts: scripts.length,
      nameMismatches: sum(scripts.map((script) => script.nameMismatches.length)),
      newSpeakers: sum(scripts.map((script) => script.newSpeakers.length)),
      languageMixLines: sum(scripts.map((script) => script.languageMixLines)),
      halfWidthPunctuation: sum(scripts.map((script) => script.halfWidthPunctuation)),
      avgLengthRatio: avg(scripts.map((script) => script.lengthRatio)),
      avgTransitionOverlap: avg(mine.flatMap((dataset) => dataset.checks?.transitions.map((t) => t.overlap) ?? [])),
      looksDrafted: sum(looks.map((entry) => entry.drafted)),
      looksSkipped: sum(looks.map((entry) => entry.skipped)),
      looksDroppedAsMinor: sum(looks.map((entry) => entry.droppedAsMinor)),
    },
  };
}

/** Metric, how to read it from a model's metrics, and the change that counts as a regression. */
const WATCHED: { metric: string; read: (m: ModelMetrics) => number | null; worse: (baseline: number, current: number) => boolean }[] = [
  { metric: "judge.overall", read: (m) => m.judge.overall, worse: (b, c) => c < b - 0.3 },
  { metric: "judge.pickedUp.yes", read: (m) => m.judge.pickedUp?.yes ?? null, worse: (b, c) => c < b - 0.15 },
  { metric: "failureRate", read: (m) => m.failureRate, worse: (b, c) => c > b + 0.05 },
  {
    metric: "scripts.firstTryRate",
    read: (m) => (m.stages.scripts && m.stages.scripts.calls > 0 ? m.stages.scripts.firstTry / m.stages.scripts.calls : null),
    worse: (b, c) => c < b - 0.1,
  },
  { metric: "scripts.p95Ms", read: (m) => m.stages.scripts?.p95Ms ?? null, worse: (b, c) => c > b * 1.25 },
  { metric: "costPerDatasetUsd", read: (m) => (m.datasets === 0 ? null : m.costUsd / m.datasets), worse: (b, c) => c > b * 1.25 },
  { metric: "nameMismatchesPerScript", read: (m) => (m.checks.scripts === 0 ? null : m.checks.nameMismatches / m.checks.scripts), worse: (b, c) => c > b + 0.2 },
  { metric: "languageMixPerScript", read: (m) => (m.checks.scripts === 0 ? null : m.checks.languageMixLines / m.checks.scripts), worse: (b, c) => c > b + 0.5 },
  { metric: "halfWidthPerScript", read: (m) => (m.checks.scripts === 0 ? null : m.checks.halfWidthPunctuation / m.checks.scripts), worse: (b, c) => c > b + 0.5 },
  { metric: "avgTransitionOverlap", read: (m) => m.checks.avgTransitionOverlap, worse: (b, c) => c < b - 0.05 },
];

export function compareWithBaseline(current: RunReport, baseline: RunReport): NonNullable<RunReport["baseline"]> {
  const differences: string[] = [];
  if (baseline.versions.seeds !== current.versions.seeds) differences.push(`seeds ${baseline.versions.seeds} → ${current.versions.seeds}`);
  if (baseline.config.episodeCount !== current.config.episodeCount || baseline.config.scriptCount !== current.config.scriptCount) {
    differences.push("episode or script count differs");
  }
  const regressions: Regression[] = [];
  for (const metrics of current.models) {
    const before = baseline.models.find((entry) => entry.model === metrics.model);
    if (!before) continue;
    for (const watched of WATCHED) {
      const b = watched.read(before);
      const c = watched.read(metrics);
      if (b === null || c === null) continue;
      regressions.push({ model: metrics.model, metric: watched.metric, baseline: money(b), current: money(c), regression: watched.worse(b, c) });
    }
  }
  return {
    runId: baseline.runId,
    comparable: differences.length === 0,
    note: differences.length > 0 ? `Not comparable: ${differences.join("; ")}.` : null,
    regressions,
  };
}

// ------------------------------------------------------------------ markdown

const usd = (value: number) => `$${value.toFixed(value < 1 ? 4 : 2)}`;
const ms = (value: number | null) => (value === null ? "–" : `${(value / 1000).toFixed(1)} s`);
const num = (value: number | null) => (value === null ? "–" : String(value));
const pct = (value: number) => `${Math.round(value * 100)}%`;

/** A markdown table as one block: the header, its alignment row and the rows. */
function table(header: string[], align: string, rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), `|${align}|`, ...rows.map(line)].join("\n");
}

export function renderMarkdown(report: RunReport): string {
  const out: string[] = [];
  const c = report.config;
  out.push(`# AI drama benchmark — ${report.runId}`);
  out.push(
    `Mode: **${report.mode}** · models: ${c.models.join(", ")} · judge: ${c.judgeModel} · genres: ${c.genres.join(", ")} · ` +
      `${c.scriptCount} of ${c.episodeCount} episodes scripted, ~${c.episodeLengthSeconds} s each · seeds ${report.versions.seeds}`,
  );
  out.push(
    `Spent **${usd(report.spentUsd)}** (run budget ${usd(c.runBudgetUsd)}, hard cap ${usd(c.hardCapUsd)})` +
      (report.budgetStopped ? " — **the budget stopped scheduling; some datasets are incomplete.**" : "."),
  );
  if (report.mode === "demo") out.push("**Demo run:** every answer came from the test fixtures, so scores, tokens and costs are simulated and mean nothing.");
  if (report.mode === "dry") out.push("**Dry run:** nothing was sent to any provider.");
  out.push("Storyboards, TTS line lists and subtitles are derived deterministically from the scripts; no image, video or TTS provider was called.");

  const e = report.estimate;
  out.push("## Estimate");
  out.push(
    `${e.datasets} dataset(s), ${e.requests} request(s), roughly ${e.minutes} min. Typical **${usd(e.typicalUsd)}**, worst case **${usd(e.worstUsd)}** ` +
      `(every attempt at its full output cap); judge compile check ${usd(e.compileCheckUsd)}.`,
  );
  out.push(
    table(
      ["Model", "Stage", "Requests", "Typical in / out tokens", "Typical", "Worst case", "Sizes"],
      "---|---|---:|---:|---:|---:|---",
      e.lines.map((line) => [
        line.model,
        line.stage,
        String(line.calls),
        `${line.typicalInputTokens} / ${line.typicalOutputTokens}`,
        usd(line.typicalUsd),
        usd(line.worstUsd),
        line.measured ? "measured" : "assumed",
      ]),
    ),
  );

  if (report.models.length > 0) {
    out.push("## Model comparison");
    out.push(
      table(
        ["Model", "Datasets (complete)", "Judge overall", "Coherence", "Characters", "Dialogue", "Tension", "Hooks", "Picked up (yes / partial / no)", "Failure rate", "Cost"],
        "---|---|---:|---:|---:|---:|---:|---:|---|---:|---:",
        report.models.map((m) => {
          const s = m.judge.scores;
          const p = m.judge.pickedUp;
          return [
            m.model,
            `${m.datasets} (${m.completed})`,
            num(m.judge.overall),
            num(s.coherence),
            num(s.characters),
            num(s.dialogue),
            num(s.tension),
            num(s.hooks),
            p ? `${pct(p.yes)} / ${pct(p.partial)} / ${pct(p.no)}` : "–",
            pct(m.failureRate),
            usd(m.costUsd),
          ];
        }),
      ),
    );
    out.push("### Stages");
    out.push(
      table(
        ["Model", "Stage", "Requests", "Valid (first try)", "Failed", "Failures", "p50", "p95", "Tokens in / out", "Cost"],
        "---|---|---:|---:|---:|---|---:|---:|---:|---:",
        report.models.flatMap((m) =>
          BENCH_STAGES.flatMap((stage) => {
            const s = m.stages[stage];
            if (!s) return [];
            const codes = Object.entries(s.failureCodes).map(([code, count]) => `${code} ×${count}`).join(", ") || "–";
            return [[m.model, stage, String(s.calls), `${s.ok} (${s.firstTry})`, String(s.failed), codes, ms(s.p50Ms), ms(s.p95Ms), `${s.inputTokens} / ${s.outputTokens}`, usd(s.costUsd)]];
          }),
        ),
      ),
    );
    out.push("### Deterministic checks");
    out.push(
      table(
        ["Model", "Scripts", "Near-miss names", "New speakers", "Lines with English (Chinese seeds)", "Half-width punctuation", "Length vs target", "Cliffhanger overlap", "Looks drafted / skipped / dropped"],
        "---|---:|---:|---:|---:|---:|---:|---:|---",
        report.models.map((m) => {
          const k = m.checks;
          return [
            m.model,
            String(k.scripts),
            String(k.nameMismatches),
            String(k.newSpeakers),
            String(k.languageMixLines),
            String(k.halfWidthPunctuation),
            k.avgLengthRatio === null ? "–" : `${k.avgLengthRatio}×`,
            num(k.avgTransitionOverlap),
            `${k.looksDrafted} / ${k.looksSkipped} / ${k.looksDroppedAsMinor}`,
          ];
        }),
      ),
    );
  }

  if (report.datasets.length > 0) {
    out.push("## Datasets");
    out.push(
      table(
        ["Dataset", "Scripts", "Judge overall", "Cost", "Stopped at", "Judge"],
        "---|---:|---:|---:|---|---",
        report.datasets.map((d) => [
          d.id,
          String(d.scripts),
          num(d.overall),
          usd(d.costUsd),
          d.stoppedAt ? `${d.stoppedAt.stage}${d.stoppedAt.episode ? ` ep ${d.stoppedAt.episode}` : ""} (${d.stoppedAt.outcome})` : "–",
          d.judgeSkipped ?? "reviewed",
        ]),
      ),
    );
  }

  out.push("## Robustness (fake provider, no cost)");
  out.push(`${report.adversarial.filter((entry) => entry.passed).length} of ${report.adversarial.length} cases passed.`);
  out.push(
    table(
      ["Case", "Result", "Detail"],
      "---|---|---",
      report.adversarial.map((entry) => [`${entry.id} — ${entry.description}`, entry.passed ? "pass" : "**FAIL**", entry.detail.replace(/\|/g, "\\|")]),
    ),
  );

  if (report.baseline) {
    out.push(`## Regression vs ${report.baseline.runId}`);
    if (report.baseline.note) out.push(report.baseline.note);
    const flagged = report.baseline.regressions.filter((entry) => entry.regression);
    out.push(flagged.length === 0 ? "No regression beyond the thresholds." : `**${flagged.length} regression(s).**`);
    out.push(
      table(
        ["Model", "Metric", "Baseline", "Current", ""],
        "---|---|---:|---:|---",
        report.baseline.regressions.map((entry) => [entry.model, entry.metric, String(entry.baseline), String(entry.current), entry.regression ? "**regression**" : ""]),
      ),
    );
  }
  return `${out.join("\n\n")}\n`;
}
