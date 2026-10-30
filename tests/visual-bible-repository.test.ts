import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { ContentRejectedError } from "@/lib/ai/paid-operation";
import {
  VISUAL_BIBLE_BUSY,
  createLocationRepository,
  createLookRunQueries,
  createVisualBibleRepository,
  type NewVisualBibleRun,
} from "@/lib/visual-bible/repository";
import type { Database } from "@/types/database";

/*
 * lib/visual-bible/repository.ts over a recording fake client: the claim is
 * an idempotent upsert on the request key (a duplicate inserts nothing), the
 * one-processing-per-story index means BUSY, every state change is guarded
 * by status, reads after this request's writes are never memoized, and a
 * write the database refused for its content is a ContentRejectedError
 * (settleSaveFailure counts it).
 */

type Call = { method: string; args: unknown[] };
type Recorded = { table: string; calls: Call[] };

/** A client whose queries record every builder call and resolve to `result`. */
function recordingClient(result: { data: unknown; error: { code?: string; message?: string } | null }) {
  const queries: Recorded[] = [];
  const from = (table: string) => {
    const recorded: Recorded = { table, calls: [] };
    queries.push(recorded);
    const chain: unknown = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (property === "then") return (resolve: (value: unknown) => void) => resolve(result);
          return (...args: unknown[]) => {
            recorded.calls.push({ method: String(property), args });
            return chain;
          };
        },
      },
    );
    return chain;
  };
  return { db: { from } as unknown as SupabaseClient<Database>, queries };
}

const methods = (query: Recorded) => query.calls.map((call) => call.method);
const argsOf = (query: Recorded, method: string) => query.calls.filter((call) => call.method === method).map((call) => call.args);

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const ID = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const NEW_RUN: NewVisualBibleRun = {
  userId: USER,
  storyId: "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d",
  requestId: "7e5c3d4f-9a0b-4c1d-8e3f-4a5b6c7d8e9f",
  kind: "character_look",
  targetNameKey: "mara quinn",
  storyVersionId: "6d4b2c3e-8f9a-4b0c-9d2e-3f4a5b6c7d8e",
  episodeVersions: [{ episodeNumber: 3, episodeId: "00000000-0000-4000-8000-000000000003", episodeVersionId: "00000000-0000-4000-8000-0000000000e3" }],
  direction: "Older.",
  creditsCharged: 3,
  provider: "fake",
  model: "fake-model-1",
  promptVersion: "character-look-v1",
  schemaVersion: "character-look-v1",
};

describe("claimRun", () => {
  it("upserts the request (ignoring a duplicate request key) with the server's values, processing", async () => {
    const row = { id: ID, status: "processing" };
    const { db, queries } = recordingClient({ data: [row], error: null });

    await expect(createVisualBibleRepository(db).claimRun(NEW_RUN)).resolves.toEqual(row);

    const [query] = queries;
    expect(query.table).toBe("visual_bible_runs");
    const [[values, options]] = argsOf(query, "upsert") as [[Record<string, unknown>, unknown]];
    expect(values).toEqual({
      user_id: USER,
      story_id: NEW_RUN.storyId,
      request_id: NEW_RUN.requestId,
      kind: "character_look",
      target_name_key: "mara quinn",
      story_version_id: NEW_RUN.storyVersionId,
      episode_versions: NEW_RUN.episodeVersions,
      direction: "Older.",
      status: "processing",
      credits_charged: 3,
      provider: "fake",
      model: "fake-model-1",
      prompt_version: "character-look-v1",
      schema_version: "character-look-v1",
    });
    expect(options).toEqual({ onConflict: "user_id,request_id", ignoreDuplicates: true });
    // Only the row's public facts come back (never the result, inputs or telemetry).
    expect(argsOf(query, "select")[0][0]).not.toMatch(/result|direction|episode_versions|request_id|provider|model/);
  });

  it("returns null for a duplicate request (nothing inserted) and BUSY for another run of the story in progress", async () => {
    await expect(createVisualBibleRepository(recordingClient({ data: [], error: null }).db).claimRun(NEW_RUN)).resolves.toBeNull();
    const busy = recordingClient({
      data: null,
      error: { code: "23505", message: 'duplicate key value violates unique constraint "visual_bible_runs_one_processing_idx"' },
    });
    await expect(createVisualBibleRepository(busy.db).claimRun(NEW_RUN)).resolves.toBe(VISUAL_BIBLE_BUSY);
  });

  it("throws for any other refusal (another unique key, a rule the guard enforces), never naming the values", async () => {
    const other = recordingClient({ data: null, error: { code: "23505", message: 'violates unique constraint "visual_bible_runs_request_unique"' } });
    await expect(createVisualBibleRepository(other.db).claimRun(NEW_RUN)).rejects.toThrow("visual bible repository claimRun failed: 23505");
    const rule = recordingClient({ data: null, error: { code: "P0001", message: "visual_bible_runs: the story version must be completed" } });
    const error = await createVisualBibleRepository(rule.db).claimRun(NEW_RUN).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ContentRejectedError);
    expect(String(error)).not.toContain("Older.");
  });
});

describe("guarded transitions", () => {
  it("completes only a processing run, with its result and telemetry (never the refund flag)", async () => {
    const { db, queries } = recordingClient({ data: [{ id: ID }], error: null });

    await expect(
      createVisualBibleRepository(db).markCompleted(ID, { result: { characters: [] }, model: "m", inputTokens: 1, outputTokens: 2, latencyMs: 3 }),
    ).resolves.toBe(true);

    const [query] = queries;
    expect(argsOf(query, "update")[0][0]).toEqual({
      status: "completed",
      result: { characters: [] },
      model: "m",
      input_tokens: 1,
      output_tokens: 2,
      latency_ms: 3,
    });
    expect(argsOf(query, "eq")).toEqual([
      ["id", ID],
      ["status", "processing"],
    ]);
  });

  it("reports a completed run's save the database refused for its content as a ContentRejectedError", async () => {
    const { db } = recordingClient({ data: null, error: { code: "23514", message: 'violates check constraint "visual_bible_runs_result_size"' } });
    const error = await createVisualBibleRepository(db)
      .markCompleted(ID, { result: {}, model: "m", inputTokens: 1, outputTokens: 1, latencyMs: 1 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ContentRejectedError);
    expect(error).toMatchObject({ code: "23514" });
  });

  it("fails only a processing run (with the tokens when known), refunds only a failed one, deletes only an unstarted one", async () => {
    const failed = recordingClient({ data: [], error: null });
    await expect(
      createVisualBibleRepository(failed.db).markFailed(ID, { errorCode: "TIMEOUT", refunded: false, latencyMs: 5 }),
    ).resolves.toBe(false);
    expect(argsOf(failed.queries[0], "update")[0][0]).toEqual({ status: "failed", error_code: "TIMEOUT", credits_refunded: false, latency_ms: 5 });
    expect(argsOf(failed.queries[0], "eq")).toContainEqual(["status", "processing"]);

    const refunded = recordingClient({ data: null, error: null });
    await createVisualBibleRepository(refunded.db).markRefunded(ID);
    expect(argsOf(refunded.queries[0], "update")[0][0]).toEqual({ credits_refunded: true });
    expect(argsOf(refunded.queries[0], "eq")).toEqual([
      ["id", ID],
      ["status", "failed"],
    ]);

    const deleted = recordingClient({ data: null, error: null });
    await createVisualBibleRepository(deleted.db).deleteUnstarted(ID);
    expect(methods(deleted.queries[0])).toContain("delete");
    expect(argsOf(deleted.queries[0], "eq")).toEqual([
      ["id", ID],
      ["status", "processing"],
    ]);
  });
});

describe("reads", () => {
  it("finds a request fresh (never memoized) and only the user's own", async () => {
    const { db, queries } = recordingClient({ data: null, error: null });
    await expect(createVisualBibleRepository(db).findByRequest(USER, NEW_RUN.requestId)).resolves.toBeNull();
    expect(argsOf(queries[0], "eq")).toEqual([
      ["user_id", USER],
      ["request_id", NEW_RUN.requestId],
    ]);
    expect(argsOf(queries[0], "abortSignal")[0][0]).toBeInstanceOf(AbortSignal);
  });

  it("counts processing runs since a time, bounded by the cap", async () => {
    const { db, queries } = recordingClient({ data: [{ id: "a" }, { id: "b" }], error: null });
    const since = new Date("2026-10-13T11:54:00.000Z");
    await expect(createVisualBibleRepository(db).countProcessing(USER, since, 4)).resolves.toBe(2);
    expect(argsOf(queries[0], "eq")).toEqual([
      ["user_id", USER],
      ["status", "processing"],
    ]);
    expect(argsOf(queries[0], "gte")).toEqual([["updated_at", since.toISOString()]]);
    expect(argsOf(queries[0], "limit")).toEqual([[4]]);
  });

  it("finds interrupted and refund-pending runs, bounded", async () => {
    const { db, queries } = recordingClient({ data: [], error: null });
    const staleBefore = new Date("2026-10-13T11:54:00.000Z");
    await createVisualBibleRepository(db).findUnsettled(USER, staleBefore);
    expect(argsOf(queries[0], "or")).toEqual([
      [`and(status.eq.processing,updated_at.lt.${staleBefore.toISOString()}),and(status.eq.failed,credits_refunded.eq.false)`],
    ]);
    expect(argsOf(queries[0], "limit")).toEqual([[20]]);
  });
});

// ------------------------------------------------------------- locations (phase 2)

type RpcCall = { name: string; args: Record<string, unknown> };
type DbError = { code?: string; message?: string; hint?: string };

/** recordingClient plus rpc(), both resolving to `result`. */
function recordingRpcClient(result: { data: unknown; error: DbError | null }) {
  const { db, queries } = recordingClient(result);
  const rpcs: RpcCall[] = [];
  const client = {
    from: (db as unknown as { from: (table: string) => unknown }).from,
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcs.push({ name, args });
      return Promise.resolve(result);
    },
  };
  return { db: client as unknown as SupabaseClient<Database>, queries, rpcs };
}

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const LOCATION = "9a7e5f6b-1c2d-4e3f-8a5b-6c7d8e9f0a1b";
const TEXT = { name: "Harbor wall", description: "Wet granite.", dayNotes: "", nightNotes: "Lamps." };
const V_A = "00000000-0000-4000-8000-0000000000aa";
const V_B = "00000000-0000-4000-8000-0000000000bb";

describe("location repository", () => {
  it("adds a location as the user's own (origin user), selecting granted columns only", async () => {
    const row = { id: LOCATION, revision: 1 };
    const { db, queries } = recordingRpcClient({ data: row, error: null });

    await expect(createLocationRepository(db).insertLocation({ userId: USER, storyId: STORY, ...TEXT })).resolves.toEqual(row);

    const [query] = queries;
    expect(query.table).toBe("media_locations");
    expect(argsOf(query, "insert")[0][0]).toEqual({
      user_id: USER,
      story_id: STORY,
      name: "Harbor wall",
      description: "Wet granite.",
      day_notes: "",
      night_notes: "Lamps.",
      origin: "user",
    });
    expect(String(argsOf(query, "select")[0][0])).not.toMatch(/\*|name_key|extracted_by_run_id/);
  });

  it("answers the database's refusals a user can cause as values, and throws for the rest", async () => {
    const insert = (error: DbError) =>
      createLocationRepository(recordingRpcClient({ data: null, error }).db).insertLocation({ userId: USER, storyId: STORY, ...TEXT });
    await expect(
      insert({ code: "23505", message: 'duplicate key value violates unique constraint "media_locations_story_name_unique"' }),
    ).resolves.toBe("name_taken");
    await expect(insert({ code: "P0001", message: "location limit reached (40 per story)", hint: "media_location_limit" })).resolves.toBe("limit");
    await expect(
      insert({ code: "23503", message: 'insert or update on table "media_locations" violates foreign key constraint "media_locations_story_owner_fk"' }),
    ).resolves.toBe("story_missing");
    await expect(insert({ code: "23514", message: 'violates check constraint "media_locations_name_check"' })).rejects.toBeInstanceOf(ContentRejectedError);
    await expect(insert({ code: "P0001", message: "an extracted location names the run", hint: "media_location_run" })).rejects.toThrow(
      "location repository insertLocation failed: P0001",
    );
  });

  it("saves only at the shown revision, for the user; no row back means changed or gone", async () => {
    const { db, queries } = recordingRpcClient({ data: [], error: null });

    await expect(createLocationRepository(db).updateLocation({ userId: USER, id: LOCATION, shownRevision: 4, ...TEXT })).resolves.toBeNull();

    const [query] = queries;
    expect(argsOf(query, "update")[0][0]).toEqual({ name: "Harbor wall", description: "Wet granite.", day_notes: "", night_notes: "Lamps." });
    expect(argsOf(query, "eq")).toEqual([
      ["id", LOCATION],
      ["user_id", USER],
      ["revision", 4],
    ]);
    const taken = recordingRpcClient({ data: null, error: { code: "23505", message: 'unique constraint "media_locations_story_name_unique"' } });
    await expect(createLocationRepository(taken.db).updateLocation({ userId: USER, id: LOCATION, shownRevision: 4, ...TEXT })).resolves.toBe(
      "name_taken",
    );
  });

  it("deletes only at the shown revision, for the user", async () => {
    const { db, queries } = recordingRpcClient({ data: [{ id: LOCATION }], error: null });
    await expect(createLocationRepository(db).deleteLocation(USER, LOCATION, 2)).resolves.toBe(true);
    expect(methods(queries[0])).toContain("delete");
    expect(argsOf(queries[0], "eq")).toEqual([
      ["id", LOCATION],
      ["user_id", USER],
      ["revision", 2],
    ]);
    await expect(createLocationRepository(recordingRpcClient({ data: [], error: null }).db).deleteLocation(USER, LOCATION, 2)).resolves.toBe(false);
  });

  it("merges through media_merge_locations and maps its hints", async () => {
    const { db, rpcs } = recordingRpcClient({ data: { sourceId: LOCATION, targetId: ID, movedScenes: 4 }, error: null });
    await expect(createLocationRepository(db).mergeLocations({ userId: USER, sourceId: LOCATION, targetId: ID, sourceRevision: 3 })).resolves.toEqual({
      movedScenes: 4,
    });
    expect(rpcs).toEqual([
      { name: "media_merge_locations", args: { p_user_id: USER, p_source_id: LOCATION, p_target_id: ID, p_source_revision: 3 } },
    ]);
    const merge = (hint: string) =>
      createLocationRepository(recordingRpcClient({ data: null, error: { code: "P0001", message: "refused", hint } }).db).mergeLocations({
        userId: USER,
        sourceId: LOCATION,
        targetId: ID,
        sourceRevision: 3,
      });
    await expect(merge("media_location_changed")).resolves.toBe("changed");
    await expect(merge("media_location_not_found")).resolves.toBe("not_found");
    await expect(merge("media_location_merge_story")).resolves.toBe("not_found");
    await expect(merge("media_location_merge_input")).rejects.toThrow("location repository mergeLocations failed: P0001");
  });

  it("sets a scene's location as the user's (upsert on the scene key, the snapshot as given, the run cleared)", async () => {
    const { db, queries } = recordingRpcClient({ data: null, error: null });
    const write = {
      userId: USER,
      storyId: STORY,
      episodeId: ID,
      episodeVersionId: V_A,
      sceneNumber: 2,
      sourceLocation: "Town archive",
      sourceTimeOfDay: "day",
      locationId: null,
    };

    await expect(createLocationRepository(db).setSceneLocation(write)).resolves.toBe("saved");

    const [[values, options]] = argsOf(queries[0], "upsert") as [[Record<string, unknown>, unknown]];
    expect(queries[0].table).toBe("media_location_scenes");
    expect(values).toEqual({
      user_id: USER,
      story_id: STORY,
      episode_id: ID,
      episode_version_id: V_A,
      scene_number: 2,
      source_location: "Town archive",
      source_time_of_day: "day",
      location_id: null,
      assigned_by: "user",
      run_id: null,
    });
    expect(options).toEqual({ onConflict: "episode_version_id,scene_number" });
    const gone = recordingRpcClient({ data: null, error: { code: "23503", message: 'violates foreign key constraint "media_location_scenes_location_fk"' } });
    await expect(createLocationRepository(gone.db).setSceneLocation(write)).resolves.toBe("location_missing");
    const stale = recordingRpcClient({ data: null, error: { code: "P0001", message: "snapshot differs", hint: "media_location_scene_snapshot" } });
    await expect(createLocationRepository(stale.db).setSceneLocation(write)).rejects.toThrow("setSceneLocation failed: P0001");
  });

  it("inserts carried mappings ignoring scenes mapped meanwhile, in (script version, scene) order — never updating", async () => {
    const { db, queries } = recordingRpcClient({ data: [{ scene_number: 1 }, { scene_number: 3 }], error: null });
    const row = (episodeVersionId: string, sceneNumber: number) => ({
      episodeId: ID,
      episodeVersionId,
      sceneNumber,
      sourceLocation: "Harbor",
      sourceTimeOfDay: "night",
      locationId: LOCATION,
      assignedBy: "carried" as const,
    });

    await expect(
      createLocationRepository(db).insertCarriedScenes({ userId: USER, storyId: STORY, rows: [row(V_B, 1), row(V_A, 3), row(V_A, 1)] }),
    ).resolves.toBe(2);

    const [[values, options]] = argsOf(queries[0], "upsert") as [[Record<string, unknown>[], unknown]];
    expect(values.map((value) => [value.episode_version_id, value.scene_number])).toEqual([
      [V_A, 1],
      [V_A, 3],
      [V_B, 1],
    ]);
    expect(values.every((value) => value.assigned_by === "carried" && value.run_id === null && value.location_id === LOCATION)).toBe(true);
    expect(options).toEqual({ onConflict: "episode_version_id,scene_number", ignoreDuplicates: true });
    await expect(createLocationRepository(recordingRpcClient({ data: [], error: null }).db).insertCarriedScenes({ userId: USER, storyId: STORY, rows: [] })).resolves.toBe(0);
  });

  it("reads mappings of at most 80 script versions at a time (under PostgREST's 1,000-row page)", async () => {
    const { db, queries } = recordingRpcClient({ data: [], error: null });
    const ids = Array.from({ length: 80 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);

    await createLocationRepository(db).listSceneRows(USER, ids);

    expect(argsOf(queries[0], "eq")).toEqual([["user_id", USER]]);
    expect(argsOf(queries[0], "in")).toEqual([["episode_version_id", ids]]);
    expect(argsOf(queries[0], "limit")).toEqual([[960]]);
    await expect(createLocationRepository(db).listSceneRows(USER, [...ids, V_A])).rejects.toBeInstanceOf(RangeError);
    await expect(createLocationRepository(db).listSceneRows(USER, [])).resolves.toEqual([]);
  });

  it("applies an extraction through media_apply_location_extraction; a settled run and a content rejection are told apart", async () => {
    const result = { newLocations: [{ id: LOCATION, name: "Harbor wall" }], mappedScenes: 2, unplacedScenes: 0, keptScenes: 0 };
    const { db, rpcs } = recordingRpcClient({ data: { replayed: false, result, locationIds: [LOCATION] }, error: null });
    const write = {
      userId: USER,
      runId: ID,
      newLocations: [TEXT],
      scenes: [
        { episodeVersionId: V_A, sceneNumber: 1, newLocationIndex: 0 },
        { episodeVersionId: V_A, sceneNumber: 2, locationId: LOCATION },
      ],
      unplacedScenes: 1,
      model: "fake-model-1",
      inputTokens: 1200,
      outputTokens: 900,
      latencyMs: 40,
    };

    await expect(createLocationRepository(db).applyExtraction(write)).resolves.toEqual({ replayed: false, result });

    expect(rpcs).toEqual([
      {
        name: "media_apply_location_extraction",
        args: {
          p_user_id: USER,
          p_run_id: ID,
          p_new_locations: [{ name: "Harbor wall", description: "Wet granite.", dayNotes: "", nightNotes: "Lamps." }],
          p_scenes: write.scenes,
          p_unplaced_scenes: 1,
          p_model: "fake-model-1",
          p_input_tokens: 1200,
          p_output_tokens: 900,
          p_latency_ms: 40,
        },
      },
    ]);
    const settled = recordingRpcClient({ data: null, error: { code: "P0001", message: "run is settled", hint: "media_location_apply_settled" } });
    await expect(createLocationRepository(settled.db).applyExtraction(write)).resolves.toBe("settled");
    const rejected = recordingRpcClient({ data: null, error: { code: "23514", message: 'violates check constraint "media_locations_description_check"' } });
    await expect(createLocationRepository(rejected.db).applyExtraction(write)).rejects.toBeInstanceOf(ContentRejectedError);
    const full = recordingRpcClient({ data: null, error: { code: "P0001", message: "location limit reached", hint: "media_location_limit" } });
    const error = await createLocationRepository(full.db).applyExtraction(write).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ContentRejectedError);
  });
});

describe("look rule queries (V-4)", () => {
  it("makes the story page's queries, scoped to the user's runs of the story, never memoized", async () => {
    const { db, queries } = recordingRpcClient({ data: [], error: null });
    const lookRuns = createLookRunQueries(db, USER, STORY);

    await lookRuns.recent(20);
    await lookRuns.latestCompletedCast();
    await lookRuns.latestRedraftAfter("mara quinn", "2026-10-13T12:00:00.000Z");

    for (const query of queries) {
      expect(query.table).toBe("visual_bible_runs");
      expect(argsOf(query, "eq").slice(0, 2)).toEqual([
        ["user_id", USER],
        ["story_id", STORY],
      ]);
      expect(methods(query)).toContain("abortSignal");
      expect(String(argsOf(query, "select")[0][0])).not.toMatch(/\*|request_id|direction|episode_versions/);
    }
    expect(argsOf(queries[0], "limit")).toEqual([[20]]);
    expect(argsOf(queries[2], "eq")).toContainEqual(["target_name_key", "mara quinn"]);
    expect(argsOf(queries[2], "gt")).toEqual([["completed_at", "2026-10-13T12:00:00.000Z"]]);
  });
});
