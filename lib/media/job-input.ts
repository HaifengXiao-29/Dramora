import "server-only";

import { z } from "zod";

import { MEDIA_LIMITS, VIDEO_AUDIO_MODES, VIDEO_DURATIONS } from "@/lib/config/media";

/**
 * The provider request a media job freezes when it is claimed
 * (media_jobs.input, ≤ 16 KiB): written by the media service, read back by
 * the worker. Built on the server only (never from client input) and parsed
 * again on read, so a job runs exactly what was priced and charged.
 * Storage paths are internal (the column isn't readable by users).
 */

export const MEDIA_JOB_INPUT_VERSION = 1;

/** media_jobs.input is limited to this many bytes (its CHECK constraint). */
export const MEDIA_JOB_INPUT_MAX_BYTES = 16_384;

const uuid = z.guid().transform((value) => value.toLowerCase());
const path = z.string().min(1).max(512);
const prompt = z.string().min(1).max(8_000);

/** A stored file the provider call reads (a reference image or the first frame). */
const fileRef = z.strictObject({
  assetId: uuid,
  path,
  mime: z.enum(["image/png", "image/jpeg"]),
});

export const imageJobInputSchema = z.strictObject({
  v: z.literal(MEDIA_JOB_INPUT_VERSION),
  storyId: uuid,
  prompt,
  promptVersion: z.string().min(1).max(40),
  size: z.enum(["1K", "2K"]),
  /** Approved references of a keyframe's characters, then of its location (none for a reference image). */
  references: z.array(fileRef).max(MEDIA_LIMITS.maxReferenceImages),
});

export const videoJobInputSchema = z.strictObject({
  v: z.literal(MEDIA_JOB_INPUT_VERSION),
  storyId: uuid,
  prompt,
  promptVersion: z.string().min(1).max(40),
  durationSeconds: z.union(VIDEO_DURATIONS.map((value) => z.literal(value)) as [z.ZodLiteral<5>, z.ZodLiteral<8>]),
  audio: z.enum(VIDEO_AUDIO_MODES),
  /** The shot's approved keyframe: the clip's first frame. */
  keyframe: fileRef,
});

export type ImageJobInput = z.output<typeof imageJobInputSchema>;
export type VideoJobInput = z.output<typeof videoJobInputSchema>;
export type MediaJobFileRef = z.output<typeof fileRef>;

/** UTF-8 size of the input as Postgres stores it (approximately: jsonb text adds a few spaces at most). */
export function jobInputBytes(input: ImageJobInput | VideoJobInput): number {
  return new TextEncoder().encode(JSON.stringify(input)).length;
}
