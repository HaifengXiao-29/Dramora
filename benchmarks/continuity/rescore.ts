import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { CaseCatalog } from "@/benchmarks/continuity/cases";
import { renderRunReport, summarize } from "@/benchmarks/continuity/report";
import { DEFAULT_CONTINUITY_CONFIG, loadSubjects, type ContinuityConfig, type SubjectResult } from "@/benchmarks/continuity/runner";
import { issueHits, scoreCase, type CaseEvaluation } from "@/benchmarks/continuity/score";
import type { DetectedIssueAnswer } from "@/lib/ai/schemas/continuity";
import { verifyDetection, type ContinuityIssue } from "@/lib/continuity/detect";
import { applyPatches } from "@/lib/continuity/patch";
import { sameIssue, verifyRepair } from "@/lib/continuity/repair";

/**
 * Re-scores a finished run offline — no API call — after a deterministic fix
 * to the verifier or the scoring: every model answer the run saved (the
 * issues it kept and the ones it dropped) is verified again, patches are
 * re-applied, and each case is scored against the same frozen catalog
 * (its hash must match). What the saved answers can't tell is reported as
 * such: a detection rescued by the fix had no repair attempted in the run,
 * and the re-check's own dropped answers weren't saved.
 */

const key = (issue: { sourceRef: string; sourceQuote: string }) => `${issue.sourceRef.trim()}|${issue.sourceQuote}`;

/** A kept issue back in the shape the model answered (its own review flag recovered from the reasons). */
function asAnswer(issue: ContinuityIssue): DetectedIssueAnswer {
  return {
    category: issue.category,
    sourceRef: issue.sourceRef,
    sourceQuote: issue.sourceQuote,
    conflictingFact: issue.conflictingFact,
    evidence: issue.evidence,
    severity: issue.severity,
    confidence: issue.confidence,
    needsHumanReview: issue.reviewReasons.includes("the detector flagged it for review"),
    recommendation: issue.recommendation,
  };
}

export type RescoredResult = SubjectResult & { rescued: string[]; repairNotAttempted: string[] };

export function rescoreRun(runDir: string, config: ContinuityConfig = DEFAULT_CONTINUITY_CONFIG) {
  const stored = JSON.parse(readFileSync(join(runDir, "catalog.json"), "utf8")) as CaseCatalog;
  const { catalog, subjects } = loadSubjects(config);
  if (catalog.sha256 !== stored.sha256) throw new Error("The rebuilt catalog doesn't match the run's: re-scoring would use other ground truth.");

  const saved = new Map(
    readdirSync(join(runDir, "subjects")).map((name) => {
      const result = JSON.parse(readFileSync(join(runDir, "subjects", name), "utf8")) as SubjectResult;
      return [result.id, result] as const;
    }),
  );
  const naturalIssues = new Map<string, ContinuityIssue[]>();
  const results: RescoredResult[] = [];

  for (const subject of [...subjects.filter((s) => s.kind === "natural"), ...subjects.filter((s) => s.kind === "case")]) {
    const old = saved.get(subject.id);
    if (!old || old.status !== "completed" || !old.detection) {
      // Not in this run (a rerun of a subset) or not completed: carried as it was, with no calls.
      results.push({ ...(old ?? ({ id: subject.id, kind: subject.kind, stratum: subject.stratum, status: "not_run_budget" } as SubjectResult)), calls: old?.calls ?? [], rescued: [], repairNotAttempted: [] });
      continue;
    }
    const answers = [...old.detection.issues.filter((issue) => issue.origin === "model").map(asAnswer), ...old.detection.dropped.map((d) => d.answer)];
    const detection = verifyDetection(subject.season, { issues: answers });
    const oldIds = new Map(old.detection.issues.map((issue) => [key(issue), issue.id]));
    // Issues keep their run ids where they existed; rescued ones get R- ids.
    let rescuedCount = 0;
    const issues = detection.issues.map((issue) => {
      const id = oldIds.get(key(issue)) ?? (issue.origin === "rule" ? old.detection!.issues.find((o) => o.origin === "rule" && o.sourceRef === issue.sourceRef)?.id : undefined);
      return { ...issue, id: id ?? `R-${String(++rescuedCount).padStart(3, "0")}` };
    });
    const rescued = issues.filter((issue) => issue.id.startsWith("R-")).map((issue) => issue.id);
    if (subject.kind === "natural") naturalIssues.set(subject.source.id, issues);

    const patches = old.proposal?.patches ?? [];
    const auto = applyPatches(subject.season, patches);
    const approvedAll = applyPatches(subject.season, patches, { approved: new Set(patches.map((p) => p.id)) });
    const verification = old.recheck ? verifyRepair({ applied: approvedAll, patches, issuesBefore: issues, issuesAfter: old.recheck }) : null;
    const evaluation: CaseEvaluation | null = old.evaluation;
    const score = subject.entry
      ? scoreCase({
          entry: subject.entry,
          season: subject.season,
          issues,
          naturalIssues: naturalIssues.get(subject.source.id) ?? [],
          sameIssue,
          patches,
          auto,
          approvedAll,
          recheck: old.recheck,
          verification,
          evaluation,
        })
      : null;
    // A seeded error found only through a rescued issue never reached the repair step in the run.
    const repairNotAttempted = (subject.entry?.mutations ?? [])
      .filter((m) => m.injected !== null)
      .filter((m) => issues.some((issue) => issueHits(issue, m)) && !issues.some((issue) => !issue.id.startsWith("R-") && issueHits(issue, m)))
      .map((m) => m.ref);
    results.push({
      ...old,
      detection: { ...detection, issues },
      auto: { decisions: auto.decisions, changes: auto.changes, collateral: auto.collateral },
      approvedAll: { decisions: approvedAll.decisions, changes: approvedAll.changes, collateral: approvedAll.collateral },
      verification,
      score,
      rescued,
      repairNotAttempted,
    });
  }
  return { catalog, results };
}

export function writeRescore(runDir: string, runId: string, config: ContinuityConfig = DEFAULT_CONTINUITY_CONFIG) {
  const { catalog, results } = rescoreRun(runDir, config);
  const asRun = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as { summary: { spentUsd: number; budgetStopped: boolean } };
  const rescued = results.reduce((sum, r) => sum + r.rescued.length, 0);
  const notAttempted = results.flatMap((r) => r.repairNotAttempted.map((ref) => `${r.id} ${ref}`));
  // A seeded error whose repair was never attempted can't count for or against repair success.
  const forRepair = results.map((r) =>
    r.score && r.repairNotAttempted.length > 0 ? { ...r, score: { ...r.score, mutations: r.score.mutations.map((m) => (r.repairNotAttempted.includes(m.ref) ? { ...m, routedToReview: true } : m)) } } : r,
  );
  const report = renderRunReport({ results: forRepair, catalog, spentUsd: asRun.summary.spentUsd, budgetStopped: asRun.summary.budgetStopped, runId: `${runId} (re-scored offline)`, config });
  const note = [
    "> **Re-scored offline (no API call)** from the run's saved answers after three deterministic fixes: quotes and patch originals now match with punctuation width folded (，/, ？/? “/\"); the re-check counts only the same contradiction (same category or the injected words) as unresolved; evidence counts any cited line that states the truth, and dropped setups are left out of the evidence rate.",
    `> ${rescued} issue(s) the run had dropped for punctuation width are now kept. ${notAttempted.length} seeded error(s) found only through them had no repair attempted in the run (excluded from repair success): ${notAttempted.join(", ") || "none"}. The re-check's own dropped answers weren't saved, so they can't be rescued.`,
  ].join("\n");
  const markdown = report.replace(/\n\n/, `\n\n${note}\n\n`);
  writeFileSync(join(runDir, "report-rescored.md"), markdown);
  writeFileSync(join(runDir, "results-rescored.json"), `${JSON.stringify({ results: results.map((r) => ({ ...r, calls: r.calls?.length ?? 0 })) }, null, 2)}\n`);
  return { summary: summarize(forRepair), rescued, notAttempted, results };
}
