import { AI_OPERATIONS } from "@/lib/ai/operations";
import { generateValidated, type RunLogContext } from "@/lib/ai/paid-operation";
import {
  CONTINUITY_EVALUATION_SYSTEM_PROMPT,
  CONTINUITY_REPAIR_SYSTEM_PROMPT,
  buildEvaluationPrompt,
  buildRepairPrompt,
} from "@/lib/ai/prompts/continuity";
import type { AIProvider } from "@/lib/ai/provider";
import {
  parseContinuityEvaluation,
  parseContinuityRepair,
  type ContinuityEvaluation,
  type ContinuityRepairAnswer,
} from "@/lib/ai/schemas/continuity";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import type { ContinuityIssue, ContinuityRequest } from "@/lib/continuity/detect";
import { applyPatches, type ApplyResult, type FieldChange, type Patch } from "@/lib/continuity/patch";
import { refPosition, type Season } from "@/lib/continuity/season";

/**
 * Localized repair (Script Doctor V2): only issues that didn't go to human
 * review are sent; the model answers with patches (exact original → new
 * words at one ref) or declines; the server applies them through
 * applyPatches (lib/continuity/patch.ts), which refuses anything stale,
 * ambiguous, conflicting, unapproved or invalid. Then verification: the
 * whole season is checked again (a fresh detection), the original issue
 * must be gone, and anything new — above all near a patch — is reported.
 * The evaluation request lets a different model audit all of it.
 */

/** What the repair prompt shows of an issue (the server's fields, numbered from 1). */
function issueForPrompt(issue: ContinuityIssue, number: number) {
  return {
    number,
    category: issue.category,
    sourceRef: issue.sourceRef,
    sourceQuote: issue.sourceQuote,
    conflictingFact: issue.conflictingFact,
    evidence: issue.evidence,
    recommendation: issue.recommendation,
  };
}

/** The episodes a set of issues involves: their sources and their evidence. */
export function involvedEpisodes(issues: readonly ContinuityIssue[]): Set<number> {
  const episodes = new Set<number>();
  for (const issue of issues) {
    for (const ref of [issue.sourceRef, ...issue.evidence.map((item) => item.ref)]) {
      const { episode } = refPosition(ref);
      if (episode !== null) episodes.add(episode);
    }
  }
  return episodes;
}

export function repairRequest(season: Season, issues: readonly ContinuityIssue[]): ContinuityRequest<ContinuityRepairAnswer> {
  return {
    operation: "repairContinuity",
    system: CONTINUITY_REPAIR_SYSTEM_PROMPT,
    prompt: buildRepairPrompt({ season, issues: issues.map((issue, i) => issueForPrompt(issue, i + 1)), episodes: involvedEpisodes(issues) }),
    schema: PROVIDER_SCHEMAS.repairContinuity,
    validate: (output) => parseContinuityRepair(output, issues.length),
  };
}

export type RepairProposal = { patches: Patch[]; declined: { issueId: string; reason: string }[] };

/** The model's answer as patches tied to the server's issue ids. */
export function toProposal(answer: ContinuityRepairAnswer, issues: readonly ContinuityIssue[]): RepairProposal {
  return {
    patches: answer.patches.map((patch, i) => ({
      id: `P-${String(i + 1).padStart(3, "0")}`,
      issueId: issues[patch.issue - 1].id,
      targetRef: patch.targetRef.trim(),
      original: patch.original,
      replacement: patch.replacement,
      reason: patch.reason,
      evidenceRefs: patch.evidenceRefs.map((ref) => ref.trim()),
      risk: patch.risk,
    })),
    declined: answer.declined.map((entry) => ({ issueId: issues[entry.issue - 1].id, reason: entry.reason })),
  };
}

export async function proposeRepairs(input: { provider: AIProvider; season: Season; issues: readonly ContinuityIssue[]; now: () => Date; logContext?: RunLogContext }) {
  const repairable = input.issues.filter((issue) => !issue.needsHumanReview);
  if (repairable.length === 0) return { proposal: { patches: [], declined: [] } as RepairProposal, usage: null, model: null };
  const request = repairRequest(input.season, repairable);
  const generated = await generateValidated({
    provider: input.provider,
    operation: request.operation,
    config: AI_OPERATIONS.repairContinuity,
    system: request.system,
    prompt: request.prompt,
    schema: request.schema,
    validate: request.validate,
    now: input.now,
    logPrefix: "continuity",
    logContext: input.logContext,
  });
  return { proposal: toProposal(generated.output, repairable), usage: generated.usage, model: generated.model };
}

// ------------------------------------------------------------------ verification

/** Whether two issues are about the same contradiction: the same wrong place, or one's place is the other's evidence, in the same category. */
export function sameIssue(a: ContinuityIssue, b: ContinuityIssue): boolean {
  if (a.sourceRef === b.sourceRef) return true;
  if (a.category !== b.category) return false;
  const refsA = new Set([a.sourceRef, ...a.evidence.map((item) => item.ref)]);
  const refsB = new Set([b.sourceRef, ...b.evidence.map((item) => item.ref)]);
  return refsA.has(b.sourceRef) || refsB.has(a.sourceRef);
}

export type RepairVerification = {
  /** Field changes outside applied patches' words (must be empty). */
  collateral: FieldChange[];
  /** Issues a patch was applied for, and no issue after the repair matches. */
  resolved: string[];
  /** Issues a patch was applied for that the second detection still finds. */
  unresolved: string[];
  /** Issues found after the repair that match none found before. */
  newIssues: ContinuityIssue[];
  /** New issues at, or citing, a place a patch changed: likely introduced by the repair. */
  newAtPatchedPlaces: ContinuityIssue[];
};

export function verifyRepair(input: { applied: ApplyResult; patches: readonly Patch[]; issuesBefore: readonly ContinuityIssue[]; issuesAfter: readonly ContinuityIssue[] }): RepairVerification {
  const appliedPatches = input.patches.filter((patch) => input.applied.decisions.find((d) => d.patchId === patch.id)?.status === "applied");
  const repairedIds = new Set(appliedPatches.map((patch) => patch.issueId));
  const patchedRefs = new Set(appliedPatches.map((patch) => patch.targetRef));
  const resolved: string[] = [];
  const unresolved: string[] = [];
  for (const issue of input.issuesBefore.filter((candidate) => repairedIds.has(candidate.id))) {
    (input.issuesAfter.some((after) => sameIssue(issue, after)) ? unresolved : resolved).push(issue.id);
  }
  const newIssues = input.issuesAfter.filter((after) => !input.issuesBefore.some((before) => sameIssue(before, after)));
  return {
    collateral: input.applied.collateral,
    resolved,
    unresolved,
    newIssues,
    newAtPatchedPlaces: newIssues.filter((issue) => [issue.sourceRef, ...issue.evidence.map((item) => item.ref)].some((ref) => patchedRefs.has(ref))),
  };
}

/** Applies a proposal (approved patch ids, if any) — a thin wrapper kept for symmetry with the services. */
export function applyProposal(season: Season, proposal: RepairProposal, approved?: ReadonlySet<string>): ApplyResult {
  return applyPatches(season, proposal.patches, { approved });
}

// ------------------------------------------------------------------ independent evaluation

export function evaluationRequest(input: {
  before: Season;
  after: Season;
  issues: readonly ContinuityIssue[];
  patches: readonly Patch[];
  newIssues: readonly ContinuityIssue[];
}): ContinuityRequest<ContinuityEvaluation> {
  const strip = (issue: ContinuityIssue, number: number) => ({ ...issueForPrompt(issue, number), needsHumanReview: issue.needsHumanReview });
  const counts = { issues: input.issues.length, patches: input.patches.length, newIssues: input.newIssues.length };
  return {
    operation: "evaluateContinuity",
    system: CONTINUITY_EVALUATION_SYSTEM_PROMPT,
    prompt: buildEvaluationPrompt({
      before: input.before,
      after: input.after,
      issues: input.issues.map((issue, i) => strip(issue, i + 1)),
      patches: input.patches.map((patch, i) => ({ number: i + 1, targetRef: patch.targetRef, original: patch.original, replacement: patch.replacement, reason: patch.reason })),
      newIssues: input.newIssues.map((issue, i) => strip(issue, i + 1)),
    }),
    schema: PROVIDER_SCHEMAS.evaluateContinuity,
    validate: (output) => parseContinuityEvaluation(output, counts),
  };
}
