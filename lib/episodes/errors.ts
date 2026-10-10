import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";
import { EPISODE_LIMITS } from "@/lib/config/episodes";

/**
 * Episode Generator errors and their user-facing messages. Provider and
 * database failures are logged server-side and mapped to these.
 */

export const EPISODE_ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  STORY_NOT_FOUND: "That story doesn't exist or isn't yours.",
  EPISODE_NOT_FOUND: "That episode isn't in the story's current outline.",
  VERSION_NOT_FOUND: "That version doesn't exist or can't be restored.",
  OUTLINE_REQUIRED: "Generate the story's episode outline first, then write its episodes.",
  NOT_READY: "Write the episode's script first.",
  TARGET_NOT_FOUND: "That scene has changed. Reload the page and try again.",
  /** Rewriting a scene's dialogue needs dialogue lines in it. */
  NO_DIALOGUE: "This scene has no dialogue to rewrite. Regenerate the whole scene instead. You haven't been charged.",
  EPISODE_CHANGED:
    "This episode changed since you opened it (maybe in another tab). Reload the page to see the latest version, then try again. You haven't been charged.",
  GENERATOR_UNAVAILABLE:
    "The Episode Generator isn't available right now. Please try again later. You haven't been charged.",
  INSUFFICIENT_CREDITS: "You don't have enough credits for this generation.",
  GENERATOR_BUSY:
    "The Episode Generator is busy right now. Your credits were not charged — please try again in a minute.",
  GENERATION_FAILED: "Something went wrong while writing the script. Your credits were not charged. Please try again.",
  GENERATION_IN_PROGRESS: "This episode's script is already being changed. Wait for it to finish, then try again.",
  SAVE_FAILED: "Your edit couldn't be saved. Please try again.",
  NO_CHANGES: "There are no changes to save.",
  /** Generations and edits count toward the limit; failed attempts don't (EPISODE_LIMITS.versionsMax). */
  VERSION_LIMIT: `This episode has reached its limit of ${EPISODE_LIMITS.versionsMax} versions. Restore or keep working from the current version. You haven't been charged.`,
  /** Free screenplay edits saved per day (RATE_LIMITS.episodeEdits). */
  EDIT_LIMIT:
    "You've saved a lot of edits today, so saving is paused until tomorrow (midnight UTC). Copy your changes somewhere safe so they aren't lost.",
  /** Per-user AI limits, refused before anything is claimed or charged. */
  ...AI_QUOTA_MESSAGES,
} as const;

export type EpisodeErrorCode = keyof typeof EPISODE_ERROR_MESSAGES;

export class EpisodeError extends Error {
  readonly code: EpisodeErrorCode;

  constructor(code: EpisodeErrorCode, options?: { cause?: unknown }) {
    super(EPISODE_ERROR_MESSAGES[code], options);
    this.name = "EpisodeError";
    this.code = code;
  }
}

export function isEpisodeError(error: unknown): error is EpisodeError {
  return error instanceof EpisodeError;
}

/** Why a script change failed, as stored in episode_versions.error_code (never shown raw). */
export type EpisodeFailureCode =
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
export function describeEpisodeFailure(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "The model declined to write this. Try a different direction.";
    case "OUTPUT_TOO_LONG":
    case "INVALID_OUTPUT":
      return "The script couldn't be completed in a valid format.";
    case "TIMEOUT":
      return "Writing the script took too long and was stopped.";
    case "RATE_LIMITED":
    case "UNAVAILABLE":
    case "NOT_CONFIGURED":
      return "The AI service was unavailable.";
    case "INTERRUPTED":
      return "Writing the script was interrupted before it finished.";
    default:
      return "Something went wrong while writing the script.";
  }
}
