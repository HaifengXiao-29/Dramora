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

/** The largest revision Postgres' integer columns hold (profile_revision, a shot's revision). */
const MAX_REVISION = 2_147_483_647;

/**
 * A revision the page showed (a hidden field): a character profile's
 * (stale pages are refused with PROFILE_CHANGED instead of overwriting or
 * generating from a description the user didn't see; `min` 0 means "no
 * profile yet") or a shot's (SHOT_CHANGED, see shotRevision).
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

/** A location reference image (review item R-15, phase 3): the location and the revision the page showed. */
export const startLocationReferenceSchema = z.object({
  requestId,
  locationId: id("Location not found."),
  /** The location's revision the page showed (its text: the reference is generated from it). */
  shownRevision: shownRevision(1),
});

/** A shot id (a hidden field or a route parameter). */
const shotId = id("Shot not found.");

/**
 * The shot revision the page showed (a hidden field): a keyframe or clip is
 * generated, and a shot edited, only from the direction the user saw — a
 * page that went stale (another tab edited the shot) is refused
 * (SHOT_CHANGED) before anything is claimed or charged.
 */
const shotRevision = shownRevision(1);

export const startKeyframeSchema = z.object({
  requestId,
  shotId,
  shotRevision,
});

export const startVideoClipSchema = z.object({
  requestId,
  shotId,
  shotRevision,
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

/** Approving one of the location's reference images (R-15 phase 3). */
export const approveLocationReferenceSchema = z.object({
  locationId: id("Location not found."),
  assetId: id("Image not found."),
});

/** Clearing the location's approved reference. */
export const clearLocationReferenceSchema = z.object({
  locationId: id("Location not found."),
});

/**
 * A shot's direction — what the user can edit later (a new shot revision):
 * the prompt, the clip length, whether it has sound and, since review item
 * R-15 phase 4, its location (a location of the story, or none: an empty or
 * missing field). A clip's price follows the length and the sound.
 */
const shotDirection = {
  // Optional, so callers that know nothing of locations keep working; the service reads a missing one as none.
  locationId: z.preprocess((value) => (value === "" ? null : value), id("Location not found.").nullable().optional()),
  prompt: boundedText(MEDIA_LIMITS.promptMaxChars, "prompt", true),
  durationSeconds: wholeNumber("Choose a clip length.").pipe(
    z
      .number()
      .refine((value): value is VideoDuration => (VIDEO_DURATIONS as readonly number[]).includes(value), "Choose a clip length.")
      .transform((value) => value as VideoDuration),
  ),
  audioMode: z.enum(VIDEO_AUDIO_MODES, { message: "Choose whether the clip has sound." }),
};

/**
 * A new shot of one scene of a script version, with up to three of the
 * story's characters. The characters are fixed at creation (to change them,
 * add a new shot); the direction can be edited (updateShotSchema).
 */
export const createShotSchema = z.object({
  episodeVersionId: id("Script version not found."),
  sceneNumber: wholeNumber("Choose a scene.").pipe(
    z.number().min(1, "Choose a scene.").max(EPISODE_LIMITS.scenesMax, "Choose a scene."),
  ),
  ...shotDirection,
  characterIds: z.array(id("Character not found."), { message: "Character not found." }).superRefine((ids, ctx) => {
    if (ids.length > MEDIA_LIMITS.maxCharactersPerShot) {
      ctx.addIssue({ code: "custom", message: `Choose at most ${MEDIA_LIMITS.maxCharactersPerShot} characters.` });
    } else if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "Choose each character once." });
    }
  }),
});

/**
 * Editing a shot's direction from the page: saved only while the shot is
 * still at the revision the page showed (a compare-and-swap; else
 * SHOT_CHANGED). The script version, scene and characters never change.
 */
export const updateShotSchema = z.object({
  shotId,
  shotRevision,
  ...shotDirection,
});

/** Removing a shot (allowed only while nothing was ever generated for it). */
export const removeShotSchema = z.object({
  shotId,
});

/**
 * An asset to point a shot at, or null to clear the pointer (an empty form
 * field is null too). A missing field is invalid: clearing is never implied.
 */
const assetOrNone = (message: string) =>
  z.preprocess((value) => (value === "" ? null : value), id(message).nullable());

/** Approving one of the shot's keyframes as the first frame its clips start from (null: clear it). */
export const approveKeyframeSchema = z.object({
  shotId,
  assetId: assetOrNone("Image not found."),
});

/** Selecting one of the shot's clips as its take (null: clear it). */
export const selectTakeSchema = z.object({
  shotId,
  assetId: assetOrNone("Clip not found."),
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
export type StartLocationReferenceInput = z.output<typeof startLocationReferenceSchema>;
export type ApproveLocationReferenceInput = z.output<typeof approveLocationReferenceSchema>;
export type ClearLocationReferenceInput = z.output<typeof clearLocationReferenceSchema>;
export type CreateShotInput = z.output<typeof createShotSchema>;
export type CreateShotField = keyof z.input<typeof createShotSchema>;
export type UpdateShotInput = z.output<typeof updateShotSchema>;
export type UpdateShotField = keyof z.input<typeof updateShotSchema>;
export type RemoveShotInput = z.output<typeof removeShotSchema>;
export type ApproveKeyframeInput = z.output<typeof approveKeyframeSchema>;
export type SelectTakeInput = z.output<typeof selectTakeSchema>;
