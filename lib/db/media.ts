import "server-only";

import { z } from "zod";

import { requireUser } from "@/lib/auth/session";
import { MEDIA_LIMITS, type VideoAudioMode } from "@/lib/config/media";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { MediaJobStatus } from "@/lib/media/repository";
import { storyIdSchema } from "@/lib/validation/story";

/**
 * The signed-in user's character visual profiles, reference images and
 * reference jobs of one story, and the shots of one script version with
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
   * Reference jobs that count toward MEDIA_LIMITS.regenerationsPerSubject
   * (active or succeeded — failed and cancelled ones are refunded and don't
   * count), as the server counts them before a start.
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
/** What the regeneration limit counts (lib/media/repository.ts countSubjectJobs). */
const COUNTED_STATUSES = [...ACTIVE_STATUSES, "succeeded"] as const;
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

  const references = new Map<string, CharacterReferenceImage[]>();
  for (const row of assets.data as AssetRow[]) {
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
  const used = new Map<string, number>();
  for (const job of jobs) {
    const current = latest.get(job.characterId);
    if (!current || newer(job, current)) latest.set(job.characterId, job);
    if ((COUNTED_STATUSES as readonly string[]).includes(job.status)) {
      used.set(job.characterId, (used.get(job.characterId) ?? 0) + 1);
    }
  }

  return profiles.map((profile) => ({
    profile,
    references: references.get(profile.id) ?? [],
    latestJob: latest.get(profile.id) ?? null,
    generationsUsed: used.get(profile.id) ?? 0,
  }));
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
  /** Bumped by every edit of the direction; the page sends it back with an edit or a start (SHOT_CHANGED). */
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
  /** Jobs of each kind the regeneration limit counts (active or succeeded), as the server counts them before a start. */
  keyframesUsed: number;
  clipsUsed: number;
  /** Something was ever started for the shot (any job, in any state): it can't be removed any more. */
  hasJobs: boolean;
};

// Granted to authenticated (supabase/migrations/*_media.sql, *_media_video.sql for revision). Never select "*".
const SHOT_COLUMNS =
  "id, story_id, episode_id, episode_version_id, scene_number, position, prompt, duration_seconds, audio_mode, keyframe_asset_id, selected_take_asset_id, revision, created_at, updated_at" as const;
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

  for (const row of assets.data as ShotAssetRow[]) {
    const entry = row.shot_id ? entries.get(row.shot_id) : undefined;
    if (!entry || !row.shot_id) continue;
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
    if ((COUNTED_STATUSES as readonly string[]).includes(job.status)) {
      if (job.kind === "keyframe") entry.keyframesUsed += 1;
      else entry.clipsUsed += 1;
    }
  }

  return rows.map((row) => entries.get(row.id) as ShotMedia);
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
