import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";

/**
 * Visual bible errors (review item R-15: drafting the cast's looks and
 * redrafting one character's look) and their user-facing messages.
 * Client-safe, like the other tools' error modules: provider and database
 * failures are logged server-side and mapped to these. English until i18n
 * phase 3; the actions' success copy comes from the dictionaries instead.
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
  GENERATION_IN_PROGRESS: "Looks are already being drafted for this story. Wait for that to finish, then try again.",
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
} as const;

export type VisualBibleErrorCode = keyof typeof VISUAL_BIBLE_ERROR_MESSAGES;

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
