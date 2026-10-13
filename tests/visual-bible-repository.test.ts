import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { ContentRejectedError } from "@/lib/ai/paid-operation";
import { VISUAL_BIBLE_BUSY, createVisualBibleRepository, type NewVisualBibleRun } from "@/lib/visual-bible/repository";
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
