/**
 * Media generation configuration (M11 Phase 1; client-safe: kinds, sizes,
 * durations and limits the UI may quote). Credit costs live in
 * lib/config/credits.ts (MEDIA_CREDIT_COSTS); providers, spending caps and
 * timings in the server-only lib/media/config.ts. Limits must match the CHECK
 * constraints and triggers on the media_* tables.
 *
 * Provider facts behind these numbers are recorded, with their sources and
 * verification status, in docs/milestones/M11-decision-record.md §3.
 */

/**
 * What one media job produces (media_jobs.kind): one job = one provider task = one credit charge.
 * A location reference (review item R-15, phase 3) is a location's reference image, generated like a
 * character's (an empty, live-action plate of the place).
 */
export const MEDIA_JOB_KINDS = ["character_reference", "keyframe", "video_clip", "location_reference"] as const;
export type MediaJobKind = (typeof MEDIA_JOB_KINDS)[number];

/** What a stored file is (media_assets.kind): the output of the job kind of the same name. */
export const MEDIA_ASSET_KINDS = ["character_reference", "keyframe", "video_clip", "location_reference"] as const satisfies readonly MediaJobKind[];
export type MediaAssetKind = (typeof MEDIA_ASSET_KINDS)[number];

/** Clip lengths a shot may request, in seconds (the video provider allows whole seconds 3–15). */
export const VIDEO_DURATIONS = [5, 8] as const;
export type VideoDuration = (typeof VIDEO_DURATIONS)[number];

/** A clip's soundtrack: generated with the video ("native") or none ("off"). */
export const VIDEO_AUDIO_MODES = ["native", "off"] as const;
export type VideoAudioMode = (typeof VIDEO_AUDIO_MODES)[number];

/** Every image and clip is vertical short-drama format. */
export const MEDIA_ASPECT = "9:16";
export const VIDEO_RESOLUTION = "720p";

/**
 * The image provider's exact 9:16 output sizes, [width, height] in pixels:
 * 1K and 2K. Generated images of any other size are rejected.
 */
export const IMAGE_SIZES_9X16 = [
  [768, 1376],
  [1536, 2752],
] as const;

/** The only file types media storage accepts (also the bucket's allow-list): never SVG or HTML. */
export const MEDIA_MIME = { png: "image/png", jpeg: "image/jpeg", mp4: "video/mp4" } as const;
export type MediaMime = (typeof MEDIA_MIME)[keyof typeof MEDIA_MIME];

const MIB = 1024 * 1024;

export const MEDIA_LIMITS = {
  /** A shot's prompt (media_shots.prompt). */
  promptMaxChars: 2_000,
  /** A character's visual profile (media_characters). */
  appearanceMaxChars: 600,
  wardrobeMaxChars: 400,
  traitsMaxChars: 400,
  /** Character references a shot may use. */
  maxCharactersPerShot: 3,
  /**
   * Reference images one keyframe sends (R-15 phase 4): its characters' and
   * its location's approved references. Gemini documents up to 14 reference
   * images and up to 4 characters kept consistent (decision record §3); the
   * paid acceptance test checks 4.
   */
  maxReferenceImages: 4,
  /** A generated image (reference or keyframe). */
  maxImageBytes: 15 * MIB,
  /** An image sent to the video provider as the clip's first frame. */
  maxKeyframeInputBytes: 10 * MIB,
  /** A generated clip. */
  maxClipBytes: 50 * MIB,
  /** Paid generations per character reference, location reference, keyframe or clip (each a new job). */
  regenerationsPerSubject: 5,
  /**
   * Jobs in progress at once per story — its character and location
   * references, keyframes and clips together (PO-confirmed, review item R-3). Enforced by the database when a
   * job is claimed (media_jobs_story_in_flight,
   * 20261011174719_media_story_in_flight.sql: the same value); refused as
   * STORY_BUSY before anything is charged.
   */
  inFlightPerStory: 2,
  /** Shots per episode version. */
  shotsPerVersion: 60,
  /** A clip's measured duration may differ from the requested one by at most this much. */
  durationToleranceMs: 1_000,
} as const;
