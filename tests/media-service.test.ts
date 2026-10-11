import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { MEDIA_CREDIT_COSTS } from "@/lib/config/credits";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { MEDIA_TIMINGS, getMediaConfig } from "@/lib/media/config";
import { MediaError, type MediaErrorCode } from "@/lib/media/errors";
import { imageJobInputSchema, videoJobInputSchema } from "@/lib/media/job-input";
import { mediaCreditReference } from "@/lib/media/settlement";
import { FAKE_IMAGE_PRICES, FAKE_VIDEO_PRICES_PER_SECOND } from "@/tests/support/fake-media";
import { OTHER_USER, USER, createMediaHarness } from "@/tests/support/media-harness";

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function expectMediaError(promise: Promise<unknown>, code: MediaErrorCode) {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(MediaError);
  expect((error as MediaError).code).toBe(code);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("starting a media job", () => {
  it("claims, reserves the estimated spend, charges once with the job's reference, and queues it", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();

    const outcome = await h.start({ kind: "character_reference", subjectId: character.id });

    expect(outcome).toMatchObject({ kind: "character_reference", status: "queued", creditsCharged: MEDIA_CREDIT_COSTS.IMAGE, replayed: false });
    const job = h.repo.job(outcome.jobId);
    expect(job).toMatchObject({
      user_id: USER,
      character_id: character.id,
      shot_id: null,
      status: "queued",
      credits_charged: MEDIA_CREDIT_COSTS.IMAGE,
      estimate_usd_micros: FAKE_IMAGE_PRICES["1K"],
      provider: h.image.name,
      model: h.image.model,
      price_version: h.image.priceVersion,
      attempts: 0,
    });
    // The provider request is frozen at the claim, in the shape the worker accepts.
    expect(imageJobInputSchema.parse(job.input)).toMatchObject({ storyId: character.story_id, size: "1K", references: [] });
    expect((job.input as { prompt: string }).prompt).toContain("<appearance>\nShort dark hair, green raincoat.\n</appearance>");

    expect(h.ledger.deductCalls).toEqual([
      {
        userId: USER,
        amount: MEDIA_CREDIT_COSTS.IMAGE,
        referenceId: mediaCreditReference(outcome.jobId),
        type: "generation",
        description: "Character reference image",
        metadata: { media_job_id: outcome.jobId, operation: "image" },
      },
    ]);
    expect(h.ledger.balance(USER)).toBe(1_000 - MEDIA_CREDIT_COSTS.IMAGE);
    expect(h.repo.reservations.get(outcome.jobId)).toMatchObject({ user_id: USER, estimate_micros: FAKE_IMAGE_PRICES["1K"], released_at: null });
    // Order: claim → confirm → reserve → charge → queued.
    const order = h.repo.calls.map((call) => call.method).filter((m) => ["claimJob", "reserveSpend", "markQueued"].includes(m));
    expect(order).toEqual(["claimJob", "reserveSpend", "markQueued"]);
  });

  it("prices clips per second by audio mode and keyframes with their references", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const elias = h.seedCharacter(USER, story, "Elias Venn");
    const references = [await h.approvedReference(mara), await h.approvedReference(elias)];
    const shot = await h.seedShot({ characters: [mara, elias], keyframe: true, durationSeconds: 8, audioMode: "off" });

    const keyframe = await h.start({ kind: "keyframe", subjectId: shot.id });
    const keyframeJob = h.repo.job(keyframe.jobId);
    const input = imageJobInputSchema.parse(keyframeJob.input);
    expect(input.references.map((reference) => reference.assetId).sort()).toEqual(references.map((asset) => asset.id).sort());
    expect(input.prompt).toContain("Mara Quinn");
    expect(input.prompt).toContain("Elias Venn");
    expect(keyframe.creditsCharged).toBe(MEDIA_CREDIT_COSTS.IMAGE);

    const clip = await h.start({ kind: "video_clip", subjectId: shot.id });
    const clipJob = h.repo.job(clip.jobId);
    expect(clip.creditsCharged).toBe(8 * MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_SILENT);
    expect(clipJob.estimate_usd_micros).toBe(8 * FAKE_VIDEO_PRICES_PER_SECOND.off);
    expect(videoJobInputSchema.parse(clipJob.input)).toMatchObject({ durationSeconds: 8, audio: "off" });
    expect(h.ledger.deductCalls.at(-1)).toMatchObject({ description: "Video clip", metadata: { media_job_id: clip.jobId, operation: "video" } });
  });

  it("replays a duplicate request: one job, one charge, one provider call", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const requestId = randomUUID();

    const first = await h.service.startJob(USER, { kind: "character_reference", subjectId: character.id, requestId });
    const again = await h.service.startJob(USER, { kind: "character_reference", subjectId: character.id, requestId });
    expect(again).toEqual({ ...first, replayed: true });

    await h.tick();
    const later = await h.service.startJob(USER, { kind: "character_reference", subjectId: character.id, requestId });
    expect(later).toMatchObject({ jobId: first.jobId, status: "succeeded", replayed: true });

    expect(h.repo.jobs.size).toBe(1);
    expect(h.chargesOf(first.jobId)).toBe(1);
    expect(h.ledger.charged()).toEqual([mediaCreditReference(first.jobId)]);
    expect(h.image.calls).toBe(1);
  });

  it("replays concurrent duplicates of one request: one job, one charge, one video submit", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const requestId = randomUUID();

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () => h.service.startJob(USER, { kind: "video_clip", subjectId: shot.id, requestId })),
    );
    const jobIds = new Set(outcomes.map((outcome) => outcome.jobId));
    expect(jobIds.size).toBe(1);
    expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
    const [jobId] = [...jobIds];
    expect(h.repo.jobs.size).toBe(1);
    expect(h.ledger.deductCalls).toHaveLength(1);
    expect(h.chargesOf(jobId)).toBe(1);

    await h.tick();
    await h.tick();
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("allows one active job per subject: concurrent starts with different requests get one job and one charge", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => h.start({ kind: "character_reference", subjectId: character.id })),
    );
    const started = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
    expect(started).toHaveLength(1);
    expect(refused).toHaveLength(3);
    for (const result of refused) expect((result.reason as MediaError).code).toBe("GENERATION_IN_PROGRESS");
    expect([...h.repo.jobs.values()].filter((job) => job.status !== "failed")).toHaveLength(1);
    expect(h.ledger.deductCalls).toHaveLength(1);

    // Once it finished, a regeneration is a new job (and a new charge).
    await h.tick();
    const next = await h.start({ kind: "character_reference", subjectId: character.id });
    expect(next.replayed).toBe(false);
    expect(h.ledger.deductCalls).toHaveLength(2);
  });

  it("refuses when the spending caps say no: nothing claimed, nothing charged", async () => {
    const h = createMediaHarness({
      caps: { userDayMicros: FAKE_IMAGE_PRICES["1K"] - 1, userMonthMicros: 40_000_000, globalDayMicros: 20_000_000, globalMonthMicros: 200_000_000 },
    });
    const character = h.seedCharacter();

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "SPEND_LIMIT");

    expect(h.repo.callsOf("claimJob")).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.reservations.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    expect(h.image.calls).toBe(0);
  });

  it("refuses over the user's daily cap after earlier spend, and over the global caps", async () => {
    const h = createMediaHarness({
      caps: { userDayMicros: 2 * FAKE_IMAGE_PRICES["1K"], userMonthMicros: 40_000_000, globalDayMicros: 20_000_000, globalMonthMicros: 200_000_000 },
    });
    const story = h.seedStory();
    const characters = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, story, name));
    await h.start({ kind: "character_reference", subjectId: characters[0].id });
    await h.start({ kind: "character_reference", subjectId: characters[1].id });
    await h.tick();
    await expectMediaError(h.start({ kind: "character_reference", subjectId: characters[2].id }), "SPEND_LIMIT");
    expect(h.ledger.deductCalls).toHaveLength(2);

    const g = createMediaHarness({
      caps: { userDayMicros: 8_000_000, userMonthMicros: 40_000_000, globalDayMicros: FAKE_IMAGE_PRICES["1K"], globalMonthMicros: 200_000_000 },
    });
    await g.start({ kind: "character_reference", subjectId: g.seedCharacter(OTHER_USER).id }, OTHER_USER);
    await expectMediaError(g.start({ kind: "character_reference", subjectId: g.seedCharacter().id }), "SPEND_LIMIT");
    expect(g.ledger.deductCalls.map((call) => call.userId)).toEqual([OTHER_USER]);
  });

  it("refuses when the spending-cap check fails (fail closed): the claim is undone, nothing charged", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.repo.failNext("reserveSpend");

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "SPEND_LIMIT");

    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);

    // A reservation whose answer was lost counts as refused too, and is released with the claim.
    h.repo.loseNext("reserveSpend");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "SPEND_LIMIT");
    expect(h.repo.jobs.size).toBe(0);
    expect([...h.repo.reservations.values()].every((row) => row.released_at !== null)).toBe(true);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("is unavailable without spending caps, when disabled, or without a provider for the kind — before any claim", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const shot = await h.seedShot({ keyframe: true });
    const base = h.config.current;

    h.config.current = { ...base, enabled: false, reason: "no_spend_caps", spendCaps: null };
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "MEDIA_UNAVAILABLE");
    h.config.current = { ...base, spendCaps: null };
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "MEDIA_UNAVAILABLE");
    h.config.current = { ...base, enabled: false, reason: "disabled" };
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "MEDIA_UNAVAILABLE");
    h.config.current = { ...base, providers: { ...base.providers, video: null } };
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "MEDIA_UNAVAILABLE");
    h.config.current = { ...base, providers: { ...base.providers, image: null } };
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "MEDIA_UNAVAILABLE");

    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.repo.callsOf("findJobByRequest")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("is unavailable with the real configuration when caps are missing or invalid, even with providers wired in", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    vi.stubEnv("MEDIA_ENABLED", "true");
    vi.stubEnv("MEDIA_SPEND_USER_DAILY_USD", "8");
    vi.stubEnv("MEDIA_SPEND_USER_MONTHLY_USD", "40");
    vi.stubEnv("MEDIA_SPEND_GLOBAL_DAILY_USD", "");
    vi.stubEnv("MEDIA_SPEND_GLOBAL_MONTHLY_USD", "200");
    h.config.current = getMediaConfig({ providers: h.providers });
    expect(h.config.current.enabled).toBe(false);
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "MEDIA_UNAVAILABLE");

    vi.stubEnv("MEDIA_SPEND_GLOBAL_DAILY_USD", "-5");
    h.config.current = getMediaConfig({ providers: h.providers });
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "MEDIA_UNAVAILABLE");

    vi.stubEnv("MEDIA_SPEND_GLOBAL_DAILY_USD", "20");
    h.config.current = getMediaConfig({ providers: h.providers });
    expect(h.config.current.enabled).toBe(true);
    await expect(h.start({ kind: "character_reference", subjectId: character.id })).resolves.toMatchObject({ status: "queued" });
    expect(h.repo.callsOf("claimJob")).toHaveLength(1);
  });

  it("only starts the owner's subjects", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter(OTHER_USER);
    const shot = await h.seedShot({ userId: OTHER_USER, keyframe: true });

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "CHARACTER_NOT_FOUND");
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "SHOT_NOT_FOUND");
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "SHOT_NOT_FOUND");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: "not-a-uuid" }), "START_FAILED");
    await expectMediaError(h.service.startJob("not-a-user", { kind: "keyframe", subjectId: shot.id, requestId: randomUUID() }), "UNAUTHORIZED");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("never replays another user's request id", async () => {
    const h = createMediaHarness();
    const theirs = h.seedCharacter(OTHER_USER);
    const mine = h.seedCharacter(USER);
    const requestId = randomUUID();
    const first = await h.service.startJob(OTHER_USER, { kind: "character_reference", subjectId: theirs.id, requestId });
    const second = await h.service.startJob(USER, { kind: "character_reference", subjectId: mine.id, requestId });
    expect(second.jobId).not.toBe(first.jobId);
    expect(second.replayed).toBe(false);
  });

  it("needs approved references for a keyframe and an approved keyframe for a clip", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const juno = h.seedCharacter(USER, story, "Juno Park");
    await h.approvedReference(mara);
    const shot = await h.seedShot({ characters: [mara, juno] });

    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "REFERENCE_REQUIRED");
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "KEYFRAME_REQUIRED");

    // A keyframe too large to send to the video provider doesn't count.
    const big = h.repo.seedAsset({ userId: USER, storyId: story.id, kind: "keyframe", shotId: shot.id, byteSize: MEDIA_LIMITS.maxKeyframeInputBytes + 1 });
    h.repo.setKeyframe(shot.id, big.id);
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "KEYFRAME_REQUIRED");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
  });

  it("limits paid generations per subject", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    for (let i = 0; i < MEDIA_LIMITS.regenerationsPerSubject; i++) {
      await h.start({ kind: "character_reference", subjectId: character.id });
      await h.tick();
    }
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "REGENERATION_LIMIT");
    expect(h.ledger.deductCalls).toHaveLength(MEDIA_LIMITS.regenerationsPerSubject);
  });

  it("refuses over the per-user media limits before anything is written (and replays a twin)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const characters = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, story, name));
    await h.start({ kind: "character_reference", subjectId: characters[0].id });
    await h.start({ kind: "character_reference", subjectId: characters[1].id });
    expect(RATE_LIMITS.mediaInFlight.limit).toBe(2);
    await expectMediaError(h.start({ kind: "character_reference", subjectId: characters[2].id }), "RUNNING_LIMIT");
    expect(h.repo.callsOf("claimJob")).toHaveLength(2);

    const fresh = createMediaHarness();
    const character = fresh.seedCharacter();
    fresh.counters.setUsed("mediaFailures", USER, RATE_LIMITS.mediaFailures.limit);
    await expectMediaError(fresh.start({ kind: "character_reference", subjectId: character.id }), "FAILURE_LIMIT");
    fresh.counters.setUsed("mediaFailures", USER, 0).setUsed("mediaAttempts", USER, RATE_LIMITS.mediaAttempts.limit);
    await expectMediaError(fresh.start({ kind: "character_reference", subjectId: character.id }), "ATTEMPT_LIMIT");
    expect(fresh.repo.callsOf("claimJob")).toHaveLength(0);
    expect(fresh.ledger.deductCalls).toHaveLength(0);
  });

  it("undoes the claim when concurrent starts pass admit together (confirm)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const characters = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, story, name));
    const results = await Promise.allSettled(characters.map((character) => h.start({ kind: "character_reference", subjectId: character.id })));
    const refused = results.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
    expect(refused.length).toBeGreaterThanOrEqual(1);
    for (const result of refused) expect((result.reason as MediaError).code).toBe("RUNNING_LIMIT");
    expect(h.repo.jobs.size).toBe(results.length - refused.length);
    expect(h.repo.jobs.size).toBeLessThanOrEqual(RATE_LIMITS.mediaInFlight.limit);
    expect(h.ledger.deductCalls).toHaveLength(results.length - refused.length);
    expect([...h.repo.reservations.values()].filter((row) => row.released_at === null)).toHaveLength(h.repo.jobs.size);
  });

  it("undoes the claim and releases the reservation when credits are short", async () => {
    const h = createMediaHarness({ balance: MEDIA_CREDIT_COSTS.IMAGE - 1 });
    const character = h.seedCharacter();
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "INSUFFICIENT_CREDITS");
    expect(h.repo.jobs.size).toBe(0);
    expect([...h.repo.reservations.values()]).toHaveLength(1);
    expect([...h.repo.reservations.values()][0].released_at).not.toBeNull();
    expect(h.ledger.charged()).toEqual([]);
  });

  it("settles a failed charge as CREDITS_FAILED; a charge that never landed is final after the deferral, without a refund", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.ledger.failNextDeduct("error");

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "START_FAILED");

    const [job] = [...h.repo.jobs.values()];
    expect(job).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
    expect(h.repo.reservations.get(job.id)?.released_at).not.toBeNull();
    // Not yet final: a lost charge may still land.
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(job.id).credits_refunded).toBe(false);

    h.clock.advance(MEDIA_TIMINGS.chargeSettledAfterMs);
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(job.id).credits_refunded).toBe(true);
    expect(h.refundsOf(job.id)).toBe(0);
    expect(h.ledger.balance(USER)).toBe(1_000);
  });

  it("refunds a charge whose answer was lost exactly once", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.ledger.failNextDeduct("lost");

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "START_FAILED");

    const [job] = [...h.repo.jobs.values()];
    expect(h.repo.job(job.id)).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: true });
    expect(h.refundsOf(job.id)).toBe(1);
    for (let i = 0; i < 3; i++) {
      h.clock.advance(MEDIA_TIMINGS.chargeSettledAfterMs);
      await h.service.settleUnfinished(USER);
      await h.tick();
    }
    expect(h.refundsOf(job.id)).toBe(1);
    expect(h.refundCallsOf(job.id)).toBe(1);
    expect(h.ledger.balance(USER)).toBe(1_000);
    expect(h.image.calls).toBe(0);
  });

  it("settles a charged job it couldn't queue — also when the queue write did land but no worker took it yet", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.repo.failNext("markQueued");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "START_FAILED");
    const [job] = [...h.repo.jobs.values()];
    expect(h.repo.job(job.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(h.refundsOf(job.id)).toBe(1);

    const g = createMediaHarness();
    const other = g.seedCharacter();
    g.repo.loseNext("markQueued");
    // The write landed: the job is queued. Settling it as interrupted is still allowed (no worker took it yet), so it is refunded.
    await expectMediaError(g.start({ kind: "character_reference", subjectId: other.id }), "START_FAILED");
    const [lost] = [...g.repo.jobs.values()];
    expect(g.repo.job(lost.id)).toMatchObject({ status: "failed", credits_refunded: true });
    expect(g.refundsOf(lost.id)).toBe(1);
    await g.tick();
    expect(g.image.calls).toBe(0);
  });
});

describe("cancelling a media job", () => {
  it("cancels a queued job before it is sent: cancelled, refunded once, spend released", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });

    const cancelled = await h.service.cancelJob(USER, jobId);
    expect(cancelled).toMatchObject({ jobId, status: "cancelled", replayed: false });
    expect(h.repo.job(jobId)).toMatchObject({ status: "cancelled", error_code: "CANCELLED", credits_refunded: true });
    expect(h.refundsOf(jobId)).toBe(1);
    expect(h.repo.reservations.get(jobId)?.released_at).not.toBeNull();
    expect(h.ledger.balance(USER)).toBe(1_000);

    // Again: idempotent, no second refund; the worker never runs it.
    await expect(h.service.cancelJob(USER, jobId)).resolves.toMatchObject({ status: "cancelled", replayed: true });
    await h.tick();
    await h.service.settleUnfinished(USER);
    expect(h.refundCallsOf(jobId)).toBe(1);
    expect(h.image.calls).toBe(0);
  });

  it("refuses to cancel once a job was sent to a provider, and other users' jobs", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const { jobId } = await h.start({ kind: "video_clip", subjectId: shot.id });

    await expectMediaError(h.service.cancelJob(OTHER_USER, jobId), "JOB_NOT_FOUND");
    await expectMediaError(h.service.cancelJob(USER, randomUUID()), "JOB_NOT_FOUND");
    await expectMediaError(h.service.cancelJob(USER, "nope"), "JOB_NOT_FOUND");

    await h.tick();
    expect(h.repo.job(jobId).status).toBe("provider_processing");
    await expectMediaError(h.service.cancelJob(USER, jobId), "NOT_CANCELLABLE");
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("refuses to cancel a clip queued again after an ambiguous submit (it may exist at the provider)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await h.start({ kind: "video_clip", subjectId: shot.id });
    await h.tick();
    expect(h.repo.job(jobId).status).toBe("reconciling");
    await h.tickUntil(() => h.repo.job(jobId).status === "queued", { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 5 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued" });
    expect(h.repo.job(jobId).submitted_at).not.toBeNull();
    await expectMediaError(h.service.cancelJob(USER, jobId), "NOT_CANCELLABLE");
  });

  it("refuses to cancel an image job queued again after a provider call (it may have been generated and billed): no refund, spend kept", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.image.failWith("AMBIGUOUS");
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 1, submitted_at: null });
    expect(h.image.calls).toBe(1);

    await expectMediaError(h.service.cancelJob(USER, jobId), "NOT_CANCELLABLE");
    expect(h.repo.job(jobId).status).toBe("queued");
    // Refused up front: no settlement is even attempted.
    expect(h.repo.callsOf("markFailed")).toHaveLength(0);
    expect(h.refundCallsOf(jobId)).toBe(0);
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null });
  });

  it("refuses the cancel when a worker called the provider between the cancel's read and its write", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.image.failWith("AMBIGUOUS");
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
    // The cancel reads the job untouched (attempts 0); a worker tick calls the provider before the cancel writes.
    const findJob = h.repo.findJob.bind(h.repo);
    let raced = false;
    h.repo.findJob = async (userId: string, id: string) => {
      const row = await findJob(userId, id);
      if (!raced) {
        raced = true;
        await h.tick();
      }
      return row;
    };

    await expectMediaError(h.service.cancelJob(USER, jobId), "NOT_CANCELLABLE");
    expect(h.image.calls).toBe(1);
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 1 });
    expect(h.refundCallsOf(jobId)).toBe(0);
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null });
  });

  it("still cancels a clip whose submits were refused before any task existed (nothing at the provider)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    h.video.failSubmitTransiently(1, "RATE_LIMITED");
    const { jobId } = await h.start({ kind: "video_clip", subjectId: shot.id });
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 1, submitted_at: null });

    await expect(h.service.cancelJob(USER, jobId)).resolves.toMatchObject({ status: "cancelled" });
    expect(h.refundsOf(jobId)).toBe(1);
    expect(h.repo.reservations.get(jobId)?.released_at).not.toBeNull();
  });

  it("loses a race with a worker cleanly: exactly one of cancel and run applies", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
    h.image.latencyMs = 5;
    const [cancel, summary] = await Promise.allSettled([h.service.cancelJob(USER, jobId), h.tick()]);
    const job = h.repo.job(jobId);
    if (cancel.status === "fulfilled") {
      expect(job.status).toBe("cancelled");
      expect(h.image.calls).toBe(0);
      expect(h.refundsOf(jobId)).toBe(1);
    } else {
      expect((cancel.reason as MediaError).code).toBe("NOT_CANCELLABLE");
      expect(job.status).toBe("succeeded");
      expect(h.refundsOf(jobId)).toBe(0);
    }
    expect(summary.status).toBe("fulfilled");
  });
});

describe("settleUnfinished", () => {
  it("settles a claim its start request left behind (after claimedStaleMs), refunding a charge that landed once", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    // The start request died right after charging (before queueing it).
    h.repo.failNext("markQueued");
    h.repo.failNext("markFailed");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "START_FAILED");
    const [job] = [...h.repo.jobs.values()];
    expect(job.status).toBe("claimed");

    await h.service.settleUnfinished(USER);
    expect(h.repo.job(job.id).status).toBe("claimed");

    h.clock.advance(MEDIA_TIMINGS.claimedStaleMs + 1);
    await h.service.settleUnfinished(USER);
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(job.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(h.refundsOf(job.id)).toBe(1);
    expect(h.refundCallsOf(job.id)).toBe(1);
    expect(h.repo.reservations.get(job.id)?.released_at).not.toBeNull();
  });

  it("retries a refund that didn't go through, once it can", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
    h.ledger.failNextRefunds(1);
    await h.service.cancelJob(USER, jobId);
    expect(h.repo.job(jobId)).toMatchObject({ status: "cancelled", credits_refunded: false });

    await h.service.settleUnfinished(USER);
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(jobId).credits_refunded).toBe(true);
    expect(h.refundsOf(jobId)).toBe(1);
  });

  it("never touches jobs a worker has, and never throws", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const { jobId } = await h.start({ kind: "video_clip", subjectId: shot.id });
    await h.tick();
    h.clock.advance(48 * 3_600_000);
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(jobId).status).toBe("provider_processing");

    h.repo.failNext("findUnsettled");
    await expect(h.service.settleUnfinished(USER)).resolves.toBeUndefined();
  });
});

describe("characters, shots and assets", () => {
  it("creates a character profile once per bible name (case-insensitive) and only for names in the current bible", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const first = await h.service.ensureCharacterProfile(USER, story.id, "  mara quinn ");
    expect(first).toMatchObject({ display_name: "Mara Quinn", story_id: story.id, linked_story_version_id: story.current_version_id });
    const again = await h.service.ensureCharacterProfile(USER, story.id, "MARA QUINN");
    expect(again.id).toBe(first.id);
    const concurrent = await Promise.all([1, 2, 3].map(() => h.service.ensureCharacterProfile(USER, story.id, "Juno Park")));
    expect(new Set(concurrent.map((row) => row.id)).size).toBe(1);

    await expectMediaError(h.service.ensureCharacterProfile(USER, story.id, "Nobody"), "CHARACTER_NOT_IN_STORY");
    await expectMediaError(h.service.ensureCharacterProfile(OTHER_USER, story.id, "Mara Quinn"), "STORY_NOT_FOUND");
    await expectMediaError(h.service.ensureCharacterProfile(USER, "x", "Mara Quinn"), "STORY_NOT_FOUND");
  });

  it("updates a profile as a new revision, only for its owner", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const updated = await h.service.updateCharacterProfile(USER, character.id, {
      appearance: "Tall,\r\nfreckles\u0000",
      wardrobe: "Navy coat",
      consistentTraits: "Scar over left eyebrow",
    });
    expect(updated).toMatchObject({ appearance: "Tall,\nfreckles", wardrobe: "Navy coat", profile_revision: 2 });
    await expectMediaError(
      h.service.updateCharacterProfile(OTHER_USER, character.id, { appearance: "", wardrobe: "", consistentTraits: "" }),
      "CHARACTER_NOT_FOUND",
    );
    await expectMediaError(
      h.service.updateCharacterProfile(USER, character.id, { appearance: "x".repeat(601), wardrobe: "", consistentTraits: "" }),
      "SAVE_FAILED",
    );
  });

  it("creates shots pinned to a completed, generated script version with the story's characters", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id, scenes: [1, 2] });
    const input = { episodeVersionId: version.id, sceneNumber: 2, prompt: "Rain on the glass.", durationSeconds: 5, audioMode: "native", characterIds: [mara.id] } as const;

    const shot = await h.service.createShot(USER, { ...input, characterIds: [...input.characterIds] });
    expect(shot).toMatchObject({ episode_version_id: version.id, episode_id: version.episodeId, story_id: story.id, scene_number: 2, position: 0 });
    expect(h.repo.shotCharacters).toEqual([{ shot_id: shot.id, character_id: mara.id, user_id: USER }]);
    const second = await h.service.createShot(USER, { ...input, characterIds: [] });
    expect(second.position).toBe(1);

    await expectMediaError(h.service.createShot(USER, { ...input, characterIds: [], sceneNumber: 3 }), "SCENE_NOT_FOUND");
    await expectMediaError(h.service.createShot(OTHER_USER, { ...input, characterIds: [] }), "EPISODE_VERSION_NOT_FOUND");
    const edit = h.repo.seedVersion({ userId: USER, storyId: story.id, kind: "edit" });
    await expectMediaError(h.service.createShot(USER, { ...input, characterIds: [], episodeVersionId: edit.id }), "EPISODE_VERSION_NOT_ELIGIBLE");
    const processing = h.repo.seedVersion({ userId: USER, storyId: story.id, status: "processing" });
    await expectMediaError(
      h.service.createShot(USER, { ...input, characterIds: [], episodeVersionId: processing.id }),
      "EPISODE_VERSION_NOT_ELIGIBLE",
    );
    const elsewhere = h.seedCharacter(USER, h.seedStory(), "Elias Venn");
    await expectMediaError(h.service.createShot(USER, { ...input, characterIds: [elsewhere.id] }), "CHARACTER_NOT_FOUND");
    const theirs = h.seedCharacter(OTHER_USER, h.seedStory(OTHER_USER), "Juno Park");
    await expectMediaError(h.service.createShot(USER, { ...input, characterIds: [theirs.id] }), "CHARACTER_NOT_FOUND");
  });

  it("removes a shot whose character links couldn't be saved", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id });
    h.repo.failNext("addShotCharacters");
    await expectMediaError(
      h.service.createShot(USER, { episodeVersionId: version.id, sceneNumber: 1, prompt: "p", durationSeconds: 5, audioMode: "off", characterIds: [mara.id] }),
      "SAVE_FAILED",
    );
    expect(h.repo.shots.size).toBe(0);
  });

  it("returns an asset only to its owner, and only while it is ready", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const asset = await h.approvedReference(character);
    await expect(h.service.getOwnedAsset(USER, asset.id)).resolves.toMatchObject({ id: asset.id, path: asset.path, mime: "image/png" });
    await expect(h.service.getOwnedAsset(USER, asset.id.toUpperCase())).resolves.toMatchObject({ id: asset.id });
    await expect(h.service.getOwnedAsset(OTHER_USER, asset.id)).resolves.toBeNull();
    await expect(h.service.getOwnedAsset(USER, randomUUID())).resolves.toBeNull();
    await expect(h.service.getOwnedAsset(USER, "../../etc/passwd")).resolves.toBeNull();
    await expect(h.service.getOwnedAsset("", asset.id)).resolves.toBeNull();
    (h.repo.assets.get(asset.id) as { status: string }).status = "deleted";
    await expect(h.service.getOwnedAsset(USER, asset.id)).resolves.toBeNull();
  });
});
