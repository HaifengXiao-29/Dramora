import { MEDIA_LIMITS } from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";

/**
 * Media generation errors (character and location references, keyframes,
 * clips) and their user-facing messages. Client-safe, like the other tools' error modules: the
 * UI shows these messages and describeMediaFailure(); provider, storage and
 * database failures are logged server-side and mapped to them.
 */

export const MEDIA_ERROR_MESSAGES = {
  UNAUTHORIZED: "Please sign in to continue.",
  MEDIA_UNAVAILABLE: "Image and video generation isn't available right now. You haven't been charged.",
  /** The user isn't invited (no media_access row), or access couldn't be checked: fail closed. */
  NO_MEDIA_ACCESS: "Media generation is invite-only for now.",
  /** The character's profile revision isn't the one the page showed (saved in another tab). */
  PROFILE_CHANGED: "This character's description changed (another tab?). Reload to see the latest, then try again.",
  /**
   * The character is a minor in the story, or their description describes one (lib/visual-bible/minors.ts):
   * no image or clip of them is generated (content rule D-21). Checked before anything is claimed or charged.
   */
  MINOR_CHARACTER: "Images of characters under 18 aren't generated: the story or this description makes the character a minor. You haven't been charged.",
  /** A reference image needs a described appearance (generating from the name alone is refused). */
  APPEARANCE_REQUIRED: "Describe how the character looks before generating a reference.",
  /** Only a ready reference image generated for this character can become its approved reference. */
  REFERENCE_NOT_APPROVABLE: "That image can't be used as this character's reference.",
  /** The location's revision isn't the one the page showed (its text was saved in another tab, R-15 phase 3). */
  LOCATION_CHANGED: "This location's description changed (another tab?). Reload to see the latest, then try again.",
  /** A location's reference image needs a described place (generating from the name alone is refused). */
  DESCRIPTION_REQUIRED: "Describe the location before generating a reference image.",
  /** Only a ready reference image generated for this location can become its approved reference. */
  LOCATION_REFERENCE_NOT_APPROVABLE: "That image can't be used as this location's reference.",
  /**
   * Video clips with a provider whose commercial-use terms aren't confirmed yet are open only to
   * invited video testers (media_access.video_tester): checked before anything is claimed or charged.
   */
  NO_VIDEO_ACCESS: "Video clips are open only to testers for now. You haven't been charged.",
  /** The shot's revision isn't the one the page showed (edited in another tab), or what it starts from changed. */
  SHOT_CHANGED: "This shot changed (another tab?). Reload to see the latest, then try again.",
  /** Only a ready keyframe generated for this shot can become its approved keyframe. */
  KEYFRAME_NOT_APPROVABLE: "That image can't be used as this shot's keyframe.",
  /** Only a ready clip generated for this shot can become its selected take. */
  TAKE_NOT_SELECTABLE: "That clip can't be used as this shot's take.",
  /** A shot can be removed only while nothing was ever generated for it (its jobs keep pointing at it). */
  SHOT_IN_USE: "This shot already has generations, so it can't be removed. Add a new shot instead.",
  STORY_NOT_FOUND: "That story doesn't exist or isn't yours.",
  CHARACTER_NOT_FOUND: "That character doesn't exist or isn't yours.",
  LOCATION_NOT_FOUND: "That location doesn't exist or isn't yours.",
  /** The character's name isn't in the story's current cast. */
  CHARACTER_NOT_IN_STORY: "That character isn't in the story's current cast. Reload the page and try again.",
  EPISODE_VERSION_NOT_FOUND: "That script version doesn't exist or isn't yours.",
  /** Shots pin a completed, generated script version (never a free edit). */
  EPISODE_VERSION_NOT_ELIGIBLE:
    "Shots can only be made from a completed, generated script version. Choose another version.",
  SCENE_NOT_FOUND: "That scene isn't in this script version.",
  SHOT_NOT_FOUND: "That shot doesn't exist or isn't yours.",
  JOB_NOT_FOUND: "That generation doesn't exist or isn't yours.",
  ASSET_NOT_FOUND: "That file doesn't exist or isn't yours.",
  TOO_MANY_CHARACTERS: `A shot can use at most ${MEDIA_LIMITS.maxCharactersPerShot} characters.`,
  SHOT_LIMIT: `This script version has reached its limit of ${MEDIA_LIMITS.shotsPerVersion} shots.`,
  /** A keyframe needs approved references of the shot's characters; a clip needs the shot's approved keyframe. */
  REFERENCE_REQUIRED: "Approve a reference image for each character in this shot first. You haven't been charged.",
  KEYFRAME_REQUIRED: "Approve a keyframe for this shot first: the clip starts from it. You haven't been charged.",
  GENERATION_IN_PROGRESS: "This is already being generated. Wait for it to finish, then try again. You haven't been charged.",
  /**
   * The story already has MEDIA_LIMITS.inFlightPerStory jobs in progress (its references, keyframes and
   * clips together): refused by the database when the job is claimed, before anything is charged.
   */
  STORY_BUSY: `This story already has ${MEDIA_LIMITS.inFlightPerStory} image or video generations in progress. Wait for one to finish, then try again. You haven't been charged.`,
  REGENERATION_LIMIT: `You've generated this ${MEDIA_LIMITS.regenerationsPerSubject} times, the most allowed. You haven't been charged.`,
  NOT_CANCELLABLE: "This generation can't be cancelled any more: it was already sent to the provider.",
  INSUFFICIENT_CREDITS: "You don't have enough credits for this generation.",
  /** The spending caps (media_reserve_spend) refused the job, or couldn't be checked: fail closed. */
  SPEND_LIMIT:
    "Image and video generation has reached its spending limit for now. Please try again later. You haven't been charged.",
  START_FAILED: "Something went wrong starting the generation. You haven't been charged. Please try again.",
  SAVE_FAILED: "Your changes couldn't be saved. Please try again.",
  /** Per-user media limits (lib/media/quota.ts), refused before anything is claimed or charged. */
  RUNNING_LIMIT: `You already have ${RATE_LIMITS.mediaInFlight.limit} image or video generations in progress. Wait for one to finish, then try again. You haven't been charged.`,
  FAILURE_LIMIT:
    "Several of your image or video generations failed today, so new ones are paused until tomorrow (midnight UTC). Failed generations are refunded.",
  ATTEMPT_LIMIT: `You've started ${RATE_LIMITS.mediaAttempts.limit} image or video generations today, the daily limit. Please try again tomorrow (midnight UTC). You haven't been charged.`,
  /**
   * The per-user media limits couldn't be checked (counting the jobs in progress or the daily attempt or
   * failure budget failed): fail closed, refused before anything is claimed or charged (review item R-7).
   */
  QUOTA_UNAVAILABLE:
    "Image and video generation is briefly unavailable. You haven't been charged. Please try again in a minute.",
} as const;

export type MediaErrorCode = keyof typeof MEDIA_ERROR_MESSAGES;

export class MediaError extends Error {
  readonly code: MediaErrorCode;

  constructor(code: MediaErrorCode, options?: { cause?: unknown }) {
    super(MEDIA_ERROR_MESSAGES[code], options);
    this.name = "MediaError";
    this.code = code;
  }
}

export function isMediaError(error: unknown): error is MediaError {
  return error instanceof MediaError;
}

/** Why a media job failed, as stored in media_jobs.error_code (never shown raw). */
export type MediaFailureCode =
  /** The provider refused the content (counted toward the failure budget). */
  | "REFUSED"
  /** The provider's file failed validation (counted). */
  | "INVALID_OUTPUT"
  /** A synchronous image call ran out of time. */
  | "TIMEOUT"
  /** The provider refused the request itself (not the content). */
  | "PROVIDER_REJECTED"
  /** The provider's task failed for a reason other than the content. */
  | "PROVIDER_FAILED"
  /** The provider stayed unavailable through every submit attempt. */
  | "PROVIDER_UNAVAILABLE"
  /**
   * No terminal answer from the provider: within the reconciliation horizon,
   * or — for a provider that is never resubmitted (Kling) — two lookups found
   * no task after a submit whose answer was lost. The task may still run.
   */
  | "EXPIRED"
  /** A worker stopped in the middle of a synchronous call. */
  | "INTERRUPTED"
  /** The validated result couldn't be stored. */
  | "SAVE_FAILED"
  /** The charge couldn't be completed. */
  | "CREDITS_FAILED"
  /** Cancelled by the user before it was sent to the provider. */
  | "CANCELLED";

export const MEDIA_FAILURE_CODES = [
  "REFUSED",
  "INVALID_OUTPUT",
  "TIMEOUT",
  "PROVIDER_REJECTED",
  "PROVIDER_FAILED",
  "PROVIDER_UNAVAILABLE",
  "EXPIRED",
  "INTERRUPTED",
  "SAVE_FAILED",
  "CREDITS_FAILED",
  "CANCELLED",
] as const satisfies readonly MediaFailureCode[];

/** Failures a new attempt with the same input may well get past. */
const RETRYABLE_FAILURES: ReadonlySet<string> = new Set<MediaFailureCode>([
  "INVALID_OUTPUT",
  "TIMEOUT",
  "PROVIDER_FAILED",
  "PROVIDER_UNAVAILABLE",
  "EXPIRED",
  "INTERRUPTED",
  "SAVE_FAILED",
  "CREDITS_FAILED",
  "CANCELLED",
]);

/**
 * Whether trying again as it is makes sense. False for REFUSED and
 * PROVIDER_REJECTED (the prompt, description or settings must change first)
 * and for unknown codes.
 */
export function isRetryableMediaFailure(code: string | null): boolean {
  return code !== null && RETRYABLE_FAILURES.has(code);
}

function reasonOf(code: string | null): string {
  switch (code) {
    case "REFUSED":
      return "The provider declined to generate this.";
    case "INVALID_OUTPUT":
      return "The provider returned a file that couldn't be used.";
    case "TIMEOUT":
      return "The generation took too long and was stopped.";
    case "PROVIDER_REJECTED":
      return "The provider couldn't accept this request.";
    case "PROVIDER_FAILED":
      return "The provider couldn't finish the generation.";
    case "PROVIDER_UNAVAILABLE":
      return "The generation service was unavailable.";
    case "EXPIRED":
      // Also a submit the provider never confirmed (Kling's two-miss case), not only a task that ran too long.
      return "The provider didn't confirm or finish the generation in time.";
    case "INTERRUPTED":
      return "The generation was interrupted before it finished.";
    case "SAVE_FAILED":
      return "The result couldn't be saved.";
    case "CREDITS_FAILED":
      return "The charge for the generation couldn't be completed.";
    case "CANCELLED":
      return "You cancelled this generation.";
    default:
      return "Something went wrong with this generation.";
  }
}

/**
 * User-facing explanation of a stored failure: what happened, whether trying
 * again as it is can help, and the refund state. "Refunded" is said only when
 * `refunded` is true (media_jobs.credits_refunded); a failed job not yet
 * refunded is "refund pending" (the maintenance sweep retries it). A failed
 * charge may never have gone through, so it is never called refunded.
 */
export function describeMediaFailure(code: string | null, options: { refunded?: boolean } = {}): string {
  const reason = reasonOf(code);
  const next =
    code === "CANCELLED"
      ? "You can start it again."
      : isRetryableMediaFailure(code)
        ? "You can try again."
        : code === "REFUSED" || code === "PROVIDER_REJECTED"
          ? "Change the prompt or description before trying again."
          : "";
  const credits =
    code === "CREDITS_FAILED"
      ? options.refunded
        ? "You haven't been charged."
        : "If a charge went through, your credits will be returned."
      : options.refunded
        ? "Your credits were refunded."
        : "Your refund is pending.";
  return [reason, credits, next].filter(Boolean).join(" ");
}
