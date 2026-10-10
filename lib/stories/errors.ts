import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";

/**
 * Story Generator errors and their user-facing messages. Provider and database
 * failures are logged server-side and mapped to these.
 */

export const STORY_ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  STORY_NOT_FOUND: "That story doesn't exist or isn't yours.",
  PROJECT_NOT_FOUND: "That project doesn't exist or isn't yours.",
  ANALYSIS_NOT_FOUND: "That analysis doesn't exist, isn't yours or hasn't completed.",
  VERSION_NOT_FOUND: "That version doesn't exist or can't be restored.",
  GENERATOR_UNAVAILABLE:
    "The Story Generator isn't available right now. Please try again later. You haven't been charged.",
  INSUFFICIENT_CREDITS: "You don't have enough credits for this generation.",
  GENERATOR_BUSY:
    "The Story Generator is busy right now. Your credits were not charged — please try again in a minute.",
  GENERATION_FAILED: "Something went wrong while generating. Your credits were not charged. Please try again.",
  GENERATION_IN_PROGRESS: "This story is already being generated. Wait for it to finish, then try again.",
  NOT_READY: "Generate the story first, then its outline.",
  TARGET_NOT_FOUND: "That part of the story has changed. Reload the page and try again.",
  STORY_CHANGED:
    "This story changed since you opened it (maybe in another tab). Reload the page to see the latest version, then try again. You haven't been charged.",
  /** An outline's size and cost come from the brief's episode count, which changed since the page loaded. */
  BRIEF_CHANGED:
    "Your brief changed since you opened this page (maybe in another tab), so the outline's episode count and cost changed too. Reload the page to see the current cost, then try again. You haven't been charged.",
  /** Stories created per day (RATE_LIMITS.contentCreates; projects are capped in the database instead). */
  CREATE_LIMIT: "You've created a lot of stories today. Please try again tomorrow (after midnight UTC).",
  /** Per-user AI limits, refused before anything is claimed or charged. */
  ...AI_QUOTA_MESSAGES,
} as const;

export type StoryErrorCode = keyof typeof STORY_ERROR_MESSAGES;

export class StoryError extends Error {
  readonly code: StoryErrorCode;

  constructor(code: StoryErrorCode, options?: { cause?: unknown }) {
    super(STORY_ERROR_MESSAGES[code], options);
    this.name = "StoryError";
    this.code = code;
  }
}

export function isStoryError(error: unknown): error is StoryError {
  return error instanceof StoryError;
}

/** Why a generation failed, as stored in story_versions.error_code (never shown raw). */
export type StoryFailureCode =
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

/** User-facing explanation of a stored failure. */
export function describeStoryFailure(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "The model declined to write this. Try a different premise or direction.";
    case "OUTPUT_TOO_LONG":
    case "INVALID_OUTPUT":
      return "The generation couldn't be completed in a valid format.";
    case "TIMEOUT":
      return "The generation took too long and was stopped.";
    case "RATE_LIMITED":
    case "UNAVAILABLE":
    case "NOT_CONFIGURED":
      return "The AI service was unavailable.";
    case "INTERRUPTED":
      return "The generation was interrupted before it finished.";
    default:
      return "Something went wrong while generating.";
  }
}
