import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MODEL_PRICES } from "@/benchmarks/config";
import { costUsd, worstCaseUsd } from "@/benchmarks/budget";
import { buildAdversarialCatalog } from "@/benchmarks/continuity/adversarial";
import { buildCatalog } from "@/benchmarks/continuity/cases";
import { PAIRS, LENGTHS } from "@/benchmarks/continuity/longcontext";
import { loadSourceSeasons } from "@/benchmarks/continuity/sources";
import { estimateRequestTokens } from "@/benchmarks/engine";
import { readBudgetPlan, type BudgetPlan, type Workstream } from "@/benchmarks/plans/budget-plan";
import { readSpend, totalSpent } from "@/benchmarks/runner";
import type { SupportedModel } from "@/lib/ai/config";
import { AI_OPERATIONS, type AIOperationName } from "@/lib/ai/operations";
import { detectionRequest } from "@/lib/continuity/detect";

/**
 * The next-stage dry run (docs/continuity/next-stage-adversarial-evaluation-plan.md):
 * every planned request of every workstream, with its model, verified price,
 * expected input and output tokens, expected cost, worst case (every attempt
 * at its full output cap) and the cost of one retry. No API call.
 *
 * Where the data exists the input is measured from it: the adversarial cases
 * are built from the real seasons and their detection prompts sized exactly
 * (then corrected by the measured actual/estimate ratio); the seeded cases
 * reuse the catalog of the 2026-10-30 run. Seasons that don't exist yet (the
 * unseen seasons of A, the 20-episode season of D) are sized from the
 * measured per-stage averages of the earlier runs. Output sizes are the
 * measured means × OUTPUT_MARGIN; an operation never measured (Opus as a
 * detector, adjudication) is marked "assumed".
 */

export const OUTPUT_MARGIN = 1.25;
/** Actual input ÷ our estimate, measured over 638 Script Doctor calls (1.10) and 120 generation calls (1.03–1.28): 1.15 covers both. */
export const INPUT_CALIBRATION = 1.15;

type Measured = { inputTokens: number; outputTokens: number; calls: number; source: string };

/** Mean input/output per (stage, model) over the given runs' call logs. */
export function measuredUsage(outDir: string, runs: readonly string[]): Map<string, Measured> {
  const sums = new Map<string, { i: number; o: number; n: number; source: Set<string> }>();
  for (const run of runs) {
    const path = join(outDir, run, "calls.jsonl");
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const call = JSON.parse(line) as { stage: string; model: string; outcome: string; inputTokens: number; outputTokens: number; attempts: number };
      if (call.outcome !== "ok") continue;
      const key = `${call.stage.replace(/-repeat$/, "")}|${call.model}`;
      const entry = sums.get(key) ?? { i: 0, o: 0, n: 0, source: new Set<string>() };
      entry.i += call.inputTokens / call.attempts;
      entry.o += call.outputTokens / call.attempts;
      entry.n += 1;
      entry.source.add(run);
      sums.set(key, entry);
    }
  }
  return new Map([...sums].map(([key, v]) => [key, { inputTokens: v.i / v.n, outputTokens: v.o / v.n, calls: v.n, source: [...v.source].join(", ") }]));
}

export type PlannedLine = {
  workstream: Workstream;
  step: string;
  model: SupportedModel;
  operation: AIOperationName;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  basis: string;
  expectedUsd: number;
  worstUsd: number;
  retryUsd: number;
};

function line(workstream: Workstream, step: string, model: SupportedModel, operation: AIOperationName, requests: number, inputTokens: number, outputTokens: number, basis: string, cap?: number): PlannedLine {
  const config = AI_OPERATIONS[operation];
  const maxOut = cap ? Math.min(cap, config.maxOutputTokens) : config.maxOutputTokens;
  const one = costUsd(model, { inputTokens, outputTokens });
  return {
    workstream,
    step,
    model,
    operation,
    requests,
    inputTokens: Math.round(inputTokens),
    outputTokens: Math.round(outputTokens),
    basis,
    expectedUsd: one * requests,
    worstUsd: worstCaseUsd(model, inputTokens, maxOut, config.maxAttempts) * requests,
    retryUsd: costUsd(model, { inputTokens, outputTokens: maxOut }) * requests,
  };
}

export type NextStagePlan = {
  lines: PlannedLine[];
  facts: Record<string, string | number>;
  adversarial: { cases: number; sha256: string; shortfalls: { stratum: string; wanted: number; built: number }[]; strata: string[] };
  crossModelCases: string[];
  longContextCases: number;
};

const SONNET: SupportedModel = "claude-sonnet-5-5";
const OPUS: SupportedModel = "claude-opus-5-5";

export function planNextStage(outDir: string, seededRuns: readonly string[], measuredRuns: readonly string[]): NextStagePlan {
  const m = measuredUsage(outDir, measuredRuns);
  const get = (stage: string, model: SupportedModel) => m.get(`${stage}|${model}`) ?? null;
  const out = (stage: string, model: SupportedModel, fallback: number) => (get(stage, model)?.outputTokens ?? fallback) * OUTPUT_MARGIN;
  const input = (stage: string, model: SupportedModel, fallback: number) => (get(stage, model)?.inputTokens ?? fallback) * INPUT_CALIBRATION;
  const basis = (stage: string, model: SupportedModel) => (get(stage, model) ? `measured (${get(stage, model)!.calls} calls)` : "assumed");

  const lines: PlannedLine[] = [];
  const sources = loadSourceSeasons(outDir, seededRuns);
  const avgEpisodes = sources.reduce((s, x) => s + x.season.episodes.length, 0) / sources.length;
  const detectIn10 = input("detect", SONNET, 25_500);

  // ---- A: four unseen seasons (two written by each model), detected blind and adjudicated.
  const A_SEASONS = 4;
  for (const model of [SONNET, OPUS]) {
    const seasons = A_SEASONS / 2;
    lines.push(line("A", "generate: story bible", model, "generateStoryBible", seasons, input("bible", model, 3_300), out("bible", model, 3_400), basis("bible", model)));
    lines.push(line("A", "generate: outline (10 episodes)", model, "generateEpisodeOutline", seasons, input("outline", model, 5_700), out("outline", model, 3_900), basis("outline", model)));
    lines.push(line("A", "generate: scripts (10 per season)", model, "generateEpisodeScript", seasons * 10, input("scripts", model, 7_600), out("scripts", model, 2_500), basis("scripts", model)));
  }
  lines.push(line("A", "blind detection, Sonnet ×2 (stability)", SONNET, "detectContinuity", A_SEASONS * 2, detectIn10, out("detect", SONNET, 1_200), basis("detect", SONNET), 10_000));
  lines.push(line("A", "blind detection, Opus", OPUS, "detectContinuity", A_SEASONS, detectIn10, out("detect", SONNET, 1_200) * 1.5, "assumed (Sonnet's measured output ×1.5)", 10_000));
  // Union of three runs ≈ 8 flags a season (natural seasons: 4 verified per run, half shared); ~140 tokens a verdict.
  const adjudicationIn = detectIn10 + 8 * 180 * INPUT_CALIBRATION;
  lines.push(line("A", "adjudication, Sonnet", SONNET, "adjudicateContinuity", A_SEASONS, adjudicationIn, 8 * 140 * OUTPUT_MARGIN, "assumed (≈8 flags × 140 tokens)", 6_000));
  lines.push(line("A", "adjudication, Opus", OPUS, "adjudicateContinuity", A_SEASONS, adjudicationIn, 8 * 140 * OUTPUT_MARGIN, "assumed (≈8 flags × 140 tokens)", 6_000));
  lines.push(line("A", "compile check of adjudicateContinuity (Sonnet, Opus)", OPUS, "adjudicateContinuity", 2, 2_000, 1, "max_tokens: 1", 1));

  // ---- B: the seeded cases' round 1 (one per stratum), Opus detecting and Sonnet evaluating; Sonnet's own run is the 2026-10-30 data.
  const { built } = buildCatalog(sources);
  const crossModel = built.filter((c) => c.round === 1);
  const seededIn = crossModel.reduce((sum, c) => sum + estimateRequestTokens(detectionRequest(c.season).system, detectionRequest(c.season).prompt, detectionRequest(c.season).schema), 0) / crossModel.length;
  lines.push(line("B", "detection, Opus (seeded round 1)", OPUS, "detectContinuity", crossModel.length, seededIn * INPUT_CALIBRATION, out("detect", SONNET, 1_200) * 1.5, "input: exact prompts ×1.15; output assumed (Sonnet ×1.5)", 10_000));
  lines.push(line("B", "evaluation, Sonnet (of Opus's flags)", SONNET, "evaluateContinuity", crossModel.length, input("evaluate", OPUS, 29_000), out("evaluate", OPUS, 830), `measured on Opus (${get("evaluate", OPUS)?.calls ?? 0} calls)`, 8_000));

  // ---- C: the adversarial set, Sonnet detecting and repairing, Opus evaluating failures.
  const adversarial = buildAdversarialCatalog(sources);
  const advIn =
    adversarial.built.reduce((sum, c) => {
      const request = detectionRequest(c.season);
      return sum + estimateRequestTokens(request.system, request.prompt, request.schema);
    }, 0) / Math.max(1, adversarial.built.length);
  const n = adversarial.built.length;
  lines.push(line("C", "detection, Sonnet", SONNET, "detectContinuity", n, advIn * INPUT_CALIBRATION, out("detect", SONNET, 1_200), "input: exact prompts ×1.15; output measured", 10_000));
  lines.push(line("C", "repair, Sonnet (where repairable flags)", SONNET, "repairContinuity", n, input("repair", SONNET, 10_700), out("repair", SONNET, 240) * 2, "measured; output ×2 for multi-place fixes", 6_000));
  lines.push(line("C", "re-check, Sonnet (where patched)", SONNET, "detectContinuity", Math.ceil(n * 0.75), advIn * INPUT_CALIBRATION, out("recheck", SONNET, 1_150), "measured; ~¾ of cases patch", 10_000));
  lines.push(line("C", "evaluation, Opus (failures)", OPUS, "evaluateContinuity", Math.ceil(n * 0.6), input("evaluate", OPUS, 29_000), out("evaluate", OPUS, 830), "measured; ~60% expected to need it", 8_000));

  // ---- D: one 20-episode season (Sonnet), the seeded cuts and the controls, detection only.
  lines.push(line("D", "generate: story bible", SONNET, "generateStoryBible", 1, input("bible", SONNET, 3_300), out("bible", SONNET, 3_400), basis("bible", SONNET)));
  lines.push(line("D", "generate: outline (20 episodes)", SONNET, "generateEpisodeOutline", 1, input("outline", SONNET, 5_700), out("outline", SONNET, 3_900) * 2, "measured ×2 (20 episodes)"));
  lines.push(line("D", "generate: scripts (20)", SONNET, "generateEpisodeScript", 20, input("scripts", SONNET, 7_600), out("scripts", SONNET, 2_500), basis("scripts", SONNET)));
  const perEpisodeIn = detectIn10 / avgEpisodes;
  const lcCases = PAIRS.flatMap((pair) => LENGTHS.filter((length) => pair.to <= length));
  for (const length of LENGTHS) {
    const cases = lcCases.filter((l) => l === length).length;
    lines.push(line("D", `detection, Sonnet — ${length}-episode cut (${cases} seeded + control ×2)`, SONNET, "detectContinuity", cases + 2, perEpisodeIn * length, out("detect", SONNET, 1_200) * (length / 10), "measured per episode, scaled", 10_000));
  }

  return {
    lines,
    facts: {
      measuredFrom: measuredRuns.join(", "),
      seasonsOnDisk: sources.length,
      unseenSeasonsOnDisk: 0,
      averageEpisodes: avgEpisodes,
      detectInputPer10Episodes: Math.round(detectIn10),
      prices: Object.entries(MODEL_PRICES).map(([model, p]) => `${model} $${p.inputPerMillion}/$${p.outputPerMillion}`).join("; "),
    },
    adversarial: { cases: n, sha256: adversarial.catalog.sha256, shortfalls: adversarial.catalog.shortfalls, strata: [...new Set(adversarial.built.map((c) => c.stratum))] },
    crossModelCases: crossModel.map((c) => c.id),
    longContextCases: lcCases.length,
  };
}

const usd = (v: number) => `$${v.toFixed(2)}`;

export function renderNextStageDryRun(plan: NextStagePlan, budget: { plan: BudgetPlan; ledgerUsd: number }): string {
  const ws = ["A", "B", "C", "D"] as const;
  const sum = (w: string, key: "expectedUsd" | "worstUsd" | "retryUsd") => plan.lines.filter((l) => l.workstream === w).reduce((s, l) => s + l[key], 0);
  const total = (key: "expectedUsd" | "worstUsd" | "retryUsd") => plan.lines.reduce((s, l) => s + l[key], 0);
  const spentSince = Math.max(0, budget.ledgerUsd - budget.plan.baselineLedgerUsd);
  const out: string[] = [];
  out.push("# Next-stage evaluation — dry run (no API call)");
  out.push(
    `Generated by \`npm run bench:next-stage:dry\`. Prices verified for this session's models (${plan.facts.prices} per million input/output tokens). Input sizes are corrected by ×${INPUT_CALIBRATION} (measured actual ÷ estimate); output sizes are measured means ×${OUTPUT_MARGIN} unless marked assumed. Measured from: ${plan.facts.measuredFrom}.`,
  );
  out.push(
    `Budget plan: ${budget.plan.approval ? `approved by ${budget.plan.approval.by} on ${budget.plan.approval.at} for workstream(s) ${budget.plan.approvedWorkstreams.join(", ") || "none"} (the others refuse)` : "**not approved — every live run refuses**"}; global budget ${usd(budget.plan.globalBudgetUsd)}; caps A ${usd(budget.plan.workstreamCapsUsd.A)}, B ${usd(budget.plan.workstreamCapsUsd.B)}, C ${usd(budget.plan.workstreamCapsUsd.C)}, D ${usd(budget.plan.workstreamCapsUsd.D)}. Ledger now ${usd(budget.ledgerUsd)} (baseline ${usd(budget.plan.baselineLedgerUsd)}, ${usd(spentSince)} spent since).`,
  );
  out.push("## Summary by workstream");
  out.push(
    [
      "| Workstream | Requests | Expected | Worst case (every attempt at its output cap) | One retry on every request | Cap |",
      "|---|---:|---:|---:|---:|---:|",
      ...ws.map((w) => `| ${w} | ${plan.lines.filter((l) => l.workstream === w).reduce((s, l) => s + l.requests, 0)} | ${usd(sum(w, "expectedUsd"))} | ${usd(sum(w, "worstUsd"))} | ${usd(sum(w, "retryUsd"))} | ${usd(budget.plan.workstreamCapsUsd[w])} |`),
      `| **All** | ${plan.lines.reduce((s, l) => s + l.requests, 0)} | **${usd(total("expectedUsd"))}** | ${usd(total("worstUsd"))} | ${usd(total("retryUsd"))} | ${usd(budget.plan.globalBudgetUsd)} (global) |`,
    ].join("\n"),
  );
  out.push(
    "The worst case is what the budget guard reserves before each request; it never all happens at once (the guard stops scheduling first). The expected cost is the planning number; the caps bound what can actually be spent.",
  );
  out.push("## Every planned request");
  out.push(
    [
      "| WS | Step | Model | Operation | Requests | Input tok/req | Output tok/req | Basis | Expected | Worst | Retry |",
      "|---|---|---|---|---:|---:|---:|---|---:|---:|---:|",
      ...plan.lines.map((l) => `| ${l.workstream} | ${l.step} | ${l.model} | ${l.operation} | ${l.requests} | ${l.inputTokens} | ${l.outputTokens} | ${l.basis} | ${usd(l.expectedUsd)} | ${usd(l.worstUsd)} | ${usd(l.retryUsd)} |`),
    ].join("\n"),
  );
  out.push("## Data");
  out.push(
    [
      `- Real seasons on disk: ${plan.facts.seasonsOnDisk} (avg ${Number(plan.facts.averageEpisodes).toFixed(1)} episodes); all were used by the 2026-10-30 runs — **no unseen season exists**. A generates 4 from the unused seed set seeds-v2; D generates one 20-episode season from seeds-v2.`,
      `- B reuses the frozen seeded catalog's round 1: ${plan.crossModelCases.length} cases (${plan.crossModelCases.join(", ")}). Sonnet's detection and Opus's evaluation of the same inputs already exist (run 20261030T023640Z-live-continuity).`,
      `- C: ${plan.adversarial.cases} adversarial cases, catalog SHA-256 \`${plan.adversarial.sha256.slice(0, 16)}…\`, strata ${plan.adversarial.strata.length}${plan.adversarial.shortfalls.length ? `; shortfalls: ${plan.adversarial.shortfalls.map((s) => `${s.stratum} ${s.built}/${s.wanted}`).join(", ")}` : ""}.`,
      `- D: ${plan.longContextCases} seeded cuts (pairs ${PAIRS.map((p) => `${p.from}→${p.to}`).join(", ")} × lengths ${LENGTHS.join("/")}) + ${LENGTHS.length} clean controls (each detected twice). 30 episodes is beyond the product's 20-episode limit: not tested.`,
    ].join("\n"),
  );
  return `${out.join("\n\n")}\n`;
}

export function nextStageDryRun(outDir: string) {
  const plan = planNextStage(outDir, ["20261029T022901Z-live", "20261029T135359Z-live"], [
    "20261029T022901Z-live",
    "20261030T023640Z-live-continuity",
    "20261030T031242Z-live-continuity",
  ]);
  const budgetPlan = readBudgetPlan("benchmarks/plans/next-stage-budget.json");
  return { plan, markdown: renderNextStageDryRun(plan, { plan: budgetPlan, ledgerUsd: totalSpent(readSpend(outDir)) }) };
}
