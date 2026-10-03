import { z } from "zod";

import { STORY_LIMITS } from "@/lib/config/stories";

/**
 * The Story Generator's output contracts (schema versions in
 * lib/ai/operations.ts). The model is constrained to these shapes where the
 * provider supports it, and every response is validated before anything is
 * stored or shown. Every string and list is bounded.
 *
 * A completed story version stores { bible, outline } (storyContentSchema):
 * regenerating one part replaces just that part in a new version.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable();

export const CHARACTER_ROLES = [
  "protagonist",
  "antagonist",
  "love_interest",
  "ally",
  "rival",
  "family",
  "mentor",
  "other",
] as const;

export const storyCharacterSchema = z.object({
  name: text(80),
  role: z.enum(CHARACTER_ROLES),
  personality: text(300),
  motivation: text(300),
  goal: text(300),
  weakness: text(300).describe("The character's fear or weakness."),
  relationships: z
    .array(z.object({ name: text(80).describe("Another character's name."), relationship: text(200) }))
    .max(6),
  arc: text(400),
});

export const storyBibleSchema = z.object({
  overview: z.object({
    title: text(120),
    logline: text(300).describe("One sentence: protagonist, goal, obstacle, stakes."),
    genre: text(60),
    tone: text(120),
    targetAudience: text(300),
    premise: text(1000),
    coreConflict: text(600),
    centralQuestion: text(300).describe("The central dramatic question the season answers."),
  }),
  characters: z.array(storyCharacterSchema).min(2).max(8),
  world: z.object({
    setting: text(600).describe("Where and when the story takes place."),
    socialEnvironment: text(600),
    rules: z.array(text(300)).max(5).describe("Rules of this world that matter to the plot (may be empty)."),
    context: optionalText(600),
  }),
  arc: z.object({
    beginning: text(800),
    turningPoints: z.array(text(400)).min(1).max(5),
    escalation: text(800),
    midpoint: text(600),
    majorReversal: text(600),
    climax: text(600),
    resolution: text(600),
    unresolvedThreads: z.array(text(300)).max(5).describe("Threads deliberately left open for a next season."),
  }),
});

export const outlineEpisodeSchema = z.object({
  number: z.number().int().min(1).max(STORY_LIMITS.episodesMax),
  title: text(120),
  summary: text(600),
  hook: text(300).describe("What grabs the viewer in the first seconds."),
  conflict: text(300),
  majorEvents: z.array(text(240)).min(1).max(4),
  turningPoint: optionalText(300),
  reveal: optionalText(300),
  emotionalObjective: text(200).describe("The emotion the episode aims to leave the viewer with."),
  cliffhanger: text(300),
});

export const episodeOutlineSchema = z.object({
  episodes: z.array(outlineEpisodeSchema).min(1).max(STORY_LIMITS.episodesMax),
});

/** Output of a single-character regeneration. */
export const characterRegenerationSchema = z.object({ character: storyCharacterSchema });

/** Output of a single-episode regeneration. */
export const episodeRegenerationSchema = z.object({ episode: outlineEpisodeSchema });

/** A completed story version's content. */
export const storyContentSchema = z.object({
  bible: storyBibleSchema,
  outline: episodeOutlineSchema.nullable(),
});

export type StoryCharacter = z.infer<typeof storyCharacterSchema>;
export type StoryBible = z.infer<typeof storyBibleSchema>;
export type OutlineEpisode = z.infer<typeof outlineEpisodeSchema>;
export type EpisodeOutline = z.infer<typeof episodeOutlineSchema>;
export type StoryContent = z.infer<typeof storyContentSchema>;

/** Character names must be unique (case-insensitive): relationships refer to them. */
function uniqueNames(bible: StoryBible, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  bible.characters.forEach((character, index) => {
    const key = character.name.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["characters", index, "name"], message: "Duplicate character name." });
    seen.add(key);
  });
}

export function parseStoryBible(value: unknown) {
  return storyBibleSchema.superRefine(uniqueNames).safeParse(value);
}

/** An outline must have exactly `episodeCount` episodes, numbered 1…n in order. */
export function parseEpisodeOutline(value: unknown, episodeCount: number) {
  return episodeOutlineSchema
    .superRefine((outline, ctx) => {
      if (outline.episodes.length !== episodeCount) {
        ctx.addIssue({ code: "custom", path: ["episodes"], message: `Expected ${episodeCount} episodes.` });
      }
      outline.episodes.forEach((episode, index) => {
        if (episode.number !== index + 1) {
          ctx.addIssue({ code: "custom", path: ["episodes", index, "number"], message: "Episodes must be numbered in order." });
        }
      });
    })
    .safeParse(value);
}

/** A regenerated character must keep a name no other character uses. */
export function parseCharacterRegeneration(value: unknown, otherNames: readonly string[]) {
  const taken = new Set(otherNames.map((name) => name.toLowerCase()));
  return characterRegenerationSchema
    .superRefine((result, ctx) => {
      if (taken.has(result.character.name.toLowerCase())) {
        ctx.addIssue({ code: "custom", path: ["character", "name"], message: "Name already used by another character." });
      }
    })
    .safeParse(value);
}

/** A regenerated episode must keep its number. */
export function parseEpisodeRegeneration(value: unknown, number: number) {
  return episodeRegenerationSchema
    .superRefine((result, ctx) => {
      if (result.episode.number !== number) {
        ctx.addIssue({ code: "custom", path: ["episode", "number"], message: `Expected episode ${number}.` });
      }
    })
    .safeParse(value);
}

/** Stored content, validated on read (null when unreadable). */
export function parseStoryContent(value: unknown) {
  return storyContentSchema.safeParse(value);
}
