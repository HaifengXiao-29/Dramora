import { z } from "zod";

import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { MEDIA_LIMITS, VIDEO_AUDIO_MODES, VIDEO_DURATIONS, type VideoDuration } from "@/lib/config/media";

/**
 * Media inputs (server actions and routes). The browser sends only ids, a
 * client request id and the user's own text and choices: never a cost,
 * model, provider, USD amount, user id, storage path or file.
 */

const RELOAD = "Please reload the page and try again.";

/** A UUID, lower-cased (the database's canonical form, so ids compare as strings). */
const id = (message: string) => z.guid({ message }).transform((value) => value.toLowerCase());
/** A client-generated request id (one per click): replays return the same job, never a second charge. */
const requestId = id(RELOAD);

/**
 * Multi-line text: drops NUL (Postgres text can't store it) and normalizes
 * line endings (form posts send CRLF, which would count twice against limits).
 */
const multiline = () =>
  z.string().transform((value) => value.replaceAll("\u0000", "").replace(/\r\n?/g, "\n"));

const PLAIN_TEXT = "Use plain text without special characters.";

/** Trimmed text of at most `max` characters that Postgres can store (no lone surrogates). */
const boundedText = (max: number, label: string, required: boolean) => {
  let schema = z.string().trim().max(max, `Keep the ${label} under ${max.toLocaleString("en-US")} characters.`);
  if (required) schema = schema.min(1, `Write the ${label}.`);
  return multiline().pipe(schema.refine((value) => value.isWellFormed(), PLAIN_TEXT));
};

/** A whole number from JSON (5) or a form ("5"); anything else fails with `message`. */
const wholeNumber = (message: string) =>
  z.preprocess(
    (value) => (typeof value === "string" && /^\s*\d{1,3}\s*$/.test(value) ? Number(value) : value),
    z.number({ message }).int(message),
  );

/** The largest profile revision Postgres' integer column holds. */
const MAX_REVISION = 2_147_483_647;

/**
 * The character profile revision the page showed (a hidden field): stale
 * pages are refused (PROFILE_CHANGED) instead of overwriting or generating
 * from a description the user didn't see. `min` 0 means "no profile yet".
 */
const shownRevision = (min: 0 | 1) =>
  z.preprocess(
    (value) => (typeof value === "string" && /^\s*\d{1,10}\s*$/.test(value) ? Number(value) : value),
    z.number({ message: RELOAD }).int(RELOAD).min(min, RELOAD).max(MAX_REVISION, RELOAD),
  );

/** A story-bible character name, as the page showed it (a hidden field): matched against the current bible. */
const characterName = z
  .string({ message: RELOAD })
  .transform((value) => value.replaceAll("\u0000", ""))
  .pipe(
    z
      .string()
      .trim()
      .min(1, RELOAD)
      .max(80, RELOAD)
      .refine((value) => value.isWellFormed(), RELOAD),
  );

export const startCharacterReferenceSchema = z.object({
  requestId,
  characterId: id("Character not found."),
  /** The profile revision the page showed (a profile exists before a reference can be generated). */
  shownRevision: shownRevision(1),
});

export const startKeyframeSchema = z.object({
  requestId,
  shotId: id("Shot not found."),
});

export const startVideoClipSchema = z.object({
  requestId,
  shotId: id("Shot not found."),
});

export const cancelMediaJobSchema = z.object({
  jobId: id("Generation not found."),
});

/** A character's visual layer (identity and personality stay in the story bible). Empty fields are allowed. */
export const characterProfileSchema = z.object({
  appearance: boundedText(MEDIA_LIMITS.appearanceMaxChars, "appearance", false),
  wardrobe: boundedText(MEDIA_LIMITS.wardrobeMaxChars, "wardrobe", false),
  consistentTraits: boundedText(MEDIA_LIMITS.traitsMaxChars, "consistent traits", false),
});

/**
 * Saving a character's visual profile from the story page: the profile is
 * created on first save (keyed by the bible name), then saved only if it is
 * still at the revision the page showed (0: the page showed no profile yet).
 */
export const saveCharacterProfileSchema = z.object({
  storyId: id("Story not found."),
  name: characterName,
  ...characterProfileSchema.shape,
  shownRevision: shownRevision(0),
});

/** Approving one of the character's reference images as its canonical reference. */
export const approveReferenceSchema = z.object({
  characterId: id("Character not found."),
  assetId: id("Image not found."),
});

/** Clearing the character's approved reference. */
export const clearReferenceSchema = z.object({
  characterId: id("Character not found."),
});

export const createShotSchema = z.object({
  episodeVersionId: id("Script version not found."),
  sceneNumber: wholeNumber("Choose a scene.").pipe(
    z.number().min(1, "Choose a scene.").max(EPISODE_LIMITS.scenesMax, "Choose a scene."),
  ),
  prompt: boundedText(MEDIA_LIMITS.promptMaxChars, "prompt", true),
  durationSeconds: wholeNumber("Choose a clip length.").pipe(
    z
      .number()
      .refine((value): value is VideoDuration => (VIDEO_DURATIONS as readonly number[]).includes(value), "Choose a clip length.")
      .transform((value) => value as VideoDuration),
  ),
  audioMode: z.enum(VIDEO_AUDIO_MODES, { message: "Choose whether the clip has sound." }),
  characterIds: z.array(id("Character not found."), { message: "Character not found." }).superRefine((ids, ctx) => {
    if (ids.length > MEDIA_LIMITS.maxCharactersPerShot) {
      ctx.addIssue({ code: "custom", message: `Choose at most ${MEDIA_LIMITS.maxCharactersPerShot} characters.` });
    } else if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "Choose each character once." });
    }
  }),
});

/** An asset id from a URL (GET /api/media/assets/[id]): anything else is "not found". */
export const assetIdSchema = id("File not found.");

export type StartCharacterReferenceInput = z.output<typeof startCharacterReferenceSchema>;
export type StartKeyframeInput = z.output<typeof startKeyframeSchema>;
export type StartVideoClipInput = z.output<typeof startVideoClipSchema>;
export type CancelMediaJobInput = z.output<typeof cancelMediaJobSchema>;
export type CharacterProfileInput = z.output<typeof characterProfileSchema>;
export type CharacterProfileField = keyof z.input<typeof characterProfileSchema>;
export type SaveCharacterProfileInput = z.output<typeof saveCharacterProfileSchema>;
export type SaveCharacterProfileField = keyof z.input<typeof saveCharacterProfileSchema>;
export type ApproveReferenceInput = z.output<typeof approveReferenceSchema>;
export type ClearReferenceInput = z.output<typeof clearReferenceSchema>;
export type CreateShotInput = z.output<typeof createShotSchema>;
export type CreateShotField = keyof z.input<typeof createShotSchema>;
