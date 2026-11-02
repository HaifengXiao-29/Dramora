import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BudgetGuard, ConcurrencyLimiter, costUsd, estimateTokens, worstCaseUsd } from "@/benchmarks/budget";
import { buildAdversarialCatalog, buildAmbiguousV2Catalog } from "@/benchmarks/continuity/adversarial";
import { buildCatalog, catalogHash, type BuiltCase, type CaseCatalog } from "@/benchmarks/continuity/cases";
import { buildLongContextCatalog, controlSeasons } from "@/benchmarks/continuity/longcontext";
import { scoreCase, toCaseEvaluation, type CaseEvaluation, type CaseScore } from "@/benchmarks/continuity/score";
import { loadSourceSeasons, type SourceSeason } from "@/benchmarks/continuity/sources";
import { createEngine, estimateRequestTokens, operationConfig, type CallRecord } from "@/benchmarks/engine";
import { readBudgetPlan, workstreamBudget, workstreamTag, type Workstream } from "@/benchmarks/plans/budget-plan";
import { readSpend, runIdFor, totalSpent } from "@/benchmarks/runner";
import type { SupportedModel } from "@/lib/ai/config";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import type { AIProvider } from "@/lib/ai/provider";
import { detectionRequest, verifyDetection, type ContinuityIssue, type ContinuityRequest, type DetectionResult } from "@/lib/continuity/detect";
import { GUARD_VERSION, applyPatches, type ApplyResult } from "@/lib/continuity/patch";
import { evaluationRequest, repairRequest, sameIssue, toProposal, verifyRepair, type RepairProposal, type RepairVerification } from "@/lib/continuity/repair";
import { bibleStrings, episodeEntries, type Season } from "@/lib/continuity/season";

/**
 * The Script Doctor benchmark (benchmarks/continuity/README.md). Subjects run
 * in a fixed order — the unmodified real seasons first (natural
 * contradictions, detection stability), then the seeded cases round by round
 * (round 1 holds one case of every stratum) — each through the whole chain:
 * detect → verify quotes → repair → apply (as the product would, and with
 * every patch approved) → safety checks → detect again → independent
 * evaluation (sampled) → score against the frozen ground truth. A subject
 * starts only when the budget still holds its whole worst case; what the
 * budget can't reach is reported as not run, never as passed.
 */

export type EvaluationPolicy = "planned" | "failures" | "all" | "none";

export type ContinuityConfig = {
  sourceRuns: string[];
  detector: SupportedModel;
  /** The model that writes patches (the detector unless a workstream sets another). */
  repairer: SupportedModel;
  evaluator: SupportedModel;
  /** Ask for and apply patches (off: detection only, e.g. cross-model or long-context detection). */
  repair: boolean;
  /** Which subjects the independent evaluator reviews: the planned sample plus failures, failures only, all, or none. */
  evaluation: EvaluationPolicy;
  /**
   * The next-stage workstream this run belongs to. Set for every live run of
   * the next stage: the budget then comes from the approved plan
   * (benchmarks/plans/next-stage-budget.json), fail closed, and the run id
   * carries the workstream so the ledger can attribute its spend.
   */
  workstream: Workstream | null;
  budgetPlanPath: string;
  /** Which cases: the 2026-10-30 seeded catalog, the adversarial set (workstream C) or the long-context set (workstream D). */
  caseSource: "seeded" | "adversarial" | "adversarial_ambiguous_v2" | "long_context" | "long_context_planted";
  runBudgetUsd: number;
  hardCapUsd: number;
  concurrency: number;
  outputCaps: Record<string, number>;
  dryRun: boolean;
  outDir: string;
  /** Run only rounds up to this one (null: all). */
  maxRound: number | null;
  seed: number;
  /** Run only these subjects (ids as in the catalog and N-… for real seasons); null: all. */
  only: string[] | null;
  /**
   * A finished run whose real-season detections serve as the natural baseline
   * (which extra flags are the season's own contradictions) for real seasons
   * this run doesn't repeat.
   */
  naturalBaselineDir: string | null;
};

export const DEFAULT_CONTINUITY_CONFIG: ContinuityConfig = {
  sourceRuns: ["20261029T022901Z-live", "20261029T135359Z-live"],
  detector: "claude-sonnet-5-5",
  repairer: "claude-sonnet-5-5",
  evaluator: "claude-opus-5-5",
  repair: true,
  evaluation: "planned",
  workstream: null,
  budgetPlanPath: "benchmarks/plans/next-stage-budget.json",
  caseSource: "seeded",
  // The PO's absolute limit is the ~$80 of API credit left (2026-10-29); $70 leaves a margin for estimate error.
  runBudgetUsd: 70,
  hardCapUsd: 90,
  concurrency: 3,
  // A season's issues fit well within these; the caps bound each request's worst case (the budget reserves it).
  outputCaps: { detect: 10_000, recheck: 10_000, repair: 6_000, evaluate: 8_000 },
  dryRun: true,
  outDir: "benchmarks/runs",
  maxRound: null,
  seed: 20261029,
  only: null,
  naturalBaselineDir: null,
};

export type Subject = {
  id: string;
  kind: "natural" | "case";
  stratum: string;
  round: number;
  season: Season;
  entry: BuiltCase | null;
  source: SourceSeason;
};

/** Typical sizes for the estimate (tokens): the 2026-10-29 season runs and the planned answer sizes. */
export const ASSUMED_OUTPUT = { detect: 2_500, repair: 1_200, recheck: 2_000, evaluate: 3_500 } as const;

export type SubjectEstimate = { id: string; stratum: string; round: number; typicalUsd: number; worstUsd: number; requests: number; evaluated: boolean };

/** Whether the evaluator reviews a subject before its outcome is known (the planned sample; failures are added at run time). */
export function plannedEvaluation(subject: Subject): boolean {
  if (subject.kind === "natural") return true;
  const kind = subject.entry!.kind;
  if (kind === "complex" || kind === "user_edited_target") return true;
  if (kind.startsWith("negative")) return false;
  return Number(subject.entry!.id.slice(2)) % 3 === 0;
}

function seasonTokens(season: Season, only?: ReadonlySet<number>): number {
  const episodes = season.episodes.filter((e) => !only || only.has(e.number));
  return estimateTokens(episodes.flatMap(episodeEntries).map((entry) => `[${entry.ref}] ${entry.display}`).join("\n"));
}

/**
 * A subject's typical and worst-case cost: detect, then — only when the run
 * repairs — repair and detect again, and the evaluation its policy allows
 * (planned, on failure, always or never). The worst case is what the budget
 * reserves before the subject starts, so it counts exactly the requests the
 * subject can make: nothing more (it would stop the run early), nothing less.
 */
export function estimateSubject(subject: Subject, config: ContinuityConfig): SubjectEstimate {
  const detect = detectionRequest(subject.season);
  const detectInput = estimateRequestTokens(detect.system, detect.prompt, detect.schema);
  const bible = estimateTokens(bibleStrings(subject.season.bible).join("\n"));
  const perEpisode = seasonTokens(subject.season) / subject.season.episodes.length;
  const repairInput = estimateRequestTokens("", "", repairRequest(subject.season, []).schema) + bible + Math.ceil(perEpisode * 2.5) + 1_500;
  const evaluateInput = detectInput + Math.ceil(perEpisode) + 3_000;
  const d = config.detector;
  const r = config.repairer;
  const e = config.evaluator;
  const repairs = config.repair;
  // Typical: evaluated when the policy evaluates it up front; worst: whenever the policy can evaluate it (a failure is).
  const evaluated = config.evaluation === "all" || (config.evaluation === "planned" && plannedEvaluation(subject));
  const mayEvaluate = config.evaluation !== "none";
  const cap = (op: Parameters<typeof operationConfig>[0], stage: string) => operationConfig(op, config.outputCaps[stage]);
  const typical =
    costUsd(d, { inputTokens: detectInput, outputTokens: ASSUMED_OUTPUT.detect }) +
    (repairs ? costUsd(r, { inputTokens: repairInput, outputTokens: ASSUMED_OUTPUT.repair }) + costUsd(d, { inputTokens: detectInput, outputTokens: ASSUMED_OUTPUT.recheck }) : 0) +
    (evaluated ? costUsd(e, { inputTokens: evaluateInput, outputTokens: ASSUMED_OUTPUT.evaluate }) : 0);
  const worst =
    worstCaseUsd(d, detectInput, cap("detectContinuity", "detect").maxOutputTokens, AI_OPERATIONS.detectContinuity.maxAttempts) +
    (repairs
      ? worstCaseUsd(r, repairInput, cap("repairContinuity", "repair").maxOutputTokens, AI_OPERATIONS.repairContinuity.maxAttempts) +
        worstCaseUsd(d, detectInput, cap("detectContinuity", "recheck").maxOutputTokens, AI_OPERATIONS.detectContinuity.maxAttempts)
      : 0) +
    (mayEvaluate ? worstCaseUsd(e, evaluateInput, cap("evaluateContinuity", "evaluate").maxOutputTokens, AI_OPERATIONS.evaluateContinuity.maxAttempts) : 0);
  // Natural seasons are detected twice (stability).
  const extra = subject.kind === "natural" ? costUsd(d, { inputTokens: detectInput, outputTokens: ASSUMED_OUTPUT.detect }) : 0;
  const extraWorst = subject.kind === "natural" ? worstCaseUsd(d, detectInput, cap("detectContinuity", "detect").maxOutputTokens, 2) : 0;
  const requests = 1 + (repairs ? 2 : 0) + (evaluated ? 1 : 0) + (subject.kind === "natural" ? 1 : 0);
  return { id: subject.id, stratum: subject.stratum, round: subject.round, typicalUsd: typical + extra, worstUsd: worst + extraWorst, requests, evaluated };
}

export function loadSubjects(config: ContinuityConfig): { sources: SourceSeason[]; catalog: CaseCatalog; subjects: Subject[] } {
  const sources = loadSourceSeasons(config.outDir, config.sourceRuns);
  // The next stage's catalogs share the seeded catalog's shape (version, sources, cases, shortfalls, sha256).
  const { catalog, built } =
    config.caseSource === "adversarial"
      ? (buildAdversarialCatalog(sources) as unknown as ReturnType<typeof buildCatalog>)
      : config.caseSource === "adversarial_ambiguous_v2"
        ? (buildAmbiguousV2Catalog(sources) as unknown as ReturnType<typeof buildCatalog>)
        : config.caseSource === "long_context" || config.caseSource === "long_context_planted"
          ? (buildLongContextCatalog(sources[0], config.caseSource === "long_context_planted" ? "planted" : "natural") as unknown as ReturnType<typeof buildCatalog>)
          : buildCatalog(sources, config.seed);
  const naturals: Subject[] =
    config.caseSource === "long_context" || config.caseSource === "long_context_planted"
      ? controlSeasons(sources[0]).map((control) => ({ id: control.id, kind: "natural", stratum: `lc/control/len${control.length}`, round: 0, season: control.season, entry: null, source: sources[0] }))
      : config.caseSource === "adversarial" || config.caseSource === "adversarial_ambiguous_v2"
        ? []
        : sources.map((source) => ({ id: `N-${source.model}/${source.genre}${source.run.endsWith("135359Z-live") ? "-rerun" : ""}`, kind: "natural", stratum: "natural", round: 0, season: source.season, entry: null, source }));
  const cases: Subject[] = built
    .filter((entry) => config.maxRound === null || entry.round <= config.maxRound)
    .map((entry) => ({ id: entry.id, kind: "case", stratum: entry.stratum, round: entry.round, season: entry.season, entry, source: sources.find((s) => s.id === entry.sourceId)! }));
  const all = [...naturals, ...cases];
  if (config.only) {
    const unknown = config.only.filter((id) => !all.some((subject) => subject.id === id));
    if (unknown.length > 0) throw new Error(`Unknown subjects: ${unknown.join(", ")}.`);
  }
  return { sources, catalog, subjects: config.only ? all.filter((subject) => config.only!.includes(subject.id)) : all };
}

// ------------------------------------------------------------------ live

export type SubjectResult = {
  id: string;
  kind: Subject["kind"];
  stratum: string;
  status: "completed" | "not_run_budget" | "failed";
  failedStage: string | null;
  detection: DetectionResult | null;
  stability: { secondRunIssues: number; matched: number } | null;
  proposal: RepairProposal | null;
  auto: Pick<ApplyResult, "decisions" | "changes" | "collateral"> | null;
  approvedAll: Pick<ApplyResult, "decisions" | "changes" | "collateral"> | null;
  recheck: ContinuityIssue[] | null;
  verification: RepairVerification | null;
  evaluation: CaseEvaluation | null;
  score: CaseScore | null;
  calls: CallRecord[];
  /** What produced this result: enough to reproduce and audit it (next-stage requirement). */
  trace?: SubjectTrace;
};

export type SubjectTrace = {
  runId: string;
  subjectId: string;
  workstream: Workstream | null;
  models: { detector: SupportedModel; repairer: SupportedModel; evaluator: SupportedModel };
  promptVersions: Record<"detect" | "repair" | "evaluate", string>;
  schemaVersions: Record<"detect" | "repair" | "evaluate", string>;
  guardVersion: string;
  /** SHA-256 of the detection prompt (the season exactly as the model saw it). */
  inputSha256: string;
  /** The frozen catalog the case's ground truth comes from (null for a real season). */
  groundTruthSha256: string | null;
  startedAt: string;
  finishedAt: string;
};

export type ContinuityDeps = {
  providerFor: (model: SupportedModel) => AIProvider;
  gate: (operation: "detectContinuity" | "repairContinuity" | "evaluateContinuity", model: SupportedModel) => { ok: true } | { ok: false; reason: string };
  now: () => Date;
  log: (line: string) => void;
};

export async function runContinuity(config: ContinuityConfig, deps: ContinuityDeps) {
  if (config.detector === config.evaluator) throw new Error("The evaluator must be a different model from the detector.");
  const used = [["detectContinuity", config.detector], ...(config.repair ? [["repairContinuity", config.repairer] as const] : []), ...(config.evaluation !== "none" ? [["evaluateContinuity", config.evaluator] as const] : [])] as const;
  for (const [operation, model] of used) {
    const gate = deps.gate(operation, model);
    if (!gate.ok) throw new Error(`Refused: ${gate.reason}.`);
  }
  // A next-stage run takes its budget from the approved plan, or doesn't run (fail closed).
  if (config.workstream) {
    const granted = workstreamBudget(readBudgetPlan(config.budgetPlanPath), config.workstream, config.outDir);
    config = { ...config, runBudgetUsd: Math.min(config.runBudgetUsd, granted.runBudgetUsd), hardCapUsd: granted.hardCapUsd };
  }
  const startedAt = deps.now();
  const runId = `${runIdFor(startedAt, "live")}-continuity${config.workstream ? workstreamTag(config.workstream) : ""}`;
  const dir = join(config.outDir, runId);
  mkdirSync(join(dir, "subjects"), { recursive: true });

  const { catalog, subjects } = loadSubjects(config);
  writeFileSync(join(dir, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  const { sha256, ...body } = catalog;
  if (catalogHash(body) !== sha256) throw new Error("The catalog's hash doesn't match its content.");

  const spentBefore = totalSpent(readSpend(config.outDir));
  const budget = new BudgetGuard(config.runBudgetUsd, config.hardCapUsd, spentBefore);
  if (budget.available() <= 0) throw new Error("No budget left.");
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
      deps.log(`${record.datasetId} ${record.stage}: ${record.outcome} (${record.attempts} attempt(s), ${(record.totalMs / 1000).toFixed(1)} s, $${record.costUsd.toFixed(4)}) — $${spent.toFixed(2)} spent`);
    },
  });

  const naturalIssues = new Map<string, ContinuityIssue[]>();
  if (config.naturalBaselineDir) {
    const { subjects: everything } = loadSubjects({ ...config, only: null });
    for (const subject of everything.filter((s) => s.kind === "natural")) {
      const path = join(config.naturalBaselineDir, "subjects", `${subject.id.replaceAll("/", "_")}.json`);
      if (!existsSync(path)) continue;
      const saved = JSON.parse(readFileSync(path, "utf8")) as SubjectResult;
      if (saved.detection) naturalIssues.set(subject.source.id, saved.detection.issues);
    }
  }
  const results: SubjectResult[] = [];
  /** Worst cases of subjects in progress: a new subject starts only when the rest still covers it. */
  let committed = 0;

  async function runSubject(subject: Subject): Promise<SubjectResult> {
    const result: SubjectResult = {
      id: subject.id,
      kind: subject.kind,
      stratum: subject.stratum,
      status: "completed",
      failedStage: null,
      detection: null,
      stability: null,
      proposal: null,
      auto: null,
      approvedAll: null,
      recheck: null,
      verification: null,
      evaluation: null,
      score: null,
      calls: [],
    };
    const fail = (stage: string) => {
      result.status = "failed";
      result.failedStage = stage;
      return result;
    };
    const call = async <T,>(stage: string, model: SupportedModel, request: ContinuityRequest<T>) => {
      const outcome = await engine.call<T>({ datasetId: subject.id, stage, model, ...request });
      result.calls.push(outcome.record);
      return outcome;
    };

    const subjectStartedAt = deps.now().toISOString();
    const detectRequest = detectionRequest(subject.season);
    result.trace = {
      runId,
      subjectId: subject.id,
      workstream: config.workstream,
      models: { detector: config.detector, repairer: config.repairer, evaluator: config.evaluator },
      promptVersions: {
        detect: AI_OPERATIONS.detectContinuity.promptVersion,
        repair: AI_OPERATIONS.repairContinuity.promptVersion,
        evaluate: AI_OPERATIONS.evaluateContinuity.promptVersion,
      },
      schemaVersions: {
        detect: AI_OPERATIONS.detectContinuity.schemaVersion,
        repair: AI_OPERATIONS.repairContinuity.schemaVersion,
        evaluate: AI_OPERATIONS.evaluateContinuity.schemaVersion,
      },
      guardVersion: GUARD_VERSION,
      inputSha256: createHash("sha256").update(`${detectRequest.system}\n${detectRequest.prompt}`).digest("hex"),
      groundTruthSha256: subject.entry ? catalog.sha256 : null,
      startedAt: subjectStartedAt,
      finishedAt: subjectStartedAt,
    };
    const detected = await call("detect", config.detector, detectRequest);
    if (!detected.ok) return fail("detect");
    result.detection = verifyDetection(subject.season, detected.output);
    const issues = result.detection.issues;

    if (subject.kind === "natural") {
      const again = await call("detect-repeat", config.detector, detectionRequest(subject.season));
      if (again.ok) {
        const second = verifyDetection(subject.season, again.output).issues;
        result.stability = { secondRunIssues: second.length, matched: issues.filter((issue) => second.some((other) => sameIssue(issue, other))).length };
      }
      naturalIssues.set(subject.source.id, issues);
    }

    const repairable = issues.filter((issue) => !issue.needsHumanReview);
    let proposal: RepairProposal = { patches: [], declined: [] };
    if (config.repair && repairable.length > 0) {
      const repaired = await call("repair", config.repairer, repairRequest(subject.season, repairable));
      if (!repaired.ok) return fail("repair");
      proposal = toProposal(repaired.output, repairable);
    }
    result.proposal = proposal;
    const auto = applyPatches(subject.season, proposal.patches);
    const approvedAll = applyPatches(subject.season, proposal.patches, { approved: new Set(proposal.patches.map((p) => p.id)) });
    result.auto = { decisions: auto.decisions, changes: auto.changes, collateral: auto.collateral };
    result.approvedAll = { decisions: approvedAll.decisions, changes: approvedAll.changes, collateral: approvedAll.collateral };

    if (approvedAll.changes.length > 0) {
      const rechecked = await call("recheck", config.detector, detectionRequest(approvedAll.season));
      if (!rechecked.ok) return fail("recheck");
      result.recheck = verifyDetection(approvedAll.season, rechecked.output).issues;
      result.verification = verifyRepair({ applied: approvedAll, patches: proposal.patches, issuesBefore: issues, issuesAfter: result.recheck });
    }

    const score = (evaluation: CaseEvaluation | null) =>
      subject.entry
        ? scoreCase({
            entry: subject.entry,
            season: subject.season,
            issues,
            naturalIssues: naturalIssues.get(subject.source.id) ?? [],
            sameIssue,
            patches: proposal.patches,
            auto,
            approvedAll,
            recheck: result.recheck,
            verification: result.verification,
            evaluation,
          })
        : null;
    let scored = score(null);
    const failedDeterministically =
      scored !== null &&
      (scored.mutations.some((m) => !m.detected || (!m.routedToReview && !m.fixed)) ||
        scored.negativeAutoFlagged ||
        scored.extraFlags.length > 0 ||
        scored.safety.collateral > 0 ||
        scored.newAtPatchedPlaces > 0);
    const wantsEvaluation =
      config.evaluation === "all" ||
      (config.evaluation === "planned" && (plannedEvaluation(subject) || failedDeterministically)) ||
      (config.evaluation === "failures" && failedDeterministically);
    if (wantsEvaluation && issues.length + proposal.patches.length + (result.verification?.newIssues.length ?? 0) > 0) {
      const appliedPatches = proposal.patches.filter((patch) => approvedAll.decisions.find((d) => d.patchId === patch.id)?.status === "applied");
      const newIssues = result.verification?.newIssues ?? [];
      const evaluated = await call(
        "evaluate",
        config.evaluator,
        evaluationRequest({ before: subject.season, after: approvedAll.season, issues, patches: appliedPatches, newIssues }),
      );
      if (evaluated.ok) {
        result.evaluation = toCaseEvaluation(evaluated.output, issues, appliedPatches, subject.entry);
        scored = score(result.evaluation);
      } else {
        result.failedStage = "evaluate";
      }
    }
    result.score = scored;
    result.trace!.finishedAt = deps.now().toISOString();
    return result;
  }

  const estimates = new Map(subjects.map((subject) => [subject.id, estimateSubject(subject, config)]));
  async function admit(subject: Subject) {
    const worst = estimates.get(subject.id)!.worstUsd;
    if (budget.isStopped || budget.available() - committed < worst) {
      results.push({ ...emptyResult(subject), status: "not_run_budget" });
      deps.log(`${subject.id}: not run (budget)`);
      return;
    }
    committed += worst;
    try {
      const result = await runSubject(subject);
      results.push(result);
      writeFileSync(join(dir, "subjects", `${subject.id.replaceAll("/", "_")}.json`), `${JSON.stringify({ case: subject.entry ? { ...subject.entry, season: undefined } : null, ...result }, null, 2)}\n`);
    } finally {
      committed -= worst;
    }
  }
  // The unmodified seasons first: the seeded cases compare their extra flags with them.
  await pool(subjects.filter((s) => s.kind === "natural"), config.concurrency, admit);
  await pool(subjects.filter((s) => s.kind === "case"), config.concurrency, admit);

  const finishedAt = deps.now();
  const summary = { runId, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), spentUsd: Math.round(budget.spentUsd * 10_000) / 10_000, budgetStopped: budget.isStopped, config, catalogSha256: catalog.sha256 };
  writeFileSync(join(dir, "results.json"), `${JSON.stringify({ summary, results: results.map((result) => ({ ...result, calls: result.calls.length })) }, null, 2)}\n`);
  return { dir, runId, summary, results, catalog, subjects };
}

/** Runs `task` over `items` in order, at most `size` at a time. */
async function pool<T>(items: readonly T[], size: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  }));
}

function emptyResult(subject: Subject): SubjectResult {
  return {
    id: subject.id,
    kind: subject.kind,
    stratum: subject.stratum,
    status: "not_run_budget",
    failedStage: null,
    detection: null,
    stability: null,
    proposal: null,
    auto: null,
    approvedAll: null,
    recheck: null,
    verification: null,
    evaluation: null,
    score: null,
    calls: [],
  };
}

/** Reads a saved catalog (for review) without building anything. */
export function readCatalog(path: string): CaseCatalog | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as CaseCatalog) : null;
}
