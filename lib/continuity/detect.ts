import type { z } from "zod";

import { AI_OPERATIONS, type AIOperationName } from "@/lib/ai/operations";
import { generateValidated, type RunLogContext } from "@/lib/ai/paid-operation";
import { CONTINUITY_DETECTION_SYSTEM_PROMPT, buildDetectionPrompt } from "@/lib/ai/prompts/continuity";
import type { AIProvider } from "@/lib/ai/provider";
import {
  parseContinuityDetection,
  type ContinuityCategory,
  type ContinuityDetectionAnswer,
  type DetectedIssueAnswer,
  type Severity,
} from "@/lib/ai/schemas/continuity";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { nearMissNames } from "@/lib/episodes/continuity";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { episodeEntries, quoteAt, refPosition, seasonIndex, squash, type Season } from "@/lib/continuity/season";

/**
 * Continuity detection (Script Doctor V2): the model reads the whole season
 * and answers with refs and exact quotes; the server believes nothing it
 * can't check. An issue whose source quote isn't at its ref is dropped (and
 * counted); evidence that isn't where it claims to be is removed; an issue
 * left without verified evidence, one the model isn't sure of, one it says
 * may be intended, and a dropped setup (not fixable by a local patch) go to
 * human review — never to automatic repair. The deterministic name check
 * (nearMissNames) adds its findings as rule issues.
 */

export type ContinuityIssue = {
  id: string;
  category: ContinuityCategory;
  sourceRef: string;
  episode: number | null;
  scene: number | null;
  sourceQuote: string;
  conflictingFact: string;
  evidence: { ref: string; quote: string }[];
  severity: Severity;
  confidence: number;
  recommendation: string;
  needsHumanReview: boolean;
  reviewReasons: string[];
  origin: "model" | "rule";
};

export type DroppedIssue = { reason: "source_unverified"; answer: DetectedIssueAnswer };

export type DetectionResult = {
  issues: ContinuityIssue[];
  /** Model issues whose source quote wasn't found at their ref. */
  dropped: DroppedIssue[];
  /** Evidence items removed because their quote wasn't at their ref. */
  evidenceRemoved: number;
};

/** Below this confidence an issue goes to human review instead of repair. */
export const REVIEW_BELOW_CONFIDENCE = 60;

export type ContinuityRequest<T> = {
  operation: AIOperationName;
  system: string;
  prompt: string;
  schema: z.ZodType;
  validate: (output: unknown) => z.ZodSafeParseResult<T>;
};

export function detectionRequest(season: Season): ContinuityRequest<ContinuityDetectionAnswer> {
  return {
    operation: "detectContinuity",
    system: CONTINUITY_DETECTION_SYSTEM_PROMPT,
    prompt: buildDetectionPrompt(season),
    schema: PROVIDER_SCHEMAS.detectContinuity,
    validate: parseContinuityDetection,
  };
}

const issueId = (n: number) => `C-${String(n).padStart(3, "0")}`;

/** The rule issues: names one character away from a name the story established (lib/episodes/continuity.ts). */
export function ruleIssues(season: Season): Omit<ContinuityIssue, "id">[] {
  const found: Omit<ContinuityIssue, "id">[] = [];
  const bible = seasonIndex(season).get("BIBLE")!.text;
  for (const episode of season.episodes) {
    const text = episode.userText ?? renderScreenplay(episode.script, { episodeNumber: episode.number });
    for (const mismatch of nearMissNames(season.bible, null, text)) {
      const entry = episodeEntries(episode).find((candidate) => candidate.patchable && candidate.text.includes(mismatch.written));
      if (!entry) continue;
      found.push({
        category: "name",
        sourceRef: entry.ref,
        ...refPosition(entry.ref),
        sourceQuote: mismatch.written,
        conflictingFact: mismatch.known,
        evidence: bible.includes(mismatch.known) ? [{ ref: "BIBLE", quote: mismatch.known }] : [],
        severity: "medium",
        confidence: 70,
        recommendation: `${mismatch.written} → ${mismatch.known}`,
        needsHumanReview: false,
        reviewReasons: [],
        origin: "rule",
      });
    }
  }
  return found;
}

/** Checks every quote of the model's answer against the season and routes uncertain issues to review. */
export function verifyDetection(season: Season, answer: ContinuityDetectionAnswer, options: { includeRules?: boolean } = {}): DetectionResult {
  const index = seasonIndex(season);
  const dropped: DroppedIssue[] = [];
  let evidenceRemoved = 0;
  const kept: Omit<ContinuityIssue, "id">[] = [];

  for (const issue of answer.issues) {
    const sourceRef = issue.sourceRef.trim();
    if (sourceRef === "BIBLE" || !quoteAt(index, sourceRef, issue.sourceQuote)) {
      dropped.push({ reason: "source_unverified", answer: issue });
      continue;
    }
    const evidence = issue.evidence.filter((item) => quoteAt(index, item.ref, item.quote)).map((item) => ({ ref: item.ref.trim(), quote: item.quote }));
    evidenceRemoved += issue.evidence.length - evidence.length;
    const reasons: string[] = [];
    if (issue.needsHumanReview) reasons.push("the detector flagged it for review");
    if (issue.confidence < REVIEW_BELOW_CONFIDENCE) reasons.push(`confidence ${issue.confidence} < ${REVIEW_BELOW_CONFIDENCE}`);
    if (evidence.length === 0 && issue.category !== "unresolved_thread") reasons.push("no verified evidence");
    if (issue.category === "unresolved_thread") reasons.push("a dropped setup needs a writer, not a local patch");
    kept.push({
      category: issue.category,
      sourceRef,
      ...refPosition(sourceRef),
      sourceQuote: issue.sourceQuote,
      conflictingFact: issue.conflictingFact,
      evidence,
      severity: issue.severity,
      confidence: issue.confidence,
      recommendation: issue.recommendation,
      needsHumanReview: reasons.length > 0,
      reviewReasons: reasons,
      origin: "model",
    });
  }

  if (options.includeRules !== false) {
    for (const rule of ruleIssues(season)) {
      const covered = kept.some((issue) => issue.sourceRef === rule.sourceRef && squash(issue.sourceQuote).includes(rule.sourceQuote));
      if (!covered) kept.push(rule);
    }
  }
  return { issues: kept.map((issue, i) => ({ id: issueId(i + 1), ...issue })), dropped, evidenceRemoved };
}

/** The detection service: one provider call (the shared retry and deadline), then verification. */
export async function detectContinuity(input: { provider: AIProvider; season: Season; now: () => Date; logContext?: RunLogContext }) {
  const request = detectionRequest(input.season);
  const generated = await generateValidated({
    provider: input.provider,
    operation: request.operation,
    config: AI_OPERATIONS.detectContinuity,
    system: request.system,
    prompt: request.prompt,
    schema: request.schema,
    validate: request.validate,
    now: input.now,
    logPrefix: "continuity",
    logContext: input.logContext,
  });
  return { ...verifyDetection(input.season, generated.output), model: generated.model, usage: generated.usage };
}
