import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BudgetGuard, ConcurrencyLimiter } from "@/benchmarks/budget";
import { wilson } from "@/benchmarks/continuity/score";
import { loadSourceSeasons, type SourceSeason } from "@/benchmarks/continuity/sources";
import { createEngine, type CallRecord } from "@/benchmarks/engine";
import { readBudgetPlan, workstreamBudget, workstreamTag, type Workstream } from "@/benchmarks/plans/budget-plan";
import { readSpend, runIdFor, totalSpent } from "@/benchmarks/runner";
import type { SupportedModel } from "@/lib/ai/config";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { CONTINUITY_ADJUDICATION_SYSTEM_PROMPT, buildAdjudicationPrompt } from "@/lib/ai/prompts/continuity";
import type { AIProvider } from "@/lib/ai/provider";
import { ADJUDICATION_CLASSES, parseContinuityAdjudication, type AdjudicationClass, type ContinuityAdjudication } from "@/lib/ai/schemas/continuity";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { detectionRequest, verifyDetection, type ContinuityIssue, type ContinuityRequest, type DetectionResult } from "@/lib/continuity/detect";
import { sameIssue } from "@/lib/continuity/repair";
import type { Season } from "@/lib/continuity/season";

/**
 * The blind natural-script benchmark (workstream A; docs/continuity/
 * next-stage-adversarial-evaluation-plan.md). Seasons no earlier run used
 * are detected blind — no seeded errors, no hints — by each detector model
 * (the primary one twice, for stability); every verified flag is clustered
 * across detectors (sameIssue); then each adjudicator model classifies every
 * cluster, anonymized and in a fixed shuffled order, after it has made its
 * own blind detection. No ground truth is invented: a cluster is "genuine"
 * only by the adjudicators' (and, when given, a person's) classification, and
 * every rate says whose judgment it rests on.
 */

export type BlindConfig = {
  /** The run(s) whose datasets are the unseen seasons (benchmarks/runs/<run>/datasets/…). */
  sourceRuns: string[];
  /** The first detector runs twice (stability); each detector also adjudicates. */
  detectors: SupportedModel[];
  repeatPrimary: boolean;
  workstream: Workstream;
  budgetPlanPath: string;
  concurrency: number;
  outputCaps: Record<string, number>;
  outDir: string;
};

export const DEFAULT_BLIND_CONFIG: BlindConfig = {
  sourceRuns: [],
  detectors: ["claude-sonnet-5-5", "claude-opus-5-5"],
  repeatPrimary: true,
  workstream: "A",
  budgetPlanPath: "benchmarks/plans/next-stage-budget.json",
  concurrency: 3,
  outputCaps: { detect: 10_000, adjudicate: 6_000 },
  outDir: "benchmarks/runs",
};

export type DetectorRun = { model: SupportedModel; run: number; result: DetectionResult | null; outcome: string };

export type Cluster = {
  id: string;
  /** The first flag of the cluster: what adjudicators and people see. */
  representative: ContinuityIssue;
  /** Which detector runs raised it ("claude-sonnet-5-5#1"). */
  foundBy: string[];
};

export type Adjudicated = { model: SupportedModel; outcome: string; byCluster: Record<string, ContinuityAdjudication["candidates"][number]> };

export type BlindSeasonResult = {
  seasonId: string;
  episodes: number;
  detections: DetectorRun[];
  clusters: Cluster[];
  adjudications: Adjudicated[];
  calls: CallRecord[];
  trace: {
    runId: string;
    workstream: Workstream;
    detectors: SupportedModel[];
    promptVersions: { detect: string; adjudicate: string };
    inputSha256: string;
    startedAt: string;
    finishedAt: string;
  };
};

const runKey = (model: SupportedModel, run: number) => `${model}#${run}`;

/** Clusters the flags of every detector run: a flag joins the first cluster whose representative is the same contradiction. */
export function clusterFlags(runs: readonly DetectorRun[]): Cluster[] {
  const clusters: Cluster[] = [];
  for (const run of runs) {
    for (const issue of run.result?.issues ?? []) {
      const key = runKey(run.model, run.run);
      const found = clusters.find((cluster) => sameIssue(cluster.representative, issue));
      if (found) {
        if (!found.foundBy.includes(key)) found.foundBy.push(key);
      } else {
        clusters.push({ id: `F-${String(clusters.length + 1).padStart(3, "0")}`, representative: issue, foundBy: [key] });
      }
    }
  }
  return clusters;
}

/** A fixed, input-derived order: adjudicators never see clusters grouped by the detector that found them. */
export function shuffledOrder(clusters: readonly Cluster[], salt: string): Cluster[] {
  const rank = (cluster: Cluster) => createHash("sha256").update(`${salt}:${cluster.representative.sourceRef}:${cluster.representative.sourceQuote}`).digest("hex");
  return [...clusters].sort((a, b) => rank(a).localeCompare(rank(b)));
}

/** What an adjudicator sees of a cluster: the flag itself, never who raised it. */
function candidateOf(cluster: Cluster, number: number) {
  const issue = cluster.representative;
  return {
    number,
    category: issue.category,
    sourceRef: issue.sourceRef,
    sourceQuote: issue.sourceQuote,
    conflictingFact: issue.conflictingFact,
    evidence: issue.evidence,
  };
}

export function adjudicationRequest(season: Season, ordered: readonly Cluster[]): ContinuityRequest<ContinuityAdjudication> {
  return {
    operation: "adjudicateContinuity",
    system: CONTINUITY_ADJUDICATION_SYSTEM_PROMPT,
    prompt: buildAdjudicationPrompt({ season, candidates: ordered.map((cluster, i) => candidateOf(cluster, i + 1)) }),
    schema: PROVIDER_SCHEMAS.adjudicateContinuity,
    validate: (output) => parseContinuityAdjudication(output, ordered.length),
  };
}

export type BlindDeps = {
  providerFor: (model: SupportedModel) => AIProvider;
  gate: (operation: "detectContinuity" | "adjudicateContinuity", model: SupportedModel) => { ok: true } | { ok: false; reason: string };
  now: () => Date;
  log: (line: string) => void;
};

export async function runBlind(config: BlindConfig, deps: BlindDeps) {
  if (config.detectors.length < 2) throw new Error("A blind run needs two detector models (each also adjudicates).");
  for (const model of config.detectors) {
    for (const operation of ["detectContinuity", "adjudicateContinuity"] as const) {
      const gate = deps.gate(operation, model);
      if (!gate.ok) throw new Error(`Refused: ${gate.reason}.`);
    }
  }
  const granted = workstreamBudget(readBudgetPlan(config.budgetPlanPath), config.workstream, config.outDir);
  const startedAt = deps.now();
  const runId = `${runIdFor(startedAt, "live")}-blind${workstreamTag(config.workstream)}`;
  const dir = join(config.outDir, runId);
  mkdirSync(join(dir, "seasons"), { recursive: true });
  const seasons = loadSourceSeasons(config.outDir, config.sourceRuns);

  const budget = new BudgetGuard(granted.runBudgetUsd, granted.hardCapUsd, totalSpent(readSpend(config.outDir)));
  let spent = 0;
  const engine = createEngine({
    providerFor: deps.providerFor,
    budget,
    limiter: new ConcurrencyLimiter(config.concurrency),
    now: deps.now,
    outputCaps: config.outputCaps,
    onRecord: (record) => {
      appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(record)}\n`);
      spent += record.costUsd;
      const ledger = readSpend(config.outDir);
      ledger.runs[runId] = { spentUsd: spent, updatedAt: deps.now().toISOString() };
      writeFileSync(join(config.outDir, "spend.json"), `${JSON.stringify(ledger, null, 2)}\n`);
      deps.log(`${record.datasetId} ${record.stage}: ${record.outcome} ($${record.costUsd.toFixed(4)}) — $${spent.toFixed(2)} spent`);
    },
  });

  async function runSeason(source: SourceSeason): Promise<BlindSeasonResult> {
    const season = source.season;
    const calls: CallRecord[] = [];
    const request = detectionRequest(season);
    const seasonStart = deps.now().toISOString();
    const detect = async (model: SupportedModel, run: number): Promise<DetectorRun> => {
      const outcome = await engine.call({ datasetId: source.id, stage: `detect:${model}#${run}`, model, ...request });
      calls.push(outcome.record);
      return { model, run, result: outcome.ok ? verifyDetection(season, outcome.output) : null, outcome: outcome.record.outcome };
    };
    // Every detector's blind detection comes first: no adjudicator sees a flag before making its own.
    const detections = await Promise.all([
      ...config.detectors.map((model) => detect(model, 1)),
      ...(config.repeatPrimary ? [detect(config.detectors[0], 2)] : []),
    ]);
    const clusters = clusterFlags(detections);
    const ordered = shuffledOrder(clusters, source.id);
    const adjudications: Adjudicated[] = [];
    if (ordered.length > 0) {
      for (const model of config.detectors) {
        const outcome = await engine.call({ datasetId: source.id, stage: `adjudicate:${model}`, model, ...adjudicationRequest(season, ordered) });
        calls.push(outcome.record);
        const byCluster: Adjudicated["byCluster"] = {};
        if (outcome.ok) for (const entry of outcome.output.candidates) byCluster[ordered[entry.number - 1].id] = entry;
        adjudications.push({ model, outcome: outcome.record.outcome, byCluster });
      }
    }
    return {
      seasonId: source.id,
      episodes: season.episodes.length,
      detections,
      clusters,
      adjudications,
      calls,
      trace: {
        runId,
        workstream: config.workstream,
        detectors: config.detectors,
        promptVersions: { detect: AI_OPERATIONS.detectContinuity.promptVersion, adjudicate: AI_OPERATIONS.adjudicateContinuity.promptVersion },
        inputSha256: createHash("sha256").update(`${request.system}\n${request.prompt}`).digest("hex"),
        startedAt: seasonStart,
        finishedAt: deps.now().toISOString(),
      },
    };
  }

  const results: BlindSeasonResult[] = [];
  for (const source of seasons) {
    if (budget.isStopped) break;
    const result = await runSeason(source);
    results.push(result);
    writeFileSync(join(dir, "seasons", `${source.id.replaceAll("/", "_")}.json`), `${JSON.stringify(result, null, 2)}\n`);
  }
  writeFileSync(join(dir, "review-sheet.md"), renderReviewSheet(results));
  writeFileSync(join(dir, "report.md"), renderBlindReport(summarizeBlind(results, null), { runId, spentUsd: budget.spentUsd, budgetStopped: budget.isStopped, seasonsPlanned: seasons.length }));
  return { dir, runId, results, spentUsd: budget.spentUsd };
}

// ------------------------------------------------------------------ metrics

/** A person's labels for clusters (benchmarks/runs/<run>/human-labels.json): cluster id → class. */
export type HumanLabels = Record<string, AdjudicationClass>;

export function readHumanLabels(dir: string): HumanLabels | null {
  const path = join(dir, "human-labels.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as HumanLabels) : null;
}

type ClusterVerdict = { seasonId: string; cluster: Cluster; classes: Partial<Record<SupportedModel, AdjudicationClass>>; consensus: "genuine" | "rejected" | "contested" | "unjudged"; human: AdjudicationClass | null };

export function clusterVerdicts(results: readonly BlindSeasonResult[], labels: HumanLabels | null): ClusterVerdict[] {
  return results.flatMap((result) =>
    result.clusters.map((cluster) => {
      const classes: ClusterVerdict["classes"] = {};
      for (const adjudication of result.adjudications) {
        const entry = adjudication.byCluster[cluster.id];
        if (entry) classes[adjudication.model] = entry.classification;
      }
      const values = Object.values(classes);
      const genuine = values.filter((value) => value === "genuine_error").length;
      const consensus = values.length < result.adjudications.length || values.length === 0 ? "unjudged" : genuine === values.length ? "genuine" : genuine === 0 ? "rejected" : "contested";
      return { seasonId: result.seasonId, cluster, classes, consensus, human: labels?.[`${result.seasonId}#${cluster.id}`] ?? null };
    }),
  );
}

/** Season-level bootstrap interval of a ratio (seasons are the independent units; flags within a season aren't). */
export function seasonBootstrap(perSeason: readonly { k: number; n: number }[], draws = 2_000, seed = 20261030): [number, number] | null {
  const usable = perSeason.filter((season) => season.n > 0);
  if (usable.length < 2) return null;
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const ratios: number[] = [];
  for (let d = 0; d < draws; d += 1) {
    let k = 0;
    let n = 0;
    for (let i = 0; i < usable.length; i += 1) {
      const pick = usable[Math.floor(random() * usable.length)];
      k += pick.k;
      n += pick.n;
    }
    ratios.push(k / n);
  }
  ratios.sort((a, b) => a - b);
  return [ratios[Math.floor(draws * 0.025)], ratios[Math.floor(draws * 0.975)]];
}

export function summarizeBlind(results: readonly BlindSeasonResult[], labels: HumanLabels | null) {
  const verdicts = clusterVerdicts(results, labels);
  const runs = [...new Set(results.flatMap((r) => r.detections.map((d) => runKey(d.model, d.run))))];
  const perRun = runs.map((key) => {
    const mine = verdicts.filter((v) => v.cluster.foundBy.includes(key));
    const raw = results.flatMap((r) => r.detections.filter((d) => runKey(d.model, d.run) === key));
    const perSeason = results.map((r) => {
      const inSeason = mine.filter((v) => v.seasonId === r.seasonId);
      return { k: inSeason.filter((v) => v.consensus === "genuine").length, n: inSeason.length };
    });
    return {
      key,
      flagged: raw.reduce((sum, d) => sum + (d.result?.issues.length ?? 0) + (d.result?.dropped.length ?? 0), 0),
      verified: mine.length,
      droppedQuotes: raw.reduce((sum, d) => sum + (d.result?.dropped.length ?? 0), 0),
      genuineByConsensus: mine.filter((v) => v.consensus === "genuine").length,
      contested: mine.filter((v) => v.consensus === "contested").length,
      precisionCi: wilson(mine.filter((v) => v.consensus === "genuine").length, mine.length),
      precisionSeasonCi: seasonBootstrap(perSeason),
      relativeRecall: [mine.filter((v) => v.consensus === "genuine").length, verdicts.filter((v) => v.consensus === "genuine").length] as const,
    };
  });
  const judged = verdicts.filter((v) => Object.keys(v.classes).length >= 2);
  const models = [...new Set(results.flatMap((r) => r.adjudications.map((a) => a.model)))];
  const agree = judged.filter((v) => (v.classes[models[0]] === "genuine_error") === (v.classes[models[1]] === "genuine_error")).length;
  const human = verdicts.filter((v) => v.human !== null);
  // Pre-registered splits (plan §5): by the model that wrote the season, and the primary detector's run-to-run stability.
  const writers = [...new Set(results.map((r) => writerOf(r.seasonId)))];
  const byWriter = writers.map((writer) => {
    const mine = verdicts.filter((v) => writerOf(v.seasonId) === writer);
    return { writer, seasons: results.filter((r) => writerOf(r.seasonId) === writer).length, clusters: mine.length, genuine: mine.filter((v) => v.consensus === "genuine").length, contested: mine.filter((v) => v.consensus === "contested").length };
  });
  const repeated = runs.filter((key) => key.endsWith("#2")).map((second) => {
    const first = second.replace(/#2$/, "#1");
    const either = verdicts.filter((v) => v.cluster.foundBy.includes(first) || v.cluster.foundBy.includes(second));
    const both = either.filter((v) => v.cluster.foundBy.includes(first) && v.cluster.foundBy.includes(second));
    const genuineEither = either.filter((v) => v.consensus === "genuine");
    return { model: first.replace(/#1$/, ""), both: both.length, either: either.length, genuineBoth: genuineEither.filter((v) => both.includes(v)).length, genuineEither: genuineEither.length };
  });
  const detectorModels = [...new Set(runs.map((key) => key.replace(/#\d+$/, "")))];
  const overlap = detectorModels.length === 2 ? (() => {
    const by = (model: string, v: ClusterVerdict) => v.cluster.foundBy.some((key) => key.startsWith(`${model}#`));
    const genuine = verdicts.filter((v) => v.consensus === "genuine");
    return { models: detectorModels, both: genuine.filter((v) => by(detectorModels[0], v) && by(detectorModels[1], v)).length, onlyFirst: genuine.filter((v) => by(detectorModels[0], v) && !by(detectorModels[1], v)).length, onlySecond: genuine.filter((v) => !by(detectorModels[0], v) && by(detectorModels[1], v)).length };
  })() : null;
  return {
    byWriter,
    stability: repeated,
    overlap,
    seasons: results.length,
    episodes: results.reduce((sum, r) => sum + r.episodes, 0),
    clusters: verdicts.length,
    verdicts,
    perRun,
    adjudicatorAgreement: [agree, judged.length] as const,
    classCounts: Object.fromEntries(models.map((model) => [model, Object.fromEntries(ADJUDICATION_CLASSES.map((c) => [c, verdicts.filter((v) => v.classes[model] === c).length]))])),
    reviewWorkload: verdicts.filter((v) => v.consensus !== "rejected" || v.cluster.representative.needsHumanReview).length,
    human: human.length === 0 ? null : {
      labelled: human.length,
      genuine: human.filter((v) => v.human === "genuine_error").length,
      adjudicatorAccuracy: Object.fromEntries(models.map((model) => [model, [human.filter((v) => (v.classes[model] === "genuine_error") === (v.human === "genuine_error")).length, human.length]])),
    },
    costUsd: results.reduce((sum, r) => sum + r.calls.reduce((s, c) => s + c.costUsd, 0), 0),
  };
}

/** The model that wrote a season (season ids are `<run>/<model>/<genre>`). */
const writerOf = (seasonId: string) => seasonId.split("/")[1] ?? "unknown";

const pct = (k: number, n: number) => (n === 0 ? "–" : `${Math.round((k / n) * 100)}% (${k}/${n})`);
const interval = (ci: [number, number] | null) => (ci ? `${Math.round(ci[0] * 100)}–${Math.round(ci[1] * 100)}%` : "n/a");

export function renderBlindReport(s: ReturnType<typeof summarizeBlind>, meta: { runId: string; spentUsd: number; budgetStopped: boolean; seasonsPlanned: number }): string {
  const table = (...rows: string[]) => rows.join("\n");
  const blocks = [
    `# Blind natural-script benchmark — ${meta.runId}`,
    `${s.seasons} of ${meta.seasonsPlanned} season(s) (${s.episodes} episodes), ${s.clusters} distinct flags. Spent $${meta.spentUsd.toFixed(2)}${meta.budgetStopped ? " — the budget stopped the run" : ""}.`,
    "**No ground truth exists for natural errors.** \"Genuine\" means both adjudicator models classified the flag genuine_error; it is a judgment, not a measurement. Recall cannot be computed: the relative recall below is the share of consensus-genuine flags a detector found among those *any* detector found.",
    "## Per detector run",
    table(
      "| Run | Flags raised | Quote not at its ref (dropped) | Distinct verified | Genuine by consensus | Precision (Wilson, flag-level) | Precision (season bootstrap) | Contested | Relative recall |",
      "|---|---:|---:|---:|---:|---|---|---:|---|",
      ...s.perRun.map((r) => `| ${r.key} | ${r.flagged} | ${r.droppedQuotes} | ${r.verified} | ${r.genuineByConsensus} | ${pct(r.genuineByConsensus, r.verified)} ${interval(r.precisionCi)} | ${interval(r.precisionSeasonCi)} | ${r.contested} | ${pct(...r.relativeRecall)} |`),
    ),
    "## By the model that wrote the season",
    table(
      "| Writer | Seasons | Distinct flags | Genuine by consensus | Contested |",
      "|---|---:|---:|---:|---:|",
      ...s.byWriter.map((w) => `| ${w.writer} | ${w.seasons} | ${w.clusters} | ${pct(w.genuine, w.clusters)} | ${w.contested} |`),
    ),
    "## Stability and overlap",
    ...s.stability.map((r) => `${r.model}, two runs on the same seasons: ${pct(r.both, r.either)} of the flags either run raised were raised by both; of the consensus-genuine ones, ${pct(r.genuineBoth, r.genuineEither)}.`),
    s.overlap ? `Consensus-genuine flags by detector model: both ${s.overlap.both}, only ${s.overlap.models[0]} ${s.overlap.onlyFirst}, only ${s.overlap.models[1]} ${s.overlap.onlySecond}.` : "",
    "## Adjudicators",
    `Agreement on genuine vs not: ${pct(...s.adjudicatorAgreement)}. Agreement is not correctness: both models may share a blind spot.`,
    table(
      "| Adjudicator | " + ADJUDICATION_CLASSES.join(" | ") + " |",
      "|---|" + ADJUDICATION_CLASSES.map(() => "---:").join("|") + "|",
      ...Object.entries(s.classCounts).map(([model, counts]) => `| ${model} | ${ADJUDICATION_CLASSES.map((c) => counts[c]).join(" | ")} |`),
    ),
    `Human-review workload: ${s.reviewWorkload} of ${s.clusters} flags need a person (not rejected by both, or flagged for review); ${s.seasons ? (s.reviewWorkload / s.seasons).toFixed(1) : "–"} per season.`,
    s.human
      ? `Human labels: ${s.human.labelled} flags labelled, ${s.human.genuine} genuine. Adjudicator agreement with the person: ${Object.entries(s.human.adjudicatorAccuracy).map(([m, [k, n]]) => `${m} ${pct(k as number, n as number)}`).join("; ")}.`
      : "Human labels: none yet (review-sheet.md → human-labels.json).",
    `Cost: $${s.costUsd.toFixed(2)} in all, $${s.seasons ? (s.costUsd / s.seasons).toFixed(2) : "–"} per season, $${s.episodes ? ((s.costUsd / s.episodes) * 1000).toFixed(0) : "–"} per 1,000 episodes (detection + adjudication only).`,
  ];
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}

/** Reads a blind run's saved seasons (for an offline re-render; no API call). */
export function readBlindResults(dir: string): BlindSeasonResult[] {
  const seasonsDir = join(dir, "seasons");
  return readdirSync(seasonsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(seasonsDir, name), "utf8")) as BlindSeasonResult);
}

/** One row per flag for a person: everything needed to label it, nothing about which model raised it. */
export function renderReviewSheet(results: readonly BlindSeasonResult[]): string {
  const rows = results.flatMap((r) =>
    r.clusters.map((c) => `| ${r.seasonId}#${c.id} | ${c.representative.category} | ${c.representative.sourceRef} | ${c.representative.sourceQuote.replace(/\|/g, "\\|")} | ${c.representative.conflictingFact.replace(/\|/g, "\\|")} | ${c.representative.evidence.map((e) => `${e.ref}: ${e.quote}`).join("; ").replace(/\|/g, "\\|")} | |`),
  );
  return [
    "# Blind benchmark — human review sheet",
    `Label each flag with one of: ${ADJUDICATION_CLASSES.join(", ")}. Save as human-labels.json: { "<flag id>": "<class>" }.`,
    "| Flag | Category | Where | Quote | Conflicts with | Evidence | Your label |",
    "|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n") + "\n";
}
