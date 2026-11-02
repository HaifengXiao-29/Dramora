import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { repositoryError, type RunFailure } from "@/lib/ai/paid-operation";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import { SCENE_ROWS_VERSIONS_MAX } from "@/lib/visual-bible/location-state";
import type { CarriedSceneRow, LocationSceneRow } from "@/lib/visual-bible/locations";
import { LOOK_RUN_COLUMNS, type LookRunQueries, type LookRunRecord } from "@/lib/visual-bible/look-words";
import type { LocationAssignedBy, VisualBibleRunKind } from "@/lib/visual-bible/types";
import type { Database, Json } from "@/types/database";

/**
 * Visual bible persistence (service-role client handed over by the service,
 * lib/visual-bible/service.ts; this module creates none). Users read their
 * own runs through RLS (lib/db/visual-bible.ts); every write happens here,
 * always filtered by the user from the session. State changes are guarded
 * transitions (processing → completed | failed), and the database refuses to
 * change a settled run or what a run read (visual_bible_runs_guard), so a
 * late or repeated write can't overwrite a result.
 *
 * A run never writes a character profile: its drafts stay in its result
 * until the user saves them through the profile's own compare-and-swap.
 */

export type VisualBibleRunRow = {
  id: string;
  story_id: string;
  user_id: string;
  kind: VisualBibleRunKind;
  target_name_key: string | null;
  status: "processing" | "completed" | "failed";
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
};

/** One generated script version a run's digest read (visual_bible_runs.episode_versions). */
export type PinnedEpisodeVersion = { episodeNumber: number; episodeId: string; episodeVersionId: string };

export type NewVisualBibleRun = {
  userId: string;
  storyId: string;
  requestId: string;
  kind: VisualBibleRunKind;
  /** A redraft's bible name key (lower(trim(name))); null for a whole-cast draft. */
  targetNameKey: string | null;
  /** The story version whose bible the run reads (the story's current, completed version). */
  storyVersionId: string;
  episodeVersions: readonly PinnedEpisodeVersion[];
  direction: string | null;
  creditsCharged: number;
  provider: string;
  model: string;
  promptVersion: string;
  schemaVersion: string;
};

const RUN_COLUMNS =
  "id, story_id, user_id, kind, target_name_key, status, error_code, credits_charged, credits_refunded, created_at, updated_at" as const;

/** Another visual-bible run of the same story is processing (one at a time per story, all kinds). */
export const VISUAL_BIBLE_BUSY = Symbol("visual-bible-busy");

export type VisualBibleRepository = {
  /** Inserts the request; null when this user already submitted this requestId, VISUAL_BIBLE_BUSY when the story has a run in progress. */
  claimRun(request: NewVisualBibleRun): Promise<VisualBibleRunRow | null | typeof VISUAL_BIBLE_BUSY>;
  findByRequest(userId: string, requestId: string): Promise<VisualBibleRunRow | null>;
  findById(userId: string, id: string): Promise<VisualBibleRunRow | null>;
  /** Removes a request that never started (e.g. not enough credits). */
  deleteUnstarted(id: string): Promise<void>;
  /** processing → completed with the validated result. False if no longer processing. */
  markCompleted(
    id: string,
    result: { result: Json; model: string; inputTokens: number; outputTokens: number; latencyMs: number },
  ): Promise<boolean>;
  /** processing → failed. False if the row was no longer processing. */
  markFailed(id: string, failure: RunFailure): Promise<boolean>;
  markRefunded(id: string): Promise<void>;
  /** Interrupted (processing since before `staleBefore`) or failed-but-unrefunded runs. */
  findUnsettled(userId: string, staleBefore: Date): Promise<VisualBibleRunRow[]>;
  /** How many of this user's runs are processing and started at or after `since` (counted up to `cap`). */
  countProcessing(userId: string, since: Date, cap: number): Promise<number>;
};

export function createVisualBibleRepository(db: SupabaseClient<Database>): VisualBibleRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`visual bible repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }

  return {
    async claimRun(request) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .upsert(
          {
            user_id: request.userId,
            story_id: request.storyId,
            request_id: request.requestId,
            kind: request.kind,
            target_name_key: request.targetNameKey,
            story_version_id: request.storyVersionId,
            episode_versions: request.episodeVersions.map((pin) => ({
              episodeNumber: pin.episodeNumber,
              episodeId: pin.episodeId,
              episodeVersionId: pin.episodeVersionId,
            })),
            direction: request.direction,
            status: "processing",
            credits_charged: request.creditsCharged,
            provider: request.provider,
            model: request.model,
            prompt_version: request.promptVersion,
            schema_version: request.schemaVersion,
          },
          { onConflict: "user_id,request_id", ignoreDuplicates: true },
        )
        .select(RUN_COLUMNS);
      if (error) {
        // The one-processing-per-story unique index (not the request key, which is ignored above).
        if (error.code === "23505" && error.message?.includes("visual_bible_runs_one_processing_idx")) return VISUAL_BIBLE_BUSY;
        fail("claimRun", error);
      }
      return (data?.[0] as VisualBibleRunRow | undefined) ?? null;
    },

    async findByRequest(userId, requestId) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .eq("request_id", requestId)
        // Read again after this request's own writes (its claim, the quota counters): never memoized.
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findByRequest", error);
      return (data as VisualBibleRunRow | null) ?? null;
    },

    async findById(userId, id) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .eq("id", id)
        .abortSignal(new AbortController().signal)
        .maybeSingle();
      if (error) fail("findById", error);
      return (data as VisualBibleRunRow | null) ?? null;
    },

    async deleteUnstarted(id) {
      const { error } = await db.from("visual_bible_runs").delete().eq("id", id).eq("status", "processing");
      if (error) fail("deleteUnstarted", error);
    },

    async markCompleted(id, result) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .update({
          status: "completed",
          result: result.result,
          model: result.model,
          input_tokens: result.inputTokens,
          output_tokens: result.outputTokens,
          latency_ms: result.latencyMs,
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markCompleted", error);
      return (data?.length ?? 0) > 0;
    },

    async markFailed(id, failure) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .update({
          status: "failed",
          error_code: failure.errorCode,
          credits_refunded: failure.refunded,
          latency_ms: failure.latencyMs,
          // What the provider billed for the failed run, when an answer arrived.
          ...(failure.inputTokens === undefined ? {} : { input_tokens: failure.inputTokens }),
          ...(failure.outputTokens === undefined ? {} : { output_tokens: failure.outputTokens }),
        })
        .eq("id", id)
        .eq("status", "processing")
        .select("id");
      if (error) fail("markFailed", error);
      return (data?.length ?? 0) > 0;
    },

    async markRefunded(id) {
      const { error } = await db
        .from("visual_bible_runs")
        .update({ credits_refunded: true })
        .eq("id", id)
        .eq("status", "failed");
      if (error) fail("markRefunded", error);
    },

    async findUnsettled(userId, staleBefore) {
      const { data, error } = await db
        .from("visual_bible_runs")
        .select(RUN_COLUMNS)
        .eq("user_id", userId)
        .or(`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`)
        .limit(20);
      if (error) fail("findUnsettled", error);
      return (data as VisualBibleRunRow[] | null) ?? [];
    },

    async countProcessing(userId, since, cap) {
      // Bounded: at most `cap` ids (the unsettled index covers user + processing + updated_at).
      const { data, error } = await db
        .from("visual_bible_runs")
        .select("id")
        .eq("user_id", userId)
        .eq("status", "processing")
        .gte("updated_at", since.toISOString())
        .limit(cap);
      if (error) fail("countProcessing", error);
      return data?.length ?? 0;
    },
  };
}

// ------------------------------------------------------------- look words (V-4)

/**
 * The look rule's queries (lib/visual-bible/look-words.ts) over the
 * service-role client, scoped to the session user's runs of one story — the
 * same three queries the story page makes through RLS (lib/db/visual-bible.ts),
 * so the redraft's refusal (CHARACTER_SKIPPED_MINOR) reads what the page shows.
 */
export function createLookRunQueries(db: SupabaseClient<Database>, userId: string, storyId: string): LookRunQueries {
  const runs = () => db.from("visual_bible_runs").select(LOOK_RUN_COLUMNS).eq("user_id", userId).eq("story_id", storyId);
  const fresh = () => new AbortController().signal;
  function fail(operation: string, error: { message?: string; code?: string }): never {
    throw repositoryError(`visual bible repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }
  return {
    async recent(limit) {
      const { data, error } = await runs()
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit)
        .abortSignal(fresh());
      if (error) fail("lookRuns.recent", error);
      return (data ?? []) as LookRunRecord[];
    },
    async latestCompletedCast() {
      const { data, error } = await runs()
        .eq("kind", "cast_looks")
        .eq("status", "completed")
        .order("completed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh());
      if (error) fail("lookRuns.latestCompletedCast", error);
      return ((data ?? []) as LookRunRecord[])[0] ?? null;
    },
    async latestRedraftAfter(nameKey, after) {
      const { data, error } = await runs()
        .eq("kind", "character_look")
        .eq("status", "completed")
        .eq("target_name_key", nameKey)
        .gt("completed_at", after)
        .order("completed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh());
      if (error) fail("lookRuns.latestRedraftAfter", error);
      return ((data ?? []) as LookRunRecord[])[0] ?? null;
    },
  };
}

// ------------------------------------------------------------- locations (phase 2)

/** A saved location (media_locations), as the service reads it. */
export type LocationRow = {
  id: string;
  user_id: string;
  story_id: string;
  name: string;
  description: string;
  day_notes: string;
  night_notes: string;
  origin: "extracted" | "user";
  revision: number;
  created_at: string;
  updated_at: string;
};

const LOCATION_COLUMNS =
  "id, user_id, story_id, name, description, day_notes, night_notes, origin, revision, created_at, updated_at" as const;

const SCENE_COLUMNS = "episode_version_id, scene_number, source_location, source_time_of_day, location_id, assigned_by" as const;

type SceneRecord = {
  episode_version_id: string;
  scene_number: number;
  source_location: string;
  source_time_of_day: string;
  location_id: string | null;
  assigned_by: LocationAssignedBy;
};

const toSceneRow = (row: SceneRecord): LocationSceneRow => ({
  episodeVersionId: row.episode_version_id,
  sceneNumber: row.scene_number,
  sourceLocation: row.source_location,
  sourceTimeOfDay: row.source_time_of_day,
  locationId: row.location_id,
  assignedBy: row.assigned_by,
});

/** A location's own text, as the service saves it (validated by lib/validation/visual-bible.ts). */
export type LocationText = { name: string; description: string; dayNotes: string; nightNotes: string };

/** One scene's mapping as the user sets it: the snapshot is the scene's location and time of day exactly as stored. */
export type SceneLocationWrite = {
  userId: string;
  storyId: string;
  episodeId: string;
  episodeVersionId: string;
  sceneNumber: number;
  sourceLocation: string;
  sourceTimeOfDay: string;
  /** Null for "No location". */
  locationId: string | null;
};

/** A carried mapping to insert (assigned_by 'carried'): its episode, and the planned row (lib/visual-bible/locations.ts). */
export type CarriedSceneWrite = CarriedSceneRow & { episodeId: string };

/** What media_apply_location_extraction is given (decision S-5; shapes in its migration). */
export type LocationExtractionWrite = {
  userId: string;
  runId: string;
  newLocations: readonly LocationText[];
  scenes: readonly ({ episodeVersionId: string; sceneNumber: number } & ({ locationId: string } | { newLocationIndex: number }))[];
  unplacedScenes: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
};

/**
 * Locations persistence (R-15 phase 2; service-role client handed over by
 * the service). Users read their locations and mappings through RLS
 * (lib/db/visual-bible.ts); every write happens here, always filtered by the
 * session user. The database owns the rules: the per-story cap and the name
 * key (media_locations_guard), each mapping's pin and snapshot
 * (media_location_scenes_guard), and the two transactions
 * (media_apply_location_extraction, media_merge_locations). Rule refusals
 * come back as P0001 with a hint naming the rule; the ones a user can cause
 * are answered as values, everything else throws (repositoryError: a
 * content rejection becomes a ContentRejectedError).
 */
export type LocationRepository = {
  /** The story's locations (at most VISUAL_BIBLE_LOCATION_LIMITS.perStory), oldest first. */
  listLocations(userId: string, storyId: string): Promise<LocationRow[]>;
  findLocation(userId: string, id: string): Promise<LocationRow | null>;
  /** The mappings of these script versions (at most SCENE_ROWS_VERSIONS_MAX versions: lib/visual-bible/location-state.ts). */
  listSceneRows(userId: string, episodeVersionIds: readonly string[]): Promise<LocationSceneRow[]>;
  /** Adds a location by hand (origin 'user'). */
  insertLocation(input: { userId: string; storyId: string } & LocationText): Promise<LocationRow | "name_taken" | "limit" | "story_missing">;
  /** Saves a location's text if it is still at `shownRevision`; null when no row matched (changed or gone). */
  updateLocation(input: { userId: string; id: string; shownRevision: number } & LocationText): Promise<LocationRow | "name_taken" | null>;
  /**
   * Whether something keeps the location from being merged away or removed
   * (assertLocationRemovable): media jobs of its reference images, in any
   * status (R-15 phase 3; their files and charges keep pointing at it), or a
   * shot that takes place there (phase 4).
   */
  locationInUse(userId: string, id: string): Promise<boolean>;
  /**
   * Deletes a location if it is still at `shownRevision` (its mappings go with it); false when no row
   * matched; "in_use" when a job of it was claimed since the check (media_jobs_location_owner_fk, deferred).
   */
  deleteLocation(userId: string, id: string, shownRevision: number): Promise<boolean | "in_use">;
  /** media_merge_locations: the source's mappings move to the target, the source is deleted ("in_use": as above). */
  mergeLocations(input: {
    userId: string;
    sourceId: string;
    targetId: string;
    sourceRevision: number;
  }): Promise<{ movedScenes: number } | "changed" | "not_found" | "in_use">;
  /** Inserts the user's mapping of a scene, or sets an existing one's location (assigned_by 'user'). */
  setSceneLocation(input: SceneLocationWrite): Promise<"saved" | "location_missing">;
  /** Inserts carried mappings, ignoring any scene mapped meanwhile (never updates); the number inserted. */
  insertCarriedScenes(input: { userId: string; storyId: string; rows: readonly CarriedSceneWrite[] }): Promise<number>;
  /** media_apply_location_extraction; "settled" when the run was settled (failed) meanwhile. */
  applyExtraction(input: LocationExtractionWrite): Promise<{ replayed: boolean; result: unknown } | "settled">;
};

export function createLocationRepository(db: SupabaseClient<Database>): LocationRepository {
  function fail(operation: string, error: { message?: string; code?: string }): never {
    // A ContentRejectedError when the database refused the values themselves (see settleSaveFailure).
    throw repositoryError(`location repository ${operation} failed: ${error.code ?? ""} ${error.message ?? ""}`.trim(), error.code);
  }
  const fresh = () => new AbortController().signal;
  /** A rule refusal (P0001) with this hint. */
  const refusedWith = (error: { code?: string; hint?: string | null }, hint: string) => error.code === "P0001" && error.hint === hint;
  /** A constraint violation of this code naming this constraint (the message names it; never the row). */
  const violates = (error: { code?: string; message?: string }, code: string, constraint: string) =>
    error.code === code && (error.message ?? "").includes(constraint);

  return {
    async listLocations(userId, storyId) {
      const { data, error } = await db
        .from("media_locations")
        .select(LOCATION_COLUMNS)
        .eq("user_id", userId)
        .eq("story_id", storyId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(VISUAL_BIBLE_LOCATION_LIMITS.perStory)
        .abortSignal(fresh());
      if (error) fail("listLocations", error);
      return (data as LocationRow[] | null) ?? [];
    },

    async findLocation(userId, id) {
      const { data, error } = await db
        .from("media_locations")
        .select(LOCATION_COLUMNS)
        .eq("user_id", userId)
        .eq("id", id)
        .abortSignal(fresh())
        .maybeSingle();
      if (error) fail("findLocation", error);
      return (data as LocationRow | null) ?? null;
    },

    async listSceneRows(userId, episodeVersionIds) {
      if (episodeVersionIds.length === 0) return [];
      if (episodeVersionIds.length > SCENE_ROWS_VERSIONS_MAX) throw new RangeError("listSceneRows: too many versions at once");
      const { data, error } = await db
        .from("media_location_scenes")
        .select(SCENE_COLUMNS)
        .eq("user_id", userId)
        .in("episode_version_id", [...episodeVersionIds])
        .limit(episodeVersionIds.length * EPISODE_LIMITS.scenesMax)
        .abortSignal(fresh());
      if (error) fail("listSceneRows", error);
      return ((data as SceneRecord[] | null) ?? []).map(toSceneRow);
    },

    async insertLocation(input) {
      const { data, error } = await db
        .from("media_locations")
        .insert({
          user_id: input.userId,
          story_id: input.storyId,
          name: input.name,
          description: input.description,
          day_notes: input.dayNotes,
          night_notes: input.nightNotes,
          origin: "user",
        })
        .select(LOCATION_COLUMNS)
        .single();
      if (error) {
        if (violates(error, "23505", "media_locations_story_name_unique")) return "name_taken";
        if (refusedWith(error, "media_location_limit")) return "limit";
        if (violates(error, "23503", "media_locations_story_owner_fk")) return "story_missing";
        fail("insertLocation", error);
      }
      return data as LocationRow;
    },

    async updateLocation(input) {
      const { data, error } = await db
        .from("media_locations")
        .update({ name: input.name, description: input.description, day_notes: input.dayNotes, night_notes: input.nightNotes })
        .eq("id", input.id)
        .eq("user_id", input.userId)
        .eq("revision", input.shownRevision)
        .select(LOCATION_COLUMNS);
      if (error) {
        if (violates(error, "23505", "media_locations_story_name_unique")) return "name_taken";
        fail("updateLocation", error);
      }
      return ((data as LocationRow[] | null) ?? [])[0] ?? null;
    },

    async locationInUse(userId, id) {
      const [jobs, shots] = await Promise.all([
        db.from("media_jobs").select("id").eq("user_id", userId).eq("location_id", id).limit(1).abortSignal(fresh()),
        db.from("media_shots").select("id").eq("user_id", userId).eq("location_id", id).limit(1).abortSignal(fresh()),
      ]);
      if (jobs.error) fail("locationInUse", jobs.error);
      if (shots.error) fail("locationInUse", shots.error);
      return (jobs.data?.length ?? 0) > 0 || (shots.data?.length ?? 0) > 0;
    },

    async deleteLocation(userId, id, shownRevision) {
      const { data, error } = await db
        .from("media_locations")
        .delete()
        .eq("id", id)
        .eq("user_id", userId)
        .eq("revision", shownRevision)
        .select("id");
      if (error) {
        // A job claimed or a shot pointed at it since the check: the deferred keys refuse the delete at commit.
        if (violates(error, "23503", "media_jobs_location_owner_fk") || violates(error, "23503", "media_shots_location_fk")) return "in_use";
        fail("deleteLocation", error);
      }
      return (data?.length ?? 0) > 0;
    },

    async mergeLocations(input) {
      const { data, error } = await db.rpc("media_merge_locations", {
        p_user_id: input.userId,
        p_source_id: input.sourceId,
        p_target_id: input.targetId,
        p_source_revision: input.sourceRevision,
      });
      if (error) {
        if (refusedWith(error, "media_location_changed")) return "changed";
        if (refusedWith(error, "media_location_not_found") || refusedWith(error, "media_location_merge_story")) return "not_found";
        // A job of the source claimed (or a shot pointed at it) since the check: the deferred keys refuse its delete at commit.
        if (violates(error, "23503", "media_jobs_location_owner_fk") || violates(error, "23503", "media_shots_location_fk")) return "in_use";
        fail("mergeLocations", error);
      }
      const moved = (data as { movedScenes?: unknown } | null)?.movedScenes;
      return { movedScenes: typeof moved === "number" ? moved : 0 };
    },

    async setSceneLocation(input) {
      const { error } = await db.from("media_location_scenes").upsert(
        {
          user_id: input.userId,
          story_id: input.storyId,
          episode_id: input.episodeId,
          episode_version_id: input.episodeVersionId,
          scene_number: input.sceneNumber,
          source_location: input.sourceLocation,
          source_time_of_day: input.sourceTimeOfDay,
          location_id: input.locationId,
          assigned_by: "user",
          run_id: null,
        },
        { onConflict: "episode_version_id,scene_number" },
      );
      if (error) {
        if (violates(error, "23503", "media_location_scenes_location_fk")) return "location_missing";
        fail("setSceneLocation", error);
      }
      return "saved";
    },

    async insertCarriedScenes(input) {
      if (input.rows.length === 0) return 0;
      // In (script version, scene) order — the order the extraction's apply inserts in — so two
      // writers of the same scenes never wait for each other's rows in a cycle.
      const rows = [...input.rows].sort((a, b) =>
        a.episodeVersionId < b.episodeVersionId ? -1 : a.episodeVersionId > b.episodeVersionId ? 1 : a.sceneNumber - b.sceneNumber,
      );
      const { data, error } = await db
        .from("media_location_scenes")
        .upsert(
          rows.map((row) => ({
            user_id: input.userId,
            story_id: input.storyId,
            episode_id: row.episodeId,
            episode_version_id: row.episodeVersionId,
            scene_number: row.sceneNumber,
            source_location: row.sourceLocation,
            source_time_of_day: row.sourceTimeOfDay,
            location_id: row.locationId,
            assigned_by: "carried" as const,
            run_id: null,
          })),
          { onConflict: "episode_version_id,scene_number", ignoreDuplicates: true },
        )
        .select("scene_number");
      if (error) fail("insertCarriedScenes", error);
      return data?.length ?? 0;
    },

    async applyExtraction(input) {
      const { data, error } = await db.rpc("media_apply_location_extraction", {
        p_user_id: input.userId,
        p_run_id: input.runId,
        p_new_locations: input.newLocations.map((location) => ({
          name: location.name,
          description: location.description,
          dayNotes: location.dayNotes,
          nightNotes: location.nightNotes,
        })),
        p_scenes: input.scenes.map((scene) => ({ ...scene })) as unknown as Json,
        p_unplaced_scenes: input.unplacedScenes,
        p_model: input.model,
        p_input_tokens: input.inputTokens,
        p_output_tokens: input.outputTokens,
        p_latency_ms: input.latencyMs,
      });
      if (error) {
        // The run was settled meanwhile (the sweep failed and refunded it): like markCompleted finding no processing row.
        if (refusedWith(error, "media_location_apply_settled")) return "settled";
        fail("applyExtraction", error);
      }
      const answer = (data ?? {}) as { replayed?: unknown; result?: unknown };
      return { replayed: answer.replayed === true, result: answer.result ?? null };
    },
  };
}
