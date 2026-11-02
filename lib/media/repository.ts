import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure, type SettlementStore } from "@/lib/ai/paid-operation";
import { MEDIA_LIMITS, type MediaAssetKind, type MediaJobKind } from "@/lib/config/media";
import { isRetryableMediaFailure } from "@/lib/media/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database";

/**
 * Media persistence (service-role client; M11). Users read their own media
 * rows through RLS; every write happens here, always filtered by the user
 * the caller took from the session (or, for the worker, by the job's own
 * row). The database is the final authority (supabase/migrations/*_media.sql):
 * a guard trigger allows only the legal job transitions and freezes settled
 * jobs, unique indexes allow one request per id and one active job per
 * subject, and media_claim_jobs leases due work with FOR UPDATE SKIP LOCKED.
 *
 * Job writes are guarded: by status (`from`), and for the worker also by the
 * lease (`lease_owner = token`), so a worker whose lease expired (another one
 * took the job over) can't change it any more — its write matches no row.
 * Reads that may follow a write in the same request are never memoized
 * (`.abortSignal(new AbortController().signal)`).
 */

export const MEDIA_JOB_STATUSES = [
  "claimed",
  "queued",
  "running",
  "provider_processing",
  "reconciling",
  "completed",
  "failed",
  "cancelled",
] as const;
export type MediaJobStatus = (typeof MEDIA_JOB_STATUSES)[number];

/** Not finished: holds the subject's one active slot (media_jobs_one_active_idx) and counts toward the in-flight limit. */
export const ACTIVE_JOB_STATUSES = ["claimed", "queued", "running", "provider_processing", "reconciling"] as const;
/** Statuses the worker leases and works on (claimed jobs belong to their start request). */
export const WORKER_STATUSES = ["queued", "running", "provider_processing", "reconciling"] as const;
export type WorkerJobStatus = (typeof WORKER_STATUSES)[number];

export type MediaJobRow = {
  id: string;
  user_id: string;
  request_id: string;
  kind: MediaJobKind;
  character_id: string | null;
  shot_id: string | null;
  /** The subject of a location_reference (review item R-15, phase 3). */
  location_id: string | null;
  status: MediaJobStatus;
  credits_refunded: boolean;
  credits_charged: number;
  estimate_usd_micros: number;
  actual_usd_micros: number | null;
  provider: string;
  model: string;
  price_version: string;
  input: Json;
  provider_task_id: string | null;
  attempts: number;
  next_run_at: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  submitted_at: string | null;
  deadline_at: string | null;
  reconcile_until: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  output_asset_id: string | null;
  created_at: string;
  updated_at: string;
};

export type MediaCharacterRow = {
  id: string;
  user_id: string;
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

export type MediaShotRow = {
  id: string;
  user_id: string;
  story_id: string;
  episode_id: string;
  episode_version_id: string;
  scene_number: number;
  position: number;
  prompt: string;
  duration_seconds: number;
  audio_mode: "native" | "off";
  aspect: string;
  resolution: string;
  keyframe_asset_id: string | null;
  selected_take_asset_id: string | null;
  /** The location the shot takes place in (a location of its story; R-15 phase 4), or null. */
  location_id: string | null;
  /**
   * Counts the edits of the shot's direction (prompt, duration, audio, location): the
   * database bumps it with each one and ignores what a writer puts in it. A
   * keyframe or clip start, and an edit, compare it with the revision the
   * page showed (SHOT_CHANGED).
   */
  revision: number;
  created_at: string;
  updated_at: string;
};

/**
 * A story's location (media_locations, review item R-15) as media reads it:
 * its text (a location reference's prompt) and its approved reference image.
 * Its text, scenes and revision belong to the visual bible
 * (lib/visual-bible/repository.ts); media writes only the approval pointer.
 */
export type MediaLocationRow = {
  id: string;
  user_id: string;
  story_id: string;
  name: string;
  description: string;
  day_notes: string;
  night_notes: string;
  approved_asset_id: string | null;
  /** Bumped by every change of its text (never by an approval): a reference takes the revision the page showed. */
  revision: number;
  created_at: string;
  updated_at: string;
};

/** A shot's direction: what an edit may change (a new revision). */
export type MediaShotDirection = {
  prompt: string;
  durationSeconds: number;
  audioMode: "native" | "off";
  /** A location of the shot's story, or null for none; absent: unchanged (an edit never clears it by omission). */
  locationId?: string | null;
};

/** What removeShot did: "in_use" when the shot has jobs (it stays). */
export type ShotRemoval = "removed" | "not_found" | "in_use";

/**
 * A user's media invitation (a media_access row). `videoTester`: may make
 * clips with a video provider whose commercial-use terms aren't confirmed
 * yet (decision record D-1).
 */
export type MediaAccess = { videoTester: boolean };

export type MediaAssetRow = {
  id: string;
  user_id: string;
  story_id: string;
  kind: MediaAssetKind;
  character_id: string | null;
  shot_id: string | null;
  location_id: string | null;
  job_id: string | null;
  bucket: string;
  path: string;
  mime: string;
  byte_size: number;
  width: number;
  height: number;
  duration_ms: number | null;
  video_codec: string | null;
  has_audio: boolean | null;
  sha256: string;
  provider: string | null;
  model: string | null;
  status: "ready" | "deleted";
  created_at: string;
};

export type EpisodeVersionForShot = {
  id: string;
  episodeId: string;
  storyId: string;
  status: string;
  kind: string;
  content: unknown;
};

export type NewMediaJob = {
  userId: string;
  requestId: string;
  kind: MediaJobKind;
  characterId: string | null;
  shotId: string | null;
  locationId: string | null;
  creditsCharged: number;
  estimateUsdMicros: number;
  provider: string;
  model: string;
  priceVersion: string;
  input: Json;
};

export type NewMediaAsset = {
  /** The producing job's id: one job, one asset (a second insert finds it). */
  id: string;
  userId: string;
  storyId: string;
  kind: MediaAssetKind;
  characterId: string | null;
  shotId: string | null;
  locationId: string | null;
  jobId: string;
  bucket: string;
  path: string;
  mime: string;
  byteSize: number;
  width: number;
  height: number;
  durationMs: number | null;
  videoCodec: string | null;
  hasAudio: boolean | null;
  sha256: string;
  provider: string;
  model: string;
};

export type NewMediaShot = {
  userId: string;
  storyId: string;
  episodeId: string;
  episodeVersionId: string;
  sceneNumber: number;
  position: number;
  prompt: string;
  durationSeconds: number;
  audioMode: "native" | "off";
  /** A location of the shot's story; absent or null: none. */
  locationId?: string | null;
};

/** What the worker may change on a job it holds (statuses only within the legal transitions). */
export type MediaJobPatch = Partial<{
  status: WorkerJobStatus;
  attempts: number;
  next_run_at: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  provider_task_id: string;
  submitted_at: string | null;
  deadline_at: string | null;
  reconcile_until: string | null;
}>;

export type MediaSpendCapsMicros = {
  userDayMicros: number;
  userMonthMicros: number;
  globalDayMicros: number;
  globalMonthMicros: number;
};

export type MediaTombstoneRow = { id: string; bucket: string; path: string; attempts: number };

/** Another job of the same kind is active for the subject (one at a time). */
export const SUBJECT_BUSY = Symbol("media-subject-busy");

/**
 * The subject's story already has MEDIA_LIMITS.inFlightPerStory jobs in
 * progress: the claim was refused in the same statement (the
 * media_jobs_story_in_flight trigger, hint media_story_in_flight).
 */
export const STORY_BUSY = Symbol("media-story-busy");

/** A write the database refused with one of the media triggers' hints (P0001; see the migration). */
export class MediaRuleError extends Error {
  readonly hint: string;

  constructor(operation: string, hint: string) {
    super(`media repository ${operation} refused: ${hint}`);
    this.name = "MediaRuleError";
    this.hint = hint;
  }
}

export function isMediaRuleError(error: unknown): error is MediaRuleError {
  return error instanceof MediaRuleError;
}

export type MediaRepository = {
  // ---------------------------------------------------------------- access
  /**
   * The user's invitation to media generation (their media_access row), or
   * null without one. Throws on any error: the service treats a failed
   * lookup as no access (fail closed).
   */
  getMediaAccess(userId: string): Promise<MediaAccess | null>;

  // ---------------------------------------------------------------- characters
  /** The characters of the user's story (visual profiles), at most 100. */
  listCharacters(userId: string, storyId: string): Promise<MediaCharacterRow[]>;
  findCharacter(userId: string, characterId: string): Promise<MediaCharacterRow | null>;
  findCharacters(userId: string, characterIds: string[]): Promise<MediaCharacterRow[]>;
  /** Creates the profile; null when the story already has one for that name (keyed by lower(btrim(name))). */
  insertCharacter(input: {
    userId: string;
    storyId: string;
    displayName: string;
    linkedStoryVersionId: string | null;
  }): Promise<MediaCharacterRow | null>;
  /** Saves the visual layer when the revision is still `expectedRevision` (bumps it); null otherwise. */
  updateCharacterProfile(
    userId: string,
    characterId: string,
    expectedRevision: number,
    profile: { appearance: string; wardrobe: string; consistentTraits: string },
  ): Promise<MediaCharacterRow | null>;
  /**
   * Sets (or, with null, clears) the character's approved reference; null
   * when the user has no such character. The database allows only a ready
   * reference image of this character (hint media_asset_pointer →
   * MediaRuleError). The profile revision doesn't change.
   */
  approveReference(userId: string, characterId: string, assetId: string | null): Promise<MediaCharacterRow | null>;

  // ---------------------------------------------------------------- locations (R-15 phase 3)
  findLocation(userId: string, locationId: string): Promise<MediaLocationRow | null>;
  /**
   * Sets (or, with null, clears) the location's approved reference; null
   * when the user has no such location. The database allows only a ready
   * reference image of this location (hint media_asset_pointer →
   * MediaRuleError). The location's revision doesn't change.
   */
  approveLocationReference(userId: string, locationId: string, assetId: string | null): Promise<MediaLocationRow | null>;

  // ---------------------------------------------------------------- shots
  findEpisodeVersion(userId: string, versionId: string): Promise<EpisodeVersionForShot | null>;
  /** The user's shots of a script version (at most MEDIA_LIMITS.shotsPerVersion), by scene and position. */
  listShots(userId: string, versionId: string): Promise<MediaShotRow[]>;
  /** Throws MediaRuleError (hint media_shot_*) when the database refuses the pin, scene or limit. */
  insertShot(shot: NewMediaShot): Promise<MediaShotRow>;
  addShotCharacters(userId: string, shotId: string, characterIds: string[]): Promise<void>;
  /** Removes a shot that was never used (its character links went in a separate write that failed). */
  deleteShot(userId: string, shotId: string): Promise<void>;
  /**
   * Removes the user's shot only while it has no jobs (any status: the jobs
   * and the ledger keep pointing at it): "in_use" otherwise — also when a
   * job is claimed between the check and the delete (the database's
   * deferred key refuses it at commit). Its character links and any files
   * go with it (tombstoned).
   */
  removeShot(userId: string, shotId: string): Promise<ShotRemoval>;
  /**
   * Saves the shot's direction while its revision is still
   * `expectedRevision` (a compare-and-swap; the database bumps the
   * revision); null otherwise (edited meanwhile, or not the user's).
   */
  updateShot(userId: string, shotId: string, expectedRevision: number, direction: MediaShotDirection): Promise<MediaShotRow | null>;
  /**
   * Sets (or, with null, clears) the shot's approved keyframe; null when the
   * user has no such shot. The database allows only a ready keyframe of this
   * shot (hint media_asset_pointer → MediaRuleError). The revision doesn't change.
   */
  approveKeyframe(userId: string, shotId: string, assetId: string | null): Promise<MediaShotRow | null>;
  /** The same for the shot's selected take (a ready clip of this shot). */
  selectTake(userId: string, shotId: string, assetId: string | null): Promise<MediaShotRow | null>;
  findShot(userId: string, shotId: string): Promise<MediaShotRow | null>;
  /** The shot's characters (ordered by id: the reference images' order). */
  findShotCharacterIds(userId: string, shotId: string): Promise<string[]>;

  // ---------------------------------------------------------------- assets
  findAsset(userId: string, assetId: string): Promise<MediaAssetRow | null>;
  findAssetById(assetId: string): Promise<MediaAssetRow | null>;
  /** "exists" when the job's asset row is already there (one job, one asset). */
  insertAsset(asset: NewMediaAsset): Promise<"inserted" | "exists">;
  /** Removes an asset row (the database leaves a tombstone for its file). */
  deleteAsset(assetId: string): Promise<void>;

  // ---------------------------------------------------------------- jobs: start, cancel, settle
  findJobByRequest(userId: string, requestId: string): Promise<MediaJobRow | null>;
  findJob(userId: string, jobId: string): Promise<MediaJobRow | null>;
  /** Any user's job (the worker and callbacks; never for a user request). */
  getJob(jobId: string): Promise<MediaJobRow | null>;
  findJobByTask(provider: string, taskId: string): Promise<MediaJobRow | null>;
  /** The user's unfinished media jobs, counted up to `cap`. */
  countActiveJobs(userId: string, cap: number): Promise<number>;
  /**
   * The subject's generations of this kind that count toward the regeneration
   * limit, up to `cap`: unfinished jobs plus the ready files jobs produced
   * (one per job; a job counted once). A file retention (or anything else)
   * deleted no longer counts, so a subject whose files expired can be
   * generated again — it can be neither deleted (its jobs refer to it) nor
   * re-created under the same name (P1.4 review).
   */
  countSubjectJobs(kind: MediaJobKind, subjectId: string, cap: number): Promise<number>;
  /**
   * Inserts the claim (status claimed); null when the user already sent this
   * request id (never refused by a limit), SUBJECT_BUSY when the subject has
   * an active job, STORY_BUSY when its story already has
   * MEDIA_LIMITS.inFlightPerStory jobs in progress (counted from media_jobs
   * in the same statement, under the story's lock).
   */
  claimJob(job: NewMediaJob): Promise<MediaJobRow | null | typeof SUBJECT_BUSY | typeof STORY_BUSY>;
  /** Deletes a claim that was refused before any charge (claimed rows only). */
  deleteClaim(jobId: string): Promise<void>;
  /** claimed → queued (runnable now). False if the row was no longer claimed. */
  markQueued(jobId: string): Promise<boolean>;
  /** media_reserve_spend: false over a cap. Throws on any error (the caller refuses: fail closed). */
  reserveSpend(jobId: string, userId: string, estimateMicros: number, caps: MediaSpendCapsMicros): Promise<boolean>;
  /**
   * media_extend_spend: before an image job's next provider call, raises its
   * live reservation to `totalMicros` (every call it may have been billed
   * for, this one included) only if the caps still allow the difference.
   * False over a cap, or when the job has no live reservation or isn't
   * queued/running. Throws on any error (the worker settles without calling:
   * fail closed).
   */
  extendSpend(jobId: string, userId: string, totalMicros: number, caps: MediaSpendCapsMicros): Promise<boolean>;
  /** media_finalize_spend: the actual cost, or `release` for a job that never reached a provider. */
  finalizeSpend(jobId: string, actualMicros: number | null, release: boolean): Promise<void>;
  /** Claims older than `claimedBefore`, and failed/cancelled jobs whose refund is pending (at most 20). */
  findUnsettled(userId: string, claimedBefore: Date): Promise<MediaJobRow[]>;
  /**
   * The settlement store for a job no worker has started: markFailed moves it
   * from `from` (claimed and/or queued — never a job a worker moved on; a
   * worker starts a queued job with a write guarded by status = queued too,
   * so exactly one of the two applies) to failed, or cancelled for
   * CANCELLED. `unsubmitted`: only if no video submit was ever sent for it
   * with an unknown outcome (submitted_at is null). `uncalled`: only if no
   * worker ever started it (attempts = 0) — an image job queued again after
   * a provider call may have been generated and billed.
   */
  unleased(
    jobId: string,
    from: readonly ("claimed" | "queued")[],
    options?: { unsubmitted?: boolean; uncalled?: boolean },
  ): SettlementStore;
  /** The settlement store for a job the worker holds: markFailed applies only while `token` holds the lease. */
  forLease(jobId: string, token: string): SettlementStore;

  // ---------------------------------------------------------------- jobs: worker
  /** media_claim_jobs: leases up to `limit` due jobs (provider slots for queued clips). */
  claimJobs(workerId: string, limit: number, leaseSeconds: number, slots: Record<string, number>): Promise<MediaJobRow[]>;
  /** A guarded update of a job the worker holds: only while `token` holds the lease and the status is in `from`. */
  updateLeased(jobId: string, token: string, from: readonly WorkerJobStatus[], patch: MediaJobPatch): Promise<boolean>;
  /** → completed with its asset (and the actual cost, when known), under the lease. */
  markCompleted(
    jobId: string,
    token: string,
    from: readonly WorkerJobStatus[],
    result: { outputAssetId: string; actualUsdMicros: number | null },
  ): Promise<boolean>;
  /** Records the provider's actual cost on a settled job (a late result after expiry). */
  recordActualCost(jobId: string, actualMicros: number): Promise<void>;
  /** Makes an unleased runnable job due now (a verified callback). False if it isn't runnable or is leased. */
  wakeJob(jobId: string, now: Date): Promise<boolean>;
  listTombstones(limit: number): Promise<MediaTombstoneRow[]>;
  /** Leaves a tombstone for a file no asset row refers to (its removal failed): the drain retries it. Idempotent. */
  addTombstone(bucket: string, path: string): Promise<void>;
  deleteTombstones(ids: string[]): Promise<void>;
  bumpTombstones(ids: string[]): Promise<void>;
};

const JOB_COLUMNS =
  "id, user_id, request_id, kind, character_id, shot_id, location_id, status, credits_refunded, credits_charged, estimate_usd_micros, actual_usd_micros, provider, model, price_version, input, provider_task_id, attempts, next_run_at, lease_owner, lease_expires_at, submitted_at, deadline_at, reconcile_until, completed_at, error_code, error_retryable, output_asset_id, created_at, updated_at" as const;
const CHARACTER_COLUMNS =
  "id, user_id, story_id, name_key, display_name, linked_story_version_id, appearance, wardrobe, consistent_traits, approved_asset_id, profile_revision, created_at, updated_at" as const;
const LOCATION_COLUMNS =
  "id, user_id, story_id, name, description, day_notes, night_notes, approved_asset_id, revision, created_at, updated_at" as const;
const SHOT_COLUMNS =
  "id, user_id, story_id, episode_id, episode_version_id, scene_number, position, prompt, duration_seconds, audio_mode, aspect, resolution, keyframe_asset_id, selected_take_asset_id, location_id, revision, created_at, updated_at" as const;
const ASSET_COLUMNS =
  "id, user_id, story_id, kind, character_id, shot_id, location_id, job_id, bucket, path, mime, byte_size, width, height, duration_ms, video_codec, has_audio, sha256, provider, model, status, created_at" as const;

/** The column that names a job's (and its file's) subject, per kind (media_jobs_subject_matches_kind). */
export const SUBJECT_COLUMN = {
  character_reference: "character_id",
  location_reference: "location_id",
  keyframe: "shot_id",
  video_clip: "shot_id",
} as const satisfies Record<MediaJobKind, "character_id" | "shot_id" | "location_id">;

/** A fresh signal per read: never served from Next.js's per-render fetch memo after a write. */
const fresh = () => new AbortController().signal;

type DbError = { message?: string; code?: string; hint?: string; details?: string };

export function createMediaRepository(db: SupabaseClient<Database>): MediaRepository {
  function fail(operation: string, error: DbError): never {
    // The media triggers' rule violations carry a hint; the rest are reported like the other repositories.
    if (error.code === "P0001" && error.hint?.startsWith("media_")) throw new MediaRuleError(operation, error.hint);
    throw repositoryError(`media repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  const changed = (data: unknown[] | null) => (data?.length ?? 0) > 0;

  function settlementStore(
    jobId: string,
    guard: (query: ReturnType<typeof failedUpdate>) => ReturnType<typeof failedUpdate>,
  ): SettlementStore {
    return {
      async markFailed(id: string, failure: RunFailure) {
        if (id !== jobId) throw new Error("media settlement store used for another job");
        const { data, error } = await guard(failedUpdate(id, failure)).select("id");
        if (error) fail("markFailed", error);
        return changed(data);
      },
      async markRefunded(id: string) {
        if (id !== jobId) throw new Error("media settlement store used for another job");
        const { error } = await db
          .from("media_jobs")
          .update({ credits_refunded: true })
          .eq("id", id)
          .in("status", ["failed", "cancelled"]);
        if (error) fail("markRefunded", error);
      },
    };
  }

  /** → failed (or cancelled for CANCELLED), refund pending; the caller adds the guard. */
  function failedUpdate(id: string, failure: RunFailure) {
    const cancelled = failure.errorCode === "CANCELLED";
    return db
      .from("media_jobs")
      .update({
        status: cancelled ? "cancelled" : "failed",
        error_code: failure.errorCode,
        error_retryable: isRetryableMediaFailure(failure.errorCode),
        credits_refunded: failure.refunded,
      })
      .eq("id", id);
  }

  async function count(operation: string, query: PromiseLike<{ data: unknown[] | null; error: DbError | null }>) {
    const { data, error } = await query;
    if (error) fail(operation, error);
    return data?.length ?? 0;
  }

  return {
    // ---------------------------------------------------------------- access

    async getMediaAccess(userId) {
      const { data, error } = await db
        .from("media_access")
        .select("user_id, video_tester")
        .eq("user_id", userId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("getMediaAccess", error);
      if (!data) return null;
      // Only an explicit true makes a video tester.
      return { videoTester: data.video_tester === true };
    },

    // ---------------------------------------------------------------- characters

    async listCharacters(userId, storyId) {
      const { data, error } = await db
        .from("media_characters")
        .select(CHARACTER_COLUMNS)
        .eq("user_id", userId)
        .eq("story_id", storyId)
        .order("created_at", { ascending: true })
        .limit(100)
        .abortSignal(fresh());
      if (error) fail("listCharacters", error);
      return (data as MediaCharacterRow[] | null) ?? [];
    },

    async findCharacter(userId, characterId) {
      const { data, error } = await db
        .from("media_characters")
        .select(CHARACTER_COLUMNS)
        .eq("user_id", userId)
        .eq("id", characterId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findCharacter", error);
      return (data as MediaCharacterRow | null) ?? null;
    },

    async findCharacters(userId, characterIds) {
      if (characterIds.length === 0) return [];
      const { data, error } = await db
        .from("media_characters")
        .select(CHARACTER_COLUMNS)
        .eq("user_id", userId)
        .in("id", characterIds)
        .abortSignal(fresh());
      if (error) fail("findCharacters", error);
      return (data as MediaCharacterRow[] | null) ?? [];
    },

    async insertCharacter(input) {
      const { data, error } = await db
        .from("media_characters")
        .upsert(
          {
            user_id: input.userId,
            story_id: input.storyId,
            display_name: input.displayName,
            linked_story_version_id: input.linkedStoryVersionId,
          },
          { onConflict: "story_id,name_key", ignoreDuplicates: true },
        )
        .select(CHARACTER_COLUMNS);
      if (error) fail("insertCharacter", error);
      return (data?.[0] as MediaCharacterRow | undefined) ?? null;
    },

    async updateCharacterProfile(userId, characterId, expectedRevision, profile) {
      const { data, error } = await db
        .from("media_characters")
        .update({
          appearance: profile.appearance,
          wardrobe: profile.wardrobe,
          consistent_traits: profile.consistentTraits,
          profile_revision: expectedRevision + 1,
        })
        .eq("user_id", userId)
        .eq("id", characterId)
        .eq("profile_revision", expectedRevision)
        .select(CHARACTER_COLUMNS);
      if (error) fail("updateCharacterProfile", error);
      return (data?.[0] as MediaCharacterRow | undefined) ?? null;
    },

    async approveReference(userId, characterId, assetId) {
      const { data, error } = await db
        .from("media_characters")
        .update({ approved_asset_id: assetId })
        .eq("user_id", userId)
        .eq("id", characterId)
        .select(CHARACTER_COLUMNS);
      if (error) fail("approveReference", error);
      return (data?.[0] as MediaCharacterRow | undefined) ?? null;
    },

    // ---------------------------------------------------------------- locations

    async findLocation(userId, locationId) {
      const { data, error } = await db
        .from("media_locations")
        .select(LOCATION_COLUMNS)
        .eq("user_id", userId)
        .eq("id", locationId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findLocation", error);
      return (data as MediaLocationRow | null) ?? null;
    },

    async approveLocationReference(userId, locationId, assetId) {
      const { data, error } = await db
        .from("media_locations")
        .update({ approved_asset_id: assetId })
        .eq("user_id", userId)
        .eq("id", locationId)
        .select(LOCATION_COLUMNS);
      if (error) fail("approveLocationReference", error);
      return (data?.[0] as MediaLocationRow | undefined) ?? null;
    },

    // ---------------------------------------------------------------- shots

    async findEpisodeVersion(userId, versionId) {
      const { data: version, error } = await db
        .from("episode_versions")
        .select("id, episode_id, status, kind, content")
        .eq("user_id", userId)
        .eq("id", versionId)
        .maybeSingle();
      if (error) fail("findEpisodeVersion", error);
      if (!version) return null;
      const { data: episode, error: episodeError } = await db
        .from("episodes")
        .select("story_id")
        .eq("user_id", userId)
        .eq("id", version.episode_id)
        .maybeSingle();
      if (episodeError) fail("findEpisodeVersion", episodeError);
      if (!episode) return null;
      return {
        id: version.id,
        episodeId: version.episode_id,
        storyId: episode.story_id,
        status: version.status,
        kind: version.kind,
        content: version.content,
      };
    },

    async listShots(userId, versionId) {
      const { data, error } = await db
        .from("media_shots")
        .select(SHOT_COLUMNS)
        .eq("user_id", userId)
        .eq("episode_version_id", versionId)
        .order("scene_number", { ascending: true })
        .order("position", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(MEDIA_LIMITS.shotsPerVersion)
        .abortSignal(fresh());
      if (error) fail("listShots", error);
      return (data as MediaShotRow[] | null) ?? [];
    },

    async insertShot(shot) {
      const { data, error } = await db
        .from("media_shots")
        .insert({
          user_id: shot.userId,
          story_id: shot.storyId,
          episode_id: shot.episodeId,
          episode_version_id: shot.episodeVersionId,
          scene_number: shot.sceneNumber,
          position: shot.position,
          prompt: shot.prompt,
          duration_seconds: shot.durationSeconds,
          audio_mode: shot.audioMode,
          location_id: shot.locationId ?? null,
        })
        .select(SHOT_COLUMNS)
        .single();
      if (error) fail("insertShot", error);
      return data as MediaShotRow;
    },

    async addShotCharacters(userId, shotId, characterIds) {
      if (characterIds.length === 0) return;
      // One row at a time, in order: the order is the reference images' order.
      for (const characterId of characterIds) {
        const { error } = await db.from("media_shot_characters").insert({ shot_id: shotId, character_id: characterId, user_id: userId });
        if (error) fail("addShotCharacters", error);
      }
    },

    async deleteShot(userId, shotId) {
      const { error } = await db.from("media_shots").delete().eq("user_id", userId).eq("id", shotId);
      if (error) fail("deleteShot", error);
    },

    async removeShot(userId, shotId) {
      const used = await count(
        "removeShot",
        db.from("media_jobs").select("id").eq("user_id", userId).eq("shot_id", shotId).limit(1).abortSignal(fresh()),
      );
      if (used > 0) return "in_use";
      const { data, error } = await db.from("media_shots").delete().eq("user_id", userId).eq("id", shotId).select("id");
      if (error) {
        // A job claimed since the check: the deferred key (media_jobs_shot_owner_fk) refuses the delete at commit.
        if (error.code === "23503" && error.message?.includes("media_jobs_shot_owner_fk")) return "in_use";
        fail("removeShot", error);
      }
      return changed(data) ? "removed" : "not_found";
    },

    async updateShot(userId, shotId, expectedRevision, direction) {
      const { data, error } = await db
        .from("media_shots")
        .update({
          prompt: direction.prompt,
          duration_seconds: direction.durationSeconds,
          audio_mode: direction.audioMode,
          ...(direction.locationId === undefined ? {} : { location_id: direction.locationId }),
        })
        .eq("user_id", userId)
        .eq("id", shotId)
        .eq("revision", expectedRevision)
        .select(SHOT_COLUMNS);
      if (error) fail("updateShot", error);
      return (data?.[0] as MediaShotRow | undefined) ?? null;
    },

    async approveKeyframe(userId, shotId, assetId) {
      const { data, error } = await db
        .from("media_shots")
        .update({ keyframe_asset_id: assetId })
        .eq("user_id", userId)
        .eq("id", shotId)
        .select(SHOT_COLUMNS);
      if (error) fail("approveKeyframe", error);
      return (data?.[0] as MediaShotRow | undefined) ?? null;
    },

    async selectTake(userId, shotId, assetId) {
      const { data, error } = await db
        .from("media_shots")
        .update({ selected_take_asset_id: assetId })
        .eq("user_id", userId)
        .eq("id", shotId)
        .select(SHOT_COLUMNS);
      if (error) fail("selectTake", error);
      return (data?.[0] as MediaShotRow | undefined) ?? null;
    },

    async findShot(userId, shotId) {
      const { data, error } = await db
        .from("media_shots")
        .select(SHOT_COLUMNS)
        .eq("user_id", userId)
        .eq("id", shotId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findShot", error);
      return (data as MediaShotRow | null) ?? null;
    },

    async findShotCharacterIds(userId, shotId) {
      const { data, error } = await db
        .from("media_shot_characters")
        .select("character_id")
        .eq("user_id", userId)
        .eq("shot_id", shotId)
        .order("character_id", { ascending: true })
        .abortSignal(fresh());
      if (error) fail("findShotCharacterIds", error);
      return (data ?? []).map((row) => row.character_id);
    },

    // ---------------------------------------------------------------- assets

    async findAsset(userId, assetId) {
      const { data, error } = await db
        .from("media_assets")
        .select(ASSET_COLUMNS)
        .eq("user_id", userId)
        .eq("id", assetId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findAsset", error);
      return (data as MediaAssetRow | null) ?? null;
    },

    async findAssetById(assetId) {
      const { data, error } = await db
        .from("media_assets")
        .select(ASSET_COLUMNS)
        .eq("id", assetId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findAssetById", error);
      return (data as MediaAssetRow | null) ?? null;
    },

    async insertAsset(asset) {
      const { error } = await db.from("media_assets").insert({
        id: asset.id,
        user_id: asset.userId,
        story_id: asset.storyId,
        kind: asset.kind,
        character_id: asset.characterId,
        shot_id: asset.shotId,
        location_id: asset.locationId,
        job_id: asset.jobId,
        bucket: asset.bucket,
        path: asset.path,
        mime: asset.mime,
        byte_size: asset.byteSize,
        width: asset.width,
        height: asset.height,
        duration_ms: asset.durationMs,
        video_codec: asset.videoCodec,
        has_audio: asset.hasAudio,
        sha256: asset.sha256,
        provider: asset.provider,
        model: asset.model,
      });
      if (error) {
        if (error.code === "23505" && error.message?.includes("media_assets_pkey")) return "exists";
        fail("insertAsset", error);
      }
      return "inserted";
    },

    async deleteAsset(assetId) {
      const { error } = await db.from("media_assets").delete().eq("id", assetId);
      if (error) fail("deleteAsset", error);
    },

    // ---------------------------------------------------------------- jobs: start, cancel, settle

    async findJobByRequest(userId, requestId) {
      const { data, error } = await db
        .from("media_jobs")
        .select(JOB_COLUMNS)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findJobByRequest", error);
      return (data as MediaJobRow | null) ?? null;
    },

    async findJob(userId, jobId) {
      const { data, error } = await db
        .from("media_jobs")
        .select(JOB_COLUMNS)
        .eq("user_id", userId)
        .eq("id", jobId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findJob", error);
      return (data as MediaJobRow | null) ?? null;
    },

    async getJob(jobId) {
      const { data, error } = await db.from("media_jobs").select(JOB_COLUMNS).eq("id", jobId).abortSignal(fresh()).maybeSingle();
      if (error) fail("getJob", error);
      return (data as MediaJobRow | null) ?? null;
    },

    async findJobByTask(provider, taskId) {
      const { data, error } = await db
        .from("media_jobs")
        .select(JOB_COLUMNS)
        .eq("provider", provider)
        .eq("provider_task_id", taskId)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findJobByTask", error);
      return (data as MediaJobRow | null) ?? null;
    },

    async countActiveJobs(userId, cap) {
      return count(
        "countActiveJobs",
        db
          .from("media_jobs")
          .select("id")
          .eq("user_id", userId)
          .in("status", [...ACTIVE_JOB_STATUSES])
          .limit(cap)
          .abortSignal(fresh()),
      );
    },

    async countSubjectJobs(kind, subjectId, cap) {
      const subject = SUBJECT_COLUMN[kind];
      const [active, kept] = await Promise.all([
        db
          .from("media_jobs")
          .select("id")
          .eq("kind", kind)
          .eq(subject, subjectId)
          .in("status", [...ACTIVE_JOB_STATUSES])
          .limit(cap)
          .abortSignal(fresh()),
        // A job's file has the job's id (asset id = job id); one still being stored belongs to an active job: counted once.
        db
          .from("media_assets")
          .select("job_id")
          .eq("kind", kind)
          .eq(subject, subjectId)
          .eq("status", "ready")
          .not("job_id", "is", null)
          .limit(cap)
          .abortSignal(fresh()),
      ]);
      if (active.error) fail("countSubjectJobs", active.error);
      if (kept.error) fail("countSubjectJobs", kept.error);
      const jobs = new Set<string>();
      for (const row of active.data ?? []) jobs.add(row.id);
      for (const row of kept.data ?? []) if (row.job_id) jobs.add(row.job_id);
      return Math.min(cap, jobs.size);
    },

    async claimJob(job) {
      const { data, error } = await db
        .from("media_jobs")
        .upsert(
          {
            user_id: job.userId,
            request_id: job.requestId,
            kind: job.kind,
            character_id: job.characterId,
            shot_id: job.shotId,
            location_id: job.locationId,
            credits_charged: job.creditsCharged,
            estimate_usd_micros: job.estimateUsdMicros,
            provider: job.provider,
            model: job.model,
            price_version: job.priceVersion,
            input: job.input as NonNullable<Json>,
          },
          { onConflict: "user_id,request_id", ignoreDuplicates: true },
        )
        .select(JOB_COLUMNS);
      if (error) {
        if (error.code === "23505" && error.message?.includes("media_jobs_one_active_idx")) return SUBJECT_BUSY;
        if (error.code === "P0001" && error.hint === "media_story_in_flight") return STORY_BUSY;
        fail("claimJob", error);
      }
      return (data?.[0] as MediaJobRow | undefined) ?? null;
    },

    async deleteClaim(jobId) {
      const { error } = await db.from("media_jobs").delete().eq("id", jobId).eq("status", "claimed");
      if (error) fail("deleteClaim", error);
    },

    async markQueued(jobId) {
      const { data, error } = await db
        .from("media_jobs")
        .update({ status: "queued" })
        .eq("id", jobId)
        .eq("status", "claimed")
        .select("id");
      if (error) fail("markQueued", error);
      return changed(data);
    },

    async reserveSpend(jobId, userId, estimateMicros, caps) {
      const { data, error } = await db.rpc("media_reserve_spend", {
        p_job_id: jobId,
        p_user_id: userId,
        p_estimate_micros: estimateMicros,
        p_user_day_cap: caps.userDayMicros,
        p_user_month_cap: caps.userMonthMicros,
        p_global_day_cap: caps.globalDayMicros,
        p_global_month_cap: caps.globalMonthMicros,
      });
      if (error) fail("reserveSpend", error);
      // Anything but an explicit true refuses.
      return data === true;
    },

    async extendSpend(jobId, userId, totalMicros, caps) {
      const { data, error } = await db.rpc("media_extend_spend", {
        p_job_id: jobId,
        p_user_id: userId,
        p_total_micros: totalMicros,
        p_user_day_cap: caps.userDayMicros,
        p_user_month_cap: caps.userMonthMicros,
        p_global_day_cap: caps.globalDayMicros,
        p_global_month_cap: caps.globalMonthMicros,
      });
      if (error) fail("extendSpend", error);
      // Anything but an explicit true refuses.
      return data === true;
    },

    async finalizeSpend(jobId, actualMicros, release) {
      const { error } = await db.rpc("media_finalize_spend", {
        p_job_id: jobId,
        // The generated type has no null; the function takes one (a release records no cost).
        p_actual_micros: actualMicros as number,
        p_release: release,
      });
      if (error) fail("finalizeSpend", error);
    },

    async findUnsettled(userId, claimedBefore) {
      const { data, error } = await db
        .from("media_jobs")
        .select(JOB_COLUMNS)
        .eq("user_id", userId)
        .or(
          `and(status.eq.claimed,created_at.lt.${claimedBefore.toISOString()}),and(status.in.(failed,cancelled),credits_refunded.eq.false)`,
        )
        .order("created_at", { ascending: true })
        .limit(20)
        .abortSignal(fresh());
      if (error) fail("findUnsettled", error);
      return (data as MediaJobRow[] | null) ?? [];
    },

    unleased(jobId, from, options = {}) {
      return settlementStore(jobId, (query) => {
        let guarded = query.in("status", [...from]);
        if (options.unsubmitted) guarded = guarded.is("submitted_at", null);
        if (options.uncalled) guarded = guarded.eq("attempts", 0);
        return guarded;
      });
    },

    forLease(jobId, token) {
      return settlementStore(jobId, (query) => query.in("status", [...WORKER_STATUSES]).eq("lease_owner", token));
    },

    // ---------------------------------------------------------------- jobs: worker

    async claimJobs(workerId, limit, leaseSeconds, slots) {
      const { data, error } = await db.rpc("media_claim_jobs", {
        p_worker: workerId,
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
        p_slots: slots as Json,
      });
      if (error) fail("claimJobs", error);
      return (data as MediaJobRow[] | null) ?? [];
    },

    async updateLeased(jobId, token, from, patch) {
      const { data, error } = await db
        .from("media_jobs")
        .update(patch)
        .eq("id", jobId)
        .eq("lease_owner", token)
        .in("status", [...from])
        .select("id");
      if (error) fail("updateLeased", error);
      return changed(data);
    },

    async markCompleted(jobId, token, from, result) {
      const { data, error } = await db
        .from("media_jobs")
        .update({
          status: "completed",
          output_asset_id: result.outputAssetId,
          ...(result.actualUsdMicros === null ? {} : { actual_usd_micros: result.actualUsdMicros }),
        })
        .eq("id", jobId)
        .eq("lease_owner", token)
        .in("status", [...from])
        .select("id");
      if (error) fail("markCompleted", error);
      return changed(data);
    },

    async recordActualCost(jobId, actualMicros) {
      const { error } = await db
        .from("media_jobs")
        .update({ actual_usd_micros: actualMicros })
        .eq("id", jobId)
        .in("status", ["completed", "failed", "cancelled"])
        .is("actual_usd_micros", null);
      if (error) fail("recordActualCost", error);
    },

    async wakeJob(jobId, now) {
      const { data, error } = await db
        .from("media_jobs")
        .update({ next_run_at: now.toISOString() })
        .eq("id", jobId)
        .in("status", ["queued", "provider_processing", "reconciling"])
        .is("lease_owner", null)
        .select("id");
      if (error) fail("wakeJob", error);
      return changed(data);
    },

    async listTombstones(limit) {
      const { data, error } = await db
        .from("media_storage_tombstones")
        .select("id, bucket, path, attempts")
        .order("attempts", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(limit)
        .abortSignal(fresh());
      if (error) fail("listTombstones", error);
      return (data as MediaTombstoneRow[] | null) ?? [];
    },

    async addTombstone(bucket, path) {
      const { error } = await db
        .from("media_storage_tombstones")
        .upsert({ bucket, path }, { onConflict: "bucket,path", ignoreDuplicates: true });
      if (error) fail("addTombstone", error);
    },

    async deleteTombstones(ids) {
      if (ids.length === 0) return;
      const { error } = await db.from("media_storage_tombstones").delete().in("id", ids);
      if (error) fail("deleteTombstones", error);
    },

    async bumpTombstones(ids) {
      // Rare (storage outages): one small update per tombstone.
      for (const id of ids) {
        const { data, error } = await db.from("media_storage_tombstones").select("attempts").eq("id", id).maybeSingle();
        if (error) fail("bumpTombstones", error);
        if (!data) continue;
        const { error: updateError } = await db
          .from("media_storage_tombstones")
          .update({ attempts: data.attempts + 1 })
          .eq("id", id)
          .eq("attempts", data.attempts);
        if (updateError) fail("bumpTombstones", updateError);
      }
    },
  };
}

let defaultRepository: MediaRepository | null = null;

/** The production media repository (service-role client), shared by the media service, quota and worker. */
export function getMediaRepository(): MediaRepository {
  if (!defaultRepository) defaultRepository = createMediaRepository(createAdminClient());
  return defaultRepository;
}

// ---------------------------------------------------------------- retention

/** The cutoffs of the two retention rules (lib/media/retention.ts); null turns a rule off. */
export type MediaRetentionCutoffs = { unapprovedBefore: Date | null; approvedBefore: Date | null };

/** Ready assets a retention call marked deleted, per rule. */
export type MediaRetentionMarked = { unapproved: number; approved: number };

/**
 * Retention's only database call (P1.4, decision record D-18), kept apart
 * from MediaRepository: the service and the worker never delete by age (the
 * maintenance sweep builds it over its service-role client).
 * media_retention_sweep (security definer, service role) marks at most
 * `limit` ready assets older than the cutoffs deleted — which tombstones
 * their files and clears the pointers to them — skipping files of active
 * jobs; it never changes a job or the ledger, and refuses (throws here)
 * cutoffs younger than 7 days or a limit outside 1–500. Throws on any error.
 */
export type MediaRetentionStore = {
  markExpiredAssets(cutoffs: MediaRetentionCutoffs, limit: number): Promise<MediaRetentionMarked>;
};

export function createMediaRetentionStore(db: SupabaseClient<Database>): MediaRetentionStore {
  return {
    async markExpiredAssets(cutoffs, limit) {
      const { data, error } = await db.rpc("media_retention_sweep", {
        // The generated types have no null; the function takes one (that rule is off).
        p_unapproved_before: (cutoffs.unapprovedBefore?.toISOString() ?? null) as string,
        p_approved_before: (cutoffs.approvedBefore?.toISOString() ?? null) as string,
        p_limit: limit,
      });
      if (error) {
        const failure = error as DbError;
        throw repositoryError(
          `media repository markExpiredAssets failed: ${failure.code ?? ""} ${failure.message ?? ""}`.trim(),
          failure.code,
        );
      }
      const row = Array.isArray(data) ? data[0] : undefined;
      if (!row || !Number.isSafeInteger(row.unapproved) || !Number.isSafeInteger(row.approved)) {
        throw new Error("media repository markExpiredAssets: no counts returned");
      }
      return { unapproved: row.unapproved, approved: row.approved };
    },
  };
}
