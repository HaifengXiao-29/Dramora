/**
 * An in-memory MediaRepository that enforces what the media migration
 * enforces (supabase/migrations/*_media.sql), so the media service and worker
 * are tested against the database's rules, not a permissive stub:
 *
 *   - jobs start claimed; unique (user, request id); at most
 *     MEDIA_LIMITS.inFlightPerStory jobs in progress per story (any kinds
 *     together; a retried request id is never refused by it —
 *     media_jobs_story_in_flight); one active job per (kind, subject); legal
 *     transitions only; settled jobs frozen except the
 *     refund flag, the actual cost and a cleared output; a provider task id
 *     is set once and a job with one is never queued again; completing needs
 *     a ready asset of the job; only claims can be deleted (their spend
 *     reservation is released);
 *   - media_claim_jobs: due jobs, free or expired leases, provider slots for
 *     queued clips; media_reserve_spend / media_finalize_spend semantics;
 *   - assets: unique id and path, the producing job must match and still be
 *     able to produce a result (active, or EXPIRED for a late result);
 *     deleting one leaves a tombstone and clears the pointers to it; a job
 *     that ends failed or cancelled (not EXPIRED) has its ready assets marked
 *     deleted (media_jobs_drop_unsettled_output);
 *   - media_claim_jobs: a queued clip of a provider that isn't listed in the
 *     slots is leased without a slot check (the worker settles it);
 *   - characters (media_characters_guard): a new approved reference must be
 *     a ready character_reference asset of that character (hint
 *     media_asset_pointer); a profile save is a compare-and-swap on its
 *     revision;
 *   - locations (media_locations_guard, R-15 phase 3): a new approved
 *     reference must be a ready location_reference asset of that location
 *     (hint media_asset_pointer); approving doesn't change its revision; a
 *     location job counts toward its story's in-flight limit;
 *   - shots (media_shots_guard): the revision starts at 1 and moves on once
 *     per update that changes the prompt, duration or audio mode (a writer
 *     can't set it); an edit is a compare-and-swap on it; a new keyframe /
 *     selected take must be a ready keyframe / clip asset of that shot
 *     (hint media_asset_pointer); a shot with jobs (any status) can't be
 *     removed (media_jobs_shot_owner_fk);
 *   - media_access: a user has access only with a row (grantAccess), and is
 *     a video tester only when that row says so (grantVideoTester);
 *   - guarded writes filter exactly as the Supabase repository does (status
 *     and lease owner).
 *
 * Failure injection: `failNext(method)` makes the next call(s) throw before
 * doing anything; `loseNext(method)` applies the call, then throws (its
 * answer was lost). Every call is recorded in `calls`.
 */
import { randomUUID } from "node:crypto";

import { repositoryError, type RunFailure, type SettlementStore } from "@/lib/ai/paid-operation";
import { MEDIA_LIMITS, type MediaJobKind } from "@/lib/config/media";
import { isRetryableMediaFailure } from "@/lib/media/errors";
import {
  ACTIVE_JOB_STATUSES,
  MediaRuleError,
  STORY_BUSY,
  SUBJECT_BUSY,
  type EpisodeVersionForShot,
  type MediaAccess,
  type MediaAssetRow,
  type MediaCharacterRow,
  type MediaJobPatch,
  type MediaJobRow,
  type MediaJobStatus,
  type MediaLocationRow,
  type MediaRepository,
  type MediaShotDirection,
  type MediaShotRow,
  type MediaSpendCapsMicros,
  type MediaTombstoneRow,
  type NewMediaAsset,
  type NewMediaJob,
  type ShotRemoval,
  type WorkerJobStatus,
} from "@/lib/media/repository";
import type { CreditOperationResult } from "@/lib/credits/types";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { Json } from "@/types/database";

const SETTLED: readonly MediaJobStatus[] = ["completed", "failed", "cancelled"];
const RUNNABLE: readonly MediaJobStatus[] = ["queued", "provider_processing", "reconciling"];
const ACTIVE: readonly MediaJobStatus[] = ACTIVE_JOB_STATUSES;

const LEGAL: Record<string, readonly MediaJobStatus[]> = {
  claimed: ["queued", "failed", "cancelled"],
  queued: ["running", "cancelled", "failed"],
  running: ["queued", "provider_processing", "reconciling", "completed", "failed"],
  provider_processing: ["reconciling", "completed", "failed"],
  reconciling: ["provider_processing", "queued", "completed", "failed"],
};

type Reservation = {
  job_id: string;
  user_id: string;
  day: string;
  month: string;
  estimate_micros: number;
  actual_micros: number | null;
  released_at: string | null;
};

type StoredVersion = EpisodeVersionForShot & { userId: string };

/** A database error as the Supabase repository would report it. */
function dbError(operation: string, code: string, message: string): Error {
  return repositoryError(`media repository ${operation} failed: ${code} ${message}`, code);
}

const clone = <T>(value: T): T => structuredClone(value);

type Subject = { character_id: string | null; shot_id: string | null; location_id: string | null };

/** coalesce(character_id, shot_id, location_id): the key of media_jobs_one_active_idx. */
const subjectOf = (row: Subject): string | null => row.character_id ?? row.shot_id ?? row.location_id;

export class FakeMediaRepository implements MediaRepository {
  readonly characters = new Map<string, MediaCharacterRow>();
  readonly shots = new Map<string, MediaShotRow>();
  readonly locations = new Map<string, MediaLocationRow>();
  readonly shotCharacters: { shot_id: string; character_id: string; user_id: string }[] = [];
  readonly jobs = new Map<string, MediaJobRow>();
  readonly assets = new Map<string, MediaAssetRow>();
  readonly tombstones = new Map<string, MediaTombstoneRow>();
  readonly reservations = new Map<string, Reservation>();
  readonly versions = new Map<string, StoredVersion>();
  /** media_access: the invited users' rows. */
  readonly access = new Map<string, MediaAccess>();
  readonly calls: { method: string; args: unknown[] }[] = [];
  private failures = new Map<string, { mode: "throw" | "lose"; times: number }[]>();

  constructor(private readonly now: () => Date) {}

  // ---------------------------------------------------------------- failure injection

  /** The next `times` calls of `method` throw without doing anything. */
  failNext(method: keyof MediaRepository | "markFailed" | "markRefunded", times = 1): this {
    this.failures.set(method, [...(this.failures.get(method) ?? []), { mode: "throw", times }]);
    return this;
  }

  /** The next `times` calls of `method` are applied, then throw (the answer is lost). */
  loseNext(method: keyof MediaRepository | "markFailed" | "markRefunded", times = 1): this {
    this.failures.set(method, [...(this.failures.get(method) ?? []), { mode: "lose", times }]);
    return this;
  }

  callsOf(method: string): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }

  private async run<T>(method: string, args: unknown[], apply: () => T): Promise<T> {
    this.calls.push({ method, args });
    // Let concurrent callers interleave between calls, as with a real database.
    await Promise.resolve();
    const queue = this.failures.get(method);
    const failure = queue?.[0];
    if (failure) {
      failure.times--;
      if (failure.times <= 0) queue.shift();
      if (failure.mode === "throw") throw dbError(method, "08006", "injected failure");
      apply();
      throw dbError(method, "08006", "injected failure after the write");
    }
    return apply();
  }

  private iso(offsetMs = 0): string {
    return new Date(this.now().getTime() + offsetMs).toISOString();
  }

  // ---------------------------------------------------------------- seeding

  seedVersion(version: { userId: string; storyId: string; episodeId?: string; status?: string; kind?: string; scenes?: number[] }): StoredVersion {
    const row: StoredVersion = {
      id: randomUUID(),
      userId: version.userId,
      episodeId: version.episodeId ?? randomUUID(),
      storyId: version.storyId,
      status: version.status ?? "completed",
      kind: version.kind ?? "episode",
      content: { scenes: (version.scenes ?? [1, 2, 3]).map((number) => ({ number })) },
    };
    this.versions.set(row.id, row);
    return row;
  }

  seedCharacter(character: {
    userId: string;
    storyId: string;
    name: string;
    appearance?: string;
    wardrobe?: string;
    consistentTraits?: string;
  }): MediaCharacterRow {
    const at = this.iso();
    const row: MediaCharacterRow = {
      id: randomUUID(),
      user_id: character.userId,
      story_id: character.storyId,
      name_key: character.name.trim().toLowerCase(),
      display_name: character.name,
      linked_story_version_id: null,
      appearance: character.appearance ?? "",
      wardrobe: character.wardrobe ?? "",
      consistent_traits: character.consistentTraits ?? "",
      approved_asset_id: null,
      profile_revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.characters.set(row.id, row);
    return clone(row);
  }

  /** A story's location (media_locations; its text belongs to the visual bible). */
  seedLocation(location: { userId: string; storyId: string; name?: string; description?: string; dayNotes?: string; nightNotes?: string }): MediaLocationRow {
    const at = this.iso();
    const row: MediaLocationRow = {
      id: randomUUID(),
      user_id: location.userId,
      story_id: location.storyId,
      name: location.name ?? "苏家宴会厅",
      description: location.description ?? "A grand banquet hall with crystal chandeliers and a long marble floor.",
      day_notes: location.dayNotes ?? "",
      night_notes: location.nightNotes ?? "",
      approved_asset_id: null,
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.locations.set(row.id, row);
    return clone(row);
  }

  /** Saves a location's text as the visual bible would (its revision moves on once). */
  editLocation(locationId: string, text: Partial<Pick<MediaLocationRow, "name" | "description" | "day_notes" | "night_notes">>): MediaLocationRow {
    const row = this.locations.get(locationId);
    if (!row) throw new Error("no location");
    Object.assign(row, text, { revision: row.revision + 1, updated_at: this.iso() });
    return clone(row);
  }

  /** Removes a location as the visual bible would; refused while it has jobs or a shot uses it (the deferred keys). */
  removeLocation(locationId: string): void {
    if ([...this.jobs.values()].some((job) => job.location_id === locationId)) throw new Error("media_jobs_location_owner_fk");
    if ([...this.shots.values()].some((shot) => shot.location_id === locationId)) throw new Error("media_shots_location_fk");
    this.locations.delete(locationId);
    for (const asset of [...this.assets.values()]) {
      if (asset.location_id !== locationId) continue;
      this.assets.delete(asset.id);
      this.putTombstone(asset.bucket, asset.path);
    }
  }

  seedShot(shot: {
    userId: string;
    storyId: string;
    version?: StoredVersion;
    sceneNumber?: number;
    prompt?: string;
    durationSeconds?: 5 | 8;
    audioMode?: "native" | "off";
    characterIds?: string[];
    locationId?: string | null;
  }): MediaShotRow {
    const version = shot.version ?? this.seedVersion({ userId: shot.userId, storyId: shot.storyId });
    const at = this.iso();
    const row: MediaShotRow = {
      id: randomUUID(),
      user_id: shot.userId,
      story_id: shot.storyId,
      episode_id: version.episodeId,
      episode_version_id: version.id,
      scene_number: shot.sceneNumber ?? 1,
      position: 0,
      prompt: shot.prompt ?? "She turns to the window as the rain starts.",
      duration_seconds: shot.durationSeconds ?? 5,
      audio_mode: shot.audioMode ?? "native",
      aspect: "9:16",
      resolution: "720p",
      keyframe_asset_id: null,
      selected_take_asset_id: null,
      location_id: shot.locationId ?? null,
      revision: 1,
      created_at: at,
      updated_at: at,
    };
    this.shots.set(row.id, row);
    for (const characterId of shot.characterIds ?? []) {
      this.shotCharacters.push({ shot_id: row.id, character_id: characterId, user_id: shot.userId });
    }
    return clone(row);
  }

  /** A ready asset with no producing job (e.g. an approved reference made earlier). */
  seedAsset(asset: {
    userId: string;
    storyId: string;
    kind: MediaJobKind;
    characterId?: string | null;
    shotId?: string | null;
    locationId?: string | null;
    path?: string;
    mime?: string;
    byteSize?: number;
  }): MediaAssetRow {
    const id = randomUUID();
    const video = asset.kind === "video_clip";
    const row: MediaAssetRow = {
      id,
      user_id: asset.userId,
      story_id: asset.storyId,
      kind: asset.kind,
      character_id: asset.characterId ?? null,
      shot_id: asset.shotId ?? null,
      location_id: asset.locationId ?? null,
      job_id: null,
      bucket: "media",
      path: asset.path ?? `${asset.userId}/${asset.storyId}/${id}.${video ? "mp4" : "png"}`,
      mime: asset.mime ?? (video ? "video/mp4" : "image/png"),
      byte_size: asset.byteSize ?? 1000,
      width: 768,
      height: 1376,
      duration_ms: video ? 5000 : null,
      video_codec: video ? "avc1" : null,
      has_audio: video ? true : null,
      sha256: "0".repeat(64),
      provider: null,
      model: null,
      status: "ready",
      created_at: this.iso(),
    };
    this.assets.set(id, row);
    return clone(row);
  }

  /** Sets the approved reference directly, WITHOUT the database's pointer rule (for seeding states the rule would refuse). */
  setApprovedReference(characterId: string, assetId: string | null): void {
    const character = this.characters.get(characterId);
    if (!character) throw new Error("no character");
    character.approved_asset_id = assetId;
  }

  /** A media_access row for each user (invited; a video tester only if the row already said so). */
  grantAccess(...userIds: string[]): this {
    for (const userId of userIds) this.access.set(userId, this.access.get(userId) ?? { videoTester: false });
    return this;
  }

  /** Removes the users' media_access rows. */
  revokeAccess(...userIds: string[]): this {
    for (const userId of userIds) this.access.delete(userId);
    return this;
  }

  /** Makes invited users video testers (media_access.video_tester; their rows must exist, like an UPDATE). */
  grantVideoTester(...userIds: string[]): this {
    for (const userId of userIds) {
      const row = this.access.get(userId);
      if (row) row.videoTester = true;
    }
    return this;
  }

  /** Clears the users' video tester flags (they stay invited). */
  revokeVideoTester(...userIds: string[]): this {
    for (const userId of userIds) {
      const row = this.access.get(userId);
      if (row) row.videoTester = false;
    }
    return this;
  }

  /** Sets the approved keyframe directly, WITHOUT the database's pointer rule (for seeding states the rule would refuse). */
  setKeyframe(shotId: string, assetId: string | null): void {
    const shot = this.shots.get(shotId);
    if (!shot) throw new Error("no shot");
    shot.keyframe_asset_id = assetId;
  }

  /** Edits a shot's direction directly as the database would (the revision moves on when it changes). */
  editShot(shotId: string, direction: Partial<MediaShotDirection>): MediaShotRow {
    const shot = this.shots.get(shotId);
    if (!shot) throw new Error("no shot");
    this.applyShot(shot, {
      prompt: direction.prompt ?? shot.prompt,
      duration_seconds: direction.durationSeconds ?? shot.duration_seconds,
      audio_mode: direction.audioMode ?? shot.audio_mode,
      location_id: direction.locationId === undefined ? shot.location_id : direction.locationId,
    });
    return clone(shot);
  }

  /** media_shots_guard on an update: the revision is the database's (bumped once when the direction changes). */
  private applyShot(shot: MediaShotRow, patch: Partial<Pick<MediaShotRow, "prompt" | "duration_seconds" | "audio_mode" | "location_id">>): void {
    const next = { ...shot, ...patch };
    const changed =
      next.prompt !== shot.prompt ||
      next.duration_seconds !== shot.duration_seconds ||
      next.audio_mode !== shot.audio_mode ||
      next.location_id !== shot.location_id;
    // media_shots_location_fk: a location of the shot's story.
    if (next.location_id !== null && this.locations.get(next.location_id)?.story_id !== shot.story_id) {
      throw dbError("updateShot", "23503", "media_shots_location_fk");
    }
    // CHECK constraints the edit must pass (media_shots).
    if (next.prompt.length < 1 || next.prompt.length > 2000 || next.prompt.trim() === "") throw dbError("updateShot", "23514", "prompt");
    if (next.duration_seconds !== 5 && next.duration_seconds !== 8) throw dbError("updateShot", "23514", "duration_seconds");
    if (next.audio_mode !== "native" && next.audio_mode !== "off") throw dbError("updateShot", "23514", "audio_mode");
    Object.assign(shot, patch, { revision: changed ? shot.revision + 1 : shot.revision, updated_at: this.iso() });
  }

  /** media_shots_guard's pointer rule: a new pointer must be a ready asset of this shot of the right kind. */
  private setShotPointer(
    operation: "approveKeyframe" | "selectTake",
    userId: string,
    shotId: string,
    assetId: string | null,
  ): MediaShotRow | null {
    const shot = this.shots.get(shotId);
    if (!shot || shot.user_id !== userId) return null;
    const column = operation === "approveKeyframe" ? "keyframe_asset_id" : "selected_take_asset_id";
    const kind = operation === "approveKeyframe" ? "keyframe" : "video_clip";
    if (assetId !== null && assetId !== shot[column]) {
      const asset = this.assets.get(assetId);
      if (!asset || asset.shot_id !== shot.id || asset.kind !== kind || asset.status !== "ready") {
        throw new MediaRuleError(operation, "media_asset_pointer");
      }
    }
    Object.assign(shot, { [column]: assetId, updated_at: this.iso() });
    return clone(shot);
  }

  job(id: string): MediaJobRow {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`no job ${id}`);
    return clone(job);
  }

  /** Expires a job's lease now (its worker "died"). */
  expireLease(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`no job ${jobId}`);
    if (job.lease_owner) job.lease_expires_at = this.iso(-1);
  }

  // ---------------------------------------------------------------- the job guard (media_jobs_guard)

  private applyJob(operation: string, old: MediaJobRow, patch: Partial<MediaJobRow>): MediaJobRow {
    const next: MediaJobRow = { ...old, ...patch };
    if (old.provider_task_id !== null && next.provider_task_id !== old.provider_task_id) {
      throw new MediaRuleError(operation, "media_job_immutable");
    }
    if (SETTLED.includes(old.status)) {
      const free = new Set(["credits_refunded", "actual_usd_micros", "output_asset_id", "updated_at"]);
      for (const key of Object.keys(next) as (keyof MediaJobRow)[]) {
        if (!free.has(key) && JSON.stringify(next[key]) !== JSON.stringify(old[key])) throw new MediaRuleError(operation, "media_job_settled");
      }
      if (old.credits_refunded && !next.credits_refunded) throw new MediaRuleError(operation, "media_job_settled");
      if (next.output_asset_id !== null && next.output_asset_id !== old.output_asset_id) throw new MediaRuleError(operation, "media_job_settled");
      if (old.actual_usd_micros !== null && next.actual_usd_micros === null) throw new MediaRuleError(operation, "media_job_settled");
      next.updated_at = this.iso();
      return next;
    }
    if (next.status !== old.status && !LEGAL[old.status]?.includes(next.status)) {
      throw new MediaRuleError(operation, "media_job_transition");
    }
    if (next.status === "queued" && next.provider_task_id !== null) throw new MediaRuleError(operation, "media_job_transition");
    if (next.lease_owner === null) next.lease_expires_at = null;
    if (SETTLED.includes(next.status)) {
      next.lease_owner = null;
      next.lease_expires_at = null;
      next.next_run_at = null;
      next.completed_at = next.completed_at ?? this.iso();
      if (next.status === "completed") {
        const asset = next.output_asset_id ? this.assets.get(next.output_asset_id) : undefined;
        if (!asset || asset.job_id !== next.id || asset.status !== "ready") throw new MediaRuleError(operation, "media_job_output");
        next.error_code = null;
        next.error_retryable = null;
      } else if (next.status === "cancelled") {
        next.error_code = "CANCELLED";
      }
    } else if (RUNNABLE.includes(next.status)) {
      next.next_run_at = next.next_run_at ?? this.iso();
    }
    // CHECK constraints.
    if (next.status === "failed" && !next.error_code) throw dbError(operation, "23514", "media_jobs_failed_has_error");
    if ((next.status === "cancelled") !== (next.error_code === "CANCELLED")) throw dbError(operation, "23514", "media_jobs_cancelled_error");
    if (next.credits_refunded && next.status !== "failed" && next.status !== "cancelled") throw dbError(operation, "23514", "refund_after_failure");
    if (next.output_asset_id !== null && next.status !== "completed") throw dbError(operation, "23514", "output_on_success");
    if (next.status === "provider_processing" && next.provider_task_id === null) throw dbError(operation, "23514", "processing_has_task");
    if (next.provider_task_id !== null) {
      for (const other of this.jobs.values()) {
        if (other.id !== next.id && other.provider === next.provider && other.provider_task_id === next.provider_task_id) {
          throw dbError(operation, "23505", "media_jobs_provider_task_unique");
        }
      }
    }
    next.updated_at = this.iso();
    return next;
  }

  private writeJob(operation: string, id: string, guard: (job: MediaJobRow) => boolean, patch: Partial<MediaJobRow>): boolean {
    const old = this.jobs.get(id);
    if (!old || !guard(old)) return false;
    const next = this.applyJob(operation, old, patch);
    this.jobs.set(id, next);
    // media_jobs_drop_unsettled_output: a job that ends failed or cancelled (not EXPIRED) keeps no result.
    if (old.status !== next.status && (next.status === "failed" || next.status === "cancelled") && next.error_code !== "EXPIRED") {
      for (const asset of this.assets.values()) {
        if (asset.job_id === id && asset.status === "ready") this.softDeleteAsset(asset);
      }
    }
    return true;
  }

  /** ready → deleted (media_assets_tombstone): a tombstone for its file, and every pointer to it cleared. */
  private softDeleteAsset(asset: MediaAssetRow): void {
    asset.status = "deleted";
    this.putTombstone(asset.bucket, asset.path);
    this.clearPointers(asset.id);
  }

  private clearPointers(assetId: string): void {
    for (const character of this.characters.values()) if (character.approved_asset_id === assetId) character.approved_asset_id = null;
    for (const location of this.locations.values()) if (location.approved_asset_id === assetId) location.approved_asset_id = null;
    for (const shot of this.shots.values()) {
      if (shot.keyframe_asset_id === assetId) shot.keyframe_asset_id = null;
      if (shot.selected_take_asset_id === assetId) shot.selected_take_asset_id = null;
    }
  }

  // ---------------------------------------------------------------- access

  getMediaAccess(userId: string) {
    return this.run("getMediaAccess", [userId], () => {
      const row = this.access.get(userId);
      return row ? { ...row } : null;
    });
  }

  // ---------------------------------------------------------------- characters

  listCharacters(userId: string, storyId: string) {
    return this.run("listCharacters", [userId, storyId], () =>
      [...this.characters.values()].filter((c) => c.user_id === userId && c.story_id === storyId).map(clone),
    );
  }

  findCharacter(userId: string, characterId: string) {
    return this.run("findCharacter", [userId, characterId], () => {
      const row = this.characters.get(characterId);
      return row && row.user_id === userId ? clone(row) : null;
    });
  }

  findCharacters(userId: string, characterIds: string[]) {
    return this.run("findCharacters", [userId, characterIds], () =>
      characterIds.map((id) => this.characters.get(id)).filter((c): c is MediaCharacterRow => !!c && c.user_id === userId).map(clone),
    );
  }

  insertCharacter(input: { userId: string; storyId: string; displayName: string; linkedStoryVersionId: string | null }) {
    return this.run("insertCharacter", [input], () => {
      const key = input.displayName.trim().toLowerCase();
      if ([...this.characters.values()].some((c) => c.story_id === input.storyId && c.name_key === key)) return null;
      const row = this.seedCharacter({ userId: input.userId, storyId: input.storyId, name: input.displayName });
      const stored = this.characters.get(row.id) as MediaCharacterRow;
      stored.linked_story_version_id = input.linkedStoryVersionId;
      return clone(stored);
    });
  }

  updateCharacterProfile(
    userId: string,
    characterId: string,
    expectedRevision: number,
    profile: { appearance: string; wardrobe: string; consistentTraits: string },
  ) {
    return this.run("updateCharacterProfile", [userId, characterId, expectedRevision, profile], () => {
      const row = this.characters.get(characterId);
      if (!row || row.user_id !== userId || row.profile_revision !== expectedRevision) return null;
      Object.assign(row, {
        appearance: profile.appearance,
        wardrobe: profile.wardrobe,
        consistent_traits: profile.consistentTraits,
        profile_revision: expectedRevision + 1,
        updated_at: this.iso(),
      });
      return clone(row);
    });
  }

  approveReference(userId: string, characterId: string, assetId: string | null) {
    return this.run("approveReference", [userId, characterId, assetId], () => {
      const row = this.characters.get(characterId);
      if (!row || row.user_id !== userId) return null;
      // media_characters_guard: a new pointer must be a ready reference image of this character.
      if (assetId !== null && assetId !== row.approved_asset_id) {
        const asset = this.assets.get(assetId);
        if (!asset || asset.character_id !== row.id || asset.kind !== "character_reference" || asset.status !== "ready") {
          throw new MediaRuleError("approveReference", "media_asset_pointer");
        }
      }
      Object.assign(row, { approved_asset_id: assetId, updated_at: this.iso() });
      return clone(row);
    });
  }

  // ---------------------------------------------------------------- shots

  // ---------------------------------------------------------------- locations

  findLocation(userId: string, locationId: string) {
    return this.run("findLocation", [userId, locationId], () => {
      const row = this.locations.get(locationId);
      return row && row.user_id === userId ? clone(row) : null;
    });
  }

  approveLocationReference(userId: string, locationId: string, assetId: string | null) {
    return this.run("approveLocationReference", [userId, locationId, assetId], () => {
      const row = this.locations.get(locationId);
      if (!row || row.user_id !== userId) return null;
      if (assetId !== null && assetId !== row.approved_asset_id) {
        const asset = this.assets.get(assetId);
        if (!asset || asset.location_id !== row.id || asset.kind !== "location_reference" || asset.status !== "ready") {
          throw new MediaRuleError("approveLocationReference", "media_asset_pointer");
        }
      }
      // The revision moves only with the location's text.
      Object.assign(row, { approved_asset_id: assetId, updated_at: this.iso() });
      return clone(row);
    });
  }

  // ---------------------------------------------------------------- shots

  findEpisodeVersion(userId: string, versionId: string) {
    return this.run("findEpisodeVersion", [userId, versionId], () => {
      const version = this.versions.get(versionId);
      if (!version || version.userId !== userId) return null;
      const { userId: _owner, ...row } = version;
      void _owner;
      return clone(row);
    });
  }

  listShots(userId: string, versionId: string) {
    return this.run("listShots", [userId, versionId], () =>
      [...this.shots.values()]
        .filter((s) => s.user_id === userId && s.episode_version_id === versionId)
        .sort((a, b) => a.scene_number - b.scene_number || a.position - b.position || a.created_at.localeCompare(b.created_at))
        .slice(0, 60)
        .map(clone),
    );
  }

  insertShot(shot: Parameters<MediaRepository["insertShot"]>[0]) {
    return this.run("insertShot", [shot], () => {
      const version = this.versions.get(shot.episodeVersionId);
      if (
        !version ||
        version.status !== "completed" ||
        version.kind === "edit" ||
        version.userId !== shot.userId ||
        version.storyId !== shot.storyId ||
        version.episodeId !== shot.episodeId
      ) {
        throw new MediaRuleError("insertShot", "media_shot_version");
      }
      const scenes = (version.content as { scenes: { number: number }[] }).scenes;
      if (!scenes.some((scene) => scene.number === shot.sceneNumber)) throw new MediaRuleError("insertShot", "media_shot_scene");
      if ([...this.shots.values()].filter((s) => s.episode_version_id === shot.episodeVersionId).length >= 60) {
        throw new MediaRuleError("insertShot", "media_shot_limit");
      }
      const locationId = shot.locationId ?? null;
      if (locationId !== null && this.locations.get(locationId)?.story_id !== shot.storyId) {
        throw dbError("insertShot", "23503", "media_shots_location_fk");
      }
      const row = this.seedShot({
        userId: shot.userId,
        storyId: shot.storyId,
        version,
        sceneNumber: shot.sceneNumber,
        prompt: shot.prompt,
        durationSeconds: shot.durationSeconds as 5 | 8,
        audioMode: shot.audioMode,
        locationId,
      });
      (this.shots.get(row.id) as MediaShotRow).position = shot.position;
      return clone(this.shots.get(row.id) as MediaShotRow);
    });
  }

  addShotCharacters(userId: string, shotId: string, characterIds: string[]) {
    return this.run("addShotCharacters", [userId, shotId, characterIds], () => {
      for (const characterId of characterIds) {
        const shot = this.shots.get(shotId);
        const character = this.characters.get(characterId);
        if (!shot || !character || shot.user_id !== userId || character.user_id !== userId) throw dbError("addShotCharacters", "23503", "fk");
        if (shot.story_id !== character.story_id) throw new MediaRuleError("addShotCharacters", "media_shot_character_story");
        if (this.shotCharacters.filter((sc) => sc.shot_id === shotId).length >= 3) {
          throw new MediaRuleError("addShotCharacters", "media_shot_character_limit");
        }
        this.shotCharacters.push({ shot_id: shotId, character_id: characterId, user_id: userId });
      }
    });
  }

  deleteShot(userId: string, shotId: string) {
    return this.run("deleteShot", [userId, shotId], () => {
      this.dropShot("deleteShot", userId, shotId);
    });
  }

  /** Deletes the shot with its links and files (tombstoned); a shot with jobs is refused at commit (23503). */
  private dropShot(operation: string, userId: string, shotId: string): boolean {
    const shot = this.shots.get(shotId);
    if (!shot || shot.user_id !== userId) return false;
    if ([...this.jobs.values()].some((job) => job.shot_id === shotId)) throw dbError(operation, "23503", "media_jobs_shot_owner_fk");
    this.shots.delete(shotId);
    for (let i = this.shotCharacters.length - 1; i >= 0; i--) if (this.shotCharacters[i].shot_id === shotId) this.shotCharacters.splice(i, 1);
    for (const asset of [...this.assets.values()]) {
      if (asset.shot_id !== shotId) continue;
      this.assets.delete(asset.id);
      this.putTombstone(asset.bucket, asset.path);
    }
    return true;
  }

  removeShot(userId: string, shotId: string) {
    return this.run("removeShot", [userId, shotId], (): ShotRemoval => {
      const shot = this.shots.get(shotId);
      if (!shot || shot.user_id !== userId) return "not_found";
      if ([...this.jobs.values()].some((job) => job.shot_id === shotId)) return "in_use";
      return this.dropShot("removeShot", userId, shotId) ? "removed" : "not_found";
    });
  }

  updateShot(userId: string, shotId: string, expectedRevision: number, direction: MediaShotDirection) {
    return this.run("updateShot", [userId, shotId, expectedRevision, direction], () => {
      const shot = this.shots.get(shotId);
      if (!shot || shot.user_id !== userId || shot.revision !== expectedRevision) return null;
      this.applyShot(shot, {
        prompt: direction.prompt,
        duration_seconds: direction.durationSeconds,
        audio_mode: direction.audioMode,
        ...(direction.locationId === undefined ? {} : { location_id: direction.locationId }),
      });
      return clone(shot);
    });
  }

  approveKeyframe(userId: string, shotId: string, assetId: string | null) {
    return this.run("approveKeyframe", [userId, shotId, assetId], () => this.setShotPointer("approveKeyframe", userId, shotId, assetId));
  }

  selectTake(userId: string, shotId: string, assetId: string | null) {
    return this.run("selectTake", [userId, shotId, assetId], () => this.setShotPointer("selectTake", userId, shotId, assetId));
  }

  findShot(userId: string, shotId: string) {
    return this.run("findShot", [userId, shotId], () => {
      const row = this.shots.get(shotId);
      return row && row.user_id === userId ? clone(row) : null;
    });
  }

  findShotCharacterIds(userId: string, shotId: string) {
    return this.run("findShotCharacterIds", [userId, shotId], () =>
      this.shotCharacters
        .filter((sc) => sc.user_id === userId && sc.shot_id === shotId)
        .map((sc) => sc.character_id)
        .sort(),
    );
  }

  // ---------------------------------------------------------------- assets

  findAsset(userId: string, assetId: string) {
    return this.run("findAsset", [userId, assetId], () => {
      const row = this.assets.get(assetId);
      return row && row.user_id === userId ? clone(row) : null;
    });
  }

  findAssetById(assetId: string) {
    return this.run("findAssetById", [assetId], () => {
      const row = this.assets.get(assetId);
      return row ? clone(row) : null;
    });
  }

  insertAsset(asset: NewMediaAsset) {
    return this.run("insertAsset", [asset], (): "inserted" | "exists" => {
      if (this.assets.has(asset.id)) return "exists";
      if ([...this.assets.values()].some((row) => row.path === asset.path)) throw dbError("insertAsset", "23505", "media_assets_path_unique");
      const job = this.jobs.get(asset.jobId);
      if (
        !job ||
        job.user_id !== asset.userId ||
        job.kind !== asset.kind ||
        job.character_id !== asset.characterId ||
        job.shot_id !== asset.shotId ||
        job.location_id !== asset.locationId
      ) {
        throw new MediaRuleError("insertAsset", "media_asset_job");
      }
      if (!(ACTIVE.includes(job.status) || (job.status === "failed" && job.error_code === "EXPIRED"))) {
        throw new MediaRuleError("insertAsset", "media_asset_job_settled");
      }
      this.assets.set(asset.id, {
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
        status: "ready",
        created_at: this.iso(),
      });
      return "inserted";
    });
  }

  deleteAsset(assetId: string) {
    return this.run("deleteAsset", [assetId], () => {
      const asset = this.assets.get(assetId);
      if (!asset) return;
      this.assets.delete(assetId);
      this.putTombstone(asset.bucket, asset.path);
      this.clearPointers(assetId);
      for (const job of this.jobs.values()) if (job.output_asset_id === assetId) job.output_asset_id = null;
    });
  }

  private putTombstone(bucket: string, path: string): void {
    if ([...this.tombstones.values()].some((row) => row.bucket === bucket && row.path === path)) return;
    const id = randomUUID();
    this.tombstones.set(id, { id, bucket, path, attempts: 0 });
  }

  addTombstone(bucket: string, path: string) {
    return this.run("addTombstone", [bucket, path], () => this.putTombstone(bucket, path));
  }

  // ---------------------------------------------------------------- jobs: start, cancel, settle

  findJobByRequest(userId: string, requestId: string) {
    return this.run("findJobByRequest", [userId, requestId], () => {
      const row = [...this.jobs.values()].find((job) => job.user_id === userId && job.request_id === requestId);
      return row ? clone(row) : null;
    });
  }

  findJob(userId: string, jobId: string) {
    return this.run("findJob", [userId, jobId], () => {
      const row = this.jobs.get(jobId);
      return row && row.user_id === userId ? clone(row) : null;
    });
  }

  getJob(jobId: string) {
    return this.run("getJob", [jobId], () => {
      const row = this.jobs.get(jobId);
      return row ? clone(row) : null;
    });
  }

  findJobByTask(provider: string, taskId: string) {
    return this.run("findJobByTask", [provider, taskId], () => {
      const row = [...this.jobs.values()].find((job) => job.provider === provider && job.provider_task_id === taskId);
      return row ? clone(row) : null;
    });
  }

  countActiveJobs(userId: string, cap: number) {
    return this.run("countActiveJobs", [userId, cap], () =>
      Math.min(cap, [...this.jobs.values()].filter((job) => job.user_id === userId && ACTIVE.includes(job.status)).length),
    );
  }

  /** Unfinished jobs plus the ready files jobs produced (a job counted once), like the real repository. */
  countSubjectJobs(kind: MediaJobKind, subjectId: string, cap: number) {
    return this.run("countSubjectJobs", [kind, subjectId, cap], () => {
      const jobs = new Set<string>();
      for (const job of this.jobs.values()) {
        if (job.kind === kind && subjectOf(job) === subjectId && ACTIVE.includes(job.status)) jobs.add(job.id);
      }
      for (const asset of this.assets.values()) {
        if (asset.kind === kind && subjectOf(asset) === subjectId && asset.status === "ready" && asset.job_id) {
          jobs.add(asset.job_id);
        }
      }
      return Math.min(cap, jobs.size);
    });
  }

  /** The story of a job's subject (its character's, shot's or location's), or null when there is no such subject. */
  private storyOf(row: Subject): string | null {
    if (row.character_id) return this.characters.get(row.character_id)?.story_id ?? null;
    if (row.shot_id) return this.shots.get(row.shot_id)?.story_id ?? null;
    if (row.location_id) return this.locations.get(row.location_id)?.story_id ?? null;
    return null;
  }

  /** The owner of a job's subject, or undefined when there is no such subject. */
  private ownerOf(row: Subject): string | undefined {
    if (row.character_id) return this.characters.get(row.character_id)?.user_id;
    if (row.shot_id) return this.shots.get(row.shot_id)?.user_id;
    if (row.location_id) return this.locations.get(row.location_id)?.user_id;
    return undefined;
  }

  claimJob(job: NewMediaJob) {
    return this.run("claimJob", [job], (): MediaJobRow | null | typeof SUBJECT_BUSY | typeof STORY_BUSY => {
      const all = [...this.jobs.values()];
      if (all.some((row) => row.user_id === job.userId && row.request_id === job.requestId)) return null;
      // media_jobs_story_in_flight (BEFORE INSERT, so before the unique keys): the user's subject's story
      // may have at most MEDIA_LIMITS.inFlightPerStory jobs in progress.
      const subjectRow = { character_id: job.characterId, shot_id: job.shotId, location_id: job.locationId };
      const owner = this.ownerOf(subjectRow);
      const story = this.storyOf(subjectRow);
      if (story !== null && owner === job.userId) {
        const inStory = all.filter((row) => row.user_id === job.userId && ACTIVE.includes(row.status) && this.storyOf(row) === story);
        if (inStory.length >= MEDIA_LIMITS.inFlightPerStory) return STORY_BUSY;
      }
      // media_jobs_one_active_idx: (kind, coalesce(character_id, shot_id, location_id)).
      const subject = subjectOf(subjectRow);
      if (all.some((row) => row.kind === job.kind && subjectOf(row) === subject && ACTIVE.includes(row.status))) {
        return SUBJECT_BUSY;
      }
      if (job.characterId && this.characters.get(job.characterId)?.user_id !== job.userId) throw dbError("claimJob", "23503", "fk");
      if (job.shotId && this.shots.get(job.shotId)?.user_id !== job.userId) throw dbError("claimJob", "23503", "fk");
      if (job.locationId && this.locations.get(job.locationId)?.user_id !== job.userId) throw dbError("claimJob", "23503", "fk");
      if (!(job.creditsCharged > 0)) throw dbError("claimJob", "23514", "credits_charged");
      if (new TextEncoder().encode(JSON.stringify(job.input)).length > 16_384) throw dbError("claimJob", "23514", "input");
      const at = this.iso();
      const row: MediaJobRow = {
        id: randomUUID(),
        user_id: job.userId,
        request_id: job.requestId,
        kind: job.kind,
        character_id: job.characterId,
        shot_id: job.shotId,
        location_id: job.locationId,
        status: "claimed",
        credits_refunded: false,
        credits_charged: job.creditsCharged,
        estimate_usd_micros: job.estimateUsdMicros,
        actual_usd_micros: null,
        provider: job.provider,
        model: job.model,
        price_version: job.priceVersion,
        input: clone(job.input) as Json,
        provider_task_id: null,
        attempts: 0,
        next_run_at: null,
        lease_owner: null,
        lease_expires_at: null,
        submitted_at: null,
        deadline_at: null,
        reconcile_until: null,
        completed_at: null,
        error_code: null,
        error_retryable: null,
        output_asset_id: null,
        created_at: at,
        updated_at: at,
      };
      this.jobs.set(row.id, row);
      return clone(row);
    });
  }

  deleteClaim(jobId: string) {
    return this.run("deleteClaim", [jobId], () => {
      const job = this.jobs.get(jobId);
      if (!job || job.status !== "claimed") return;
      this.jobs.delete(jobId);
      const reservation = this.reservations.get(jobId);
      if (reservation && reservation.actual_micros === null) reservation.released_at = reservation.released_at ?? this.iso();
    });
  }

  markQueued(jobId: string) {
    return this.run("markQueued", [jobId], () => this.writeJob("markQueued", jobId, (job) => job.status === "claimed", { status: "queued" }));
  }

  reserveSpend(jobId: string, userId: string, estimateMicros: number, caps: MediaSpendCapsMicros) {
    return this.run("reserveSpend", [jobId, userId, estimateMicros, caps], () => {
      const values = [estimateMicros, caps.userDayMicros, caps.userMonthMicros, caps.globalDayMicros, caps.globalMonthMicros];
      if (!jobId || !userId || values.some((value) => typeof value !== "number" || !(value > 0))) {
        throw dbError("reserveSpend", "22023", "every argument is required");
      }
      const existing = this.reservations.get(jobId);
      if (existing) return existing.user_id === userId && existing.released_at === null;
      const job = this.jobs.get(jobId);
      if (!job || job.user_id !== userId || job.status !== "claimed") throw dbError("reserveSpend", "22023", "not a claimed job");
      const day = this.iso().slice(0, 10);
      const month = `${day.slice(0, 7)}-01`;
      const live = [...this.reservations.values()].filter((row) => row.released_at === null);
      const sum = (rows: Reservation[]) => rows.reduce((total, row) => total + (row.actual_micros ?? row.estimate_micros), 0);
      if (
        sum(live.filter((row) => row.user_id === userId && row.day === day)) + estimateMicros > caps.userDayMicros ||
        sum(live.filter((row) => row.user_id === userId && row.month === month)) + estimateMicros > caps.userMonthMicros ||
        sum(live.filter((row) => row.day === day)) + estimateMicros > caps.globalDayMicros ||
        sum(live.filter((row) => row.month === month)) + estimateMicros > caps.globalMonthMicros
      ) {
        return false;
      }
      this.reservations.set(jobId, {
        job_id: jobId,
        user_id: userId,
        day,
        month,
        estimate_micros: estimateMicros,
        actual_micros: null,
        released_at: null,
      });
      return true;
    });
  }

  /** media_extend_spend: the reservation's own UTC day and month buckets, under the same four caps. */
  extendSpend(jobId: string, userId: string, totalMicros: number, caps: MediaSpendCapsMicros) {
    return this.run("extendSpend", [jobId, userId, totalMicros, caps], () => {
      const values = [totalMicros, caps.userDayMicros, caps.userMonthMicros, caps.globalDayMicros, caps.globalMonthMicros];
      if (!jobId || !userId || values.some((value) => typeof value !== "number" || !(value > 0))) {
        throw dbError("extendSpend", "22023", "every argument is required");
      }
      const row = this.reservations.get(jobId);
      if (!row || row.user_id !== userId || row.released_at !== null) return false;
      const job = this.jobs.get(jobId);
      if (!job || job.user_id !== userId || (job.status !== "queued" && job.status !== "running")) return false;
      const add = totalMicros - (row.actual_micros ?? row.estimate_micros);
      if (add <= 0) return true;
      const live = [...this.reservations.values()].filter((other) => other.released_at === null);
      const sum = (rows: Reservation[]) => rows.reduce((total, other) => total + (other.actual_micros ?? other.estimate_micros), 0);
      if (
        sum(live.filter((other) => other.user_id === userId && other.day === row.day)) + add > caps.userDayMicros ||
        sum(live.filter((other) => other.user_id === userId && other.month === row.month)) + add > caps.userMonthMicros ||
        sum(live.filter((other) => other.day === row.day)) + add > caps.globalDayMicros ||
        sum(live.filter((other) => other.month === row.month)) + add > caps.globalMonthMicros
      ) {
        return false;
      }
      row.actual_micros = totalMicros;
      return true;
    });
  }

  finalizeSpend(jobId: string, actualMicros: number | null, release: boolean) {
    return this.run("finalizeSpend", [jobId, actualMicros, release], () => {
      if (release && actualMicros !== null) throw dbError("finalizeSpend", "22023", "a release records no cost");
      if (!release && (actualMicros === null || actualMicros < 0)) throw dbError("finalizeSpend", "22023", "cost required");
      const row = this.reservations.get(jobId);
      if (!row) return;
      if (release) {
        if (row.actual_micros === null) row.released_at = row.released_at ?? this.iso();
      } else {
        row.actual_micros = actualMicros;
        row.released_at = null;
      }
    });
  }

  findUnsettled(userId: string, claimedBefore: Date) {
    return this.run("findUnsettled", [userId, claimedBefore], () =>
      [...this.jobs.values()]
        .filter(
          (job) =>
            job.user_id === userId &&
            ((job.status === "claimed" && Date.parse(job.created_at) < claimedBefore.getTime()) ||
              ((job.status === "failed" || job.status === "cancelled") && !job.credits_refunded)),
        )
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, 20)
        .map(clone),
    );
  }

  private store(jobId: string, guard: (job: MediaJobRow) => boolean): SettlementStore {
    return {
      markFailed: (id: string, failure: RunFailure) =>
        this.run("markFailed", [id, failure], () => {
          if (id !== jobId) throw new Error("store used for another job");
          const cancelled = failure.errorCode === "CANCELLED";
          return this.writeJob("markFailed", id, guard, {
            status: cancelled ? "cancelled" : "failed",
            error_code: failure.errorCode,
            error_retryable: isRetryableMediaFailure(failure.errorCode),
            credits_refunded: failure.refunded,
          });
        }),
      markRefunded: (id: string) =>
        this.run("markRefunded", [id], () => {
          if (id !== jobId) throw new Error("store used for another job");
          this.writeJob("markRefunded", id, (job) => job.status === "failed" || job.status === "cancelled", { credits_refunded: true });
        }),
    };
  }

  unleased(jobId: string, from: readonly ("claimed" | "queued")[], options: { unsubmitted?: boolean; uncalled?: boolean } = {}) {
    return this.store(
      jobId,
      (job) =>
        (from as readonly string[]).includes(job.status) &&
        (!options.unsubmitted || job.submitted_at === null) &&
        (!options.uncalled || job.attempts === 0),
    );
  }

  forLease(jobId: string, token: string) {
    return this.store(jobId, (job) => job.lease_owner === token && ["queued", "running", "provider_processing", "reconciling"].includes(job.status));
  }

  // ---------------------------------------------------------------- jobs: worker

  claimJobs(workerId: string, limit: number, leaseSeconds: number, slots: Record<string, number>) {
    return this.run("claimJobs", [workerId, limit, leaseSeconds, slots], () => {
      const now = this.now().getTime();
      const due = [...this.jobs.values()]
        .filter(
          (job) =>
            ((RUNNABLE.includes(job.status) && job.next_run_at !== null && Date.parse(job.next_run_at) <= now) ||
              (job.status === "running" && (job.lease_expires_at === null || Date.parse(job.lease_expires_at) < now))) &&
            (job.lease_owner === null || (job.lease_expires_at !== null && Date.parse(job.lease_expires_at) < now)),
        )
        .sort((a, b) => (a.next_run_at ?? "").localeCompare(b.next_run_at ?? "") || a.id.localeCompare(b.id));
      const claimed: MediaJobRow[] = [];
      for (const job of due) {
        if (claimed.length >= limit) break;
        // Only a listed provider (one the worker will submit to) needs a free slot.
        if (job.status === "queued" && job.kind === "video_clip" && Object.hasOwn(slots, job.provider)) {
          const free = typeof slots[job.provider] === "number" ? Math.max(0, Math.floor(slots[job.provider])) : 0;
          const busy = [...this.jobs.values()].filter(
            (other) =>
              other.kind === "video_clip" &&
              other.provider === job.provider &&
              (["running", "provider_processing", "reconciling"].includes(other.status) ||
                (other.status === "queued" &&
                  other.lease_owner !== null &&
                  other.lease_expires_at !== null &&
                  Date.parse(other.lease_expires_at) > now)),
          ).length;
          if (busy >= free) continue;
        }
        const leased = this.applyJob("claimJobs", job, { lease_owner: workerId, lease_expires_at: this.iso(leaseSeconds * 1000) });
        this.jobs.set(job.id, leased);
        claimed.push(clone(leased));
      }
      return claimed;
    });
  }

  updateLeased(jobId: string, token: string, from: readonly WorkerJobStatus[], patch: MediaJobPatch) {
    return this.run("updateLeased", [jobId, token, from, patch], () =>
      this.writeJob("updateLeased", jobId, (job) => job.lease_owner === token && (from as readonly string[]).includes(job.status), patch),
    );
  }

  markCompleted(jobId: string, token: string, from: readonly WorkerJobStatus[], result: { outputAssetId: string; actualUsdMicros: number | null }) {
    return this.run("markCompleted", [jobId, token, from, result], () =>
      this.writeJob(
        "markCompleted",
        jobId,
        (job) => job.lease_owner === token && (from as readonly string[]).includes(job.status),
        {
          status: "completed",
          output_asset_id: result.outputAssetId,
          ...(result.actualUsdMicros === null ? {} : { actual_usd_micros: result.actualUsdMicros }),
        },
      ),
    );
  }

  recordActualCost(jobId: string, actualMicros: number) {
    return this.run("recordActualCost", [jobId, actualMicros], () => {
      this.writeJob("recordActualCost", jobId, (job) => SETTLED.includes(job.status) && job.actual_usd_micros === null, {
        actual_usd_micros: actualMicros,
      });
    });
  }

  wakeJob(jobId: string, now: Date) {
    return this.run("wakeJob", [jobId, now], () =>
      this.writeJob("wakeJob", jobId, (job) => RUNNABLE.includes(job.status) && job.lease_owner === null, { next_run_at: now.toISOString() }),
    );
  }

  listTombstones(limit: number) {
    return this.run("listTombstones", [limit], () =>
      [...this.tombstones.values()].sort((a, b) => a.attempts - b.attempts).slice(0, limit).map(clone),
    );
  }

  deleteTombstones(ids: string[]) {
    return this.run("deleteTombstones", [ids], () => {
      for (const id of ids) this.tombstones.delete(id);
    });
  }

  bumpTombstones(ids: string[]) {
    return this.run("bumpTombstones", [ids], () => {
      for (const id of ids) {
        const row = this.tombstones.get(id);
        if (row) row.attempts++;
      }
    });
  }
}

// ================================================================== credits

type Charge = { userId: string; amount: number; refunded: boolean; metadata: Record<string, unknown> | undefined };

/**
 * The credit ledger's semantics (supabase/migrations/*_credits.sql) in
 * memory: an atomic, idempotent charge per reference (never below zero), at
 * most one full refund of a generation charge. Failure injection: a charge
 * that fails outright, or whose answer is lost after it was applied.
 */
export class FakeLedger {
  readonly balances = new Map<string, number>();
  readonly charges = new Map<string, Charge>();
  readonly deductCalls: Parameters<typeof deductCredits>[0][] = [];
  readonly refundCalls: Parameters<typeof refundCredits>[0][] = [];
  private deductFailures: ("error" | "lost")[] = [];
  private refundFailures = 0;

  constructor(private readonly initialBalance = 1_000) {}

  balance(userId: string): number {
    return this.balances.get(userId) ?? this.initialBalance;
  }

  setBalance(userId: string, value: number): this {
    this.balances.set(userId, value);
    return this;
  }

  /** The next charge throws without applying ("error"), or applies and then throws ("lost"). */
  failNextDeduct(mode: "error" | "lost"): this {
    this.deductFailures.push(mode);
    return this;
  }

  failNextRefunds(times = 1): this {
    this.refundFailures += times;
    return this;
  }

  /** References charged (net of nothing), and those refunded. */
  charged(): string[] {
    return [...this.charges.keys()];
  }

  refunded(): string[] {
    return [...this.charges].filter(([, charge]) => charge.refunded).map(([reference]) => reference);
  }

  /** Applied refunds per reference (the ledger allows one). */
  refundsOf(reference: string): number {
    return this.charges.get(reference)?.refunded ? 1 : 0;
  }

  private result(userId: string, amount: number, applied: boolean): CreditOperationResult {
    return { transactionId: randomUUID(), amount, balance: this.balance(userId), applied };
  }

  deduct: typeof deductCredits = async (input) => {
    this.deductCalls.push(input);
    await Promise.resolve();
    const failure = this.deductFailures.shift();
    if (failure === "error") throw new CreditError("CREDITS_UNAVAILABLE");
    const existing = this.charges.get(input.referenceId);
    if (existing) return this.result(input.userId, -existing.amount, false);
    if (this.balance(input.userId) < input.amount) throw new CreditError("INSUFFICIENT_CREDITS");
    this.balances.set(input.userId, this.balance(input.userId) - input.amount);
    this.charges.set(input.referenceId, { userId: input.userId, amount: input.amount, refunded: false, metadata: input.metadata });
    if (failure === "lost") throw new CreditError("CREDIT_OPERATION_FAILED");
    return this.result(input.userId, -input.amount, true);
  };

  refund: typeof refundCredits = async (input) => {
    this.refundCalls.push(input);
    await Promise.resolve();
    if (this.refundFailures > 0) {
      this.refundFailures--;
      throw new CreditError("CREDITS_UNAVAILABLE");
    }
    const charge = this.charges.get(input.referenceId);
    if (!charge || charge.userId !== input.userId) throw new CreditError("REFUND_NOT_ALLOWED");
    if (charge.refunded) return this.result(input.userId, charge.amount, false);
    charge.refunded = true;
    this.balances.set(input.userId, this.balance(input.userId) + charge.amount);
    return this.result(input.userId, charge.amount, true);
  };
}
