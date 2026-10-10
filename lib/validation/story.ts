import { z } from "zod";

import {
  EPISODE_LENGTH_VALUES,
  PLATFORM_VALUES,
  STORY_LIMITS,
  STORY_OPERATIONS,
  type StoryOperation,
} from "@/lib/config/stories";
import { GENRE_VALUES } from "@/lib/projects/constants";

/** "" → null, otherwise a UUID. */
const optionalId = (message: string) =>
  z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .pipe(z.guid({ message }).nullable());

/** Optional single-line text: "" → null. */
const optionalLine = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `Keep the ${label} under ${max} characters.`)
    .regex(/^[^\u0000-\u001f\u007f]*$/, `Use a single line for the ${label}.`)
    .transform((value) => (value === "" ? null : value));

/**
 * Multi-line text: drops NUL (Postgres text can't store it) and normalizes
 * line endings (form posts send CRLF, which would count twice against limits).
 */
const multiline = () =>
  z.string().transform((value) => value.replaceAll("\u0000", "").replace(/\r\n?/g, "\n"));

const intFromForm = (message: string) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,4}$/, message)
    .transform(Number);

export const storyBriefSchema = z.object({
  projectId: optionalId("Choose a valid project."),
  sourceAnalysisId: optionalId("Choose a valid analysis."),
  title: z
    .string()
    .trim()
    .min(1, "Give the story a working title.")
    .max(STORY_LIMITS.titleMax, `Keep the title under ${STORY_LIMITS.titleMax} characters.`)
    .regex(/^[^\u0000-\u001f\u007f]*$/, "Use a single-line title without special characters."),
  premise: multiline().pipe(
    z
      .string()
      .trim()
      .min(STORY_LIMITS.premiseMin, `Describe the idea in at least ${STORY_LIMITS.premiseMin} characters.`)
      .max(
        STORY_LIMITS.premiseMax,
        `Keep the premise under ${STORY_LIMITS.premiseMax.toLocaleString("en-US")} characters.`,
      ),
  ),
  genre: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .pipe(z.enum(GENRE_VALUES).nullable()),
  tone: optionalLine(STORY_LIMITS.toneMax, "tone"),
  targetAudience: optionalLine(STORY_LIMITS.audienceMax, "target audience"),
  platform: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .pipe(z.enum(PLATFORM_VALUES).nullable()),
  episodeCount: intFromForm("Choose the number of episodes.").pipe(
    z
      .number()
      .int()
      .min(STORY_LIMITS.episodesMin, `Choose at least ${STORY_LIMITS.episodesMin} episodes.`)
      .max(STORY_LIMITS.episodesMax, `Choose at most ${STORY_LIMITS.episodesMax} episodes.`),
  ),
  episodeLengthSeconds: intFromForm("Choose an episode length.").pipe(
    z.number().refine((value) => EPISODE_LENGTH_VALUES.includes(value), "Choose an episode length."),
  ),
});

export const createStorySchema = storyBriefSchema.extend({
  /** One per form submission (generated in the browser) — retries reuse it. */
  requestId: z.guid({ message: "Please reload the page and try again." }),
  /** "generate" runs the paid story generation after saving; "save" only saves the brief. */
  intent: z.enum(["generate", "save"], { message: "Please reload the page and try again." }),
});

export const updateStoryBriefSchema = storyBriefSchema.extend({
  storyId: z.guid({ message: "Story not found." }),
});

export const generateStorySchema = z
  .object({
    requestId: z.guid({ message: "Please reload the page and try again." }),
    storyId: z.guid({ message: "Story not found." }),
    /** The current version the page showed ("" = none yet): generation is refused if the story changed since. */
    baseVersionId: optionalId("Please reload the page and try again."),
    operation: z.enum(STORY_OPERATIONS as [StoryOperation, ...StoryOperation[]]),
    /** Character index (0-based) or episode number; only for "character" and "episode". */
    target: z
      .string()
      .trim()
      .transform((value) => (value === "" ? null : value))
      .pipe(z.string().regex(/^\d{1,3}$/).transform(Number).nullable()),
    direction: multiline().pipe(
      z
        .string()
        .trim()
        .max(STORY_LIMITS.directionMax, `Keep the direction under ${STORY_LIMITS.directionMax} characters.`)
        .transform((value) => (value === "" ? null : value)),
    ),
    /**
     * The brief's episode count the page showed ("" = none). Only ever compared,
     * never used: an outline's size and cost come from the stored brief, and an
     * outline is refused (before anything is claimed or charged) when that
     * count isn't what the page showed — so the cost charged is the one shown.
     */
    shownEpisodeCount: z
      .string()
      .trim()
      .transform((value) => (value === "" ? null : value))
      .pipe(
        z
          .string()
          .regex(/^\d{1,2}$/, "Please reload the page and try again.")
          .transform(Number)
          .pipe(
            z
              .number()
              .int()
              .min(STORY_LIMITS.episodesMin, "Please reload the page and try again.")
              .max(STORY_LIMITS.episodesMax, "Please reload the page and try again."),
          )
          .nullable(),
      )
      .optional(),
  })
  .superRefine((value, ctx) => {
    const needsTarget = value.operation === "character" || value.operation === "episode";
    if (needsTarget !== (value.target !== null)) {
      ctx.addIssue({ code: "custom", path: ["target"], message: "Choose what to regenerate." });
    }
    if (value.operation === "episode" && value.target !== null && value.target < 1) {
      ctx.addIssue({ code: "custom", path: ["target"], message: "Choose what to regenerate." });
    }
  });

export const restoreVersionSchema = z.object({
  storyId: z.guid(),
  versionId: z.guid(),
});

export const storyIdSchema = z.guid();

/** "<created_at>|<id>" of the last story on the previous page (opaque to the browser). */
export const storyCursorSchema = z
  .string()
  .max(100)
  .transform((value) => value.split("|"))
  .pipe(
    z.tuple([
      z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}(:?\d{2})?)?$/).refine((value) => !Number.isNaN(Date.parse(value))),
      z.guid(),
    ]),
  )
  .transform(([createdAt, id]) => ({ createdAt, id }));

export type StoryBriefInput = z.output<typeof storyBriefSchema>;
export type CreateStoryInput = z.output<typeof createStorySchema>;
export type UpdateStoryBriefInput = z.output<typeof updateStoryBriefSchema>;
export type GenerateStoryInput = z.output<typeof generateStorySchema>;
export type StoryBriefField = keyof z.input<typeof createStorySchema>;
export type GenerateStoryField = keyof z.input<typeof generateStorySchema>;
