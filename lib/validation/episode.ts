import { z } from "zod";

import { EPISODE_LIMITS, EPISODE_OPERATIONS, isSceneOperation, type EpisodeOperation } from "@/lib/config/episodes";
import { STORY_LIMITS } from "@/lib/config/stories";

/** An episode number from a URL or form: 1…20 (the most an outline can have). */
export const episodeNumberSchema = z
  .string()
  .trim()
  .regex(/^\d{1,2}$/, "Episode not found.")
  .transform(Number)
  .pipe(z.number().int().min(1, "Episode not found.").max(STORY_LIMITS.episodesMax, "Episode not found."));

/** "" → null, otherwise a UUID. */
const optionalId = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(z.guid({ message: "Please reload the page and try again." }).nullable());

/**
 * Multi-line text: drops NUL (Postgres text can't store it) and normalizes
 * line endings (form posts send CRLF, which would count twice against limits).
 */
const multiline = () =>
  z.string().transform((value) => value.replaceAll("\u0000", "").replace(/\r\n?/g, "\n"));

export const generateEpisodeSchema = z
  .object({
    requestId: z.guid({ message: "Please reload the page and try again." }),
    storyId: z.guid({ message: "Story not found." }),
    episodeNumber: episodeNumberSchema,
    /** The episode's current version the page showed ("" = no script yet). */
    baseVersionId: optionalId,
    operation: z.enum(EPISODE_OPERATIONS as [EpisodeOperation, ...EpisodeOperation[]]),
    /** Scene number; required for "scene" and "dialogue", empty for "episode". */
    target: z
      .string()
      .trim()
      .transform((value) => (value === "" ? null : value))
      .pipe(z.string().regex(/^\d{1,2}$/).transform(Number).nullable()),
    direction: multiline().pipe(
      z
        .string()
        .trim()
        .max(EPISODE_LIMITS.directionMax, `Keep the direction under ${EPISODE_LIMITS.directionMax} characters.`)
        .transform((value) => (value === "" ? null : value)),
    ),
  })
  .superRefine((value, ctx) => {
    const valid = isSceneOperation(value.operation)
      ? value.target !== null && value.target >= 1 && value.target <= EPISODE_LIMITS.scenesMax
      : value.target === null;
    if (!valid) ctx.addIssue({ code: "custom", path: ["target"], message: "Choose what to regenerate." });
  });

export const saveEpisodeEditSchema = z.object({
  requestId: z.guid({ message: "Please reload the page and try again." }),
  storyId: z.guid({ message: "Story not found." }),
  episodeNumber: episodeNumberSchema,
  /** The version the edit was made on. */
  baseVersionId: z.guid({ message: "Please reload the page and try again." }),
  scriptText: multiline().pipe(
    z
      .string()
      .trim()
      .min(1, "The script can't be empty.")
      .max(
        EPISODE_LIMITS.scriptTextMax,
        `Keep the script under ${EPISODE_LIMITS.scriptTextMax.toLocaleString("en-US")} characters.`,
      ),
  ),
});

export const restoreEpisodeVersionSchema = z.object({
  storyId: z.guid(),
  episodeNumber: z.number().int().min(1).max(STORY_LIMITS.episodesMax),
  versionId: z.guid(),
});

export type GenerateEpisodeInput = z.output<typeof generateEpisodeSchema>;
export type GenerateEpisodeField = keyof z.input<typeof generateEpisodeSchema>;
export type SaveEpisodeEditInput = z.output<typeof saveEpisodeEditSchema>;
export type SaveEpisodeEditField = keyof z.input<typeof saveEpisodeEditSchema>;
