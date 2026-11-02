import "server-only";

import { z } from "zod";

import { requireUser } from "@/lib/auth/session";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { MEDIA_LIMITS, type VideoAudioMode } from "@/lib/config/media";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { MediaJobStatus } from "@/lib/media/repository";
import { storyIdSchema } from "@/lib/validation/story";

/**
 * The signed-in user's character visual profiles, reference images and
 * reference jobs of one story, its locations' reference images and jobs
 * (review item R-15, phase 3), and the shots of one script version with
 * their keyframes, clips and jobs, read through their own RLS client (users
 * see only their own rows). Only granted columns are selected: media_jobs and
 * media_assets hide their provider, model, cost, request, input, storage
 * bucket, path and checksum columns from users (supabase/migrations/*_media.sql),
 * and a select of a hidden column fails. Every read is bounded, and every
 * read here may follow a write in the same request (a server action
 * re-renders the page), so none is memoized. All writes go through the media
 * service (lib/media/service.ts).
 */

/** A character's visual layer (identity stays in the story bible). */
export type CharacterMediaProfile = {
  id: string;
  storyId: string;
  /** lower(btrim(displayName)): how the profile is matched to a bible character. */
  nameKey: string;
  displayName: string;
  linkedStoryVersionId: string | null;
  appearance: string;
  wardrobe: string;
  consistentTraits: string;
  approvedAssetId: string | null;
  /** Bumped by every save; the page sends it back so a stale page can't overwrite or generate from it. */
  profileRevision: number;
  createdAt: string;
  updatedAt: string;
};

/** A ready reference image of the character (served by GET /api/media/assets/[id]). */
export type CharacterReferenceImage = {
  id: string;
  characterId: string;
  jobId: string | null;
  mime: string;
  width: number;
  height: number;
  createdAt: string;
};

/** A character-reference job as the user may see it (no provider, cost, input or scheduling). */
export type CharacterMediaJob = {
  id: string;
  characterId: string;
  status: MediaJobStatus;
  creditsCharged: number;
  creditsRefunded: boolean;
  submittedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  errorRetryable: boolean | null;
  outputAssetId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CharacterMedia = {
  profile: CharacterMediaProfile;
  /** Ready reference images, newest first. */
  references: CharacterReferenceImage[];
  /** The newest reference job (an active one, when there is one, is always the newest). */
  latestJob: CharacterMediaJob | null;
  /**
   * Generations that count toward MEDIA_LIMITS.regenerationsPerSubject, as
   * the server counts them before a start (lib/media/repository.ts
   * countSubjectJobs): active jobs plus the ready files jobs produced, each
   * job once — failed and cancelled jobs are refunded and don't count, and a
   * file retention deleted no longer does.
   */
  generationsUsed: number;
};

// Granted to authenticated (supabase/migrations/20261010134700_media.sql). Never select "*".
const CHARACTER_COLUMNS =
  "id, story_id, name_key, display_name, linked_story_version_id, appearance, wardrobe, consistent_traits, approved_asset_id, profile_revision, created_at, updated_at" as const;
const ASSET_COLUMNS = "id, character_id, job_id, mime, width, height, created_at" as const;
const JOB_COLUMNS =
  "id, character_id, status, credits_charged, credits_refunded, submitted_at, completed_at, error_code, error_retryable, output_asset_id, created_at, updated_at" as const;

/** Profiles read per story (the media repository's listCharacters bound). */
export const MAX_STORY_PROFILES = 100;
/** Rows per character for counted jobs and ready references (the regeneration limit, plus room for a race). */
const ROWS_PER_CHARACTER = MEDIA_LIMITS.regenerationsPerSubject + 1;
/** Failed and cancelled jobs read in one scan; characters it misses are looked up one by one. */
export const ENDED_JOBS_SCAN = 100;

/** Not finished: holds the character's one active slot (lib/media/repository.ts ACTIVE_JOB_STATUSES). */
const ACTIVE_STATUSES = ["claimed", "queued", "running", "provider_processing", "reconciling"] as const;
/**
 * Jobs read for the newest job and the regeneration limit: an active one
 * counts; a completed one only through its ready file (lib/media/repository.ts
 * countSubjectJobs).
 */
const COUNTED_STATUSES = [...ACTIVE_STATUSES, "completed"] as const;
const ENDED_STATUSES = ["failed", "cancelled"] as const;
const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg"]);

type CharacterRow = {
  id: string;
  story_id: string;
  name_key: string;
  display_name: string;
  linked_story_version_id: string | null;
  appearance: string;
  wardrobe: string;
  consistent_traits: string;
  approved_asset_id: string | null;
  profile_revision: number;
  created_at: string;
  updated_at: string;
};

type AssetRow = {
  id: string;
  character_id: string | null;
  job_id: string | null;
  mime: string;
  width: number;
  height: number;
  created_at: string;
};

type JobRow = {
  id: string;
  character_id: string | null;
  status: string;
  credits_charged: number;
  credits_refunded: boolean;
  submitted_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  output_asset_id: string | null;
  created_at: string;
  updated_at: string;
};

/** A fresh signal: the read is never served from Next.js request memoization. */
const fresh = () => new AbortController().signal;

function databaseError(operation: string, error: unknown, context: Record<string, unknown>): AppError {
  logger.error(`media.${operation}_failed`, { ...context, error });
  return new AppError("DATABASE", { cause: error });
}

function toProfile(row: CharacterRow): CharacterMediaProfile {
  return {
    id: row.id,
    storyId: row.story_id,
    nameKey: row.name_key,
    displayName: row.display_name,
    linkedStoryVersionId: row.linked_story_version_id,
    appearance: row.appearance,
    wardrobe: row.wardrobe,
    consistentTraits: row.consistent_traits,
    approvedAssetId: row.approved_asset_id,
    profileRevision: row.profile_revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toJob(row: JobRow): CharacterMediaJob | null {
  if (!row.character_id) return null;
  return {
    id: row.id,
    characterId: row.character_id,
    status: row.status as MediaJobStatus,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    submittedAt: row.submitted_at,
    completedAt: row.completed_at,
    errorCode: row.error_code,
    errorRetryable: row.error_retryable,
    outputAssetId: row.output_asset_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Newer first: by creation time, then id (a stable order for equal times). */
function newer(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): boolean {
  const at = Date.parse(a.createdAt);
  const bt = Date.parse(b.createdAt);
  return at !== bt ? at > bt : a.id > b.id;
}

/**
 * The visual profiles of the story's characters (every profile the user
 * saved for it, oldest first — the page decides which are in the current
 * bible), each with its ready reference images, newest reference job and the
 * number of generations the regeneration limit counts. Empty for an invalid id
 * or a story that isn't the user's. Throws AppError("DATABASE") on a failed read.
 */
export async function listStoryCharacterMedia(storyId: string): Promise<CharacterMedia[]> {
  if (!storyIdSchema.safeParse(storyId).success) return [];
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };

  const characters = await supabase
    .from("media_characters")
    .select(CHARACTER_COLUMNS)
    .eq("story_id", storyId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_STORY_PROFILES)
    .abortSignal(fresh());
  if (characters.error) throw databaseError("list_characters", characters.error, context);
  const profiles = (characters.data as CharacterRow[]).map(toProfile);
  if (profiles.length === 0) return [];
  const ids = profiles.map((profile) => profile.id);

  const jobsOf = () =>
    supabase.from("media_jobs").select(JOB_COLUMNS).eq("user_id", user.id).eq("kind", "character_reference");

  const [assets, counted, ended] = await Promise.all([
    supabase
      .from("media_assets")
      .select(ASSET_COLUMNS)
      .eq("user_id", user.id)
      .eq("story_id", storyId)
      .eq("kind", "character_reference")
      .eq("status", "ready")
      .in("character_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("character_id", ids)
      .in("status", [...COUNTED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("character_id", ids)
      .in("status", [...ENDED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ENDED_JOBS_SCAN)
      .abortSignal(fresh()),
  ]);
  if (assets.error) throw databaseError("list_references", assets.error, context);
  if (counted.error) throw databaseError("list_jobs", counted.error, context);
  if (ended.error) throw databaseError("list_jobs", ended.error, context);

  const jobs = [...(counted.data as JobRow[]), ...(ended.data as JobRow[])]
    .map(toJob)
    .filter((job): job is CharacterMediaJob => job !== null);

  // The scan of failed/cancelled jobs was cut short: a character it found
  // nothing for may still have an older one newer than its last counted job.
  if ((ended.data as JobRow[]).length >= ENDED_JOBS_SCAN) {
    const found = new Set(jobs.filter((job) => job.status === "failed" || job.status === "cancelled").map((job) => job.characterId));
    const missing = ids.filter((id) => !found.has(id));
    const lookups = await Promise.all(
      missing.map((id) =>
        jobsOf()
          .eq("character_id", id)
          .in("status", [...ENDED_STATUSES])
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .abortSignal(fresh())
          .maybeSingle(),
      ),
    );
    for (const lookup of lookups) {
      if (lookup.error) throw databaseError("list_jobs", lookup.error, context);
      const job = lookup.data ? toJob(lookup.data as JobRow) : null;
      if (job) jobs.push(job);
    }
  }

  // The regeneration limit, as the server counts it: active jobs and the ready files jobs produced (a job once).
  const limitJobs = new Map<string, Set<string>>();
  const count = (characterId: string, jobId: string) => limitJobs.set(characterId, (limitJobs.get(characterId) ?? new Set()).add(jobId));

  const references = new Map<string, CharacterReferenceImage[]>();
  for (const row of assets.data as AssetRow[]) {
    if (row.character_id && row.job_id) count(row.character_id, row.job_id);
    if (!row.character_id || !IMAGE_MIMES.has(row.mime)) continue;
    const list = references.get(row.character_id) ?? [];
    list.push({
      id: row.id,
      characterId: row.character_id,
      jobId: row.job_id,
      mime: row.mime,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
    });
    references.set(row.character_id, list);
  }

  const latest = new Map<string, CharacterMediaJob>();
  for (const job of jobs) {
    const current = latest.get(job.characterId);
    if (!current || newer(job, current)) latest.set(job.characterId, job);
    if ((ACTIVE_STATUSES as readonly string[]).includes(job.status)) count(job.characterId, job.id);
  }

  return profiles.map((profile) => ({
    profile,
    references: references.get(profile.id) ?? [],
    latestJob: latest.get(profile.id) ?? null,
    generationsUsed: Math.min(MEDIA_LIMITS.regenerationsPerSubject, limitJobs.get(profile.id)?.size ?? 0),
  }));
}

// ---------------------------------------------------------------- locations (R-15 phase 3)

/** A ready reference image of a location (served by GET /api/media/assets/[id]). */
export type LocationReferenceImage = Omit<CharacterReferenceImage, "characterId"> & { locationId: string };

/** A location-reference job as the user may see it (no provider, cost, input or scheduling). */
export type LocationMediaJob = Omit<CharacterMediaJob, "characterId"> & { locationId: string };

/** A location's images: its approved reference, its ready reference images, newest job and generations counted. */
export type LocationMedia = {
  locationId: string;
  /** The approved reference (a ready image of this location), or null. */
  approvedAssetId: string | null;
  /** Ready reference images, newest first. */
  references: LocationReferenceImage[];
  /** The newest reference job (an active one, when there is one, is always the newest). */
  latestJob: LocationMediaJob | null;
  /** Generations that count toward MEDIA_LIMITS.regenerationsPerSubject, as the server counts them (see CharacterMedia). */
  generationsUsed: number;
};

const LOCATION_POINTER_COLUMNS = "id, approved_asset_id" as const;
const LOCATION_ASSET_COLUMNS = "id, location_id, job_id, mime, width, height, created_at" as const;
const LOCATION_JOB_COLUMNS =
  "id, location_id, status, credits_charged, credits_refunded, submitted_at, completed_at, error_code, error_retryable, output_asset_id, created_at, updated_at" as const;

type LocationAssetRow = Omit<AssetRow, "character_id"> & { location_id: string | null };
type LocationJobRow = Omit<JobRow, "character_id"> & { location_id: string | null };

function toLocationJob(row: LocationJobRow): LocationMediaJob | null {
  if (!row.location_id) return null;
  return {
    id: row.id,
    locationId: row.location_id,
    status: row.status as MediaJobStatus,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    submittedAt: row.submitted_at,
    completedAt: row.completed_at,
    errorCode: row.error_code,
    errorRetryable: row.error_retryable,
    outputAssetId: row.output_asset_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The reference images of the story's locations (R-15 phase 3), keyed by
 * location id: each location's approved reference, its ready images, newest
 * reference job and the generations the regeneration limit counts — the
 * same reads and counts as listStoryCharacterMedia, by location. The
 * locations' text and scenes come from lib/db/visual-bible.ts. Empty for an
 * invalid id or a story that isn't the user's. Throws AppError("DATABASE")
 * on a failed read.
 */
export async function listStoryLocationMedia(storyId: string): Promise<Map<string, LocationMedia>> {
  const byLocation = new Map<string, LocationMedia>();
  if (!storyIdSchema.safeParse(storyId).success) return byLocation;
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };

  const locations = await supabase
    .from("media_locations")
    .select(LOCATION_POINTER_COLUMNS)
    .eq("story_id", storyId)
    .eq("user_id", user.id)
    .limit(VISUAL_BIBLE_LOCATION_LIMITS.perStory)
    .abortSignal(fresh());
  if (locations.error) throw databaseError("list_locations", locations.error, context);
  const rows = locations.data as { id: string; approved_asset_id: string | null }[];
  if (rows.length === 0) return byLocation;
  const ids = rows.map((row) => row.id);

  const jobsOf = () =>
    supabase.from("media_jobs").select(LOCATION_JOB_COLUMNS).eq("user_id", user.id).eq("kind", "location_reference");

  const [assets, counted, ended] = await Promise.all([
    supabase
      .from("media_assets")
      .select(LOCATION_ASSET_COLUMNS)
      .eq("user_id", user.id)
      .eq("story_id", storyId)
      .eq("kind", "location_reference")
      .eq("status", "ready")
      .in("location_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("location_id", ids)
      .in("status", [...COUNTED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ids.length * ROWS_PER_CHARACTER)
      .abortSignal(fresh()),
    jobsOf()
      .in("location_id", ids)
      .in("status", [...ENDED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(ENDED_JOBS_SCAN)
      .abortSignal(fresh()),
  ]);
  if (assets.error) throw databaseError("list_location_references", assets.error, context);
  if (counted.error) throw databaseError("list_location_jobs", counted.error, context);
  if (ended.error) throw databaseError("list_location_jobs", ended.error, context);

  const jobs = [...(counted.data as LocationJobRow[]), ...(ended.data as LocationJobRow[])]
    .map(toLocationJob)
    .filter((job): job is LocationMediaJob => job !== null);

  // The scan of failed/cancelled jobs was cut short: a location it found nothing for may still have a newer one.
  if ((ended.data as LocationJobRow[]).length >= ENDED_JOBS_SCAN) {
    const found = new Set(jobs.filter((job) => job.status === "failed" || job.status === "cancelled").map((job) => job.locationId));
    const lookups = await Promise.all(
      ids
        .filter((id) => !found.has(id))
        .map((id) =>
          jobsOf()
            .eq("location_id", id)
            .in("status", [...ENDED_STATUSES])
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(1)
            .abortSignal(fresh())
            .maybeSingle(),
        ),
    );
    for (const lookup of lookups) {
      if (lookup.error) throw databaseError("list_location_jobs", lookup.error, context);
      const job = lookup.data ? toLocationJob(lookup.data as LocationJobRow) : null;
      if (job) jobs.push(job);
    }
  }

  // The regeneration limit, as the server counts it: active jobs and the ready files jobs produced (a job once).
  const limitJobs = new Map<string, Set<string>>();
  const count = (locationId: string, jobId: string) => limitJobs.set(locationId, (limitJobs.get(locationId) ?? new Set()).add(jobId));

  const references = new Map<string, LocationReferenceImage[]>();
  for (const row of assets.data as LocationAssetRow[]) {
    if (row.location_id && row.job_id) count(row.location_id, row.job_id);
    if (!row.location_id || !IMAGE_MIMES.has(row.mime)) continue;
    const list = references.get(row.location_id) ?? [];
    list.push({
      id: row.id,
      locationId: row.location_id,
      jobId: row.job_id,
      mime: row.mime,
      width: row.width,
      height: row.height,
      createdAt: row.created_at,
    });
    references.set(row.location_id, list);
  }

  const latest = new Map<string, LocationMediaJob>();
  for (const job of jobs) {
    const current = latest.get(job.locationId);
    if (!current || newer(job, current)) latest.set(job.locationId, job);
    if ((ACTIVE_STATUSES as readonly string[]).includes(job.status)) count(job.locationId, job.id);
  }

  for (const row of rows) {
    byLocation.set(row.id, {
      locationId: row.id,
      approvedAssetId: row.approved_asset_id,
      references: references.get(row.id) ?? [],
      latestJob: latest.get(row.id) ?? null,
      generationsUsed: Math.min(MEDIA_LIMITS.regenerationsPerSubject, limitJobs.get(row.id)?.size ?? 0),
    });
  }
  return byLocation;
}

// ---------------------------------------------------------------- shots

/** A shot of a script version as its owner sees it (every media_shots column is granted). */
export type VersionShot = {
  id: string;
  storyId: string;
  episodeId: string;
  episodeVersionId: string;
  sceneNumber: number;
  position: number;
  prompt: string;
  durationSeconds: number;
  audioMode: VideoAudioMode;
  keyframeAssetId: string | null;
  selectedTakeAssetId: string | null;
  /** The location the shot takes place in (R-15 phase 4), or null. */
  locationId: string | null;
  /** Bumped by every edit of the direction (its location too); the page sends it back with an edit or a start (SHOT_CHANGED). */
  revision: number;
  createdAt: string;
  updatedAt: string;
};

/** A ready keyframe image of a shot (served by GET /api/media/assets/[id]). */
export type ShotKeyframe = {
  id: string;
  shotId: string;
  jobId: string | null;
  mime: string;
  width: number;
  height: number;
  createdAt: string;
};

/** A ready clip of a shot — a take (served by GET /api/media/assets/[id], which honours Range). */
export type ShotClip = {
  id: string;
  shotId: string;
  jobId: string | null;
  mime: string;
  width: number;
  height: number;
  durationMs: number | null;
  hasAudio: boolean | null;
  byteSize: number;
  createdAt: string;
};

/** The job kinds a shot has: its keyframe (first frame) images and its clips. */
export const SHOT_JOB_KINDS = ["keyframe", "video_clip"] as const;
export type ShotJobKind = (typeof SHOT_JOB_KINDS)[number];

/** A keyframe or clip job as the user may see it (no provider, cost, input, task id or scheduling). */
export type ShotJob = {
  id: string;
  shotId: string;
  kind: ShotJobKind;
  status: MediaJobStatus;
  creditsCharged: number;
  creditsRefunded: boolean;
  /** Set once a clip was sent to the video provider (it can't be cancelled from then on). */
  submittedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  errorRetryable: boolean | null;
  outputAssetId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ShotMedia = {
  shot: VersionShot;
  /** The shot's characters (media_characters ids; fixed when the shot was added). */
  characterIds: string[];
  /** Ready keyframe images, newest first. */
  keyframes: ShotKeyframe[];
  /** Ready clips (takes), newest first. */
  takes: ShotClip[];
  /** The newest job of each kind (an active one, when there is one, is always the newest). */
  keyframeJob: ShotJob | null;
  clipJob: ShotJob | null;
  /**
   * Generations of each kind the regeneration limit counts, as the server
   * counts them before a start: active jobs plus the ready files jobs
   * produced (a job once; a file retention deleted no longer counts).
   */
  keyframesUsed: number;
  clipsUsed: number;
  /** Something was ever started for the shot (any job, in any state): it can't be removed any more. */
  hasJobs: boolean;
};

// Granted to authenticated (supabase/migrations/*_media.sql, *_media_video.sql for revision). Never select "*".
const SHOT_COLUMNS =
  "id, story_id, episode_id, episode_version_id, scene_number, position, prompt, duration_seconds, audio_mode, keyframe_asset_id, selected_take_asset_id, location_id, revision, created_at, updated_at" as const;
const SHOT_CHARACTER_COLUMNS = "shot_id, character_id" as const;
const SHOT_ASSET_COLUMNS =
  "id, shot_id, job_id, kind, mime, byte_size, width, height, duration_ms, has_audio, created_at" as const;
const SHOT_JOB_COLUMNS =
  "id, shot_id, kind, status, credits_charged, credits_refunded, submitted_at, completed_at, error_code, error_retryable, output_asset_id, created_at, updated_at" as const;

/** Rows per shot and kind for counted jobs and ready files (the regeneration limit, plus room for a race). */
const ROWS_PER_SHOT_KIND = MEDIA_LIMITS.regenerationsPerSubject + 1;
/** Failed and cancelled keyframe and clip jobs read in one scan; (shot, kind) pairs it misses are looked up one by one. */
export const SHOT_ENDED_JOBS_SCAN = 200;
/** Job statuses the worker still works on (a claimed job belongs to its start request, not the worker). */
const WORKER_STATUSES = ["queued", "running", "provider_processing", "reconciling"] as const;

const versionIdSchema = z.guid();

type ShotRow = {
  id: string;
  story_id: string;
  episode_id: string;
  episode_version_id: string;
  scene_number: number;
  position: number;
  prompt: string;
  duration_seconds: number;
  audio_mode: VideoAudioMode;
  keyframe_asset_id: string | null;
  selected_take_asset_id: string | null;
  location_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
};

type ShotCharacterRow = { shot_id: string; character_id: string };

type ShotAssetRow = {
  id: string;
  shot_id: string | null;
  job_id: string | null;
  kind: string;
  mime: string;
  byte_size: number;
  width: number;
  height: number;
  duration_ms: number | null;
  has_audio: boolean | null;
  created_at: string;
};

type ShotJobRow = {
  id: string;
  shot_id: string | null;
  kind: string;
  status: string;
  credits_charged: number;
  credits_refunded: boolean;
  submitted_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  output_asset_id: string | null;
  created_at: string;
  updated_at: string;
};

function toShot(row: ShotRow): VersionShot {
  return {
    id: row.id,
    storyId: row.story_id,
    episodeId: row.episode_id,
    episodeVersionId: row.episode_version_id,
    sceneNumber: row.scene_number,
    position: row.position,
    prompt: row.prompt,
    durationSeconds: row.duration_seconds,
    audioMode: row.audio_mode,
    keyframeAssetId: row.keyframe_asset_id,
    selectedTakeAssetId: row.selected_take_asset_id,
    locationId: row.location_id,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toShotJob(row: ShotJobRow): ShotJob | null {
  if (!row.shot_id || !(SHOT_JOB_KINDS as readonly string[]).includes(row.kind)) return null;
  return {
    id: row.id,
    shotId: row.shot_id,
    kind: row.kind as ShotJobKind,
    status: row.status as MediaJobStatus,
    creditsCharged: row.credits_charged,
    creditsRefunded: row.credits_refunded,
    submittedAt: row.submitted_at,
    completedAt: row.completed_at,
    errorCode: row.error_code,
    errorRetryable: row.error_retryable,
    outputAssetId: row.output_asset_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A location a shot can take place in (R-15 phase 4): its name and whether it has an approved reference image. */
export type ShotLocationChoice = { id: string; name: string; hasReference: boolean };

/** The story's locations, and the location each scene of the pinned script version is mapped to (no row: none). */
export type ShotLocations = {
  locations: ShotLocationChoice[];
  /** Scene number → its mapped location (null: the user's "No location"); scenes without a mapping are absent. */
  sceneLocations: Record<number, string | null>;
};

/**
 * The story's locations (at most VISUAL_BIBLE_LOCATION_LIMITS.perStory, oldest
 * first) and the scene mappings of one generated script version, for the
 * shots of that version (R-15 phase 4: a new shot's location is preselected
 * from its scene's mapping). The user's own rows through RLS, granted columns
 * only, never memoized. Empty for an invalid id; throws AppError("DATABASE")
 * on a failed read.
 */
export async function listShotLocations(storyId: string, episodeVersionId: string): Promise<ShotLocations> {
  const empty: ShotLocations = { locations: [], sceneLocations: {} };
  if (!storyIdSchema.safeParse(storyId).success || !versionIdSchema.safeParse(episodeVersionId).success) return empty;
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId, episodeVersionId };
  const [locations, scenes] = await Promise.all([
    supabase
      .from("media_locations")
      .select("id, name, approved_asset_id, created_at")
      .eq("user_id", user.id)
      .eq("story_id", storyId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(VISUAL_BIBLE_LOCATION_LIMITS.perStory)
      .abortSignal(fresh()),
    supabase
      .from("media_location_scenes")
      .select("scene_number, location_id")
      .eq("user_id", user.id)
      .eq("story_id", storyId)
      .eq("episode_version_id", episodeVersionId)
      .limit(EPISODE_LIMITS.scenesMax)
      .abortSignal(fresh()),
  ]);
  if (locations.error) throw databaseError("list_shot_locations", locations.error, context);
  if (scenes.error) throw databaseError("list_shot_locations", scenes.error, context);
  const sceneLocations: Record<number, string | null> = {};
  for (const row of scenes.data as { scene_number: number; location_id: string | null }[]) sceneLocations[row.scene_number] = row.location_id;
  return {
    locations: (locations.data as { id: string; name: string; approved_asset_id: string | null }[]).map((row) => ({
      id: row.id,
      name: row.name,
      hasReference: row.approved_asset_id !== null,
    })),
    sceneLocations,
  };
}

/**
 * The shots of one script version (at most MEDIA_LIMITS.shotsPerVersion, by
 * scene then position), each with its characters, ready keyframes and clips,
 * newest job of each kind, the generations the regeneration limit counts per
 * kind, and whether anything was ever started for it. Empty for an invalid
 * id or a version that isn't the user's. Throws AppError("DATABASE") on a
 * failed read.
 */
export async function listVersionShots(episodeVersionId: string): Promise<ShotMedia[]> {
  if (!versionIdSchema.safeParse(episodeVersionId).success) return [];
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, episodeVersionId };

  const shots = await supabase
    .from("media_shots")
    .select(SHOT_COLUMNS)
    .eq("user_id", user.id)
    .eq("episode_version_id", episodeVersionId)
    .order("scene_number", { ascending: true })
    .order("position", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(MEDIA_LIMITS.shotsPerVersion)
    .abortSignal(fresh());
  if (shots.error) throw databaseError("list_shots", shots.error, context);
  const rows = shots.data as ShotRow[];
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const perKind = ids.length * SHOT_JOB_KINDS.length * ROWS_PER_SHOT_KIND;

  const jobsOf = () => supabase.from("media_jobs").select(SHOT_JOB_COLUMNS).eq("user_id", user.id).in("kind", [...SHOT_JOB_KINDS]);

  const [characters, assets, counted, ended] = await Promise.all([
    supabase
      .from("media_shot_characters")
      .select(SHOT_CHARACTER_COLUMNS)
      .eq("user_id", user.id)
      .in("shot_id", ids)
      .order("shot_id", { ascending: true })
      .order("character_id", { ascending: true })
      .limit(ids.length * MEDIA_LIMITS.maxCharactersPerShot)
      .abortSignal(fresh()),
    supabase
      .from("media_assets")
      .select(SHOT_ASSET_COLUMNS)
      .eq("user_id", user.id)
      .in("kind", [...SHOT_JOB_KINDS])
      .eq("status", "ready")
      .in("shot_id", ids)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(perKind)
      .abortSignal(fresh()),
    jobsOf()
      .in("shot_id", ids)
      .in("status", [...COUNTED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(perKind)
      .abortSignal(fresh()),
    jobsOf()
      .in("shot_id", ids)
      .in("status", [...ENDED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(SHOT_ENDED_JOBS_SCAN)
      .abortSignal(fresh()),
  ]);
  if (characters.error) throw databaseError("list_shot_characters", characters.error, context);
  if (assets.error) throw databaseError("list_shot_assets", assets.error, context);
  if (counted.error) throw databaseError("list_shot_jobs", counted.error, context);
  if (ended.error) throw databaseError("list_shot_jobs", ended.error, context);

  const jobs = [...(counted.data as ShotJobRow[]), ...(ended.data as ShotJobRow[])]
    .map(toShotJob)
    .filter((job): job is ShotJob => job !== null);
  const pair = (shotId: string, kind: ShotJobKind) => `${shotId}|${kind}`;

  // The scan of failed/cancelled jobs was cut short: a shot it found nothing for may still have an
  // older one, newer than its last counted job. Not needed where a job is active (it is always the
  // newest of its kind: one runs at a time per shot and kind).
  if ((ended.data as ShotJobRow[]).length >= SHOT_ENDED_JOBS_SCAN) {
    const known = new Set(
      jobs
        .filter((job) => (ENDED_STATUSES as readonly string[]).includes(job.status) || (ACTIVE_STATUSES as readonly string[]).includes(job.status))
        .map((job) => pair(job.shotId, job.kind)),
    );
    const missing = ids.flatMap((id) => SHOT_JOB_KINDS.map((kind) => ({ id, kind }))).filter(({ id, kind }) => !known.has(pair(id, kind)));
    const lookups = await Promise.all(
      missing.map(({ id, kind }) =>
        supabase
          .from("media_jobs")
          .select(SHOT_JOB_COLUMNS)
          .eq("user_id", user.id)
          .eq("kind", kind)
          .eq("shot_id", id)
          .in("status", [...ENDED_STATUSES])
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .abortSignal(fresh())
          .maybeSingle(),
      ),
    );
    for (const lookup of lookups) {
      if (lookup.error) throw databaseError("list_shot_jobs", lookup.error, context);
      const job = lookup.data ? toShotJob(lookup.data as ShotJobRow) : null;
      if (job) jobs.push(job);
    }
  }

  const entries = new Map<string, ShotMedia>(
    rows.map((row) => [
      row.id,
      {
        shot: toShot(row),
        characterIds: [],
        keyframes: [],
        takes: [],
        keyframeJob: null,
        clipJob: null,
        keyframesUsed: 0,
        clipsUsed: 0,
        hasJobs: false,
      },
    ]),
  );

  for (const row of characters.data as ShotCharacterRow[]) entries.get(row.shot_id)?.characterIds.push(row.character_id);

  // The regeneration limit per shot and kind, as the server counts it: active jobs and the ready files jobs produced (a job once).
  const limitJobs = new Map<string, Set<string>>();
  const count = (shotId: string, kind: ShotJobKind, jobId: string) => {
    const key = pair(shotId, kind);
    limitJobs.set(key, (limitJobs.get(key) ?? new Set()).add(jobId));
  };

  for (const row of assets.data as ShotAssetRow[]) {
    const entry = row.shot_id ? entries.get(row.shot_id) : undefined;
    if (!entry || !row.shot_id) continue;
    if (row.job_id && (SHOT_JOB_KINDS as readonly string[]).includes(row.kind)) count(row.shot_id, row.kind as ShotJobKind, row.job_id);
    if (row.kind === "keyframe" && IMAGE_MIMES.has(row.mime)) {
      entry.keyframes.push({
        id: row.id,
        shotId: row.shot_id,
        jobId: row.job_id,
        mime: row.mime,
        width: row.width,
        height: row.height,
        createdAt: row.created_at,
      });
    } else if (row.kind === "video_clip" && row.mime === "video/mp4") {
      entry.takes.push({
        id: row.id,
        shotId: row.shot_id,
        jobId: row.job_id,
        mime: row.mime,
        width: row.width,
        height: row.height,
        durationMs: row.duration_ms,
        hasAudio: row.has_audio,
        byteSize: row.byte_size,
        createdAt: row.created_at,
      });
    }
  }

  for (const job of jobs) {
    const entry = entries.get(job.shotId);
    if (!entry) continue;
    entry.hasJobs = true;
    const latestKey = job.kind === "keyframe" ? "keyframeJob" : "clipJob";
    const current = entry[latestKey];
    if (!current || newer(job, current)) entry[latestKey] = job;
    if ((ACTIVE_STATUSES as readonly string[]).includes(job.status)) count(job.shotId, job.kind, job.id);
  }
  for (const [id, entry] of entries) {
    const used = (kind: ShotJobKind) => Math.min(MEDIA_LIMITS.regenerationsPerSubject, limitJobs.get(pair(id, kind))?.size ?? 0);
    entry.keyframesUsed = used("keyframe");
    entry.clipsUsed = used("video_clip");
  }

  return rows.map((row) => entries.get(row.id) as ShotMedia);
}

// ---------------------------------------------------------------- project overview (P1.4)

/** A character of the project overview: its name, approved reference, candidate count and newest reference job. */
export type ProjectMediaCharacter = {
  id: string;
  storyId: string;
  displayName: string;
  /** The approved reference (a ready image of this character), or null. */
  approvedReference: CharacterReferenceImage | null;
  /** Ready reference images (candidates; the approved one among them). */
  referenceCount: number;
  /** The newest reference job, or null (none yet, or only older ones than the overview reads: `limited.details`). */
  latestJob: CharacterMediaJob | null;
};

/** A location of the project overview (R-15 phase 3): one with reference images or their jobs. */
export type ProjectMediaLocation = {
  id: string;
  storyId: string;
  name: string;
  /** The approved reference (a ready image of this location), or null. */
  approvedReference: LocationReferenceImage | null;
  /** Ready reference images (candidates; the approved one among them). */
  referenceCount: number;
  /** The newest reference job, or null (none read: `limited.details`). */
  latestJob: LocationMediaJob | null;
};

/** A shot of the project overview: its direction, approved keyframe, selected take and newest job of each kind. */
export type ProjectMediaShot = {
  shot: VersionShot;
  /** The approved keyframe (a ready image of this shot), or null. */
  approvedKeyframe: ShotKeyframe | null;
  /** The selected take (a ready clip of this shot), or null. */
  selectedTake: ShotClip | null;
  /** Ready clips of the shot. */
  takeCount: number;
  keyframeJob: ShotJob | null;
  clipJob: ShotJob | null;
};

/** The shots of one script version (the version they are pinned to), by scene then position. */
export type ProjectMediaShotGroup = {
  episodeId: string;
  episodeNumber: number;
  episodeVersionId: string;
  versionNumber: number | null;
  /** The episode's current version (its page shows it without ?version=). */
  current: boolean;
  shots: ProjectMediaShot[];
};

export type ProjectMediaStory = {
  id: string;
  title: string;
  /** Visual profiles, oldest first (as the story page reads them). */
  characters: ProjectMediaCharacter[];
  /** Locations with reference images or their jobs, oldest first (R-15 phase 3). */
  locations: ProjectMediaLocation[];
  /** By episode number, then version number. */
  shotGroups: ProjectMediaShotGroup[];
};

/** Counts over what the overview shows (the tab says so when anything was left out). */
export type ProjectMediaTotals = {
  characters: number;
  /** Locations shown (those with reference images or their jobs). */
  locations: number;
  /** Characters and locations with an approved reference. */
  referencesApproved: number;
  shots: number;
  clipsReady: number;
  /** Jobs not finished yet (claimed, queued, running, at the provider or reconciling). */
  jobsRunning: number;
  /** Jobs that failed (every one, not only the newest). */
  jobsFailed: number;
  /** Jobs whose credits were refunded (failed or cancelled). */
  jobsRefunded: number;
};

export type ProjectMediaOverview = {
  /** The project's stories with media rows (visual profiles or shots), newest first. */
  stories: ProjectMediaStory[];
  totals: ProjectMediaTotals;
  /** What the bounded reads left out — the tab says "showing the first N". */
  limited: {
    /** More stories with media than shown, or more stories than the overview checks. */
    stories: boolean;
    /** More characters than PROJECT_MEDIA_CHARACTERS (the newest are read). */
    characters: boolean;
    /** More locations with reference images than PROJECT_MEDIA_LOCATIONS (the newest are read). */
    locations: boolean;
    /** More shots than PROJECT_MEDIA_SHOTS (the newest are read). */
    shots: boolean;
    /** Some older job statuses or files weren't read (very busy characters or shots). */
    details: boolean;
  };
  /** The bounds the reads use (PROJECT_MEDIA_*), for the "showing the first N" copy. */
  bounds: { storyScan: number; stories: number; characters: number; locations: number; shots: number };
};

/** The project's newest stories checked for media (an in-list stays short). */
export const PROJECT_MEDIA_STORY_SCAN = 100;
/** Stories with media the overview shows. */
export const PROJECT_MEDIA_STORIES = 10;
/** Characters (visual profiles) the overview reads, all its stories together (the newest). */
export const PROJECT_MEDIA_CHARACTERS = 100;
/** Locations with reference images the overview reads, all its stories together (the newest). */
export const PROJECT_MEDIA_LOCATIONS = 100;
/** Shots the overview reads, all its stories together (the newest). */
export const PROJECT_MEDIA_SHOTS = 100;
/** Finished jobs (completed, failed, cancelled) read per subject type to find each subject's newest one. */
export const PROJECT_MEDIA_JOB_SCAN = 300;

const projectIdSchema = z.guid();

// Granted to authenticated (stories: *_stories.sql; episodes and versions: *_episodes.sql; media: *_media*.sql).
const OVERVIEW_STORY_COLUMNS = "id, title, created_at" as const;
const OVERVIEW_CHARACTER_COLUMNS = "id, story_id, display_name, approved_asset_id, created_at" as const;
const OVERVIEW_LOCATION_COLUMNS = "id, story_id, name, approved_asset_id, created_at" as const;
const OVERVIEW_EPISODE_COLUMNS = "id, story_id, episode_number, current_version_id" as const;
const OVERVIEW_VERSION_COLUMNS = "id, episode_id, version_number" as const;
const FINISHED_STATUSES = ["completed", "failed", "cancelled"] as const;

type OverviewStoryRow = { id: string; title: string; created_at: string };
type OverviewCharacterRow = { id: string; story_id: string; display_name: string; approved_asset_id: string | null; created_at: string };
type OverviewLocationRow = { id: string; story_id: string; name: string; approved_asset_id: string | null; created_at: string };
type OverviewEpisodeRow = { id: string; story_id: string; episode_number: number; current_version_id: string | null };
type OverviewVersionRow = { id: string; episode_id: string; version_number: number | null };

const EMPTY_TOTALS: ProjectMediaTotals = {
  characters: 0,
  locations: 0,
  referencesApproved: 0,
  shots: 0,
  clipsReady: 0,
  jobsRunning: 0,
  jobsFailed: 0,
  jobsRefunded: 0,
};

/** Oldest first: by creation time, then id (the order the shots read uses for equal scene and position). */
function byCreation(a: { created_at: string; id: string }, b: { created_at: string; id: string }): number {
  const at = Date.parse(a.created_at);
  const bt = Date.parse(b.created_at);
  return at !== bt ? at - bt : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The newest job of each subject from its active job (at most one per kind
 * and subject: media_jobs_one_active_idx — and always the newest, since
 * nothing else starts while it runs) and a newest-first scan of finished
 * jobs. A subject the scan missed while it was full may have an older
 * finished job: reported as `missed`.
 */
function newestJobs<J extends { id: string; createdAt: string }>(
  keys: readonly string[],
  keyOf: (job: J) => string,
  active: readonly J[],
  finished: readonly J[],
  scanFull: boolean,
): { latest: Map<string, J>; missed: boolean } {
  const latest = new Map<string, J>();
  for (const job of [...active, ...finished]) {
    const key = keyOf(job);
    const current = latest.get(key);
    if (!current || newer(job, current)) latest.set(key, job);
  }
  return { latest, missed: scanFull && keys.some((key) => !latest.has(key)) };
}

/**
 * The project's media for its overview tab, through the user's RLS client
 * (granted columns only — never storage paths, provider, cost or input):
 * the project's stories that have media rows (visual profiles, shots, or
 * locations with reference images or their jobs — R-15 phase 3) —
 * among its PROJECT_MEDIA_STORY_SCAN newest, at most PROJECT_MEDIA_STORIES of
 * them, newest first — with their characters (approved reference, candidate
 * count, newest reference job) and their shots grouped by episode and
 * pinned script version (approved keyframe, selected take, take count,
 * newest keyframe and clip job), and totals over what is shown. Every read
 * is bounded (`limited` says what was left out) and none is memoized. Empty
 * for an invalid id or a project that isn't the user's. Throws
 * AppError("DATABASE") on a failed read.
 */
export async function listProjectMedia(projectId: string): Promise<ProjectMediaOverview> {
  const empty = (): ProjectMediaOverview => ({
    stories: [],
    totals: { ...EMPTY_TOTALS },
    limited: { stories: false, characters: false, locations: false, shots: false, details: false },
    bounds: {
      storyScan: PROJECT_MEDIA_STORY_SCAN,
      stories: PROJECT_MEDIA_STORIES,
      characters: PROJECT_MEDIA_CHARACTERS,
      locations: PROJECT_MEDIA_LOCATIONS,
      shots: PROJECT_MEDIA_SHOTS,
    },
  });
  if (!projectIdSchema.safeParse(projectId).success) return empty();
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, projectId };

  const scan = await supabase
    .from("stories")
    .select(OVERVIEW_STORY_COLUMNS)
    .eq("user_id", user.id)
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(PROJECT_MEDIA_STORY_SCAN + 1)
    .abortSignal(fresh());
  if (scan.error) throw databaseError("project_stories", scan.error, context);
  const scanned = (scan.data as OverviewStoryRow[]).slice(0, PROJECT_MEDIA_STORY_SCAN);
  const overview = empty();
  overview.limited.stories = (scan.data as OverviewStoryRow[]).length > PROJECT_MEDIA_STORY_SCAN;
  if (scanned.length === 0) return overview;
  const scannedIds = scanned.map((story) => story.id);

  // Which stories have media: their visual profiles, shots and locations with reference images or their jobs
  // (bounded: the newest ones, as the stories are shown).
  const locationJobsOf = () =>
    supabase.from("media_jobs").select(LOCATION_JOB_COLUMNS).eq("user_id", user.id).eq("kind", "location_reference");
  const [characterRead, shotRead, locationAssets, locationActive, locationFinished] = await Promise.all([
    supabase
      .from("media_characters")
      .select(OVERVIEW_CHARACTER_COLUMNS)
      .eq("user_id", user.id)
      .in("story_id", scannedIds)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PROJECT_MEDIA_CHARACTERS + 1)
      .abortSignal(fresh()),
    supabase
      .from("media_shots")
      .select(SHOT_COLUMNS)
      .eq("user_id", user.id)
      .in("story_id", scannedIds)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PROJECT_MEDIA_SHOTS + 1)
      .abortSignal(fresh()),
    supabase
      .from("media_assets")
      .select(LOCATION_ASSET_COLUMNS)
      .eq("user_id", user.id)
      .eq("kind", "location_reference")
      .eq("status", "ready")
      .in("story_id", scannedIds)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PROJECT_MEDIA_LOCATIONS * ROWS_PER_CHARACTER + 1)
      .abortSignal(fresh()),
    // A location job has no story column: the user's jobs, narrowed to these stories through their locations below.
    locationJobsOf().in("status", [...ACTIVE_STATUSES]).limit(PROJECT_MEDIA_LOCATIONS).abortSignal(fresh()),
    locationJobsOf()
      .in("status", [...FINISHED_STATUSES])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PROJECT_MEDIA_JOB_SCAN)
      .abortSignal(fresh()),
  ]);
  if (characterRead.error) throw databaseError("project_characters", characterRead.error, context);
  if (shotRead.error) throw databaseError("project_shots", shotRead.error, context);
  if (locationAssets.error) throw databaseError("project_location_references", locationAssets.error, context);
  if (locationActive.error) throw databaseError("project_location_jobs", locationActive.error, context);
  if (locationFinished.error) throw databaseError("project_location_jobs", locationFinished.error, context);

  // The locations those images and jobs belong to (newest activity first), in the scanned stories.
  const locationAssetRows = (locationAssets.data as LocationAssetRow[]) ?? [];
  const locationJobs = (rows: unknown[]) => (rows as LocationJobRow[]).map(toLocationJob).filter((job): job is LocationMediaJob => job !== null);
  const candidates = [
    ...new Set([
      ...locationAssetRows.flatMap((row) => (row.location_id ? [row.location_id] : [])),
      ...locationJobs(locationActive.data ?? []).map((job) => job.locationId),
      ...locationJobs(locationFinished.data ?? []).map((job) => job.locationId),
    ]),
  ];
  if (candidates.length > PROJECT_MEDIA_LOCATIONS) overview.limited.locations = true;
  const locationRead =
    candidates.length === 0
      ? { data: [] as OverviewLocationRow[], error: null }
      : await supabase
          .from("media_locations")
          .select(OVERVIEW_LOCATION_COLUMNS)
          .eq("user_id", user.id)
          .in("id", candidates.slice(0, PROJECT_MEDIA_LOCATIONS))
          .in("story_id", scannedIds)
          .limit(PROJECT_MEDIA_LOCATIONS)
          .abortSignal(fresh());
  if (locationRead.error) throw databaseError("project_locations", locationRead.error, context);
  const readLocations = ((locationRead.data as OverviewLocationRow[]) ?? []).sort(byCreation);
  const characterRows = characterRead.data as OverviewCharacterRow[];
  const shotRows = shotRead.data as ShotRow[];
  overview.limited.characters = characterRows.length > PROJECT_MEDIA_CHARACTERS;
  overview.limited.shots = shotRows.length > PROJECT_MEDIA_SHOTS;

  // Shown oldest first within a story, as the story page lists them.
  const readCharacters = characterRows.slice(0, PROJECT_MEDIA_CHARACTERS).sort(byCreation);
  const readShots = shotRows.slice(0, PROJECT_MEDIA_SHOTS);
  const withMedia = new Set([...readCharacters, ...readShots, ...readLocations].map((row) => row.story_id));
  const storiesWithMedia = scanned.filter((story) => withMedia.has(story.id));
  if (storiesWithMedia.length > PROJECT_MEDIA_STORIES) overview.limited.stories = true;
  const shownStories = storiesWithMedia.slice(0, PROJECT_MEDIA_STORIES);
  if (shownStories.length === 0) return overview;
  const shown = new Set(shownStories.map((story) => story.id));
  const characters = readCharacters.filter((row) => shown.has(row.story_id));
  const shots = readShots.filter((row) => shown.has(row.story_id));
  const locations = readLocations.filter((row) => shown.has(row.story_id));
  const characterIds = characters.map((row) => row.id);
  const locationIds = locations.map((row) => row.id);
  const shotIds = shots.map((row) => row.id);
  const episodeIds = [...new Set(shots.map((row) => row.episode_id))];
  const versionIds = [...new Set(shots.map((row) => row.episode_version_id))];

  const none = Promise.resolve({ data: [] as unknown[], error: null, count: 0 });
  const characterJobsOf = () => supabase.from("media_jobs").select(JOB_COLUMNS).eq("user_id", user.id).eq("kind", "character_reference");
  const shotJobsOf = () => supabase.from("media_jobs").select(SHOT_JOB_COLUMNS).eq("user_id", user.id).in("kind", [...SHOT_JOB_KINDS]);
  const countJobs = (column: "character_id" | "shot_id" | "location_id", ids: string[], filter: "failed" | "refunded") => {
    if (ids.length === 0) return none;
    const query = supabase.from("media_jobs").select("id", { count: "exact", head: true }).eq("user_id", user.id).in(column, ids);
    return (filter === "failed" ? query.eq("status", "failed") : query.eq("credits_refunded", true)).abortSignal(fresh());
  };
  const characterAssetLimit = characterIds.length * ROWS_PER_CHARACTER;
  const shotAssetLimit = shotIds.length * SHOT_JOB_KINDS.length * ROWS_PER_SHOT_KIND;

  const [
    characterAssets,
    characterActive,
    characterFinished,
    shotAssets,
    shotActive,
    shotFinished,
    episodes,
    versions,
    characterFailed,
    characterRefunded,
    shotFailed,
    shotRefunded,
    locationFailed,
    locationRefunded,
  ] = await Promise.all([
    characterIds.length === 0
      ? none
      : supabase
          .from("media_assets")
          .select(ASSET_COLUMNS)
          .eq("user_id", user.id)
          .eq("kind", "character_reference")
          .eq("status", "ready")
          .in("character_id", characterIds)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(characterAssetLimit + 1)
          .abortSignal(fresh()),
    characterIds.length === 0
      ? none
      : characterJobsOf()
          .in("character_id", characterIds)
          .in("status", [...ACTIVE_STATUSES])
          .limit(characterIds.length)
          .abortSignal(fresh()),
    characterIds.length === 0
      ? none
      : characterJobsOf()
          .in("character_id", characterIds)
          .in("status", [...FINISHED_STATUSES])
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(PROJECT_MEDIA_JOB_SCAN)
          .abortSignal(fresh()),
    shotIds.length === 0
      ? none
      : supabase
          .from("media_assets")
          .select(SHOT_ASSET_COLUMNS)
          .eq("user_id", user.id)
          .in("kind", [...SHOT_JOB_KINDS])
          .eq("status", "ready")
          .in("shot_id", shotIds)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(shotAssetLimit + 1)
          .abortSignal(fresh()),
    shotIds.length === 0
      ? none
      : shotJobsOf()
          .in("shot_id", shotIds)
          .in("status", [...ACTIVE_STATUSES])
          .limit(shotIds.length * SHOT_JOB_KINDS.length)
          .abortSignal(fresh()),
    shotIds.length === 0
      ? none
      : shotJobsOf()
          .in("shot_id", shotIds)
          .in("status", [...FINISHED_STATUSES])
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(PROJECT_MEDIA_JOB_SCAN)
          .abortSignal(fresh()),
    episodeIds.length === 0
      ? none
      : supabase
          .from("episodes")
          .select(OVERVIEW_EPISODE_COLUMNS)
          .eq("user_id", user.id)
          .in("id", episodeIds)
          .limit(episodeIds.length)
          .abortSignal(fresh()),
    versionIds.length === 0
      ? none
      : supabase
          .from("episode_versions")
          .select(OVERVIEW_VERSION_COLUMNS)
          .eq("user_id", user.id)
          .in("id", versionIds)
          .limit(versionIds.length)
          .abortSignal(fresh()),
    countJobs("character_id", characterIds, "failed"),
    countJobs("character_id", characterIds, "refunded"),
    countJobs("shot_id", shotIds, "failed"),
    countJobs("shot_id", shotIds, "refunded"),
    countJobs("location_id", locationIds, "failed"),
    countJobs("location_id", locationIds, "refunded"),
  ]);
  const reads: [string, { error: unknown }][] = [
    ["project_references", characterAssets],
    ["project_jobs", characterActive],
    ["project_jobs", characterFinished],
    ["project_shot_assets", shotAssets],
    ["project_shot_jobs", shotActive],
    ["project_shot_jobs", shotFinished],
    ["project_episodes", episodes],
    ["project_versions", versions],
    ["project_job_counts", characterFailed],
    ["project_job_counts", characterRefunded],
    ["project_job_counts", shotFailed],
    ["project_job_counts", shotRefunded],
    ["project_job_counts", locationFailed],
    ["project_job_counts", locationRefunded],
  ];
  for (const [operation, read] of reads) {
    if (read.error) throw databaseError(operation, read.error, context);
  }

  // Characters: ready reference images and the newest reference job.
  const referenceRows = (characterAssets.data as AssetRow[]) ?? [];
  if (referenceRows.length > characterAssetLimit) overview.limited.details = true;
  const references = new Map<string, CharacterReferenceImage[]>();
  for (const row of referenceRows.slice(0, characterAssetLimit)) {
    if (!row.character_id || !IMAGE_MIMES.has(row.mime)) continue;
    const list = references.get(row.character_id) ?? [];
    list.push({ id: row.id, characterId: row.character_id, jobId: row.job_id, mime: row.mime, width: row.width, height: row.height, createdAt: row.created_at });
    references.set(row.character_id, list);
  }
  const characterJobs = (rows: unknown[]) => (rows as JobRow[]).map(toJob).filter((job): job is CharacterMediaJob => job !== null);
  const characterLatest = newestJobs(
    characterIds,
    (job) => job.characterId,
    characterJobs(characterActive.data ?? []),
    characterJobs(characterFinished.data ?? []),
    (characterFinished.data ?? []).length >= PROJECT_MEDIA_JOB_SCAN,
  );
  if (characterLatest.missed) overview.limited.details = true;

  // Locations: ready reference images and the newest reference job.
  const locationAssetLimit = PROJECT_MEDIA_LOCATIONS * ROWS_PER_CHARACTER;
  if (locationAssetRows.length > locationAssetLimit) overview.limited.details = true;
  const locationReferences = new Map<string, LocationReferenceImage[]>();
  for (const row of locationAssetRows.slice(0, locationAssetLimit)) {
    if (!row.location_id || !IMAGE_MIMES.has(row.mime)) continue;
    const list = locationReferences.get(row.location_id) ?? [];
    list.push({ id: row.id, locationId: row.location_id, jobId: row.job_id, mime: row.mime, width: row.width, height: row.height, createdAt: row.created_at });
    locationReferences.set(row.location_id, list);
  }
  const locationLatest = newestJobs(
    locationIds,
    (job) => job.locationId,
    locationJobs(locationActive.data ?? []),
    locationJobs(locationFinished.data ?? []),
    (locationFinished.data ?? []).length >= PROJECT_MEDIA_JOB_SCAN,
  );
  if (locationLatest.missed) overview.limited.details = true;

  // Shots: keyframes, takes and the newest job of each kind.
  const shotAssetRows = (shotAssets.data as ShotAssetRow[]) ?? [];
  if (shotAssetRows.length > shotAssetLimit) overview.limited.details = true;
  const keyframes = new Map<string, ShotKeyframe>();
  const takes = new Map<string, ShotClip[]>();
  for (const row of shotAssetRows.slice(0, shotAssetLimit)) {
    if (!row.shot_id) continue;
    if (row.kind === "keyframe" && IMAGE_MIMES.has(row.mime)) {
      keyframes.set(row.id, { id: row.id, shotId: row.shot_id, jobId: row.job_id, mime: row.mime, width: row.width, height: row.height, createdAt: row.created_at });
    } else if (row.kind === "video_clip" && row.mime === "video/mp4") {
      const list = takes.get(row.shot_id) ?? [];
      list.push({
        id: row.id,
        shotId: row.shot_id,
        jobId: row.job_id,
        mime: row.mime,
        width: row.width,
        height: row.height,
        durationMs: row.duration_ms,
        hasAudio: row.has_audio,
        byteSize: row.byte_size,
        createdAt: row.created_at,
      });
      takes.set(row.shot_id, list);
    }
  }
  const shotJobs = (rows: unknown[]) => (rows as ShotJobRow[]).map(toShotJob).filter((job): job is ShotJob => job !== null);
  const pair = (shotId: string, kind: ShotJobKind) => `${shotId}|${kind}`;
  const shotLatest = newestJobs(
    shotIds.flatMap((id) => SHOT_JOB_KINDS.map((kind) => pair(id, kind))),
    (job) => pair(job.shotId, job.kind),
    shotJobs(shotActive.data ?? []),
    shotJobs(shotFinished.data ?? []),
    (shotFinished.data ?? []).length >= PROJECT_MEDIA_JOB_SCAN,
  );
  if (shotLatest.missed) overview.limited.details = true;

  const episodeById = new Map(((episodes.data as OverviewEpisodeRow[]) ?? []).map((row) => [row.id, row]));
  const versionById = new Map(((versions.data as OverviewVersionRow[]) ?? []).map((row) => [row.id, row]));

  for (const story of shownStories) {
    const storyCharacters: ProjectMediaCharacter[] = characters
      .filter((row) => row.story_id === story.id)
      .map((row) => {
        const ready = references.get(row.id) ?? [];
        return {
          id: row.id,
          storyId: row.story_id,
          displayName: row.display_name,
          approvedReference: ready.find((image) => image.id === row.approved_asset_id) ?? null,
          referenceCount: ready.length,
          latestJob: characterLatest.latest.get(row.id) ?? null,
        };
      });

    const groups = new Map<string, ProjectMediaShotGroup>();
    const storyShots = shots
      .filter((row) => row.story_id === story.id)
      .sort((a, b) => a.scene_number - b.scene_number || a.position - b.position || byCreation(a, b));
    for (const row of storyShots) {
      const episode = episodeById.get(row.episode_id);
      if (!episode || episode.story_id !== story.id) {
        // Not readable (it would cascade away with its shots): left out.
        overview.limited.details = true;
        continue;
      }
      const version = versionById.get(row.episode_version_id);
      const group = groups.get(row.episode_version_id) ?? {
        episodeId: episode.id,
        episodeNumber: episode.episode_number,
        episodeVersionId: row.episode_version_id,
        versionNumber: version?.episode_id === episode.id ? version.version_number : null,
        current: episode.current_version_id === row.episode_version_id,
        shots: [],
      };
      const shotTakes = takes.get(row.id) ?? [];
      const keyframe = row.keyframe_asset_id ? keyframes.get(row.keyframe_asset_id) : undefined;
      group.shots.push({
        shot: toShot(row),
        approvedKeyframe: keyframe && keyframe.shotId === row.id ? keyframe : null,
        selectedTake: shotTakes.find((take) => take.id === row.selected_take_asset_id) ?? null,
        takeCount: shotTakes.length,
        keyframeJob: shotLatest.latest.get(pair(row.id, "keyframe")) ?? null,
        clipJob: shotLatest.latest.get(pair(row.id, "video_clip")) ?? null,
      });
      groups.set(row.episode_version_id, group);
    }
    const shotGroups = [...groups.values()].sort(
      (a, b) => a.episodeNumber - b.episodeNumber || (a.versionNumber ?? Number.MAX_SAFE_INTEGER) - (b.versionNumber ?? Number.MAX_SAFE_INTEGER),
    );
    const storyLocations: ProjectMediaLocation[] = locations
      .filter((row) => row.story_id === story.id)
      .map((row) => {
        const ready = locationReferences.get(row.id) ?? [];
        return {
          id: row.id,
          storyId: row.story_id,
          name: row.name,
          approvedReference: ready.find((image) => image.id === row.approved_asset_id) ?? null,
          referenceCount: ready.length,
          latestJob: locationLatest.latest.get(row.id) ?? null,
        };
      });
    overview.stories.push({ id: story.id, title: story.title, characters: storyCharacters, locations: storyLocations, shotGroups });
  }

  const shownShots = overview.stories.flatMap((story) => story.shotGroups.flatMap((group) => group.shots));
  const shownCharacters = overview.stories.flatMap((story) => story.characters);
  const shownLocations = overview.stories.flatMap((story) => story.locations);
  // Active location jobs of the shown locations only (the read was the user's, across projects).
  const shownLocationIds = new Set(shownLocations.map((location) => location.id));
  const locationActiveShown = locationJobs(locationActive.data ?? []).filter((job) => shownLocationIds.has(job.locationId));
  const activeCount = (jobs: readonly { status: string }[]) => jobs.filter((job) => (ACTIVE_STATUSES as readonly string[]).includes(job.status)).length;
  overview.totals = {
    characters: shownCharacters.length,
    locations: shownLocations.length,
    referencesApproved:
      shownCharacters.filter((character) => character.approvedReference !== null).length +
      shownLocations.filter((location) => location.approvedReference !== null).length,
    shots: shownShots.length,
    clipsReady: shownShots.reduce((sum, entry) => sum + entry.takeCount, 0),
    jobsRunning:
      activeCount(characterJobs(characterActive.data ?? [])) + activeCount(shotJobs(shotActive.data ?? [])) + activeCount(locationActiveShown),
    jobsFailed: (characterFailed.count ?? 0) + (shotFailed.count ?? 0) + (locationFailed.count ?? 0),
    jobsRefunded: (characterRefunded.count ?? 0) + (shotRefunded.count ?? 0) + (locationRefunded.count ?? 0),
  };
  return overview;
}

/**
 * Whether the user has a media job the worker still works on (queued,
 * running, at the provider or reconciling): the page's polling asks the
 * worker to run only then (refreshMediaAction). Throws AppError("DATABASE")
 * on a failed read.
 */
export async function hasActiveMediaJob(): Promise<boolean> {
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase
    .from("media_jobs")
    .select("id")
    .eq("user_id", user.id)
    .in("status", [...WORKER_STATUSES])
    .limit(1)
    .abortSignal(fresh());
  if (error) throw databaseError("active_jobs", error, { userId: user.id });
  return ((data as unknown[] | null) ?? []).length > 0;
}
