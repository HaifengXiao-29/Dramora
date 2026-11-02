import { describe, expect, it } from "vitest";

import { ContentRejectedError } from "@/lib/ai/paid-operation";
import { MEDIA_LIMITS } from "@/lib/config/media";
import {
  MediaRuleError,
  STORY_BUSY,
  SUBJECT_BUSY,
  WORKER_STATUSES,
  createMediaRepository,
  type NewMediaAsset,
  type NewMediaJob,
} from "@/lib/media/repository";
import { SupabaseRecorder } from "@/tests/support/supabase-recorder";

const JOB = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const has = SupabaseRecorder.has;

function setup() {
  const db = new SupabaseRecorder();
  return { db, repo: createMediaRepository(db.client()) };
}

const NEW_JOB: NewMediaJob = {
  userId: USER,
  requestId: "44444444-4444-4444-8444-444444444444",
  kind: "character_reference",
  characterId: "55555555-5555-4555-8555-555555555555",
  shotId: null,
  locationId: null,
  creditsCharged: 10,
  estimateUsdMicros: 33_600,
  provider: "fake-image",
  model: "fake-image-1",
  priceVersion: "v1",
  input: { v: 1 },
};

const NEW_ASSET: NewMediaAsset = {
  id: JOB,
  userId: USER,
  storyId: "66666666-6666-4666-8666-666666666666",
  kind: "character_reference",
  characterId: NEW_JOB.characterId,
  shotId: null,
  locationId: null,
  jobId: JOB,
  bucket: "media",
  path: "u/s/f.png",
  mime: "image/png",
  byteSize: 10,
  width: 768,
  height: 1376,
  durationMs: null,
  videoCodec: null,
  hasAudio: null,
  sha256: "0".repeat(64),
  provider: "fake-image",
  model: "fake-image-1",
};

describe("the media repository's worker writes", () => {
  it("guard every update by the job, its status AND this worker's lease", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: JOB }], error: null }, { data: [], error: null });

    await expect(repo.updateLeased(JOB, "worker-1", ["running"], { status: "queued", next_run_at: "2026-10-10T12:00:00.000Z" })).resolves.toBe(true);
    const calls = db.last("media_jobs");
    expect(has(calls, "update", { status: "queued", next_run_at: "2026-10-10T12:00:00.000Z" })).toBe(true);
    expect(has(calls, "eq", "id", JOB)).toBe(true);
    expect(has(calls, "eq", "lease_owner", "worker-1")).toBe(true);
    expect(has(calls, "in", "status", ["running"])).toBe(true);

    // No row matched (the lease moved on): false, nothing else happens.
    await expect(repo.updateLeased(JOB, "worker-1", ["running"], { lease_owner: null })).resolves.toBe(false);
  });

  it("marks a job completed only under the lease, with its asset and cost", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: JOB }], error: null });
    await expect(repo.markCompleted(JOB, "w", ["provider_processing"], { outputAssetId: JOB, actualUsdMicros: 7 })).resolves.toBe(true);
    const calls = db.last("media_jobs");
    expect(has(calls, "update", { status: "completed", output_asset_id: JOB, actual_usd_micros: 7 })).toBe(true);
    expect(has(calls, "eq", "lease_owner", "w")).toBe(true);
    expect(has(calls, "in", "status", ["provider_processing"])).toBe(true);
  });

  it("settles under the lease (forLease): active statuses and this lease only; CANCELLED → cancelled", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: JOB }], error: null }, { data: [{ id: JOB }], error: null }, { data: null, error: null });
    const store = repo.forLease(JOB, "w");

    await expect(store.markFailed(JOB, { errorCode: "REFUSED", refunded: false })).resolves.toBe(true);
    let calls = db.last("media_jobs");
    expect(has(calls, "update", { status: "failed", error_code: "REFUSED", error_retryable: false, credits_refunded: false })).toBe(true);
    expect(has(calls, "in", "status", [...WORKER_STATUSES])).toBe(true);
    expect(has(calls, "eq", "lease_owner", "w")).toBe(true);

    await store.markFailed(JOB, { errorCode: "CANCELLED", refunded: false });
    expect(has(db.last("media_jobs"), "update", { status: "cancelled", error_code: "CANCELLED", error_retryable: true, credits_refunded: false })).toBe(true);

    await store.markRefunded(JOB);
    calls = db.last("media_jobs");
    expect(has(calls, "update", { credits_refunded: true })).toBe(true);
    expect(has(calls, "in", "status", ["failed", "cancelled"])).toBe(true);

    await expect(store.markFailed("someone-else", { errorCode: "REFUSED", refunded: false })).rejects.toThrow(/another job/);
  });

  it("settles an unstarted job only from the given statuses (and only if never submitted, when asked)", async () => {
    const { db, repo } = setup();
    db.respond({ data: [], error: null }, { data: [], error: null });
    await expect(repo.unleased(JOB, ["queued"], { unsubmitted: true }).markFailed(JOB, { errorCode: "CANCELLED", refunded: false })).resolves.toBe(false);
    let calls = db.last("media_jobs");
    expect(has(calls, "in", "status", ["queued"])).toBe(true);
    expect(has(calls, "is", "submitted_at", null)).toBe(true);

    await repo.unleased(JOB, ["claimed"]).markFailed(JOB, { errorCode: "CREDITS_FAILED", refunded: false });
    calls = db.last("media_jobs");
    expect(has(calls, "in", "status", ["claimed"])).toBe(true);
    expect(calls.some((call) => call.method === "is" && call.args[0] === "submitted_at")).toBe(false);
    expect(calls.some((call) => call.method === "eq" && call.args[0] === "attempts")).toBe(false);
  });

  it("settles an unstarted job only if no worker ever started it, when asked (attempts = 0: an image call may have been billed)", async () => {
    const { db, repo } = setup();
    db.respond({ data: [], error: null });
    await expect(
      repo.unleased(JOB, ["queued"], { unsubmitted: true, uncalled: true }).markFailed(JOB, { errorCode: "CANCELLED", refunded: false }),
    ).resolves.toBe(false);
    const calls = db.last("media_jobs");
    expect(has(calls, "in", "status", ["queued"])).toBe(true);
    expect(has(calls, "is", "submitted_at", null)).toBe(true);
    expect(has(calls, "eq", "attempts", 0)).toBe(true);
  });

  it("leaves a tombstone for a file without an asset row, idempotently (unique bucket + path)", async () => {
    const { db, repo } = setup();
    db.respond({ data: null, error: null }, { data: null, error: { code: "08006", message: "down" } });
    await repo.addTombstone("media", "u/s/f.png");
    const calls = db.last("media_storage_tombstones");
    expect(has(calls, "upsert", { bucket: "media", path: "u/s/f.png" }, { onConflict: "bucket,path", ignoreDuplicates: true })).toBe(true);
    await expect(repo.addTombstone("media", "u/s/f.png")).rejects.toThrow(/addTombstone/);
  });

  it("queues, deletes and wakes only jobs in the right state", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: JOB }], error: null }, { data: null, error: null }, { data: [], error: null });
    await expect(repo.markQueued(JOB)).resolves.toBe(true);
    expect(has(db.last("media_jobs"), "eq", "status", "claimed")).toBe(true);
    await repo.deleteClaim(JOB);
    expect(has(db.last("media_jobs"), "delete")).toBe(true);
    expect(has(db.last("media_jobs"), "eq", "status", "claimed")).toBe(true);
    await expect(repo.wakeJob(JOB, new Date("2026-10-10T12:00:00Z"))).resolves.toBe(false);
    const wake = db.last("media_jobs");
    expect(has(wake, "update", { next_run_at: "2026-10-10T12:00:00.000Z" })).toBe(true);
    expect(has(wake, "in", "status", ["queued", "provider_processing", "reconciling"])).toBe(true);
    expect(has(wake, "is", "lease_owner", null)).toBe(true);
  });

  it("leases through media_claim_jobs with the provider slots", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: JOB }], error: null });
    await expect(repo.claimJobs("w", 4, 120, { "fake-video": 3 })).resolves.toEqual([{ id: JOB }]);
    expect(db.rpcs).toEqual([{ name: "media_claim_jobs", args: { p_worker: "w", p_limit: 4, p_lease_seconds: 120, p_slots: { "fake-video": 3 } } }]);
  });
});

describe("the media repository's claims, spend and assets", () => {
  it("claims idempotently per (user, request id) and reports a busy subject", async () => {
    const { db, repo } = setup();
    db.respond(
      { data: [{ id: JOB, status: "claimed" }], error: null },
      { data: [], error: null },
      { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "media_jobs_one_active_idx"' } },
      { data: null, error: { code: "23503", message: "fk" } },
    );
    await expect(repo.claimJob(NEW_JOB)).resolves.toEqual({ id: JOB, status: "claimed" });
    const upsert = db.last("media_jobs").find((call) => call.method === "upsert");
    expect(upsert?.args[1]).toEqual({ onConflict: "user_id,request_id", ignoreDuplicates: true });
    expect(upsert?.args[0]).toMatchObject({ user_id: USER, credits_charged: 10, estimate_usd_micros: 33_600 });
    expect(upsert?.args[0]).not.toHaveProperty("status");

    await expect(repo.claimJob(NEW_JOB)).resolves.toBeNull();
    await expect(repo.claimJob(NEW_JOB)).resolves.toBe(SUBJECT_BUSY);
    await expect(repo.claimJob(NEW_JOB)).rejects.toThrow(/claimJob failed: 23503/);
  });

  it("reports a story with its jobs in progress at the limit (the claim trigger's hint) as STORY_BUSY, nothing else", async () => {
    const { db, repo } = setup();
    db.respond(
      {
        data: null,
        error: { code: "P0001", hint: "media_story_in_flight", message: "media story s already has 2 generations in progress" },
      },
      // Another media rule stays a MediaRuleError; the same hint with another code is an ordinary failure.
      { data: null, error: { code: "P0001", hint: "media_job_transition", message: "nope" } },
      { data: null, error: { code: "XX000", hint: "media_story_in_flight", message: "odd" } },
    );
    await expect(repo.claimJob(NEW_JOB)).resolves.toBe(STORY_BUSY);
    const refused = repo.claimJob(NEW_JOB);
    await expect(refused).rejects.toBeInstanceOf(MediaRuleError);
    await expect(repo.claimJob(NEW_JOB)).rejects.toThrow(/claimJob failed: XX000/);
  });

  it("reserves spend fail-closed: only an explicit true reserves; errors throw", async () => {
    const { db, repo } = setup();
    const caps = { userDayMicros: 1, userMonthMicros: 2, globalDayMicros: 3, globalMonthMicros: 4 };
    db.respond({ data: true, error: null }, { data: false, error: null }, { data: null, error: null }, { data: null, error: { code: "22023", message: "bad" } });
    await expect(repo.reserveSpend(JOB, USER, 9, caps)).resolves.toBe(true);
    expect(db.rpcs[0]).toEqual({
      name: "media_reserve_spend",
      args: { p_job_id: JOB, p_user_id: USER, p_estimate_micros: 9, p_user_day_cap: 1, p_user_month_cap: 2, p_global_day_cap: 3, p_global_month_cap: 4 },
    });
    await expect(repo.reserveSpend(JOB, USER, 9, caps)).resolves.toBe(false);
    await expect(repo.reserveSpend(JOB, USER, 9, caps)).resolves.toBe(false);
    await expect(repo.reserveSpend(JOB, USER, 9, caps)).rejects.toThrow(/reserveSpend failed/);
  });

  it("counts a subject's generations as its unfinished jobs plus the ready files jobs produced (each job once; P1.4 review)", async () => {
    const { db, repo } = setup();
    const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    db.respond(
      // Unfinished jobs, then ready files: the active job's file is being stored (the same id) → counted once.
      { data: [{ id: A }], error: null },
      { data: [{ job_id: A }, { job_id: B }], error: null },
    );
    await expect(repo.countSubjectJobs("keyframe", NEW_JOB.characterId as string, MEDIA_LIMITS.regenerationsPerSubject)).resolves.toBe(2);
    const [jobs, assets] = db.queries.slice(-2);
    expect(jobs.table).toBe("media_jobs");
    expect(has(jobs.calls, "eq", "kind", "keyframe")).toBe(true);
    expect(has(jobs.calls, "eq", "shot_id", NEW_JOB.characterId)).toBe(true);
    expect(has(jobs.calls, "in", "status", ["claimed", "queued", "running", "provider_processing", "reconciling"])).toBe(true);
    expect(has(jobs.calls, "limit", MEDIA_LIMITS.regenerationsPerSubject)).toBe(true);
    // Completed jobs aren't counted by status: only their files that are still ready (retention frees the limit).
    expect(jobs.calls.some((call) => call.method === "in" && JSON.stringify(call.args).includes("completed"))).toBe(false);
    expect(assets.table).toBe("media_assets");
    expect(has(assets.calls, "eq", "kind", "keyframe")).toBe(true);
    expect(has(assets.calls, "eq", "shot_id", NEW_JOB.characterId)).toBe(true);
    expect(has(assets.calls, "eq", "status", "ready")).toBe(true);
    expect(has(assets.calls, "not", "job_id", "is", null)).toBe(true);
    for (const query of [jobs, assets]) expect(query.calls.some((call) => call.method === "abortSignal")).toBe(true);

    // A character reference counts by character; the count never exceeds the cap; an error throws.
    db.respond({ data: [], error: null }, { data: [A, B, JOB].map((id) => ({ job_id: id })), error: null });
    await expect(repo.countSubjectJobs("character_reference", A, 2)).resolves.toBe(2);
    expect(has(db.last("media_assets"), "eq", "character_id", A)).toBe(true);
    db.respond({ data: [], error: null }, { data: null, error: { code: "57014", message: "timeout" } });
    await expect(repo.countSubjectJobs("video_clip", A, 5)).rejects.toThrow(/countSubjectJobs failed/);
  });

  it("extends a reservation before an image retry fail-closed: only an explicit true allows the call; errors throw", async () => {
    const { db, repo } = setup();
    const caps = { userDayMicros: 1, userMonthMicros: 2, globalDayMicros: 3, globalMonthMicros: 4 };
    db.respond({ data: true, error: null }, { data: false, error: null }, { data: null, error: null }, { data: null, error: { code: "22023", message: "bad" } });
    await expect(repo.extendSpend(JOB, USER, 18, caps)).resolves.toBe(true);
    expect(db.rpcs[0]).toEqual({
      name: "media_extend_spend",
      args: { p_job_id: JOB, p_user_id: USER, p_total_micros: 18, p_user_day_cap: 1, p_user_month_cap: 2, p_global_day_cap: 3, p_global_month_cap: 4 },
    });
    await expect(repo.extendSpend(JOB, USER, 18, caps)).resolves.toBe(false);
    await expect(repo.extendSpend(JOB, USER, 18, caps)).resolves.toBe(false);
    await expect(repo.extendSpend(JOB, USER, 18, caps)).rejects.toThrow(/extendSpend failed/);
  });

  it("finalizes spend with a cost, or releases with none", async () => {
    const { db, repo } = setup();
    await repo.finalizeSpend(JOB, null, true);
    await repo.finalizeSpend(JOB, 42, false);
    expect(db.rpcs).toEqual([
      { name: "media_finalize_spend", args: { p_job_id: JOB, p_actual_micros: null, p_release: true } },
      { name: "media_finalize_spend", args: { p_job_id: JOB, p_actual_micros: 42, p_release: false } },
    ]);
  });

  it("inserts one asset per job: a second insert of the same id is 'exists'; other conflicts throw", async () => {
    const { db, repo } = setup();
    db.respond(
      { data: null, error: null },
      { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "media_assets_pkey"' } },
      { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "media_assets_path_unique"' } },
    );
    await expect(repo.insertAsset(NEW_ASSET)).resolves.toBe("inserted");
    expect(db.last("media_assets").find((call) => call.method === "insert")?.args[0]).toMatchObject({ id: JOB, job_id: JOB, bucket: "media" });
    await expect(repo.insertAsset(NEW_ASSET)).resolves.toBe("exists");
    await expect(repo.insertAsset(NEW_ASSET)).rejects.toThrow(/insertAsset failed: 23505/);
  });

  it("reports the database's media rules as MediaRuleError and content refusals as ContentRejectedError", async () => {
    const { db, repo } = setup();
    db.respond(
      { data: null, error: { code: "P0001", hint: "media_shot_limit", message: "shot limit reached" } },
      { data: null, error: { code: "23514", message: "check" } },
      { data: null, error: { code: "P0001", hint: "something_else", message: "x" } },
    );
    const shot = {
      userId: USER,
      storyId: NEW_ASSET.storyId,
      episodeId: JOB,
      episodeVersionId: JOB,
      sceneNumber: 1,
      position: 0,
      prompt: "p",
      durationSeconds: 5,
      audioMode: "off" as const,
    };
    const rule = await repo.insertShot(shot).catch((error: unknown) => error);
    expect(rule).toBeInstanceOf(MediaRuleError);
    expect((rule as MediaRuleError).hint).toBe("media_shot_limit");
    await expect(repo.insertShot(shot)).rejects.toBeInstanceOf(ContentRejectedError);
    const other = await repo.insertShot(shot).catch((error: unknown) => error);
    expect(other).not.toBeInstanceOf(MediaRuleError);
    expect(other).toBeInstanceOf(Error);
  });

  it("reads jobs and assets fresh (never memoized after a write) and filters by owner", async () => {
    const { db, repo } = setup();
    await repo.findJobByRequest(USER, NEW_JOB.requestId);
    let calls = db.last("media_jobs");
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(calls.some((call) => call.method === "abortSignal" && call.args[0] instanceof AbortSignal)).toBe(true);
    await repo.findAsset(USER, JOB);
    calls = db.last("media_assets");
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(calls.some((call) => call.method === "abortSignal")).toBe(true);
  });

  it("finds unsettled jobs: stale claims and pending refunds only", async () => {
    const { db, repo } = setup();
    await repo.findUnsettled(USER, new Date("2026-10-10T12:00:00Z"));
    const calls = db.last("media_jobs");
    expect(
      has(calls, "or", "and(status.eq.claimed,created_at.lt.2026-10-10T12:00:00.000Z),and(status.in.(failed,cancelled),credits_refunded.eq.false)"),
    ).toBe(true);
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
  });

  it("checks media access by the user's media_access row, fresh; any error throws (the service fails closed)", async () => {
    const { db, repo } = setup();
    db.respond(
      { data: { user_id: USER, video_tester: false }, error: null },
      { data: { user_id: USER, video_tester: true }, error: null },
      { data: null, error: null },
      { data: { user_id: USER, video_tester: "true" }, error: null },
      { data: { user_id: USER }, error: null },
      { data: null, error: { code: "42501", message: "permission denied for table media_access" } },
    );
    await expect(repo.getMediaAccess(USER)).resolves.toEqual({ videoTester: false });
    const calls = db.last("media_access");
    expect(has(calls, "select", "user_id, video_tester")).toBe(true);
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(has(calls, "maybeSingle")).toBe(true);
    expect(calls.some((call) => call.method === "abortSignal" && call.args[0] instanceof AbortSignal)).toBe(true);
    // A video tester (P1.3): only an explicit true.
    await expect(repo.getMediaAccess(USER)).resolves.toEqual({ videoTester: true });
    // No row: no access.
    await expect(repo.getMediaAccess(USER)).resolves.toBeNull();
    await expect(repo.getMediaAccess(USER)).resolves.toEqual({ videoTester: false });
    await expect(repo.getMediaAccess(USER)).resolves.toEqual({ videoTester: false });
    await expect(repo.getMediaAccess(USER)).rejects.toThrow(/getMediaAccess failed: 42501/);
  });

  it("sets or clears the approved reference of the user's own character only; the database's pointer rule is a MediaRuleError", async () => {
    const { db, repo } = setup();
    const CHARACTER = NEW_JOB.characterId as string;
    db.respond(
      { data: [{ id: CHARACTER, approved_asset_id: JOB }], error: null },
      { data: [], error: null },
      { data: [{ id: CHARACTER, approved_asset_id: null }], error: null },
      { data: null, error: { code: "P0001", hint: "media_asset_pointer", message: "the approved reference must be a ready reference image" } },
      { data: null, error: { code: "08006", message: "down" } },
    );

    await expect(repo.approveReference(USER, CHARACTER, JOB)).resolves.toEqual({ id: CHARACTER, approved_asset_id: JOB });
    let calls = db.last("media_characters");
    expect(has(calls, "update", { approved_asset_id: JOB })).toBe(true);
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(has(calls, "eq", "id", CHARACTER)).toBe(true);
    // Only the pointer: never the profile revision or anything else.
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({ approved_asset_id: JOB });

    // Not the user's character (or gone): no row.
    await expect(repo.approveReference(USER, CHARACTER, JOB)).resolves.toBeNull();

    await expect(repo.approveReference(USER, CHARACTER, null)).resolves.toEqual({ id: CHARACTER, approved_asset_id: null });
    calls = db.last("media_characters");
    expect(has(calls, "update", { approved_asset_id: null })).toBe(true);
    expect(has(calls, "eq", "user_id", USER)).toBe(true);

    const rule = await repo.approveReference(USER, CHARACTER, JOB).catch((error: unknown) => error);
    expect(rule).toBeInstanceOf(MediaRuleError);
    expect((rule as MediaRuleError).hint).toBe("media_asset_pointer");
    const outage = await repo.approveReference(USER, CHARACTER, JOB).catch((error: unknown) => error);
    expect(outage).not.toBeInstanceOf(MediaRuleError);
    expect(outage).toBeInstanceOf(Error);
  });

  it("records a late cost only once, on a settled job", async () => {
    const { db, repo } = setup();
    await repo.recordActualCost(JOB, 5);
    const calls = db.last("media_jobs");
    expect(has(calls, "update", { actual_usd_micros: 5 })).toBe(true);
    expect(has(calls, "in", "status", ["completed", "failed", "cancelled"])).toBe(true);
    expect(has(calls, "is", "actual_usd_micros", null)).toBe(true);
  });
});

describe("the media repository's shots (P1.3)", () => {
  const SHOT = "77777777-7777-4777-8777-777777777777";
  const VERSION = "88888888-8888-4888-8888-888888888888";
  const ASSET = "99999999-9999-4999-8999-999999999999";
  const DIRECTION = { prompt: "Rain on the glass.", durationSeconds: 8, audioMode: "off" as const };

  it("reads shots with their revision, fresh, by owner; lists a version's shots bounded and in order", async () => {
    const { db, repo } = setup();
    await repo.findShot(USER, SHOT);
    let calls = db.last("media_shots");
    expect((calls.find((call) => call.method === "select")?.args[0] as string).split(", ")).toContain("revision");
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(calls.some((call) => call.method === "abortSignal")).toBe(true);

    db.respond({ data: [{ id: SHOT, revision: 2 }], error: null });
    await expect(repo.listShots(USER, VERSION)).resolves.toEqual([{ id: SHOT, revision: 2 }]);
    calls = db.last("media_shots");
    expect((calls.find((call) => call.method === "select")?.args[0] as string).split(", ")).toContain("revision");
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(has(calls, "eq", "episode_version_id", VERSION)).toBe(true);
    expect(calls.filter((call) => call.method === "order").map((call) => call.args[0])).toEqual(["scene_number", "position", "created_at"]);
    expect(has(calls, "limit", MEDIA_LIMITS.shotsPerVersion)).toBe(true);
    expect(calls.some((call) => call.method === "abortSignal")).toBe(true);
    db.respond({ data: null, error: { code: "08006", message: "down" } });
    await expect(repo.listShots(USER, VERSION)).rejects.toThrow(/listShots failed: 08006/);
  });

  it("saves a shot's direction as a compare-and-swap on the shown revision of the user's own shot, never the revision itself", async () => {
    const { db, repo } = setup();
    db.respond({ data: [{ id: SHOT, revision: 4 }], error: null }, { data: [], error: null }, { data: null, error: { code: "23514", message: "check" } });
    await expect(repo.updateShot(USER, SHOT, 3, DIRECTION)).resolves.toEqual({ id: SHOT, revision: 4 });
    const calls = db.last("media_shots");
    // Only the direction: the database owns the revision; the pin, the characters and the pointers stay.
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({ prompt: DIRECTION.prompt, duration_seconds: 8, audio_mode: "off" });
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(has(calls, "eq", "id", SHOT)).toBe(true);
    expect(has(calls, "eq", "revision", 3)).toBe(true);
    expect((calls.find((call) => call.method === "select")?.args[0] as string).split(", ")).toContain("revision");
    // Edited meanwhile (or not the user's): nothing matched.
    await expect(repo.updateShot(USER, SHOT, 3, DIRECTION)).resolves.toBeNull();
    await expect(repo.updateShot(USER, SHOT, 3, DIRECTION)).rejects.toThrow(/updateShot failed: 23514/);
  });

  it.each([
    ["approveKeyframe", "keyframe_asset_id"],
    ["selectTake", "selected_take_asset_id"],
  ] as const)("%s sets or clears only %s of the user's own shot; the pointer rule is a MediaRuleError", async (method, column) => {
    const { db, repo } = setup();
    db.respond(
      { data: [{ id: SHOT, [column]: ASSET }], error: null },
      { data: [], error: null },
      { data: [{ id: SHOT, [column]: null }], error: null },
      { data: null, error: { code: "P0001", hint: "media_asset_pointer", message: "must be a ready asset of this shot" } },
      { data: null, error: { code: "08006", message: "down" } },
    );
    await expect(repo[method](USER, SHOT, ASSET)).resolves.toEqual({ id: SHOT, [column]: ASSET });
    let calls = db.last("media_shots");
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({ [column]: ASSET });
    expect(has(calls, "eq", "user_id", USER)).toBe(true);
    expect(has(calls, "eq", "id", SHOT)).toBe(true);
    await expect(repo[method](USER, SHOT, ASSET)).resolves.toBeNull();
    await expect(repo[method](USER, SHOT, null)).resolves.toEqual({ id: SHOT, [column]: null });
    calls = db.last("media_shots");
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({ [column]: null });
    const rule = await repo[method](USER, SHOT, ASSET).catch((error: unknown) => error);
    expect(rule).toBeInstanceOf(MediaRuleError);
    expect((rule as MediaRuleError).hint).toBe("media_asset_pointer");
    const outage = await repo[method](USER, SHOT, ASSET).catch((error: unknown) => error);
    expect(outage).not.toBeInstanceOf(MediaRuleError);
    expect(outage).toBeInstanceOf(Error);
  });

  it("removes the user's shot only without jobs; a job claimed meanwhile (the deferred key at commit) is 'in_use'", async () => {
    const { db, repo } = setup();
    db.respond(
      // No jobs → deleted.
      { data: [], error: null },
      { data: [{ id: SHOT }], error: null },
      // A job → kept, no delete sent.
      { data: [{ id: JOB }], error: null },
      // No jobs, but nothing deleted (not the user's, or gone).
      { data: [], error: null },
      { data: [], error: null },
      // A job claimed between the check and the delete.
      { data: [], error: null },
      {
        data: null,
        error: {
          code: "23503",
          message: 'update or delete on table "media_shots" violates foreign key constraint "media_jobs_shot_owner_fk" on table "media_jobs"',
        },
      },
      // Any other failure throws.
      { data: [], error: null },
      { data: null, error: { code: "08006", message: "down" } },
      { data: null, error: { code: "08006", message: "down" } },
    );

    await expect(repo.removeShot(USER, SHOT)).resolves.toBe("removed");
    const jobs = db.queries.filter((query) => query.table === "media_jobs").at(-1)?.calls ?? [];
    expect(has(jobs, "eq", "user_id", USER)).toBe(true);
    expect(has(jobs, "eq", "shot_id", SHOT)).toBe(true);
    // Any job counts, whatever its status.
    expect(jobs.some((call) => call.method === "in" || (call.method === "eq" && call.args[0] === "status"))).toBe(false);
    expect(jobs.some((call) => call.method === "abortSignal")).toBe(true);
    const shots = db.last("media_shots");
    expect(has(shots, "delete")).toBe(true);
    expect(has(shots, "eq", "user_id", USER)).toBe(true);
    expect(has(shots, "eq", "id", SHOT)).toBe(true);

    const before = db.queries.filter((query) => query.table === "media_shots").length;
    await expect(repo.removeShot(USER, SHOT)).resolves.toBe("in_use");
    expect(db.queries.filter((query) => query.table === "media_shots")).toHaveLength(before);

    await expect(repo.removeShot(USER, SHOT)).resolves.toBe("not_found");
    await expect(repo.removeShot(USER, SHOT)).resolves.toBe("in_use");
    await expect(repo.removeShot(USER, SHOT)).rejects.toThrow(/removeShot failed: 08006/);
    await expect(repo.removeShot(USER, SHOT)).rejects.toThrow(/removeShot failed: 08006/);
  });
});
