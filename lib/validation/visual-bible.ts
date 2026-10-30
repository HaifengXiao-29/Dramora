import { z } from "zod";

import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";

/**
 * Visual bible inputs (review item R-15; lib/visual-bible/actions.ts). The
 * browser sends only ids, its request id, the story version the page showed,
 * a bible character's name (a redraft) and the user's optional direction —
 * and, for the free location edits (phase 2), a location's own text, the
 * revision the page showed and the scene it moves: never a cost, model,
 * provider, amount or user id.
 */

const RELOAD = "Please reload the page and try again.";

/** A UUID, lower-cased (the database's canonical form, so ids compare as strings). */
const id = (message: string) => z.guid({ message }).transform((value) => value.toLowerCase());

/** A story-bible character name, as the page showed it: matched against the current bible (lib/validation/media.ts). */
const characterName = z
  .string({ message: RELOAD })
  .transform((value) => value.replaceAll("\u0000", ""))
  .pipe(
    z
      .string()
      .trim()
      .min(1, RELOAD)
      .max(VISUAL_BIBLE_LIMITS.nameMax, RELOAD)
      .refine((value) => value.isWellFormed(), RELOAD),
  );

/**
 * The user's optional note for a redraft: NUL dropped, line endings
 * normalized (form posts send CRLF), trimmed, at most directionMax
 * characters; "" or absent → null.
 */
const direction = z
  .string({ message: RELOAD })
  .optional()
  .transform((value) => (value ?? "").replaceAll("\u0000", "").replace(/\r\n?/g, "\n"))
  .pipe(
    z
      .string()
      .trim()
      .max(
        VISUAL_BIBLE_LIMITS.directionMax,
        `Keep the direction under ${VISUAL_BIBLE_LIMITS.directionMax.toLocaleString("en-US")} characters.`,
      )
      .refine((value) => value.isWellFormed(), "Use plain text without special characters.")
      .transform((value) => (value === "" ? null : value)),
  );

const run = {
  /** A client-generated request id (one per click): a replay returns the same run, never a second charge. */
  requestId: id(RELOAD),
  storyId: id("Story not found."),
  /**
   * The story version the page showed (required): a draft is refused —
   * before anything is claimed or charged — when the story's current
   * version is another one (another tab generated or restored meanwhile).
   */
  baseStoryVersionId: id(RELOAD),
};

/** Drafting looks for every character of the story bible. */
export const draftCastLooksSchema = z.object(run);

/** Redrafting one character's look, with an optional direction. */
export const redraftCharacterLookSchema = z.object({ ...run, characterName, direction });

export type DraftCastLooksInput = z.input<typeof draftCastLooksSchema>;
export type RedraftCharacterLookInput = z.input<typeof redraftCharacterLookSchema>;

// ------------------------------------------------------------- locations (phase 2)

/** Extracting the story's locations (paid): the request and the story version the page showed; the cost is fixed. */
export const extractLocationsSchema = z.object(run);

export type ExtractLocationsInput = z.input<typeof extractLocationsSchema>;

const PLAIN_TEXT = "Use plain text without special characters.";

/** The largest revision Postgres' integer column holds (media_locations.revision). */
const MAX_REVISION = 2_147_483_647;

/**
 * The location revision the page showed (a hidden field; a number, or its
 * digits from a form): a save, merge or removal is refused when the location
 * changed meanwhile (LOCATION_CHANGED) instead of overwriting what the user
 * didn't see.
 */
const shownRevision = z.preprocess(
  (value) => (typeof value === "string" && /^\s*\d{1,10}\s*$/.test(value) ? Number(value) : value),
  z.number({ message: RELOAD }).int(RELOAD).min(1, RELOAD).max(MAX_REVISION, RELOAD),
);

/** Something visible: not only whitespace, control or format characters (e.g. U+200B), which would show as blank. */
const VISIBLE = /[^\s\p{Cc}\p{Cf}]/u;

/**
 * A location's name: NUL dropped, whitespace runs (line breaks included)
 * made one space — a name is one line — trimmed, 1–nameMax characters, with
 * something visible, storable (no lone surrogates).
 */
const locationName = z
  .string({ message: "Write the location's name." })
  .transform((value) => value.replaceAll("\u0000", "").replace(/\s+/g, " "))
  .pipe(
    z
      .string()
      .trim()
      .min(1, "Write the location's name.")
      .max(
        VISUAL_BIBLE_LOCATION_LIMITS.nameMax,
        `Keep the name under ${VISUAL_BIBLE_LOCATION_LIMITS.nameMax.toLocaleString("en-US")} characters.`,
      )
      .refine((value) => VISIBLE.test(value), "Write the location's name.")
      .refine((value) => value.isWellFormed(), PLAIN_TEXT),
  );

/**
 * A location's description or notes: NUL dropped, line endings normalized
 * (form posts send CRLF, which would count twice), trimmed, at most `max`
 * characters, storable; may be empty (absent → "").
 */
const locationText = (max: number, label: string) =>
  z
    .string({ message: RELOAD })
    .optional()
    .transform((value) => (value ?? "").replaceAll("\u0000", "").replace(/\r\n?/g, "\n"))
    .pipe(
      z
        .string()
        .trim()
        .max(max, `Keep the ${label} under ${max.toLocaleString("en-US")} characters.`)
        .refine((value) => value.isWellFormed(), PLAIN_TEXT),
    );

/** A location's own text, as the user writes it on the page (bounds: VISUAL_BIBLE_LOCATION_LIMITS). */
const locationFields = {
  name: locationName,
  description: locationText(VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax, "description"),
  dayNotes: locationText(VISUAL_BIBLE_LOCATION_LIMITS.notesMax, "day notes"),
  nightNotes: locationText(VISUAL_BIBLE_LOCATION_LIMITS.notesMax, "night notes"),
};

const storyId = id("Story not found.");
const locationId = id("Location not found.");

/** Adding a location to the story by hand (free). */
export const createLocationSchema = z.object({ storyId, ...locationFields });

/** Saving a location's name, description and notes (free; only if it is still at the revision the page showed). */
export const updateLocationSchema = z.object({ storyId, locationId, shownRevision, ...locationFields });

/**
 * Moving one scene of an episode's current generated script to a location,
 * or to "No location" (null; free). `episodeVersionId` is the script version
 * the page showed (refused when the episode's current script is another one).
 */
export const moveSceneSchema = z.object({
  storyId,
  episodeId: id("Episode not found."),
  episodeVersionId: id(RELOAD),
  sceneNumber: z.preprocess(
    (value) => (typeof value === "string" && /^\s*\d{1,2}\s*$/.test(value) ? Number(value) : value),
    z.number({ message: RELOAD }).int(RELOAD).min(1, RELOAD).max(EPISODE_LIMITS.scenesMax, RELOAD),
  ),
  locationId: id("Location not found.").nullable(),
});

/** Merging one location (the source, removed — at the revision the page showed) into another of the story (free). */
export const mergeLocationsSchema = z
  .object({ storyId, sourceId: locationId, sourceRevision: shownRevision, targetId: locationId })
  .refine((value) => value.sourceId !== value.targetId, { message: "Choose another location to merge into.", path: ["targetId"] });

/** Removing a location (free; only if it is still at the revision the page showed); its scenes become unmapped. */
export const removeLocationSchema = z.object({ storyId, locationId, shownRevision });

export type CreateLocationInput = z.input<typeof createLocationSchema>;
export type UpdateLocationInput = z.input<typeof updateLocationSchema>;
export type MoveSceneInput = z.input<typeof moveSceneSchema>;
export type MergeLocationsInput = z.input<typeof mergeLocationsSchema>;
export type RemoveLocationInput = z.input<typeof removeLocationSchema>;
