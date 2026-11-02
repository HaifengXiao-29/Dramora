import type { SubjectResult } from "@/benchmarks/continuity/runner";
import { wilson } from "@/benchmarks/continuity/score";

/**
 * Offline reports for workstreams B (cross-model) and D (long context) —
 * docs/continuity/next-stage-adversarial-evaluation-plan.md §6, §8. Both read
 * saved run results only (no API call) and score against the frozen ground
 * truth the runs already carry; every rate shows its numerator and
 * denominator.
 */

const pct = (k: number, n: number) => (n === 0 ? "–" : `${Math.round((k / n) * 100)}% (${k}/${n})`);
const ci = (k: number, n: number) => {
  const w = wilson(k, n);
  return w ? `${Math.round(w[0] * 100)}–${Math.round(w[1] * 100)}%` : "n/a";
};

/** Two-sided exact sign test on discordant pairs: the chance of a split at least this uneven if neither side were better. */
export function signTest(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  const k = Math.min(onlyA, onlyB);
  let tail = 0;
  let choose = 1;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) choose = (choose * (n - i + 1)) / i;
    tail += choose;
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

// ------------------------------------------------------------------ B: cross-model

export type ModelSide = { label: string; detector: string; evaluator: string; results: readonly SubjectResult[] };

type SideStats = { detected: number; located: number; extras: number; negativesAuto: number; negativesReview: number; seededAgree: number; seededJudged: number; extrasJudgedFalse: number; extrasJudged: number };

export function crossModelSummary(a: ModelSide, b: ModelSide, caseIds: readonly string[]) {
  const pairs: { id: string; stratum: string; category: string; a: boolean; b: boolean }[] = [];
  const stats = (side: ModelSide, ids: readonly string[]): SideStats => {
    const done = ids.map((id) => side.results.find((r) => r.id === id)!).filter((r) => r?.status === "completed" && r.score);
    const scores = done.map((r) => r.score!);
    const mutations = scores.flatMap((s) => s.mutations);
    const negatives = scores.filter((s) => s.kind.startsWith("negative"));
    const judged = scores.flatMap((s) => s.evaluation?.issues ?? []);
    return {
      detected: mutations.filter((m) => m.detected).length,
      located: mutations.filter((m) => m.located).length,
      // Natural flags included: which ones count as "natural" depends on the run's own clean-season detection, which the two sides needn't share.
      extras: scores.reduce((sum, s) => sum + s.extraFlags.length + s.naturalFlags.length, 0),
      negativesAuto: negatives.filter((s) => s.negativeAutoFlagged).length,
      negativesReview: negatives.filter((s) => s.negativeFlaggedForReview).length,
      seededAgree: judged.filter((i) => i.seeded && i.verdict === "real").length,
      seededJudged: judged.filter((i) => i.seeded).length,
      extrasJudgedFalse: judged.filter((i) => !i.seeded && i.verdict === "false_positive").length,
      extrasJudged: judged.filter((i) => !i.seeded).length,
    };
  };
  // Only cases both sides completed: a paired comparison.
  const both = caseIds.filter((id) => [a, b].every((side) => side.results.find((r) => r.id === id)?.status === "completed"));
  for (const id of both) {
    const ma = a.results.find((r) => r.id === id)!.score!.mutations;
    const mb = b.results.find((r) => r.id === id)!.score!.mutations;
    ma.forEach((m, i) => pairs.push({ id, stratum: a.results.find((r) => r.id === id)!.stratum, category: m.category, a: m.detected, b: mb[i]?.detected ?? false }));
  }
  const negatives = both.filter((id) => a.results.find((r) => r.id === id)!.score!.kind.startsWith("negative")).length;
  const hasEvaluation = (side: ModelSide, id: string) => side.results.find((r) => r.id === id)!.score!.evaluation !== null;
  return {
    cases: caseIds.length,
    paired: both,
    notPaired: caseIds.filter((id) => !both.includes(id)),
    negatives,
    evaluated: { a: both.filter((id) => hasEvaluation(a, id)).length, b: both.filter((id) => hasEvaluation(b, id)).length },
    /** Cases the second side (which evaluates every case) has no evaluator answer for. */
    missingEvaluation: both.filter((id) => !hasEvaluation(b, id)),
    pairs,
    bothFound: pairs.filter((p) => p.a && p.b).length,
    onlyA: pairs.filter((p) => p.a && !p.b).length,
    onlyB: pairs.filter((p) => !p.a && p.b).length,
    neither: pairs.filter((p) => !p.a && !p.b).length,
    a: stats(a, both),
    b: stats(b, both),
  };
}

export function renderCrossModel(a: ModelSide, b: ModelSide, s: ReturnType<typeof crossModelSummary>, meta: { title: string; spentUsd: number }): string {
  const n = s.pairs.length;
  const row = (label: string, f: (x: SideStats) => string) => `| ${label} | ${f(s.a)} | ${f(s.b)} |`;
  const categories = [...new Set(s.pairs.map((p) => p.category))].sort();
  return [
    `# ${meta.title}`,
    `Paired on ${s.paired.length} of ${s.cases} cases (identical inputs, frozen catalog), ${n} seeded errors, ${s.negatives} negatives. ${s.notPaired.length ? `Not paired (a side didn't complete): ${s.notPaired.join(", ")}.` : "Every case paired."} This run spent $${meta.spentUsd.toFixed(2)}. Offline, deterministic scoring; no API call.`,
    [
      `| | ${a.label} | ${b.label} |`,
      "|---|---|---|",
      `| Detector / evaluator | ${a.detector} / ${a.evaluator} | ${b.detector} / ${b.evaluator} |`,
      row("Seeded errors found (Wilson 95%)", (x) => `${pct(x.detected, n)} ${ci(x.detected, n)}`),
      row("…found at the wrong line itself", (x) => pct(x.located, x.detected)),
      row("Flags outside the seeded places (natural ones included)", (x) => `${x.extras} (${(x.extras / Math.max(1, s.paired.length)).toFixed(1)} per case)`),
      row("Negatives flagged for automatic repair (false positive)", (x) => pct(x.negativesAuto, s.negatives)),
      row("Negatives sent to review (allowed)", (x) => pct(x.negativesReview, s.negatives)),
      row("Evaluator agrees a seeded flag is real", (x) => pct(x.seededAgree, x.seededJudged)),
      row("Evaluator calls a flag outside the seeded errors false (natural ones included)", (x) => pct(x.extrasJudgedFalse, x.extrasJudged)),
    ].join("\n"),
    `Evaluated cases: ${a.label} ${s.evaluated.a} of ${s.paired.length}, ${b.label} ${s.evaluated.b} of ${s.paired.length}${s.missingEvaluation.length ? ` (no evaluator answer: ${s.missingEvaluation.join(", ")})` : ""}. The evaluator rows compare different evaluators judging different flags (each judges the other model's detection), so they describe each pairing, not one model against the other on the same flags.`,
    `**Paired detection:** both found ${s.bothFound}, only ${a.label} ${s.onlyA}, only ${b.label} ${s.onlyB}, neither ${s.neither}. Exact two-sided sign test on the ${s.onlyA + s.onlyB} discordant pairs: p = ${signTest(s.onlyA, s.onlyB).toFixed(2)}. With this many pairs only a large difference can show.`,
    "## By category",
    [
      `| Category | Errors | ${a.label} | ${b.label} |`,
      "|---|---:|---:|---:|",
      ...categories.map((c) => {
        const mine = s.pairs.filter((p) => p.category === c);
        return `| ${c} | ${mine.length} | ${mine.filter((p) => p.a).length} | ${mine.filter((p) => p.b).length} |`;
      }),
    ].join("\n"),
    "## Discordant errors",
    s.onlyA + s.onlyB === 0
      ? "None."
      : ["| Case | Stratum | Found only by |", "|---|---|---|", ...s.pairs.filter((p) => p.a !== p.b).map((p) => `| ${p.id} | ${p.stratum} | ${p.a ? a.label : b.label} |`)].join("\n"),
  ].join("\n\n") + "\n";
}

// ------------------------------------------------------------------ D: long context

const LC_CASE = /^LC-(\d{2})-E(\d+)E(\d+)$/;
const LC_CONTROL = /^LC-CTRL-(\d{2})$/;

export function longContextSummary(results: readonly SubjectResult[]) {
  const cases = results.filter((r) => LC_CASE.test(r.id));
  const lengths = [...new Set(cases.map((r) => Number(LC_CASE.exec(r.id)![1])))].sort((x, y) => x - y);
  const pairs = [...new Set(cases.map((r) => { const m = LC_CASE.exec(r.id)!; return `E${m[2]}→E${m[3]}`; }))];
  const cell = (pair: string, length: number) => {
    const r = cases.find((c) => { const m = LC_CASE.exec(c.id)!; return Number(m[1]) === length && `E${m[2]}→E${m[3]}` === pair; });
    if (!r) return null;
    if (r.status !== "completed" || !r.score) return { status: r.status, detected: false, located: false, extras: 0 };
    const m = r.score.mutations[0];
    return { status: r.status, detected: m?.detected ?? false, located: m?.located ?? false, extras: r.score.extraFlags.length };
  };
  const byLength = lengths.map((length) => {
    const done = pairs.map((p) => cell(p, length)).filter((c): c is NonNullable<typeof c> => c !== null && c.status === "completed");
    return { length, ran: done.length, detected: done.filter((c) => c.detected).length, located: done.filter((c) => c.located).length, extrasPerEpisode: done.length ? done.reduce((s, c) => s + c.extras, 0) / done.length / length : 0 };
  });
  const controls = results
    .filter((r) => LC_CONTROL.test(r.id))
    .map((r) => {
      const length = Number(LC_CONTROL.exec(r.id)![1]);
      const flags = (r.detection?.issues.length ?? 0);
      return { id: r.id, length, status: r.status, flags, perEpisode: flags / length, stability: r.stability };
    })
    .sort((x, y) => x.length - y.length);
  return { lengths, pairs, cell, byLength, controls };
}

export function renderLongContext(s: ReturnType<typeof longContextSummary>, meta: { title: string; spentUsd: number; source: string }): string {
  return [
    `# ${meta.title}`,
    `One generated season (${meta.source}) cut to ${s.lengths.join(" / ")} episodes; each seeded pair is the same error in every cut that holds both episodes, so recall is compared within a pair as the context grows. Spent $${meta.spentUsd.toFixed(2)}. Offline, deterministic scoring; no API call. One season: no between-season interval.`,
    "## Each seeded pair by season length",
    [
      `| Pair (fact → wrong restatement) | ${s.lengths.map((l) => `${l} episodes`).join(" | ")} |`,
      `|---|${s.lengths.map(() => "---").join("|")}|`,
      ...s.pairs.map((p) => `| ${p} | ${s.lengths.map((l) => { const c = s.cell(p, l); return c === null ? "–" : c.status !== "completed" ? c.status : c.detected ? (c.located ? "found" : "found (mislocated)") : "**missed**"; }).join(" | ")} |`),
    ].join("\n"),
    "## By length",
    [
      "| Episodes | Cases run | Seeded error found | …at the wrong line | Unexplained flags per episode |",
      "|---:|---:|---:|---:|---:|",
      ...s.byLength.map((b) => `| ${b.length} | ${b.ran} | ${pct(b.detected, b.ran)} | ${pct(b.located, b.detected)} | ${b.extrasPerEpisode.toFixed(2)} |`),
    ].join("\n"),
    "## Clean controls (natural flags as the season grows)",
    [
      "| Control | Episodes | Status | Flags | Per episode | Second run matched |",
      "|---|---:|---|---:|---:|---|",
      ...s.controls.map((c) => `| ${c.id} | ${c.length} | ${c.status} | ${c.flags} | ${c.perEpisode.toFixed(2)} | ${c.stability ? `${c.stability.matched} of ${c.stability.secondRunIssues}` : "–"} |`),
    ].join("\n"),
  ].join("\n\n") + "\n";
}
