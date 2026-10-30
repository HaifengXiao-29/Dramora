import { z } from "zod";

import { text } from "@/lib/ai/schemas/text";

/**
 * The benchmark judge's answer (benchmarks/, AI_OPERATIONS.judgeBenchmarkSeason):
 * an independent model scores a generated season. Never shown to users and
 * never stored in the database — the benchmark runner writes it to its own
 * versioned JSON files. Bounded like every output schema; no optional fields
 * (the provider schema is this one, pinned in tests/ai-provider-schemas.test.ts).
 */

export const JUDGE_DIMENSIONS = ["coherence", "characters", "dialogue", "tension", "hooks"] as const;
export type JudgeDimension = (typeof JUDGE_DIMENSIONS)[number];

export const JUDGE_PICKUPS = ["yes", "partial", "no"] as const;

const score = () => z.number().int().min(1).max(5);

const dimensionScore = z.object({
  score: score().describe("1 (poor) to 5 (excellent)."),
  reason: text(300).describe("One or two sentences: why this score, citing episodes by number."),
});

export const seasonJudgeSchema = z.object({
  coherence: dimensionScore.describe("Plot coherence and continuity across the episodes."),
  characters: dimensionScore.describe("Character consistency: names, facts, motives and voices stay the same."),
  dialogue: dimensionScore.describe("Dialogue naturalness for short vertical drama: short, spoken, in character."),
  tension: dimensionScore.describe("Dramatic tension and escalation scene by scene."),
  hooks: dimensionScore.describe("Opening hooks and ending cliffhangers of the episodes."),
  transitions: z
    .array(
      z.object({
        fromEpisode: z.number().int().min(1).max(19).describe("The episode whose cliffhanger the next one should pick up."),
        pickedUp: z.enum(JUDGE_PICKUPS).describe("Does episode fromEpisode + 1 open by picking up that cliffhanger?"),
        note: text(200),
      }),
    )
    .max(19)
    .describe("One entry per pair of consecutive episodes, in order."),
  issues: z
    .array(
      z.object({
        episode: z.number().int().min(1).max(20),
        dimension: z.enum(JUDGE_DIMENSIONS),
        quote: text(120).describe("The words in the script that show the problem."),
        problem: text(200),
      }),
    )
    .max(12)
    .describe("The most important concrete problems, most serious first (empty when there are none)."),
});

export type SeasonJudgement = z.infer<typeof seasonJudgeSchema>;

/** A judgement of a season of `episodeCount` episodes: one transition per consecutive pair, in order. */
export function parseSeasonJudgement(value: unknown, episodeCount: number) {
  return seasonJudgeSchema
    .superRefine((judgement, ctx) => {
      const expected = Math.max(0, episodeCount - 1);
      if (judgement.transitions.length !== expected) {
        ctx.addIssue({ code: "custom", path: ["transitions"], message: `Expected ${expected} transitions, one per consecutive pair.` });
        return;
      }
      judgement.transitions.forEach((transition, index) => {
        if (transition.fromEpisode !== index + 1) {
          ctx.addIssue({ code: "custom", path: ["transitions", index, "fromEpisode"], message: `Expected ${index + 1}.` });
        }
      });
      judgement.issues.forEach((issue, index) => {
        if (issue.episode > episodeCount) {
          ctx.addIssue({ code: "custom", path: ["issues", index, "episode"], message: `At most ${episodeCount}.` });
        }
      });
    })
    .safeParse(value);
}
