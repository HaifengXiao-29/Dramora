import { z } from "zod";

import { optionalText, text } from "@/lib/ai/schemas/text";

/**
 * The Drama Analyzer's output contract (schema version in lib/ai/operations.ts).
 * The model is constrained to a simpler shape (dramaAnalysisProviderSchema,
 * below), and every response is validated with this one before anything is
 * stored or shown.
 * Every string and list is bounded so a response can't bloat storage or the UI,
 * and every string is storable (lib/ai/schemas/text.ts).
 */

const list = (max: number, itemMax = 300) => z.array(text(itemMax)).max(max);

/** The retention lists' limits; the provider writes these lists as text (RETENTION_LINE_LISTS, below). */
const RETENTION_LIST = { items: 6, itemChars: 300 } as const;
const retentionList = () => list(RETENTION_LIST.items, RETENTION_LIST.itemChars);

export const EMOTIONS = [
  "curiosity",
  "surprise",
  "anger",
  "sympathy",
  "anticipation",
  "satisfaction",
  "tension",
  "fear",
  "joy",
  "sadness",
  "relief",
] as const;

export const COMMERCIAL_ELEMENTS = [
  "high_concept",
  "emotional_trigger",
  "wish_fulfillment",
  "revenge",
  "romance_tension",
  "status_reversal",
  "secret",
  "misunderstanding",
  "family_conflict",
  "cliffhanger_potential",
] as const;

export const dramaAnalysisSchema = z.object({
  overview: z.object({
    title: text(120).describe("The source's title, or an inferred working title."),
    genre: text(60),
    premise: text(600),
    targetAudience: text(300),
    summary: text(1200),
  }),
  structure: z.object({
    openingHook: text(600),
    setup: text(600),
    incitingIncident: text(600),
    centralConflict: text(600),
    escalation: text(600),
    midpoint: optionalText(600),
    majorReversal: optionalText(600),
    climax: optionalText(600),
    ending: optionalText(600),
    cliffhanger: optionalText(600),
  }),
  characters: z
    .array(
      z.object({
        name: text(80),
        role: text(120),
        goal: text(300),
        motivation: text(300),
        conflict: text(300),
        relationships: text(300),
        arc: text(300),
      }),
    )
    .min(1)
    .max(8),
  retention: z.object({
    openingMechanism: text(600),
    curiosityGaps: retentionList(),
    emotionalPeaks: retentionList(),
    conflictEscalation: retentionList(),
    reveals: retentionList(),
    reversals: retentionList(),
    cliffhangers: retentionList(),
    episodeEndingHooks: retentionList(),
  }),
  pacing: z.object({
    summary: text(800),
    sceneDensity: text(400),
    informationDensity: text(400),
    conflictFrequency: text(400),
    emotionalProgression: text(400),
    slowSections: list(5),
    weakSections: list(5),
  }),
  commercialElements: z
    .array(z.object({ element: z.enum(COMMERCIAL_ELEMENTS), observation: text(300) }))
    .max(10),
  emotionalBeats: z.array(z.object({ moment: text(200), emotion: z.enum(EMOTIONS) })).max(10),
  reusablePatterns: list(6),
  weaknesses: list(6),
  /** Caveats about the analysis itself, e.g. "The excerpt ends before the climax." */
  limitations: list(4),
});

export type DramaAnalysis = z.infer<typeof dramaAnalysisSchema>;

/** Validates stored or generated analysis JSON. */
export function parseDramaAnalysis(value: unknown) {
  return dramaAnalysisSchema.safeParse(value);
}

// ------------------------------------------------------------------ provider schema

/** A retention list as the provider writes it: one string, described with the stored list's limits. */
const lineList = () =>
  z
    .string()
    .describe(
      `One item per line, separated by line breaks: at most ${RETENTION_LIST.items} lines of at most ${RETENTION_LIST.itemChars} characters each, no bullets or numbering. An empty string when there are none.`,
    );

/**
 * The retention lists the provider writes as text, one item per line (review
 * item R-13). With all 15 lists as JSON arrays the provider refused the
 * analysis schema ("The compiled grammar is too large"); measured with
 * max_tokens: 1 compile checks on 2026-10-11, the schema compiled with 12
 * arrays and was refused with 13, while 24 bare string arrays compiled — the
 * limit depends on the whole schema, not on a count we can rely on. These 7
 * lists as text leave 8 arrays. The stored analysis keeps them as lists.
 */
const retentionLines = {
  curiosityGaps: lineList(),
  emotionalPeaks: lineList(),
  conflictEscalation: lineList(),
  reveals: lineList(),
  reversals: lineList(),
  cliffhangers: lineList(),
  episodeEndingHooks: lineList(),
};

export const RETENTION_LINE_LISTS = Object.keys(retentionLines) as (keyof typeof retentionLines)[];

/**
 * What the Drama Analyzer asks the provider for (lib/ai/schemas/provider.ts):
 * dramaAnalysisSchema with RETENTION_LINE_LISTS as text. Only the shape the
 * model is constrained to — every answer is decoded and validated with the
 * full dramaAnalysisSchema (parseGeneratedAnalysis).
 */
export const dramaAnalysisProviderSchema = dramaAnalysisSchema.extend({
  retention: dramaAnalysisSchema.shape.retention.extend(retentionLines),
});

/** A list marker the model may write before an item despite the description: "- ", "• ", "1. ", "2) "… */
const LIST_MARKER = /^(?:[-*•‣·–]|\d{1,2}[.)])(?:\s+|$)/u;

/**
 * A line list's items: one per non-blank line (any line break, Unicode ones
 * included), trimmed, without a leading list marker (a line that is only a
 * marker is no item).
 */
export function splitLines(value: string): string[] {
  return value
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => line.trim().replace(LIST_MARKER, "").trim())
    .filter((line) => line.length > 0);
}

/**
 * The provider's answer in the stored shape: each of RETENTION_LINE_LISTS
 * that is a string becomes its lines. Everything else is left as it came, for
 * dramaAnalysisSchema to judge (a list that isn't a string, a missing field).
 */
export function fromProviderAnalysis(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const retention: unknown = (value as Record<string, unknown>).retention;
  if (typeof retention !== "object" || retention === null || Array.isArray(retention)) return value;
  const decoded: Record<string, unknown> = { ...(retention as Record<string, unknown>) };
  for (const key of RETENTION_LINE_LISTS) {
    const field = decoded[key];
    if (typeof field === "string") decoded[key] = splitLines(field);
  }
  return { ...value, retention: decoded };
}

/** Validates a generated analysis: decoded from the provider's shape, then the full dramaAnalysisSchema. */
export function parseGeneratedAnalysis(value: unknown) {
  return parseDramaAnalysis(fromProviderAnalysis(value));
}
