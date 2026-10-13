import { z } from "zod";

import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";

/**
 * Visual bible inputs (review item R-15; lib/visual-bible/actions.ts). The
 * browser sends only ids, its request id, the story version the page showed,
 * a bible character's name (a redraft) and the user's optional direction:
 * never a cost, model, provider, amount or user id.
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
