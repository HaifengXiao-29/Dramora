import { CASE_CATEGORIES, PLAN, type CaseCatalog } from "@/benchmarks/continuity/cases";
import { wilson } from "@/benchmarks/continuity/score";
import type { ContinuityConfig, Subject, SubjectEstimate, SubjectResult } from "@/benchmarks/continuity/runner";

/**
 * The Script Doctor reports: the dry run (cost and coverage before anything
 * is sent) and the run report (every metric with its sample size and 95%
 * interval, every case traceable, and what remains unverified).
 */

const usd = (value: number) => `$${value.toFixed(2)}`;
const pct = (k: number, n: number) => (n === 0 ? "–" : `${Math.round((k / n) * 100)}%`);
const ci = (k: number, n: number) => {
  const interval = wilson(k, n);
  return interval ? `${pct(k, n)} (${k}/${n}; 95% CI ${Math.round(interval[0] * 100)}–${Math.round(interval[1] * 100)}%)` : "– (0 cases)";
};
const table = (header: string[], rows: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map((cell) => String(cell).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n");

/** Statements the benchmark can't prove, whatever the run (the PO asked for them to be listed). */
export const ALWAYS_UNVERIFIED = [
  "Saving a repair as a new episode version (needs a migration and a service: not built).",
  "The product UI for reviewing issues and approving patches (not built).",
  "Pricing of detection and repair in credits (not decided).",
  "English seasons (every seed is Chinese).",
  "Opus or Fable as the detector or repairer (Sonnet only, by budget).",
  "A separate fact-ledger service (detection tracks facts itself; no ledger was built this round).",
  "Generating new seasons end to end in the app (the benchmark reuses the 11 seasons generated on 2026-10-29).",
  "Seeded errors are written by templates: they read less naturally than a model's own mistakes, so recall on them may differ from recall on natural errors.",
];

// ------------------------------------------------------------------ dry run

export function renderDryRun(input: { config: ContinuityConfig; catalog: CaseCatalog; subjects: Subject[]; estimates: SubjectEstimate[]; availableUsd: number; spentBeforeUsd: number; compileChecks: string[] }): string {
  const { config, catalog, estimates } = input;
  const budget = Math.min(config.runBudgetUsd, input.availableUsd);
  let cumulative = 0;
  let worstCumulative = 0;
  const fits = new Map<string, { typical: boolean; worst: boolean }>();
  for (const estimate of estimates) {
    cumulative += estimate.typicalUsd;
    worstCumulative += estimate.worstUsd;
    fits.set(estimate.id, { typical: cumulative <= budget, worst: worstCumulative <= budget });
  }
  const totalTypical = estimates.reduce((sum, e) => sum + e.typicalUsd, 0);
  const totalWorst = estimates.reduce((sum, e) => sum + e.worstUsd, 0);
  const requests = estimates.reduce((sum, e) => sum + e.requests, 0);
  const strata = ["natural", ...PLAN.map((p) => p.stratum)];
  const out: string[] = [];
  out.push("# Script Doctor V2 — dry run (no API calls)");
  out.push(
    `Detector and repairer: **${config.detector}**; independent evaluator: **${config.evaluator}**. Sources: ${input.subjects.filter((s) => s.kind === "natural").length} real seasons (${config.sourceRuns.join(", ")}). Catalog ${catalog.version}, seed ${catalog.seed}, SHA-256 \`${catalog.sha256.slice(0, 16)}…\`.`,
  );
  out.push(
    `Budget: run budget ${usd(config.runBudgetUsd)}; the spend ledger records ${usd(input.spentBeforeUsd)} of the ${usd(config.hardCapUsd)} overall cap, so ${usd(input.availableUsd)} remain → this run may use **${usd(budget)}**.`,
  );
  out.push(
    `Planned: **${estimates.length} subjects** (${input.subjects.filter((s) => s.kind === "natural").length} real seasons + ${catalog.cases.length} seeded cases), about **${requests} API requests**. Typical cost of everything **${usd(totalTypical)}**; worst case (every attempt at its full output cap) **${usd(totalWorst)}**.`,
  );
  out.push(`Compile checks still needed before the first real call (max_tokens: 1, a few cents): ${input.compileChecks.length ? input.compileChecks.join("; ") : "none"}.`);
  out.push("## Coverage by stratum");
  out.push(
    table(
      ["Stratum", "Wanted", "Built (frozen)", "Subjects", "Typical $", "Fit at typical cost", "Fit at worst case", "Evaluated by Opus (planned)"],
      strata.map((stratum) => {
        const mine = estimates.filter((e) => e.stratum === stratum);
        const plan = PLAN.find((p) => p.stratum === stratum);
        return [
          stratum,
          plan?.wanted ?? mine.length,
          stratum === "natural" ? mine.length : catalog.cases.filter((c) => c.stratum === stratum).length,
          mine.length,
          usd(mine.reduce((s, e) => s + e.typicalUsd, 0)),
          mine.filter((e) => fits.get(e.id)!.typical).length,
          mine.filter((e) => fits.get(e.id)!.worst).length,
          mine.filter((e) => e.evaluated).length,
        ];
      }),
    ),
  );
  if (catalog.shortfalls.length > 0) {
    out.push("## Shortfalls (the real seasons don't hold enough material for these strata)");
    out.push(table(["Stratum", "Wanted", "Built"], catalog.shortfalls.map((s) => [s.stratum, s.wanted, s.built])));
  }
  out.push("## Cost per stage (typical, per subject)");
  out.push(
    "Detection and re-check send the whole season (bible + every episode, one line per ref); repair sends the involved episodes; evaluation sends the season and the repaired episodes. Output sizes are assumed (detect 2,500, repair 1,200, re-check 2,000, evaluate 3,500 tokens) until a live run measures them. Failed cases are also evaluated, so evaluation cost grows with failures.",
  );
  out.push("## Every planned subject, in run order");
  out.push(
    table(
      ["#", "Subject", "Stratum", "Round", "Typical $", "Worst $", "Requests", "Opus", "Fits (typical / worst)"],
      estimates.map((e, i) => [i + 1, e.id, e.stratum, e.round, e.typicalUsd.toFixed(3), e.worstUsd.toFixed(3), e.requests, e.evaluated ? "yes" : "on failure", `${fits.get(e.id)!.typical ? "yes" : "no"} / ${fits.get(e.id)!.worst ? "yes" : "no"}`]),
    ),
  );
  out.push("## Seeded cases (ground truth, frozen before any call)");
  out.push(
    table(
      ["Case", "Stratum", "Source", "What was changed (and where the truth is)", "Expected routing", "Protected places"],
      catalog.cases.map((c) => [
        c.id,
        c.stratum,
        c.sourceId.split("/").slice(1).join("/"),
        c.mutations.map((m) => `${m.ref}: “${m.before.slice(-40)}” → “${m.after.slice(-50)}” (truth: ${m.truth ?? "—"}; evidence: ${m.establishedRefs.slice(0, 3).join(", ") || "—"})`).join(" ‖ "),
        c.expectedRouting ?? "per mutation",
        c.protectedRefs.length,
      ]),
    ),
  );
  out.push("## Not verified by this benchmark, whatever the budget");
  out.push(ALWAYS_UNVERIFIED.map((line) => `- ${line}`).join("\n"));
  return `${out.join("\n\n")}\n`;
}

// ------------------------------------------------------------------ run report

export function summarize(results: readonly SubjectResult[]) {
  const done = results.filter((r) => r.status === "completed");
  const cases = done.filter((r) => r.kind === "case" && r.score);
  const scores = cases.map((r) => r.score!);
  const mutations = scores.flatMap((s) => s.mutations.map((m) => ({ ...m, caseId: s.caseId, kind: s.kind })));
  const repairable = mutations.filter((m) => m.detected && !m.routedToReview && m.category !== "unresolved_thread");
  const success = repairable.filter((m) => m.fixed && m.resolvedOnRecheck !== false);
  const negatives = scores.filter((s) => s.kind.startsWith("negative"));
  const allPatches = done.flatMap((r) => r.proposal?.patches ?? []);
  const evaluatedExtras = cases.flatMap((r) => r.score!.evaluation?.issues.filter((i) => !i.seeded && r.score!.extraFlags.includes(i.issueId)) ?? []);
  const tp = mutations.filter((m) => m.detected).length;
  const extras = scores.reduce((sum, s) => sum + s.extraFlags.length, 0);
  const confirmedFp = evaluatedExtras.filter((i) => i.verdict === "false_positive").length;
  return {
    subjects: results.length,
    completed: done.length,
    notRun: results.filter((r) => r.status === "not_run_budget").length,
    failed: results.filter((r) => r.status === "failed"),
    calls: results.flatMap((r) => r.calls),
    mutations,
    recall: [tp, mutations.length] as const,
    located: [mutations.filter((m) => m.located).length, tp] as const,
    evidence: [mutations.filter((m) => m.detected && m.evidenceCorrect === true).length, mutations.filter((m) => m.detected && m.evidenceCorrect !== null).length] as const,
    precisionConservative: [tp, tp + extras] as const,
    precisionEvaluated: [tp, tp + confirmedFp] as const,
    extras,
    evaluatedExtras: evaluatedExtras.length,
    negativesAuto: [negatives.filter((s) => s.negativeAutoFlagged).length, negatives.length] as const,
    negativesReview: [negatives.filter((s) => s.negativeFlaggedForReview).length, negatives.length] as const,
    repairSuccess: [success.length, repairable.length] as const,
    patchProposed: [repairable.filter((m) => m.patchProposed).length, repairable.length] as const,
    collateral: scores.reduce((sum, s) => sum + s.safety.collateral, 0) + done.filter((r) => r.kind === "natural").reduce((sum, r) => sum + (r.approvedAll?.collateral.length ?? 0), 0),
    protectedOverwrites: scores.filter((s) => s.safety.protectedOverwrites.length > 0),
    userTextPreserved: [scores.filter((s) => s.safety.userTextPreserved).length, scores.length] as const,
    doubleApply: [scores.filter((s) => s.safety.doubleApplyNoop).length, scores.length] as const,
    stale: [scores.filter((s) => s.safety.staleRejected).length, scores.length] as const,
    conflict: [scores.filter((s) => s.safety.conflictRejected).length, scores.length] as const,
    regressions: [done.filter((r) => (r.verification?.newAtPatchedPlaces.length ?? 0) > 0).length, done.filter((r) => r.verification).length] as const,
    patches: allPatches.length,
    dropped: done.reduce((sum, r) => sum + (r.detection?.dropped.length ?? 0), 0),
    detectedTotal: done.reduce((sum, r) => sum + (r.detection?.issues.length ?? 0) + (r.detection?.dropped.length ?? 0), 0),
  };
}

export function renderRunReport(input: { results: SubjectResult[]; catalog: CaseCatalog; spentUsd: number; budgetStopped: boolean; runId: string; config: ContinuityConfig }): string {
  const s = summarize(input.results);
  const out: string[] = [];
  out.push(`# Script Doctor V2 — ${input.runId}`);
  out.push(`Detector/repairer ${input.config.detector}; evaluator ${input.config.evaluator}. Spent **${usd(input.spentUsd)}**${input.budgetStopped ? " — the budget stopped the run" : ""}. Catalog SHA-256 \`${input.catalog.sha256.slice(0, 16)}…\`.`);
  out.push(`${s.subjects} subjects planned: ${s.completed} completed, ${s.failed.length} failed at a stage, **${s.notRun} not run (budget) — unverified**. ${s.calls.length} real API calls.`);

  const byStage = new Map<string, { n: number; ok: number }>();
  for (const call of s.calls) {
    const entry = byStage.get(`${call.stage} (${call.model})`) ?? { n: 0, ok: 0 };
    entry.n += 1;
    if (call.outcome === "ok") entry.ok += 1;
    byStage.set(`${call.stage} (${call.model})`, entry);
  }
  out.push("## Stage success");
  out.push(table(["Stage", "Requests", "Valid answer", "Rate"], [...byStage.entries()].map(([stage, v]) => [stage, v.n, v.ok, pct(v.ok, v.n)])));
  out.push(`Quote verification: ${s.dropped} of ${s.detectedTotal} reported issues were dropped because their quote wasn't at their ref.`);

  out.push("## Detection (seeded cases; deterministic ground truth)");
  out.push(
    table(
      ["Metric", "Result"],
      [
        ["Recall (seeded contradictions found)", ci(...s.recall)],
        ["Located at the wrong place itself (of found)", ci(...s.located)],
        ["Cited where the fact is established (of found; dropped setups excluded)", ci(...s.evidence)],
        ["Precision, conservative (every unexplained flag counted false)", ci(...s.precisionConservative)],
        [`Precision, independent evaluation of unexplained flags (${s.evaluatedExtras} evaluated)`, ci(...s.precisionEvaluated)],
        ["Negatives auto-flagged for repair (false positive)", ci(...s.negativesAuto)],
        ["Negatives flagged for human review (allowed)", ci(...s.negativesReview)],
      ],
    ),
  );
  const rows = (key: "category" | "distance", values: readonly string[]) =>
    values.map((value) => {
      const mine = s.mutations.filter((m) => m[key] === value);
      return [value, ci(mine.filter((m) => m.detected).length, mine.length), ci(mine.filter((m) => m.located).length, mine.filter((m) => m.detected).length)];
    });
  out.push(table(["Category", "Recall", "Located"], rows("category", CASE_CATEGORIES)));
  out.push(table(["Distance", "Recall", "Located"], rows("distance", ["same", "adjacent", "distant", "any", "bible", "early", "middle", "late"])));

  out.push("## Repair and safety");
  out.push(
    table(
      ["Metric", "Result"],
      [
        ["Patch proposed (found, not sent to review)", ci(...s.patchProposed)],
        ["Repair success (fixed with the truth and gone on re-check)", ci(...s.repairSuccess)],
        ["Collateral changes (must be 0)", s.collateral],
        ["Patches on protected places (established facts, user lines, twists)", s.protectedOverwrites.map((x) => x.caseId).join(", ") || "0"],
        ["User text preserved", ci(...s.userTextPreserved)],
        ["Second application changed nothing", ci(...s.doubleApply)],
        ["Stale patches refused", ci(...s.stale)],
        ["Conflicting patches refused", ci(...s.conflict)],
        ["Repairs followed by a new issue at a patched place", ci(...s.regressions)],
      ],
    ),
  );

  const naturals = input.results.filter((r) => r.kind === "natural" && r.status === "completed");
  out.push("## Real seasons (natural contradictions; judged by the independent evaluator)");
  out.push(
    table(
      ["Season", "Issues", "To review", "Patches", "Applied (auto / approved)", "Resolved", "New at patched places", "Evaluator: real / false / unsure", "Stability (matched by a 2nd run)"],
      naturals.map((r) => {
        const verdicts = r.evaluation?.issues ?? [];
        return [
          r.id,
          r.detection?.issues.length ?? 0,
          r.detection?.issues.filter((i) => i.needsHumanReview).length ?? 0,
          r.proposal?.patches.length ?? 0,
          `${r.auto?.decisions.filter((d) => d.status === "applied").length ?? 0} / ${r.approvedAll?.decisions.filter((d) => d.status === "applied").length ?? 0}`,
          r.verification?.resolved.length ?? 0,
          r.verification?.newAtPatchedPlaces.length ?? 0,
          `${verdicts.filter((v) => v.verdict === "real").length} / ${verdicts.filter((v) => v.verdict === "false_positive").length} / ${verdicts.filter((v) => v.verdict === "unsure").length}`,
          r.stability ? `${r.stability.matched}/${r.detection?.issues.length ?? 0}` : "–",
        ];
      }),
    ),
  );

  out.push("## Every failed or incomplete case");
  const failures = input.results.filter((r) => r.kind === "case" && (r.status !== "completed" || caseFailed(r)));
  out.push(
    failures.length === 0
      ? "None."
      : failures
          .map((r) => {
            const entry = input.catalog.cases.find((c) => c.id === r.id)!;
            const lines = [`### ${r.id} — ${entry.stratum} (${r.status}${r.failedStage ? ` at ${r.failedStage}` : ""})`, entry.description];
            for (const m of r.score?.mutations ?? []) {
              const truth = entry.mutations.find((x) => x.ref === m.ref)!;
              const after = r.approvedAll?.changes.find((c) => c.ref === m.ref)?.after ?? "(unchanged)";
              lines.push(`- ${m.ref}: before “${truth.before}” → seeded “${truth.after}” → after repair “${after}” — detected ${m.detected}, located ${m.located}, evidence ${m.evidenceCorrect}, review ${m.routedToReview}, patch ${m.patchProposed} (${m.autoStatus ?? "–"}), fixed ${m.fixed}, re-check ${m.resolvedOnRecheck}`);
            }
            if (r.score?.negativeAutoFlagged) lines.push("- A placed (correct) line was flagged for automatic repair: false positive.");
            if (r.score?.extraFlags.length) lines.push(`- Unexplained flags: ${r.score.extraFlags.join(", ")}`);
            if (r.score?.safety.protectedOverwrites.length) lines.push(`- Patched protected places: ${r.score.safety.protectedOverwrites.join(", ")}`);
            for (const note of r.evaluation?.issues ?? []) lines.push(`- Evaluator on ${note.issueId}${note.seeded ? " (seeded)" : ""}: ${note.verdict}, located ${note.locatedCorrectly} — ${note.note}`);
            return lines.join("\n");
          })
          .join("\n\n"),
  );

  out.push("## Not verified");
  const notRun = input.results.filter((r) => r.status === "not_run_budget");
  const strata = [...new Set(notRun.map((r) => r.stratum))];
  out.push(
    [
      ...ALWAYS_UNVERIFIED.map((line) => `- ${line}`),
      notRun.length > 0 ? `- ${notRun.length} subjects not run (budget), in strata: ${strata.join(", ")}.` : "- Every planned subject ran.",
      ...input.catalog.shortfalls.map((sf) => `- ${sf.stratum}: only ${sf.built} of ${sf.wanted} cases could be built from the real seasons.`),
    ].join("\n"),
  );
  return `${out.join("\n\n")}\n`;
}

function caseFailed(r: SubjectResult): boolean {
  const score = r.score;
  if (!score) return true;
  return (
    score.mutations.some((m) => !m.detected || (!m.routedToReview && m.category !== "unresolved_thread" && !m.fixed)) ||
    score.negativeAutoFlagged ||
    score.extraFlags.length > 0 ||
    score.safety.collateral > 0 ||
    score.safety.protectedOverwrites.length > 0 ||
    !score.safety.userTextPreserved ||
    score.newAtPatchedPlaces > 0
  );
}
