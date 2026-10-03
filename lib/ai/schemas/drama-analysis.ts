import { z } from "zod";

/**
 * The Drama Analyzer's output contract (schema version in lib/ai/operations.ts).
 * The model is constrained to this shape where the provider supports it, and
 * every response is validated with it before anything is stored or shown.
 * Every string and list is bounded so a response can't bloat storage or the UI.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable();
const list = (max: number, itemMax = 300) => z.array(text(itemMax)).max(max);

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
    curiosityGaps: list(6),
    emotionalPeaks: list(6),
    conflictEscalation: list(6),
    reveals: list(6),
    reversals: list(6),
    cliffhangers: list(6),
    episodeEndingHooks: list(6),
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
