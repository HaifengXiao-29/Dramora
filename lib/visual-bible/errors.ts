import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";

/**
 * Visual bible errors (review item R-15: drafting the cast's looks and
 * redrafting one character's look; phase 2: extracting the story's locations
 * and the free location edits) and their user-facing messages. Client-safe,
 * like the other tools' error modules: provider and database failures are
 * logged server-side and mapped to these. English until i18n phase 3; the
 * actions' success copy comes from the dictionaries instead. An extraction's
 * refusals and failures are worded for locations (locationErrorMessage).
 */

export const VISUAL_BIBLE_ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  /** A field the page sent didn't validate (the schema's own message is shown when there is one). */
  INVALID_INPUT: "Please reload the page and try again.",
  GENERATOR_UNAVAILABLE: "Drafting looks with AI isn't available right now. Please try again later. You haven't been charged.",
  /** The media section is off for this deployment (looks are drafted only where it is shown). */
  MEDIA_UNAVAILABLE: "Image and video generation isn't available right now. You haven't been charged.",
  /** The user isn't invited to media (the gate the media section has). */
  NO_MEDIA_ACCESS: "Media generation is invite-only for now.",
  STORY_NOT_FOUND: "That story doesn't exist or isn't yours.",
  STORY_CHANGED:
    "This story changed since you opened it (maybe in another tab). Reload the page to see the latest version, then try again. You haven't been charged.",
  NOT_READY: "Generate the story first, then draft its characters' looks.",
  /** The character's name isn't in the story's current bible. */
  CHARACTER_NOT_IN_STORY: "That character isn't in the story's current cast. Reload the page and try again.",
  /**
   * A redraft of a character the story's current version makes a minor (the
   * latest word on them is a skip read on this version): no look is drafted
   * for minors (R-15 V-4), so nothing is claimed or charged.
   */
  CHARACTER_SKIPPED_MINOR:
    "No look is drafted for this character: the story makes them a minor. Change the story first if that's not right. You haven't been charged.",
  /** One visual-bible run per story at a time, whatever its kind (character looks or locations). */
  GENERATION_IN_PROGRESS:
    "Something is already being drafted for this story (character looks or locations). Wait for that to finish, then try again.",
  INSUFFICIENT_CREDITS: "You don't have enough credits for this draft.",
  /** The charge failed for another reason (stored as a run's failure; refunded if it went through). */
  CREDITS_FAILED: "Your credits couldn't be charged for this draft. Nothing stays charged. Please try again.",
  GENERATOR_BUSY: "The AI service is busy right now. Your credits were not charged — please try again in a minute.",
  GENERATION_FAILED: "Something went wrong while drafting the looks. Your credits were not charged. Please try again.",
  /** The model declined, or every character the run covered is one the story makes a minor (no look is drafted for minors). */
  REFUSED:
    "No look could be drafted: the model declined, or the story makes every character it was asked about a minor. Your credits were not charged.",
  SAVE_FAILED: "The drafted looks couldn't be saved. Your credits were not charged. Please try again.",
  INTERRUPTED: "The draft was interrupted before it finished. Your credits were not charged. Please try again.",
  INTERNAL: "Something went wrong while drafting the looks. Your credits were not charged. Please try again.",
  /** Per-user AI limits (shared with the text tools), refused before anything is claimed or charged. */
  ...AI_QUOTA_MESSAGES,

  // Locations (phase 2): refused before anything is claimed or charged, or a free edit that wasn't saved.
  /** No episode of the current outline has a script to read. */
  NO_SCRIPTS: "Write at least one episode's script first, then extract the story's locations. You haven't been charged.",
  /** Every scene of the current scripts already has a location (or the user chose "No location"). */
  NOTHING_TO_EXTRACT: "Every scene already has a location, so there's nothing to extract. You haven't been charged.",
  /** The story has VISUAL_BIBLE_LOCATION_LIMITS.perStory locations (the database enforces it too). */
  LOCATION_LIMIT: `This story has reached its limit of ${VISUAL_BIBLE_LOCATION_LIMITS.perStory} locations. Merge or remove some first. You haven't been charged.`,
  /** Another location of the story has this name (compared case-insensitively). */
  LOCATION_NAME_TAKEN: "Another location of this story already has that name. Choose another name, or merge the two.",
  /** The location changed since the page showed it (another tab, or an extraction): nothing was saved. */
  LOCATION_CHANGED: "This location changed since you opened it (maybe in another tab). Reload the page to see the latest version, then try again.",
  LOCATION_NOT_FOUND: "That location doesn't exist any more or isn't yours. Reload the page and try again.",
  /**
   * Images were generated for the location (R-15 phase 3) or a shot takes place there (phase 4): they keep pointing
   * at it, so it can't be merged away or removed (the database's deferred keys refuse it too). Its text can still change.
   */
  LOCATION_IN_USE: "Images were already generated for this location, or a shot takes place there, so it can't be merged into another or removed. You can still rename it and edit its description.",
  /** The episode's current script is another version than the page showed: the scene wasn't moved. */
  SCRIPT_CHANGED: "This episode's script changed since you opened the page. Reload the page to see its current scenes, then try again.",
  /** The episode or scene isn't in the story's scripts (a stale page). */
  SCENE_NOT_FOUND: "That scene isn't in the episode's current script. Reload the page and try again.",
  /** A free location edit that couldn't be saved for another reason (logged): nothing changed. */
  EDIT_FAILED: "Your change couldn't be saved. Please try again.",
  /** Free location edits per day (RATE_LIMITS.locationEdits). */
  EDIT_LIMIT: "You've made a lot of location edits today, so editing is paused until tomorrow (midnight UTC).",
} as const;

export type VisualBibleErrorCode = keyof typeof VISUAL_BIBLE_ERROR_MESSAGES;

/**
 * An extraction's wording of the messages that speak of looks (the codes
 * are shared with the looks' runs: one run per story, the same paid flow).
 */
const LOCATION_MESSAGES: Partial<Record<VisualBibleErrorCode, string>> = {
  GENERATOR_UNAVAILABLE: "Extracting locations with AI isn't available right now. Please try again later. You haven't been charged.",
  NOT_READY: "Generate the story first, then extract its locations. You haven't been charged.",
  INSUFFICIENT_CREDITS: "You don't have enough credits to extract the locations.",
  CREDITS_FAILED: "Your credits couldn't be charged for this extraction. Nothing stays charged. Please try again.",
  GENERATION_FAILED: "Something went wrong while extracting the locations. Your credits were not charged. Please try again.",
  REFUSED: "No location could be extracted: the model declined. Your credits were not charged.",
  SAVE_FAILED: "The extracted locations couldn't be saved. Your credits were not charged. Please try again.",
  INTERRUPTED: "Extracting the locations was interrupted before it finished. Your credits were not charged. Please try again.",
  INTERNAL: "Something went wrong while extracting the locations. Your credits were not charged. Please try again.",
};

/** The message an extraction of locations (or a free location edit) shows for `code`. */
export function locationErrorMessage(code: VisualBibleErrorCode): string {
  return LOCATION_MESSAGES[code] ?? VISUAL_BIBLE_ERROR_MESSAGES[code];
}

export class VisualBibleError extends Error {
  readonly code: VisualBibleErrorCode;

  constructor(code: VisualBibleErrorCode, options?: { cause?: unknown }) {
    super(VISUAL_BIBLE_ERROR_MESSAGES[code], options);
    this.name = "VisualBibleError";
    this.code = code;
  }
}

export function isVisualBibleError(error: unknown): error is VisualBibleError {
  return error instanceof VisualBibleError;
}

/** Why a run failed, as stored in visual_bible_runs.error_code (never shown raw). */
export type VisualBibleFailureCode =
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "REFUSED"
  | "OUTPUT_TOO_LONG"
  | "INVALID_OUTPUT"
  | "REQUEST_REJECTED"
  | "NOT_CONFIGURED"
  | "CREDITS_FAILED"
  | "SAVE_FAILED"
  | "INTERRUPTED"
  | "INTERNAL";

/**
 * User-facing explanation of a stored failure (the story page's line for a
 * run that ended without a result). Whether its charge was refunded is the
 * page's to say (FailedLookRun.refunded), not this sentence's.
 */
export function describeLookFailure(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "No look was drafted: the model declined, or the story makes the character a minor.";
    case "OUTPUT_TOO_LONG":
    case "INVALID_OUTPUT":
      return "The looks couldn't be drafted in a valid format.";
    case "TIMEOUT":
      return "Drafting the looks took too long and was stopped.";
    case "RATE_LIMITED":
    case "UNAVAILABLE":
    case "NOT_CONFIGURED":
      return "The AI service was unavailable.";
    case "INTERRUPTED":
      return "Drafting the looks was interrupted before it finished.";
    default:
      return "Something went wrong while drafting the looks.";
  }
}

/**
 * User-facing explanation of a stored failure of a location extraction (the
 * Locations header's line for an extraction that ended without a result).
 * Whether its charge was refunded is the page's to say
 * (FailedLookRun.refunded), not this sentence's.
 */
export function describeLocationFailure(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "No location was extracted: the model declined.";
    case "OUTPUT_TOO_LONG":
    case "INVALID_OUTPUT":
      return "The locations couldn't be extracted in a valid format.";
    case "TIMEOUT":
      return "Extracting the locations took too long and was stopped.";
    case "RATE_LIMITED":
    case "UNAVAILABLE":
    case "NOT_CONFIGURED":
      return "The AI service was unavailable.";
    case "INTERRUPTED":
      return "Extracting the locations was interrupted before it finished.";
    case "SAVE_FAILED":
      return "The extracted locations couldn't be saved.";
    default:
      return "Something went wrong while extracting the locations.";
  }
}
