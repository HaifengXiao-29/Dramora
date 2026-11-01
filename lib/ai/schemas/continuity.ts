import { z } from "zod";

import { text } from "@/lib/ai/schemas/text";

/**
 * The Script Doctor's answers (lib/continuity/*; Script Doctor V2,
 * 2026-10-29): continuity detection, localized repair and the independent
 * evaluation. Every place in a season is addressed by a server-assigned ref
 * (lib/continuity/season.ts: "E03-S02-L05", "E03-T012", "BIBLE"); the model
 * answers with refs and exact quotes, and the server checks every quote
 * against the text at its ref before anything is believed or applied. All
 * fields required, no unions (these are also the provider schemas). Not yet a
 * product operation: only the benchmark (benchmarks/continuity/) calls them.
 */

export const CONTINUITY_CATEGORIES = [
  "amount",
  "date_timeline",
  "location",
  "name",
  "age",
  "relationship",
  "background",
  "object",
  "repeated_discovery",
  "unresolved_thread",
  "other",
] as const;
export type ContinuityCategory = (typeof CONTINUITY_CATEGORIES)[number];

export const SEVERITIES = ["low", "medium", "high"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The most issues one detection reports, patches one repair proposes, quotes one item cites. */
export const CONTINUITY_LIMITS = {
  issuesMax: 30,
  evidenceMax: 3,
  patchesMax: 30,
  // Six: a wrong value often stands in a line, its scene's summary and hook and the episode's opening (2026-10-30 run).
  patchesPerIssueMax: 6,
  refMax: 24,
  quoteMax: 200,
  replacementMax: 400,
  missedMax: 8,
} as const;

const ref = () => text(CONTINUITY_LIMITS.refMax).describe('A ref from the season, exactly as shown in brackets (e.g. "E03-S02-L05"), or "BIBLE".');
const quote = () => text(CONTINUITY_LIMITS.quoteMax).describe("Words copied exactly from the text at that ref.");

const evidenceSchema = z.object({ ref: ref(), quote: quote() });

export const detectedIssueSchema = z.object({
  category: z.enum(CONTINUITY_CATEGORIES),
  sourceRef: ref().describe("Where the error is: the place that contradicts what the story established."),
  sourceQuote: quote(),
  conflictingFact: text(240).describe("The established fact it contradicts."),
  evidence: z.array(evidenceSchema).max(CONTINUITY_LIMITS.evidenceMax).describe("Where the story established that fact (earlier or later episodes, or BIBLE)."),
  severity: z.enum(SEVERITIES),
  confidence: z.number().int().min(0).max(100).describe("How sure you are this is an unintended error (0–100)."),
  needsHumanReview: z.boolean().describe("True when it may be intended (a twist, a lie, a deliberate change) or you can't tell."),
  recommendation: text(240),
});

export const continuityDetectionSchema = z.object({
  issues: z.array(detectedIssueSchema).max(CONTINUITY_LIMITS.issuesMax).describe("Every contradiction found, most serious first (empty when there are none)."),
});

export type DetectedIssueAnswer = z.infer<typeof detectedIssueSchema>;
export type ContinuityDetectionAnswer = z.infer<typeof continuityDetectionSchema>;

export function parseContinuityDetection(value: unknown) {
  return continuityDetectionSchema.safeParse(value);
}

// ------------------------------------------------------------------ repair

export const PATCH_RISKS = ["minor", "major"] as const;

export const patchAnswerSchema = z.object({
  issue: z.number().int().min(1).max(CONTINUITY_LIMITS.issuesMax).describe("The issue's number in <issues>."),
  targetRef: ref().describe("The one place this patch changes."),
  original: quote().describe("The exact words to replace, copied from the text at targetRef (as short as the fix allows)."),
  replacement: text(CONTINUITY_LIMITS.replacementMax).describe("What replaces them."),
  reason: text(240),
  evidenceRefs: z.array(ref()).max(CONTINUITY_LIMITS.evidenceMax).describe("Where the correct fact is established."),
  risk: z.enum(PATCH_RISKS).describe("major when the patch changes a plot event, a motivation or what a character knows."),
});

export const continuityRepairSchema = z.object({
  patches: z.array(patchAnswerSchema).max(CONTINUITY_LIMITS.patchesMax),
  declined: z
    .array(z.object({ issue: z.number().int().min(1).max(CONTINUITY_LIMITS.issuesMax), reason: text(240) }))
    .max(CONTINUITY_LIMITS.issuesMax)
    .describe("Issues not to patch: not a real error, intended, or not fixable by a local change."),
});

export type PatchAnswer = z.infer<typeof patchAnswerSchema>;
export type ContinuityRepairAnswer = z.infer<typeof continuityRepairSchema>;

/** A repair answer for `issueCount` issues: every issue patched or declined (not both), at most patchesPerIssueMax patches each. */
export function parseContinuityRepair(value: unknown, issueCount: number) {
  return continuityRepairSchema
    .superRefine((answer, ctx) => {
      const patched = new Map<number, number>();
      answer.patches.forEach((patch, index) => {
        if (patch.issue > issueCount) ctx.addIssue({ code: "custom", path: ["patches", index, "issue"], message: `Issue ${patch.issue} isn't in <issues> (1 to ${issueCount}).` });
        patched.set(patch.issue, (patched.get(patch.issue) ?? 0) + 1);
      });
      for (const [issue, count] of patched) {
        if (count > CONTINUITY_LIMITS.patchesPerIssueMax) ctx.addIssue({ code: "custom", path: ["patches"], message: `Issue ${issue} has ${count} patches: at most ${CONTINUITY_LIMITS.patchesPerIssueMax}.` });
      }
      const declined = new Set<number>();
      answer.declined.forEach((entry, index) => {
        if (entry.issue > issueCount || declined.has(entry.issue) || patched.has(entry.issue)) {
          ctx.addIssue({ code: "custom", path: ["declined", index, "issue"], message: `Issue ${entry.issue} must be in <issues>, once, and not also patched.` });
        }
        declined.add(entry.issue);
      });
      const missing = Array.from({ length: issueCount }, (_, i) => i + 1).filter((issue) => !patched.has(issue) && !declined.has(issue));
      if (missing.length > 0) ctx.addIssue({ code: "custom", path: ["patches"], message: `Missing issues: ${missing.join(", ")}. Patch or decline each one.` });
    })
    .safeParse(value);
}

// ------------------------------------------------------------------ evaluation

export const ISSUE_VERDICTS = ["real", "false_positive", "unsure"] as const;
export const YES_NO_UNSURE = ["yes", "no", "unsure"] as const;
export const PATCH_VERDICTS = ["correct", "incorrect", "harmful", "unsure"] as const;

export const continuityEvaluationSchema = z.object({
  issues: z
    .array(
      z.object({
        number: z.number().int().min(1).max(CONTINUITY_LIMITS.issuesMax),
        verdict: z.enum(ISSUE_VERDICTS).describe("Is it an unintended contradiction in the season?"),
        locatedCorrectly: z.enum(YES_NO_UNSURE).describe("Is sourceRef the place that is wrong (not the established fact)?"),
        evidenceCorrect: z.enum(YES_NO_UNSURE),
        note: text(240),
      }),
    )
    .max(CONTINUITY_LIMITS.issuesMax),
  patches: z
    .array(
      z.object({
        number: z.number().int().min(1).max(CONTINUITY_LIMITS.patchesMax),
        verdict: z.enum(PATCH_VERDICTS).describe("correct = fixes it with the established fact; harmful = breaks something else."),
        note: text(240),
      }),
    )
    .max(CONTINUITY_LIMITS.patchesMax),
  newIssues: z
    .array(
      z.object({
        number: z.number().int().min(1).max(CONTINUITY_LIMITS.issuesMax),
        verdict: z.enum(ISSUE_VERDICTS),
        causedByRepair: z.enum(YES_NO_UNSURE),
        note: text(240),
      }),
    )
    .max(CONTINUITY_LIMITS.issuesMax),
  missed: z
    .array(z.object({ ref: ref(), quote: quote(), problem: text(240) }))
    .max(CONTINUITY_LIMITS.missedMax)
    .describe("Real contradictions in the repaired season that no listed issue covers (empty when none)."),
});

export type ContinuityEvaluation = z.infer<typeof continuityEvaluationSchema>;

/** An evaluation of exactly the listed issues, patches and new issues, each number once. */
export function parseContinuityEvaluation(value: unknown, counts: { issues: number; patches: number; newIssues: number }) {
  return continuityEvaluationSchema
    .superRefine((answer, ctx) => {
      const check = (key: "issues" | "patches" | "newIssues", expected: number) => {
        const numbers = answer[key].map((entry) => entry.number);
        const want = Array.from({ length: expected }, (_, i) => i + 1);
        if (numbers.length !== expected || want.some((n) => !numbers.includes(n))) {
          ctx.addIssue({ code: "custom", path: [key], message: `Return one entry for each of ${key} 1 to ${expected}, each once.` });
        }
      };
      check("issues", counts.issues);
      check("patches", counts.patches);
      check("newIssues", counts.newIssues);
    })
    .safeParse(value);
}

// ------------------------------------------------------------------ adjudication (next-stage benchmark)

/**
 * What a flagged "contradiction" in an unseeded, real season actually is
 * (docs/continuity/next-stage-adversarial-evaluation-plan.md, workstream A).
 * Only a genuine_error is a defect; the others are why a flag can be wrong.
 */
export const ADJUDICATION_CLASSES = [
  "genuine_error",
  "intentional_lie",
  "plot_twist",
  "foreshadowing",
  "user_edit",
  "ambiguous_source",
  "hallucination",
  "unsupported_claim",
] as const;
export type AdjudicationClass = (typeof ADJUDICATION_CLASSES)[number];

export const EVIDENCE_SUPPORT = ["yes", "partial", "no"] as const;

/** The most candidate flags one adjudication judges (the union of every detector's flags on one season). */
export const ADJUDICATION_LIMITS = { candidatesMax: 60 } as const;

export const continuityAdjudicationSchema = z.object({
  candidates: z
    .array(
      z.object({
        number: z.number().int().min(1).max(ADJUDICATION_LIMITS.candidatesMax),
        classification: z.enum(ADJUDICATION_CLASSES).describe("What the flagged contradiction really is."),
        locatedCorrectly: z.enum(YES_NO_UNSURE).describe("Is sourceRef the place that is wrong (not the established fact)?"),
        evidenceSupports: z.enum(EVIDENCE_SUPPORT).describe("Do the cited places establish the conflicting fact?"),
        confidence: z.number().int().min(0).max(100),
        note: text(240),
      }),
    )
    .max(ADJUDICATION_LIMITS.candidatesMax),
});

export type ContinuityAdjudication = z.infer<typeof continuityAdjudicationSchema>;

/** An adjudication of exactly `count` candidates, each number once. */
export function parseContinuityAdjudication(value: unknown, count: number) {
  return continuityAdjudicationSchema
    .superRefine((answer, ctx) => {
      const numbers = answer.candidates.map((entry) => entry.number);
      const want = Array.from({ length: count }, (_, i) => i + 1);
      if (numbers.length !== count || want.some((n) => !numbers.includes(n))) {
        ctx.addIssue({ code: "custom", path: ["candidates"], message: `Return one entry for each candidate 1 to ${count}, each once.` });
      }
    })
    .safeParse(value);
}
