import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { MEDIA_CREDIT_COSTS } from "@/lib/config/credits";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS, getMediaConfig, type MediaConfig } from "@/lib/media/config";
import { MEDIA_ERROR_MESSAGES, MediaError, type MediaErrorCode } from "@/lib/media/errors";
import { imageJobInputSchema, videoJobInputSchema } from "@/lib/media/job-input";
import { MediaRuleError, STORY_BUSY, type MediaAssetRow, type MediaCharacterRow } from "@/lib/media/repository";
import { mediaCreditReference } from "@/lib/media/settlement";
import { createMediaService, productionVideoTermsConfirmed } from "@/lib/media/service";
import { sampleStoryBible } from "@/tests/support/fake-ai";
import { FAKE_IMAGE_PRICES, FAKE_VIDEO_PRICES_PER_SECOND, FakeImageProvider, FakeVideoProvider, pngBytes } from "@/tests/support/fake-media";
import { OTHER_USER, ROOMY_CAPS, USER, createMediaHarness, type MediaHarness } from "@/tests/support/media-harness";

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

    const request = { kind: "character_reference", subjectId: character.id, requestId, shownRevision: character.profile_revision } as const;

    const first = await h.service.startJob(USER, request);
    const again = await h.service.startJob(USER, request);
    expect(again).toEqual({ ...first, replayed: true });

    await h.tick();
    const later = await h.service.startJob(USER, request);
    expect(later).toMatchObject({ jobId: first.jobId, status: "completed", replayed: true });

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
      Array.from({ length: 5 }, () => h.service.startJob(USER, { kind: "video_clip", subjectId: shot.id, requestId, shotRevision: shot.revision })),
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
    const before = h.repo.calls.length;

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
    // Only the user's replay lookup (a request that already has a job is answered with it): no subject, access or claim.
    expect(h.repo.calls.slice(before).map((call) => call.method)).toEqual(Array(5).fill("findJobByRequest"));
    expect(h.repo.calls.slice(before).every((call) => call.args[0] === USER)).toBe(true);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("replays a charged start after media was switched off or the user's access withdrawn — never 'you haven't been charged'", async () => {
    const h = createMediaHarness();
    const mara = h.seedCharacter();
    const request = { kind: "character_reference", subjectId: mara.id, requestId: randomUUID(), shownRevision: mara.profile_revision } as const;
    const first = await h.service.startJob(USER, request);
    expect(first).toMatchObject({ status: "queued", replayed: false });
    const base = h.config.current;

    // The kill switch (or a missing cap, or no provider) after the charge: the retry gets its job back.
    for (const config of [
      { ...base, enabled: false, reason: "disabled" },
      { ...base, spendCaps: null },
      { ...base, providers: { ...base.providers, image: null } },
    ] as MediaConfig[]) {
      h.config.current = config;
      await expect(h.service.startJob(USER, request)).resolves.toEqual({ ...first, replayed: true });
    }
    // Access withdrawn after the charge: the same.
    h.config.current = base;
    h.repo.revokeAccess(USER);
    await expect(h.service.startJob(USER, request)).resolves.toEqual({ ...first, replayed: true });
    expect(h.ledger.deductCalls).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(1);

    // A new request is still refused, before anything is claimed or charged.
    await expectMediaError(h.service.startJob(USER, { ...request, requestId: randomUUID() }), "NO_MEDIA_ACCESS");
    h.repo.grantAccess(USER);
    h.config.current = { ...base, enabled: false, reason: "disabled" };
    await expectMediaError(h.service.startJob(USER, { ...request, requestId: randomUUID() }), "MEDIA_UNAVAILABLE");
    // Another user's request id is never a replay: refused like any new start.
    await expectMediaError(h.service.startJob(OTHER_USER, { ...request, subjectId: h.seedCharacter(OTHER_USER).id }), "MEDIA_UNAVAILABLE");
    expect(h.repo.jobs.size).toBe(1);
    expect(h.ledger.deductCalls).toHaveLength(1);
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
    const first = await h.service.startJob(OTHER_USER, { kind: "character_reference", subjectId: theirs.id, requestId, shownRevision: 1 });
    const second = await h.service.startJob(USER, { kind: "character_reference", subjectId: mine.id, requestId, shownRevision: 1 });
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

  it("frees the limit when a generation's file is deleted (retention): a subject whose files expired isn't a dead end (P1.4 review)", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const jobs: string[] = [];
    for (let i = 0; i < MEDIA_LIMITS.regenerationsPerSubject; i++) {
      jobs.push((await h.start({ kind: "character_reference", subjectId: character.id })).jobId);
      await h.tick();
    }
    expect(jobs.every((id) => h.repo.job(id).status === "completed")).toBe(true);
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "REGENERATION_LIMIT");

    // Retention marks the oldest file deleted (the job stays completed and keeps pointing at it): one generation is free again.
    const oldest = h.repo.assets.get(jobs[0]);
    if (!oldest) throw new Error("no asset");
    oldest.status = "deleted";
    expect(h.repo.job(jobs[0])).toMatchObject({ status: "completed", output_asset_id: jobs[0] });
    const again = await h.start({ kind: "character_reference", subjectId: character.id });
    expect(h.chargesOf(again.jobId)).toBe(1);
    await h.tick();
    expect(h.repo.job(again.jobId).status).toBe("completed");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "REGENERATION_LIMIT");

    // Every file gone: the subject can be generated the full number of times again. A job still running counts.
    for (const id of [...jobs, again.jobId]) {
      const asset = h.repo.assets.get(id);
      if (asset) asset.status = "deleted";
    }
    const running = await h.start({ kind: "character_reference", subjectId: character.id });
    expect(h.repo.job(running.jobId).status).toBe("queued");
    expect(await h.repo.countSubjectJobs("character_reference", character.id, MEDIA_LIMITS.regenerationsPerSubject)).toBe(1);
  });

  it("counts a keyframe or clip per shot by its active jobs and kept files, each job once", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const clip = await h.start({ kind: "video_clip", subjectId: shot.id });
    expect(await h.repo.countSubjectJobs("video_clip", shot.id, 5)).toBe(1);
    // The seeded keyframe has no job: it doesn't count; a ready file of the active clip job (being stored) counts once.
    expect(await h.repo.countSubjectJobs("keyframe", shot.id, 5)).toBe(0);
    h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    const being = [...h.repo.assets.values()].find((asset) => asset.kind === "video_clip");
    if (!being) throw new Error("no asset");
    being.job_id = clip.jobId;
    expect(await h.repo.countSubjectJobs("video_clip", shot.id, 5)).toBe(1);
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
    // Three stories: the per-story limit (2 in progress, at the claim) must not be what refuses the third.
    const characters = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, h.seedStory(), name));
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

describe("at most 2 jobs in progress per story (R-3: the database's limit at the claim, mirrored by the fake)", () => {
  it("refuses a third job in progress in one story as STORY_BUSY: nothing claimed, reserved or charged", async () => {
    // Room for more per user, so only the per-story limit can refuse.
    const h = createMediaHarness({ maxRunning: 10 });
    expect(MEDIA_LIMITS.inFlightPerStory).toBe(2);
    const story = h.seedStory();
    const [mara, elias, juno] = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, story, name));
    const shot = await h.seedShot({ characters: [] });
    const first = await h.start({ kind: "character_reference", subjectId: mara.id });
    await h.start({ kind: "character_reference", subjectId: elias.id });
    const balance = h.ledger.balance(USER);

    await expectMediaError(h.start({ kind: "character_reference", subjectId: juno.id }), "STORY_BUSY");
    expect(h.repo.jobs.size).toBe(2);
    expect(h.ledger.deductCalls).toHaveLength(2);
    expect(h.ledger.balance(USER)).toBe(balance);
    expect(h.repo.reservations.size).toBe(2);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith("media.story_busy", {
      userId: USER,
      kind: "character_reference",
      storyId: story.id,
    });

    // Another story (here a shot's) is unaffected.
    await expect(h.start({ kind: "keyframe", subjectId: shot.id })).resolves.toMatchObject({ status: "queued", replayed: false });

    // A retry of a claimed request is still answered with its job (never refused by the limit, never charged again).
    const replay = await h.start({ kind: "character_reference", subjectId: mara.id, requestId: (h.repo.job(first.jobId)).request_id });
    expect(replay).toMatchObject({ jobId: first.jobId, replayed: true });
    expect(h.chargesOf(first.jobId)).toBe(1);

    // Once one of them is done, the story has room again.
    await h.tick();
    expect(h.repo.job(first.jobId).status).toBe("completed");
    await expect(h.start({ kind: "character_reference", subjectId: juno.id })).resolves.toMatchObject({ status: "queued" });
  });

  it("concurrent starts for five subjects of one story: exactly two start and are charged; the rest are STORY_BUSY", async () => {
    const h = createMediaHarness({ maxRunning: 10 });
    const story = h.seedStory();
    const characters = ["Mara Quinn", "Elias Venn", "Juno Park", "Ada Low", "Iris Bell"].map((name) => h.seedCharacter(USER, story, name));
    const results = await Promise.allSettled(characters.map((character) => h.start({ kind: "character_reference", subjectId: character.id })));
    const refused = results.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(refused.map((result) => (result.reason as MediaError).code)).toEqual(["STORY_BUSY", "STORY_BUSY", "STORY_BUSY"]);
    expect(h.repo.jobs.size).toBe(2);
    expect(h.ledger.deductCalls).toHaveLength(2);
    expect([...h.repo.reservations.values()].filter((row) => row.released_at === null)).toHaveLength(2);
  });

  it("answers a twin of the same submission that was claimed meanwhile with its job, not STORY_BUSY", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const claim = h.repo.claimJob.bind(h.repo);
    // The twin's claim lands, and this one reports the story full (as the database would after it).
    vi.spyOn(h.repo, "claimJob").mockImplementationOnce(async (job) => {
      await claim(job);
      return STORY_BUSY;
    });
    const outcome = await h.start({ kind: "character_reference", subjectId: character.id });
    expect(outcome).toMatchObject({ replayed: true, status: "claimed" });
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("the fake's limit counts every in-progress status, any kinds together, and skips a retried request id", async () => {
    const h = createMediaHarness({ maxRunning: 10 });
    const story = h.seedStory();
    const [mara, elias, juno] = ["Mara Quinn", "Elias Venn", "Juno Park"].map((name) => h.seedCharacter(USER, story, name));
    const job = (characterId: string, requestId: string = randomUUID()) => ({
      userId: USER,
      requestId,
      kind: "character_reference" as const,
      characterId,
      shotId: null,
      locationId: null,
      creditsCharged: 10,
      estimateUsdMicros: 1,
      provider: "p",
      model: "m",
      priceVersion: "v",
      input: {},
    });
    const one = await h.repo.claimJob(job(mara.id));
    const two = await h.repo.claimJob(job(elias.id));
    if (!one || !two || typeof one === "symbol" || typeof two === "symbol") throw new Error("fixture: two claims");
    await expect(h.repo.claimJob(job(juno.id))).resolves.toBe(STORY_BUSY);
    await expect(h.repo.claimJob(job(juno.id, one.request_id))).resolves.toBeNull();
    const stored = h.repo.jobs.get(two.id);
    if (!stored) throw new Error("fixture: the second claim is stored");
    for (const status of ["queued", "running", "provider_processing", "reconciling"] as const) {
      stored.status = status;
      await expect(h.repo.claimJob(job(juno.id)), status).resolves.toBe(STORY_BUSY);
    }
    stored.status = "failed";
    await expect(h.repo.claimJob(job(juno.id))).resolves.toMatchObject({ status: "claimed" });
  });
});

describe("the media quota fails closed (R-7): a check that errors refuses before anything is claimed or charged", () => {
  it("refuses as QUOTA_UNAVAILABLE when the jobs in progress can't be counted (admit): nothing claimed, reserved or charged", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    h.repo.failNext("countActiveJobs");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "QUOTA_UNAVAILABLE");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.repo.reservations.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    expect(h.counters.used("mediaAttempts", USER)).toBe(0);
  });

  it.each(["isLimited", "consume"] as const)(
    "refuses as QUOTA_UNAVAILABLE when the limiter's %s fails: nothing claimed, reserved or charged",
    async (method) => {
      const h = createMediaHarness();
      const character = h.seedCharacter();
      vi.spyOn(h.counters, method).mockRejectedValueOnce(new Error("limiter down"));
      await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "QUOTA_UNAVAILABLE");
      expect(h.repo.callsOf("claimJob")).toHaveLength(0);
      expect(h.repo.reservations.size).toBe(0);
      expect(h.ledger.deductCalls).toHaveLength(0);
      // The next start, with the limiter back, goes through.
      await expect(h.start({ kind: "character_reference", subjectId: character.id })).resolves.toMatchObject({ status: "queued" });
    },
  );

  it("refuses as QUOTA_UNAVAILABLE when the recount after the claim fails (confirm): the claim is undone, nothing charged", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const count = h.repo.countActiveJobs.bind(h.repo);
    let calls = 0;
    vi.spyOn(h.repo, "countActiveJobs").mockImplementation(async (userId, cap) => {
      calls += 1;
      if (calls === 2) throw new Error("db down");
      return count(userId, cap);
    });
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "QUOTA_UNAVAILABLE");
    expect(h.repo.callsOf("claimJob")).toHaveLength(1);
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.reservations.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("still answers a replay while the quota can't be checked (replays are never refused)", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const requestId = randomUUID();
    const first = await h.start({ kind: "character_reference", subjectId: character.id, requestId });
    h.repo.failNext("countActiveJobs", 5);
    vi.spyOn(h.counters, "consume").mockRejectedValue(new Error("limiter down"));
    await expect(h.start({ kind: "character_reference", subjectId: character.id, requestId })).resolves.toMatchObject({
      jobId: first.jobId,
      replayed: true,
    });
    expect(h.chargesOf(first.jobId)).toBe(1);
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
      expect(job.status).toBe("completed");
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

// ====================================================================== P1.2

const PROFILE = { appearance: "Tall, freckles, silver braid", wardrobe: "Navy coat", consistentTraits: "Scar over the left eyebrow" };

/** Saves a profile of the sample bible's `name` on `storyId` from a page that showed `shownRevision`. */
const save = (h: MediaHarness, storyId: string, shownRevision: number, profile: Partial<typeof PROFILE> = {}, name = "Mara Quinn", userId = USER) =>
  h.service.saveCharacterProfile(userId, { storyId, name, profile: { ...PROFILE, ...profile }, shownRevision });

describe("media availability (invite-only)", () => {
  it("is available to an invited user when media is on with an image provider, naming the simulator as such", async () => {
    const h = createMediaHarness();
    const video = { available: true, provider: "kling" } as const;
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: true, imageProvider: "gemini", video });
    await expect(h.service.getAvailability(USER.toUpperCase())).resolves.toEqual({ available: true, imageProvider: "gemini", video });

    const base = h.config.current;
    h.config.current = { ...base, providers: { ...base.providers, image: new FakeImageProvider("simulated-image") } };
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: true, imageProvider: "simulated", video });
    h.config.current = { ...base, providers: { ...base.providers, image: new FakeImageProvider("gemini") } };
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: true, imageProvider: "gemini", video });
    // Video isn't needed for character references.
    h.config.current = { ...base, providers: { ...base.providers, video: null } };
    await expect(h.service.getAvailability(USER)).resolves.toMatchObject({ available: true });
  });

  it("says why media is unavailable — checking the configuration before reading access", async () => {
    const h = createMediaHarness();
    const base = h.config.current;
    const cases: [MediaConfig, string][] = [
      [{ ...base, enabled: false, reason: "disabled" }, "disabled"],
      [{ ...base, enabled: false, reason: "invalid_spend_caps", spendCaps: null }, "invalid_spend_caps"],
      [{ ...base, enabled: false, reason: "no_spend_caps", spendCaps: null }, "no_spend_caps"],
      [{ ...base, enabled: false, reason: "no_provider" }, "no_provider"],
      [{ ...base, enabled: false }, "disabled"],
      [{ ...base, spendCaps: null }, "no_spend_caps"],
      [{ ...base, providers: { ...base.providers, image: null } }, "no_image_provider"],
    ];
    for (const [config, reason] of cases) {
      h.config.current = config;
      await expect(h.service.getAvailability(USER), reason).resolves.toEqual({ available: false, reason });
    }
    expect(h.repo.callsOf("getMediaAccess")).toHaveLength(0);
  });

  it("is unavailable without a media_access row, and when access can't be checked (fail closed)", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: false, reason: "no_access" });
    await expect(h.service.getAvailability(OTHER_USER)).resolves.toMatchObject({ available: true });

    h.repo.failNext("getMediaAccess");
    await expect(h.service.getAvailability(OTHER_USER)).resolves.toEqual({ available: false, reason: "no_access" });
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith("media.access_check_failed", expect.objectContaining({ userId: OTHER_USER }));
    await expect(h.service.getAvailability(OTHER_USER)).resolves.toMatchObject({ available: true });

    await expect(h.service.getAvailability("not-a-user")).resolves.toEqual({ available: false, reason: "no_access" });
    await expect(h.service.getAvailability("")).resolves.toEqual({ available: false, reason: "no_access" });
  });

  it("never throws: a configuration that can't be read is unavailable", async () => {
    const h = createMediaHarness();
    Object.defineProperty(h.config, "current", {
      get() {
        throw new Error("config exploded");
      },
    });
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: false, reason: "disabled" });
  });
});

describe("invite-only access enforcement", () => {
  it("refuses every profile write, approval and start of a user without access, before anything else is read or written", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    const image = await h.referenceImage(character);
    const shot = await h.seedShot({ keyframe: true });
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id, scenes: [1] });
    const shotInput = { episodeVersionId: version.id, sceneNumber: 1, prompt: "Rain on the glass.", durationSeconds: 5, audioMode: "native", characterIds: [character.id] } as const;
    const shots = h.repo.shots.size;
    const before = h.repo.calls.length;

    await expectMediaError(h.service.ensureCharacterProfile(USER, story.id, "Mara Quinn"), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.updateCharacterProfile(USER, character.id, PROFILE), "NO_MEDIA_ACCESS");
    await expectMediaError(save(h, story.id, 1), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.approveReference(USER, character.id, image.id), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.clearReference(USER, character.id), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.createShot(USER, { ...shotInput, characterIds: [...shotInput.characterIds] }), "NO_MEDIA_ACCESS");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "NO_MEDIA_ACCESS");
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "NO_MEDIA_ACCESS");
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "NO_MEDIA_ACCESS");

    // Only the access lookups ran (a start first looks for its own earlier job — a replay is never refused):
    // nothing else read, created, saved, claimed or charged.
    expect(h.repo.calls.slice(before).map((call) => call.method)).toEqual([
      ...Array(6).fill("getMediaAccess"),
      ...Array(3).fill(["findJobByRequest", "getMediaAccess"]).flat(),
    ]);
    expect(h.repo.characters.get(character.id)).toMatchObject({ appearance: "Short dark hair, green raincoat.", profile_revision: 1, approved_asset_id: null });
    expect(h.repo.characters.size).toBe(1);
    expect(h.repo.shots.size).toBe(shots);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);

    // Invited, the same calls go through.
    h.repo.grantAccess(USER);
    await expect(h.service.approveReference(USER, character.id, image.id)).resolves.toMatchObject({
      character: { approved_asset_id: image.id },
      changed: true,
    });
    await expect(h.service.createShot(USER, { ...shotInput, characterIds: [...shotInput.characterIds] })).resolves.toMatchObject({
      episode_version_id: version.id,
    });
    await expect(h.start({ kind: "character_reference", subjectId: character.id })).resolves.toMatchObject({ status: "queued" });
  });

  it("fails closed when the access lookup fails", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    h.repo.failNext("getMediaAccess", 3);

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "NO_MEDIA_ACCESS");
    await expectMediaError(save(h, story.id, 1), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.clearReference(USER, character.id), "NO_MEDIA_ACCESS");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.repo.callsOf("updateCharacterProfile")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);

    await expect(h.start({ kind: "character_reference", subjectId: character.id })).resolves.toMatchObject({ status: "queued" });
  });

  it("refuses profile writes and approvals while media is unavailable (MEDIA_UNAVAILABLE), without reading access", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    const image = await h.referenceImage(character);
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id, scenes: [1] });
    const base = h.config.current;
    const off: MediaConfig[] = [
      { ...base, enabled: false, reason: "disabled" },
      { ...base, spendCaps: null },
      { ...base, providers: { ...base.providers, image: null } },
    ];
    for (const config of off) {
      h.config.current = config;
      await expectMediaError(h.service.ensureCharacterProfile(USER, story.id, "Juno Park"), "MEDIA_UNAVAILABLE");
      await expectMediaError(h.service.updateCharacterProfile(USER, character.id, PROFILE), "MEDIA_UNAVAILABLE");
      await expectMediaError(save(h, story.id, 1), "MEDIA_UNAVAILABLE");
      await expectMediaError(h.service.approveReference(USER, character.id, image.id), "MEDIA_UNAVAILABLE");
      await expectMediaError(h.service.clearReference(USER, character.id), "MEDIA_UNAVAILABLE");
      await expectMediaError(
        h.service.createShot(USER, { episodeVersionId: version.id, sceneNumber: 1, prompt: "p", durationSeconds: 5, audioMode: "off", characterIds: [] }),
        "MEDIA_UNAVAILABLE",
      );
    }
    expect(h.repo.callsOf("getMediaAccess")).toHaveLength(0);
    expect(h.repo.callsOf("findEpisodeVersion")).toHaveLength(0);
    expect(h.repo.shots.size).toBe(0);
    expect(h.repo.characters.size).toBe(1);
    expect(h.repo.characters.get(character.id)).toMatchObject({ profile_revision: 1, approved_asset_id: null });
  });

  it("never gates cancelling, settling or reading one's own media: with access revoked and media off, owners still cancel, get refunds and see their files", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const elias = h.seedCharacter(USER, story, "Elias Venn");
    const image = await h.referenceImage(mara);
    const queued = await h.start({ kind: "character_reference", subjectId: mara.id });
    const pending = await h.start({ kind: "character_reference", subjectId: elias.id });
    h.ledger.failNextRefunds(1);
    await h.service.cancelJob(USER, pending.jobId);
    expect(h.repo.job(pending.jobId)).toMatchObject({ status: "cancelled", credits_refunded: false });

    h.repo.revokeAccess(USER);
    h.config.current = { ...h.config.current, enabled: false, reason: "disabled", spendCaps: null };
    const lookups = h.repo.callsOf("getMediaAccess").length;

    await expect(h.service.cancelJob(USER, queued.jobId)).resolves.toMatchObject({ status: "cancelled" });
    expect(h.refundsOf(queued.jobId)).toBe(1);
    await h.service.settleUnfinished(USER);
    expect(h.repo.job(pending.jobId).credits_refunded).toBe(true);
    expect(h.refundsOf(pending.jobId)).toBe(1);
    await expect(h.service.getOwnedAsset(USER, image.id)).resolves.toMatchObject({ id: image.id });
    expect(h.repo.callsOf("getMediaAccess")).toHaveLength(lookups);
    expect(h.ledger.balance(USER)).toBe(1_000);
  });
});

describe("saving a character profile from the page (compare-and-swap on the revision)", () => {
  it("creates the profile on the first save (shown revision 0), then saves each shown revision once", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const first = await save(h, story.id, 0, { appearance: " Tall,\r\nfreckles\u0000" }, " mara QUINN ");
    expect(first).toMatchObject({
      display_name: "Mara Quinn",
      story_id: story.id,
      linked_story_version_id: story.current_version_id,
      appearance: "Tall,\nfreckles",
      wardrobe: "Navy coat",
      consistent_traits: "Scar over the left eyebrow",
      profile_revision: 2,
    });
    expect(h.repo.characters.size).toBe(1);

    const second = await save(h, story.id, 2, { wardrobe: "Red scarf" });
    expect(second).toMatchObject({ id: first.id, wardrobe: "Red scarf", profile_revision: 3 });
    expect(h.repo.characters.size).toBe(1);
  });

  it("accepts shown revision 0 or 1 for a profile nobody has saved yet (created by another tab)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const juno = await h.service.ensureCharacterProfile(USER, story.id, "Juno Park");
    expect(juno.profile_revision).toBe(1);
    await expect(save(h, story.id, 0, {}, "Juno Park")).resolves.toMatchObject({ id: juno.id, profile_revision: 2 });
    const elias = await h.service.ensureCharacterProfile(USER, story.id, "Elias Venn");
    await expect(save(h, story.id, 1, {}, "Elias Venn")).resolves.toMatchObject({ id: elias.id, profile_revision: 2 });
  });

  it("refuses a stale page (PROFILE_CHANGED) without writing", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    await save(h, story.id, 0);
    const mine = await save(h, story.id, 2, { appearance: "Mine" });
    const writes = h.repo.callsOf("updateCharacterProfile").length;

    for (const shown of [2, 1, 0, 4]) {
      await expectMediaError(save(h, story.id, shown, { appearance: "Stale tab" }), "PROFILE_CHANGED");
    }
    expect(h.repo.callsOf("updateCharacterProfile")).toHaveLength(writes);
    expect(h.repo.characters.get(mine.id)).toMatchObject({ appearance: "Mine", profile_revision: 3 });
  });

  it("with shown revision 0 never overwrites a description the page didn't show", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    // Revision 1 but already described (not something the app writes; the rule holds anyway).
    const seeded = h.seedCharacter(USER, story);
    await expectMediaError(save(h, story.id, 0, { appearance: "Blind overwrite" }), "PROFILE_CHANGED");
    expect(h.repo.characters.get(seeded.id)).toMatchObject({ appearance: "Short dark hair, green raincoat.", profile_revision: 1 });
    await expect(save(h, story.id, 1, { appearance: "Seen and edited" })).resolves.toMatchObject({ appearance: "Seen and edited", profile_revision: 2 });
  });

  it("refuses when another tab saves between the read and the write: the write is a compare-and-swap on the shown revision", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const created = await h.service.ensureCharacterProfile(USER, story.id, "Mara Quinn");
    // The save reads the profile at revision 1 (what the page showed); another tab saves right after that read.
    const list = h.repo.listCharacters.bind(h.repo);
    let raced = false;
    h.repo.listCharacters = async (userId, storyId) => {
      const rows = await list(userId, storyId);
      if (!raced) {
        raced = true;
        await h.repo.updateCharacterProfile(USER, created.id, 1, { ...PROFILE, appearance: "Other tab" });
      }
      return rows;
    };

    await expectMediaError(save(h, story.id, 1, { appearance: "This tab" }), "PROFILE_CHANGED");
    expect(h.repo.characters.get(created.id)).toMatchObject({ appearance: "Other tab", profile_revision: 2 });
    // Both writes were compare-and-swaps on revision 1: the other tab's won, this one matched nothing.
    expect(h.repo.callsOf("updateCharacterProfile").map((args) => args[2])).toEqual([1, 1]);
  });

  it("lets exactly one of several tabs saving the same shown revision win; the others are told to reload", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const created = await h.service.ensureCharacterProfile(USER, story.id, "Mara Quinn");
    const results = await Promise.allSettled(["Tab A", "Tab B", "Tab C"].map((appearance) => save(h, story.id, 1, { appearance })));
    const won = results.filter((result) => result.status === "fulfilled") as PromiseFulfilledResult<MediaCharacterRow>[];
    const lost = results.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
    expect(won).toHaveLength(1);
    for (const result of lost) expect((result.reason as MediaError).code).toBe("PROFILE_CHANGED");
    expect(h.repo.characters.get(created.id)).toMatchObject({ appearance: won[0].value.appearance, profile_revision: 2 });
  });

  it("refuses bad input, names outside the current bible and other users' stories", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    await expectMediaError(save(h, story.id, 0, { appearance: "x".repeat(MEDIA_LIMITS.appearanceMaxChars + 1) }), "SAVE_FAILED");
    for (const shown of [-1, 1.5, Number.NaN, "2" as unknown as number, undefined as unknown as number]) {
      await expectMediaError(save(h, story.id, shown), "SAVE_FAILED");
    }
    await expectMediaError(save(h, story.id, 0, {}, "Nobody"), "CHARACTER_NOT_IN_STORY");
    await expectMediaError(save(h, story.id, 0, {}, "Mara Quinn", OTHER_USER), "STORY_NOT_FOUND");
    await expectMediaError(save(h, "x", 0), "STORY_NOT_FOUND");
    await expectMediaError(h.service.saveCharacterProfile("nope", { storyId: story.id, name: "Mara Quinn", profile: PROFILE, shownRevision: 0 }), "UNAUTHORIZED");
    expect(h.repo.characters.size).toBe(0);
  });

  it("keeps the approved reference when the profile is edited", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    const image = await h.approvedReference(character);
    await expect(save(h, story.id, 1, { appearance: "New look" })).resolves.toMatchObject({ approved_asset_id: image.id, profile_revision: 2 });
  });
});

describe("starting a character reference: the shown profile and a described appearance", () => {
  it("needs the shown revision: without a valid one nothing is read or claimed (START_FAILED)", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const request = { kind: "character_reference", subjectId: character.id } as const;
    await expectMediaError(h.service.startJob(USER, { ...request, requestId: randomUUID() }), "START_FAILED");
    for (const shownRevision of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      await expectMediaError(h.service.startJob(USER, { ...request, requestId: randomUUID(), shownRevision }), "START_FAILED");
    }
    expect(h.repo.callsOf("findCharacter")).toHaveLength(0);
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
  });

  it("refuses a stale page (PROFILE_CHANGED) before claiming, reserving, charging or counting an attempt", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    await save(h, story.id, 1);

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id, shownRevision: 1 }), "PROFILE_CHANGED");
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id, shownRevision: 3 }), "PROFILE_CHANGED");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.repo.reservations.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    expect(h.counters.used("mediaAttempts", USER)).toBe(0);

    // The page that shows the latest revision starts it, with that description frozen in the job.
    const outcome = await h.start({ kind: "character_reference", subjectId: character.id, shownRevision: 2 });
    expect((h.repo.job(outcome.jobId).input as { prompt: string }).prompt).toContain("Tall, freckles, silver braid");
  });

  it("refuses a profile without an appearance (APPEARANCE_REQUIRED) before claiming", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const blank = h.repo.seedCharacter({ userId: USER, storyId: story.id, name: "Juno Park", wardrobe: "Yellow coat" });
    await expectMediaError(h.start({ kind: "character_reference", subjectId: blank.id }), "APPEARANCE_REQUIRED");
    // Whitespace isn't a description either.
    const saved = await save(h, story.id, 1, { appearance: "  \n\t ", wardrobe: "Yellow coat" }, "Juno Park");
    expect(saved).toMatchObject({ appearance: "", profile_revision: 2 });
    await expectMediaError(h.start({ kind: "character_reference", subjectId: blank.id, shownRevision: 2 }), "APPEARANCE_REQUIRED");
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    expect(h.counters.used("mediaAttempts", USER)).toBe(0);
  });

  describe("the minors backstop (MINOR_CHARACTER, lib/visual-bible/minors.ts)", () => {
    /** The sample bible with Juno Park made seventeen. */
    const minorJunoBible = () => {
      const bible = sampleStoryBible();
      return {
        ...bible,
        characters: bible.characters.map((character) =>
          character.name === "Juno Park" ? { ...character, personality: "Seventeen, cheerful, nosy, fiercely loyal." } : character,
        ),
      };
    };

    const expectNothingStarted = (h: MediaHarness) => {
      expect(h.repo.callsOf("claimJob")).toHaveLength(0);
      expect(h.repo.reservations.size).toBe(0);
      expect(h.ledger.deductCalls).toHaveLength(0);
      expect(h.counters.used("mediaAttempts", USER)).toBe(0);
    };

    it("refuses a reference of a character the story's bible makes a minor, before claiming", async () => {
      const h = createMediaHarness();
      const story = h.seedStory(USER, minorJunoBible());
      const juno = h.seedCharacter(USER, story, "Juno Park");

      await expectMediaError(h.start({ kind: "character_reference", subjectId: juno.id }), "MINOR_CHARACTER");
      expectNothingStarted(h);
      expect(vi.mocked(logger.warn).mock.calls).toContainEqual([
        "media.minor_refused",
        { userId: USER, kind: "character_reference", characterId: juno.id, reason: "stated_age" },
      ]);
      // An adult of the same story is unaffected.
      const mara = h.seedCharacter(USER, story, "Mara Quinn");
      await expect(h.start({ kind: "character_reference", subjectId: mara.id })).resolves.toMatchObject({ replayed: false });
    });

    it("refuses a reference whose saved description describes a minor, whatever the bible says", async () => {
      const h = createMediaHarness();
      const story = h.seedStory();
      const student = h.repo.seedCharacter({ userId: USER, storyId: story.id, name: "Juno Park", appearance: "17岁高中生，扎马尾。" });
      const uniform = h.repo.seedCharacter({ userId: USER, storyId: story.id, name: "Mara Quinn", appearance: "Late twenties.", wardrobe: "A navy school uniform." });

      await expectMediaError(h.start({ kind: "character_reference", subjectId: student.id }), "MINOR_CHARACTER");
      await expectMediaError(h.start({ kind: "character_reference", subjectId: uniform.id }), "MINOR_CHARACTER");
      expectNothingStarted(h);
    });

    it("refuses a keyframe or clip of a shot with such a character, before claiming", async () => {
      const h = createMediaHarness();
      const story = h.seedStory(USER, minorJunoBible());
      const juno = h.seedCharacter(USER, story, "Juno Park");
      await h.approvedReference(juno);
      const shot = await h.seedShot({ characters: [juno], keyframe: true });

      await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "MINOR_CHARACTER");
      await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "MINOR_CHARACTER");
      expectNothingStarted(h);
    });

    it("is a refusal that started nothing (not tracked) with a message that says nothing was charged", () => {
      expect(MEDIA_ERROR_MESSAGES.MINOR_CHARACTER).toMatch(/under 18/);
      expect(MEDIA_ERROR_MESSAGES.MINOR_CHARACTER).toMatch(/haven't been charged/);
    });
  });

  it("checks again right after the claim: a save that landed meanwhile undoes the claim, nothing charged", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    const claimJob = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      // Another tab saves the profile between the check and the claim.
      await h.repo.updateCharacterProfile(USER, character.id, 1, { ...PROFILE, appearance: "Other tab" });
      return claimJob(job);
    };

    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id, shownRevision: 1 }), "PROFILE_CHANGED");
    expect(h.repo.callsOf("claimJob")).toHaveLength(1);
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.callsOf("reserveSpend")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    await h.tick();
    expect(h.image.calls).toBe(0);
  });

  it("checks the appearance again after the claim too", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const claimJob = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      // Not a write the app makes (every save bumps the revision); the guard holds anyway.
      (h.repo.characters.get(character.id) as MediaCharacterRow).appearance = "   ";
      return claimJob(job);
    };
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "APPEARANCE_REQUIRED");
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("undoes the claim when the profile can't be read again (START_FAILED)", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const claimJob = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      const claimed = await claimJob(job);
      h.repo.failNext("findCharacter");
      return claimed;
    };
    await expectMediaError(h.start({ kind: "character_reference", subjectId: character.id }), "START_FAILED");
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.callsOf("reserveSpend")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("replays a request whose profile changed after it started (replays are never refused); the job keeps its description", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const character = h.seedCharacter(USER, story);
    const request = { kind: "character_reference", subjectId: character.id, requestId: randomUUID(), shownRevision: 1 } as const;
    const first = await h.service.startJob(USER, request);
    await save(h, story.id, 1, { appearance: "" });

    await expect(h.service.startJob(USER, request)).resolves.toEqual({ ...first, replayed: true });
    expect(h.ledger.deductCalls).toHaveLength(1);
    expect((h.repo.job(first.jobId).input as { prompt: string }).prompt).toContain("Short dark hair, green raincoat.");
  });

  it("ignores a shown revision on keyframes and clips (their input comes from the shot)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    await expect(
      h.service.startJob(USER, { kind: "video_clip", subjectId: shot.id, requestId: randomUUID(), shownRevision: 99, shotRevision: shot.revision }),
    ).resolves.toMatchObject({
      status: "queued",
    });
  });
});

describe("approving and clearing a character's reference", () => {
  it("approves the character's own generated image, replaces it with another, and clears it — the profile revision unchanged", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
    await h.tick();
    const generated = h.repo.job(jobId).output_asset_id as string;
    expect(generated).toEqual(expect.any(String));

    await expect(h.service.approveReference(USER, character.id.toUpperCase(), generated.toUpperCase())).resolves.toMatchObject({
      character: { id: character.id, approved_asset_id: generated, profile_revision: 1 },
      changed: true,
    });
    const other = await h.referenceImage(character);
    await expect(h.service.approveReference(USER, character.id, other.id)).resolves.toMatchObject({
      character: { approved_asset_id: other.id },
      changed: true,
    });
    // The same image again (a second tab, a double submit): nothing written, reported as unchanged.
    const approvals = h.repo.callsOf("approveReference").length;
    await expect(h.service.approveReference(USER, character.id, other.id.toUpperCase())).resolves.toMatchObject({
      character: { approved_asset_id: other.id },
      changed: false,
    });
    expect(h.repo.callsOf("approveReference")).toHaveLength(approvals);

    await expect(h.service.clearReference(USER, character.id)).resolves.toMatchObject({ approved_asset_id: null, profile_revision: 1 });
    const writes = h.repo.callsOf("approveReference").length;
    await expect(h.service.clearReference(USER, character.id)).resolves.toMatchObject({ approved_asset_id: null });
    expect(h.repo.callsOf("approveReference")).toHaveLength(writes);
  });

  it("refuses anything but a ready reference image of this character that the user owns (REFERENCE_NOT_APPROVABLE)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const elias = h.seedCharacter(USER, story, "Elias Venn");
    const theirs = h.seedCharacter(OTHER_USER, h.seedStory(OTHER_USER), "Mara Quinn");
    const eliasImage = await h.referenceImage(elias);
    const theirImage = await h.referenceImage(theirs);
    const shot = await h.seedShot({ characters: [mara], keyframe: true });
    const keyframe = h.repo.shots.get(shot.id)?.keyframe_asset_id as string;
    const deleted = await h.referenceImage(mara);
    (h.repo.assets.get(deleted.id) as MediaAssetRow).status = "deleted";
    const video = h.repo.seedAsset({ userId: USER, storyId: story.id, kind: "character_reference", characterId: mara.id, mime: "video/mp4" });
    // Not a row the database allows (a keyframe names a shot, not a character); the check holds anyway.
    const wrongKind = h.repo.seedAsset({ userId: USER, storyId: story.id, kind: "keyframe", characterId: mara.id });

    for (const assetId of [eliasImage.id, theirImage.id, keyframe, deleted.id, video.id, wrongKind.id, randomUUID(), "not-an-id", ""]) {
      await expectMediaError(h.service.approveReference(USER, mara.id, assetId), "REFERENCE_NOT_APPROVABLE");
    }
    expect(h.repo.callsOf("approveReference")).toHaveLength(0);
    expect(h.repo.characters.get(mara.id)?.approved_asset_id).toBeNull();

    // Another user's character (or none): not found — also for clearing.
    await expectMediaError(h.service.approveReference(USER, theirs.id, theirImage.id), "CHARACTER_NOT_FOUND");
    await expectMediaError(h.service.clearReference(USER, theirs.id), "CHARACTER_NOT_FOUND");
    await expectMediaError(h.service.approveReference(USER, "nope", eliasImage.id), "CHARACTER_NOT_FOUND");
    await expectMediaError(h.service.clearReference(USER, randomUUID()), "CHARACTER_NOT_FOUND");
    await expectMediaError(h.service.approveReference("nope", mara.id, eliasImage.id), "UNAUTHORIZED");
    expect(h.repo.characters.get(theirs.id)?.approved_asset_id).toBeNull();
  });

  it("maps the database's pointer rule (the image went away after the check) and outages", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const image = await h.referenceImage(character);
    const findAsset = h.repo.findAsset.bind(h.repo);
    h.repo.findAsset = async (userId, assetId) => {
      const row = await findAsset(userId, assetId);
      // Deleted right after the service read it as ready.
      (h.repo.assets.get(image.id) as MediaAssetRow).status = "deleted";
      return row;
    };
    await expectMediaError(h.service.approveReference(USER, character.id, image.id), "REFERENCE_NOT_APPROVABLE");
    expect(h.repo.callsOf("approveReference")).toHaveLength(1);
    expect(h.repo.characters.get(character.id)?.approved_asset_id).toBeNull();

    h.repo.findAsset = findAsset;
    const usable = await h.referenceImage(character);
    h.repo.failNext("approveReference");
    await expectMediaError(h.service.approveReference(USER, character.id, usable.id), "SAVE_FAILED");
    await h.service.approveReference(USER, character.id, usable.id);
    h.repo.failNext("approveReference");
    await expectMediaError(h.service.clearReference(USER, character.id), "SAVE_FAILED");
    expect(h.repo.characters.get(character.id)?.approved_asset_id).toBe(usable.id);
  });

  it("the in-memory repository enforces the database's pointer rule (media_characters_guard)", async () => {
    const h = createMediaHarness();
    const character = h.seedCharacter();
    const other = h.seedCharacter(USER, h.seedStory(), "Elias Venn");
    const image = await h.referenceImage(character);
    const keyframe = h.repo.seedAsset({ userId: USER, storyId: character.story_id, kind: "keyframe" });
    const otherImage = await h.referenceImage(other);
    const deleted = await h.referenceImage(character);
    (h.repo.assets.get(deleted.id) as MediaAssetRow).status = "deleted";

    for (const assetId of [keyframe.id, otherImage.id, deleted.id, randomUUID()]) {
      const error = await h.repo.approveReference(USER, character.id, assetId).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(MediaRuleError);
      expect((error as MediaRuleError).hint).toBe("media_asset_pointer");
    }
    await expect(h.repo.approveReference(OTHER_USER, character.id, image.id)).resolves.toBeNull();
    await expect(h.repo.approveReference(USER, character.id, image.id)).resolves.toMatchObject({ approved_asset_id: image.id });
    await expect(h.repo.approveReference(USER, character.id, null)).resolves.toMatchObject({ approved_asset_id: null });
    expect(h.repo.characters.get(character.id)?.profile_revision).toBe(1);
  });
});

// ====================================================================== P1.3

/** A shot of the user's story with its keyframe (and, for keyframe tests, characters with approved references). */
async function shotWithReferences(h: MediaHarness) {
  const story = h.seedStory();
  const mara = h.seedCharacter(USER, story, "Mara Quinn");
  const elias = h.seedCharacter(USER, story, "Elias Venn");
  const references = [await h.approvedReference(mara), await h.approvedReference(elias)];
  const shot = await h.seedShot({ characters: [mara, elias], keyframe: true });
  return { story, mara, elias, references, shot };
}

/** A ready keyframe image (stored file + asset) of the shot, not approved. */
async function keyframeImage(h: MediaHarness, shot: { id: string; user_id: string; story_id: string }) {
  const asset = h.repo.seedAsset({ userId: shot.user_id, storyId: shot.story_id, kind: "keyframe", shotId: shot.id });
  await h.storage.upload(asset.path, new Uint8Array([1]), "image/png");
  return asset;
}

/** Nothing was claimed (or the claim was undone), reserved or charged — and, refused before the claim, no attempt counted. */
function expectNothingStarted(h: MediaHarness, options: { claimed?: boolean } = {}) {
  expect(h.repo.jobs.size).toBe(0);
  expect(h.repo.reservations.size).toBe(0);
  expect(h.ledger.deductCalls).toHaveLength(0);
  if (!options.claimed) expect(h.counters.used("mediaAttempts", USER)).toBe(0);
}

describe("video availability and the video gate (P1.3)", () => {
  it("says whether the user can make clips, and with which provider", async () => {
    const h = createMediaHarness({ videoTesters: [OTHER_USER] });
    // A video tester: clips with the (not yet confirmed) provider.
    await expect(h.service.getAvailability(OTHER_USER)).resolves.toEqual({
      available: true,
      imageProvider: "gemini",
      video: { available: true, provider: "kling" },
    });
    // Invited but no tester, terms not confirmed: references and keyframes yes, clips no.
    await expect(h.service.getAvailability(USER)).resolves.toEqual({
      available: true,
      imageProvider: "gemini",
      video: { available: false, reason: "no_video_access" },
    });
    expect(h.terms.asked).toContain(h.video.name);
    // Terms confirmed: every invited user.
    h.terms.confirmed = true;
    await expect(h.service.getAvailability(USER)).resolves.toMatchObject({ video: { available: true, provider: "kling" } });
    h.terms.confirmed = false;

    const base = h.config.current;
    // No video provider wired in.
    h.config.current = { ...base, providers: { ...base.providers, video: null } };
    await expect(h.service.getAvailability(OTHER_USER)).resolves.toEqual({
      available: true,
      imageProvider: "gemini",
      video: { available: false, reason: "no_video_provider" },
    });
    // The local simulator calls no provider: no tester or terms needed (and the terms aren't even asked).
    h.config.current = { ...base, providers: { ...base.providers, video: new FakeVideoProvider("simulated-video") } };
    const asked = h.terms.asked.length;
    await expect(h.service.getAvailability(USER)).resolves.toMatchObject({ video: { available: true, provider: "simulated" } });
    expect(h.terms.asked).toHaveLength(asked);
    // Not invited at all: nothing (video included).
    h.repo.revokeAccess(USER);
    await expect(h.service.getAvailability(USER)).resolves.toEqual({ available: false, reason: "no_access" });
  });

  it("treats a terms check that fails as not confirmed (fail closed), and never trusts anything but true", async () => {
    const h = createMediaHarness({ videoTesters: [] });
    const service = createMediaService({
      repo: h.repo,
      stories: { findStory: async () => null, findVersionContent: async () => null },
      config: () => h.config.current,
      deductCredits: h.ledger.deduct,
      refundCredits: h.ledger.refund,
      quota: h.quota,
      now: h.clock.now,
      videoTermsConfirmed: () => {
        throw new Error("terms exploded");
      },
    });
    await expect(service.getAvailability(USER)).resolves.toMatchObject({ video: { available: false, reason: "no_video_access" } });
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith("media.video_terms_check_failed", expect.objectContaining({ provider: h.video.name }));
    // No terms dependency at all: not confirmed.
    const bare = createMediaService({
      repo: h.repo,
      stories: { findStory: async () => null, findVersionContent: async () => null },
      config: () => h.config.current,
      deductCredits: h.ledger.deduct,
      refundCredits: h.ledger.refund,
      quota: h.quota,
      now: h.clock.now,
    });
    await expect(bare.getAvailability(USER)).resolves.toMatchObject({ video: { available: false, reason: "no_video_access" } });
    const truthy = createMediaService({
      repo: h.repo,
      stories: { findStory: async () => null, findVersionContent: async () => null },
      config: () => h.config.current,
      deductCredits: h.ledger.deduct,
      refundCredits: h.ledger.refund,
      quota: h.quota,
      now: h.clock.now,
      videoTermsConfirmed: () => "yes" as unknown as boolean,
    });
    await expect(truthy.getAvailability(USER)).resolves.toMatchObject({ video: { available: false, reason: "no_video_access" } });
  });

  it("confirms terms in production only for Kling, and only with KLING_COMMERCIAL_TERMS_CONFIRMED exactly \"true\"", () => {
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "");
    expect(productionVideoTermsConfirmed("kling")).toBe(false);
    for (const value of ["TRUE", " true", "true ", "1", "yes", "false"]) {
      vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", value);
      expect(productionVideoTermsConfirmed("kling"), JSON.stringify(value)).toBe(false);
    }
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "true");
    expect(productionVideoTermsConfirmed("kling")).toBe(true);
    // Kling's flag confirms nothing else (a future adapter needs its own).
    for (const provider of ["Kling", "kling-v2", "simulated-video", "fake-video", "veo", ""]) {
      expect(productionVideoTermsConfirmed(provider), provider).toBe(false);
    }
  });

  it("refuses a clip of a user who isn't a video tester (terms unconfirmed) before anything is read, claimed or charged", async () => {
    const h = createMediaHarness({ videoTesters: [] });
    const { shot } = await shotWithReferences(h);
    const before = h.repo.calls.length;

    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "NO_VIDEO_ACCESS");
    // Only the replay lookup and the access row: no shot read, nothing claimed.
    expect(h.repo.calls.slice(before).map((call) => call.method)).toEqual(["findJobByRequest", "getMediaAccess"]);
    expectNothingStarted(h);
    await h.tick();
    expect(h.video.submits).toHaveLength(0);

    // Keyframes are images: not gated by the video terms.
    await expect(h.start({ kind: "keyframe", subjectId: shot.id })).resolves.toMatchObject({ status: "queued" });

    // A tester flag, or confirmed terms, opens clips.
    h.repo.grantVideoTester(USER);
    await expect(h.start({ kind: "video_clip", subjectId: shot.id })).resolves.toMatchObject({ status: "queued" });
    const g = createMediaHarness({ videoTesters: [], videoTermsConfirmed: true });
    const other = await g.seedShot({ keyframe: true });
    await expect(g.start({ kind: "video_clip", subjectId: other.id })).resolves.toMatchObject({ status: "queued" });
    expect(g.terms.asked).toEqual([g.video.name, g.video.name]);
  });

  it("lets anyone invited make clips with the local simulator (no provider is called): no tester, no terms", async () => {
    const h = createMediaHarness({ videoTesters: [] });
    h.config.current = {
      ...h.config.current,
      providers: { ...h.config.current.providers, video: new FakeVideoProvider("simulated-video") },
      providerSlots: { "simulated-video": 1 },
    };
    const shot = await h.seedShot({ keyframe: true });
    await expect(h.start({ kind: "video_clip", subjectId: shot.id })).resolves.toMatchObject({ status: "queued" });
    expect(h.terms.asked).toEqual([]);
  });

  it("checks the video gate again right after the claim: a tester flag withdrawn meanwhile undoes the claim", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const claimJob = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      // An operator clears the flag between the gate and the claim.
      h.repo.revokeVideoTester(USER);
      return claimJob(job);
    };

    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "NO_VIDEO_ACCESS");
    expect(h.repo.callsOf("claimJob")).toHaveLength(1);
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(1);
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.callsOf("reserveSpend")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
    await h.tick();
    expect(h.video.submits).toHaveLength(0);
  });

  it("replays a charged clip start after the tester flag was withdrawn (replays are never refused)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const request = { kind: "video_clip", subjectId: shot.id, requestId: randomUUID(), shotRevision: shot.revision } as const;
    const first = await h.service.startJob(USER, request);
    h.repo.revokeVideoTester(USER);
    await expect(h.service.startJob(USER, request)).resolves.toEqual({ ...first, replayed: true });
    await expectMediaError(h.service.startJob(USER, { ...request, requestId: randomUUID() }), "NO_VIDEO_ACCESS");
    expect(h.ledger.deductCalls).toHaveLength(1);
  });
});

describe("starting a keyframe or clip: the shown shot revision (P1.3)", () => {
  it("needs the shown revision: without a valid one nothing is read or claimed (START_FAILED)", async () => {
    const h = createMediaHarness();
    const { shot } = await shotWithReferences(h);
    for (const kind of ["keyframe", "video_clip"] as const) {
      await expectMediaError(h.service.startJob(USER, { kind, subjectId: shot.id, requestId: randomUUID() }), "START_FAILED");
      for (const shotRevision of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
        await expectMediaError(h.service.startJob(USER, { kind, subjectId: shot.id, requestId: randomUUID(), shotRevision }), "START_FAILED");
      }
      // A character reference's shown revision is no substitute.
      await expectMediaError(h.service.startJob(USER, { kind, subjectId: shot.id, requestId: randomUUID(), shownRevision: 1 }), "START_FAILED");
    }
    expect(h.repo.callsOf("findShot")).toHaveLength(0);
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
  });

  it("refuses a stale page (SHOT_CHANGED) before claiming, reserving, charging or counting an attempt — keyframes and clips", async () => {
    const h = createMediaHarness();
    const { shot } = await shotWithReferences(h);
    // Another tab made the clip 8 s silent: the price the page showed (5 s with sound) no longer applies.
    h.repo.editShot(shot.id, { durationSeconds: 8, audioMode: "off" });
    expect(h.repo.shots.get(shot.id)?.revision).toBe(2);

    for (const kind of ["keyframe", "video_clip"] as const) {
      for (const shotRevision of [1, 3]) {
        await expectMediaError(h.start({ kind, subjectId: shot.id, shotRevision }), "SHOT_CHANGED");
      }
    }
    expect(h.repo.callsOf("claimJob")).toHaveLength(0);
    expectNothingStarted(h);

    // The page that shows the latest revision starts it, at the price of what it shows.
    const clip = await h.start({ kind: "video_clip", subjectId: shot.id, shotRevision: 2 });
    expect(clip.creditsCharged).toBe(8 * MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_SILENT);
    expect(videoJobInputSchema.parse(h.repo.job(clip.jobId).input)).toMatchObject({ durationSeconds: 8, audio: "off" });
    await expect(h.start({ kind: "keyframe", subjectId: shot.id, shotRevision: 2 })).resolves.toMatchObject({ status: "queued" });
  });

  it.each(["keyframe", "video_clip"] as const)(
    "checks the %s's shot again right after the claim: an edit that landed meanwhile undoes the claim, nothing charged",
    async (kind) => {
      const h = createMediaHarness();
      const { shot } = await shotWithReferences(h);
      const claimJob = h.repo.claimJob.bind(h.repo);
      h.repo.claimJob = async (job) => {
        // Another tab edits the prompt between the check and the claim.
        h.repo.editShot(shot.id, { prompt: "Other tab" });
        return claimJob(job);
      };

      await expectMediaError(h.start({ kind, subjectId: shot.id, shotRevision: 1 }), "SHOT_CHANGED");
      expect(h.repo.callsOf("claimJob")).toHaveLength(1);
      expect(h.repo.callsOf("deleteClaim")).toHaveLength(1);
      expect(h.repo.jobs.size).toBe(0);
      expect(h.repo.callsOf("reserveSpend")).toHaveLength(0);
      expect(h.ledger.deductCalls).toHaveLength(0);
      await h.tick();
      expect(h.image.calls).toBe(0);
      expect(h.video.submits).toHaveLength(0);
    },
  );

  it("undoes a clip's claim when the approved keyframe changed or was cleared between the plan and the claim", async () => {
    const h = createMediaHarness();
    const { shot } = await shotWithReferences(h);
    const other = await keyframeImage(h, shot);
    const claimJob = h.repo.claimJob.bind(h.repo);

    let change: () => void = () => h.repo.setKeyframe(shot.id, other.id);
    h.repo.claimJob = async (job) => {
      change();
      return claimJob(job);
    };
    // Another tab approved another keyframe: this clip would start from a frame the page didn't show.
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "SHOT_CHANGED");
    // Another tab cleared it.
    change = () => h.repo.setKeyframe(shot.id, null);
    h.repo.setKeyframe(shot.id, other.id);
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "KEYFRAME_REQUIRED");
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(2);
    expectNothingStarted(h, { claimed: true });
  });

  it("undoes a keyframe's claim when a character's approved reference changed or was cleared meanwhile", async () => {
    const h = createMediaHarness();
    const { shot, mara } = await shotWithReferences(h);
    const replacement = await h.referenceImage(mara);
    const claimJob = h.repo.claimJob.bind(h.repo);

    let change: () => void = () => h.repo.setApprovedReference(mara.id, replacement.id);
    h.repo.claimJob = async (job) => {
      change();
      return claimJob(job);
    };
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "SHOT_CHANGED");
    change = () => h.repo.setApprovedReference(mara.id, null);
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "REFERENCE_REQUIRED");
    expect(h.repo.callsOf("deleteClaim")).toHaveLength(2);
    expectNothingStarted(h, { claimed: true });

    // Unchanged meanwhile: it starts, with exactly the references it planned with.
    change = () => undefined;
    h.repo.setApprovedReference(mara.id, replacement.id);
    const outcome = await h.start({ kind: "keyframe", subjectId: shot.id });
    expect(imageJobInputSchema.parse(h.repo.job(outcome.jobId).input).references.map((reference) => reference.assetId)).toContain(replacement.id);
  });

  it("undoes the claim when the shot can't be read again (START_FAILED)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const claimJob = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      const claimed = await claimJob(job);
      h.repo.failNext("findShot");
      return claimed;
    };
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "START_FAILED");
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.callsOf("reserveSpend")).toHaveLength(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("replays a request whose shot changed after it started (replays are never refused); the job keeps its direction", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const request = { kind: "video_clip", subjectId: shot.id, requestId: randomUUID(), shotRevision: 1 } as const;
    const first = await h.service.startJob(USER, request);
    h.repo.editShot(shot.id, { prompt: "Edited later", durationSeconds: 8 });

    await expect(h.service.startJob(USER, request)).resolves.toEqual({ ...first, replayed: true });
    expect(h.ledger.deductCalls).toHaveLength(1);
    expect(videoJobInputSchema.parse(h.repo.job(first.jobId).input)).toMatchObject({ durationSeconds: 5 });
  });

  it("builds a scene-only keyframe for a shot without characters", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const outcome = await h.start({ kind: "keyframe", subjectId: shot.id });
    const input = imageJobInputSchema.parse(h.repo.job(outcome.jobId).input);
    expect(input.references).toEqual([]);
    expect(input.prompt).toContain("No character references are given");
    expect(outcome.creditsCharged).toBe(MEDIA_CREDIT_COSTS.IMAGE);
  });
});

describe("editing a shot (compare-and-swap on its revision, P1.3)", () => {
  const DIRECTION = { prompt: "  Rain on the glass,\r\nthunder.\u0000 ", durationSeconds: 8, audioMode: "off" } as const;

  it("saves the direction the page edited as a new revision; running jobs, the keyframe and the take stay", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const keyframe = h.repo.shots.get(shot.id)?.keyframe_asset_id;
    const running = await h.start({ kind: "video_clip", subjectId: shot.id });

    const saved = await h.service.updateShot(USER, { shotId: shot.id.toUpperCase(), shotRevision: 1, ...DIRECTION });
    expect(saved).toMatchObject({ id: shot.id, prompt: "Rain on the glass,\nthunder.", duration_seconds: 8, audio_mode: "off", revision: 2 });
    expect(h.repo.shots.get(shot.id)).toMatchObject({ revision: 2, keyframe_asset_id: keyframe, episode_version_id: shot.episode_version_id });
    // The clip already started keeps what it was started with (and what it was charged for).
    expect(videoJobInputSchema.parse(h.repo.job(running.jobId).input)).toMatchObject({ durationSeconds: 5, audio: "native" });
    expect(h.ledger.deductCalls).toHaveLength(1);

    await expect(h.service.updateShot(USER, { shotId: shot.id, shotRevision: 2, ...DIRECTION, audioMode: "native" })).resolves.toMatchObject({
      audio_mode: "native",
      revision: 3,
    });
  });

  it("refuses a stale page (SHOT_CHANGED) without writing; the same direction again writes nothing", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    await h.service.updateShot(USER, { shotId: shot.id, shotRevision: 1, ...DIRECTION });
    const writes = h.repo.callsOf("updateShot").length;
    for (const shotRevision of [1, 3]) {
      await expectMediaError(h.service.updateShot(USER, { shotId: shot.id, shotRevision, ...DIRECTION, prompt: "Stale tab" }), "SHOT_CHANGED");
    }
    expect(h.repo.callsOf("updateShot")).toHaveLength(writes);
    expect(h.repo.shots.get(shot.id)).toMatchObject({ prompt: "Rain on the glass,\nthunder.", revision: 2 });

    await expect(h.service.updateShot(USER, { shotId: shot.id, shotRevision: 2, ...DIRECTION })).resolves.toMatchObject({ revision: 2 });
    expect(h.repo.callsOf("updateShot")).toHaveLength(writes);
  });

  it("refuses when another tab edits between the read and the write: the write is a compare-and-swap on the shown revision", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const findShot = h.repo.findShot.bind(h.repo);
    let raced = false;
    h.repo.findShot = async (userId, shotId) => {
      const row = await findShot(userId, shotId);
      if (!raced) {
        raced = true;
        await h.repo.updateShot(USER, shot.id, 1, { prompt: "Other tab", durationSeconds: 5, audioMode: "native" });
      }
      return row;
    };
    await expectMediaError(h.service.updateShot(USER, { shotId: shot.id, shotRevision: 1, ...DIRECTION }), "SHOT_CHANGED");
    expect(h.repo.shots.get(shot.id)).toMatchObject({ prompt: "Other tab", revision: 2 });
    expect(h.repo.callsOf("updateShot").map((args) => args[2])).toEqual([1, 1]);
  });

  it("lets exactly one of several tabs editing the same shown revision win", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const results = await Promise.allSettled(
      ["A", "B", "C", "D"].map((tab) => h.service.updateShot(USER, { shotId: shot.id, shotRevision: 1, ...DIRECTION, prompt: `Tab ${tab}` })),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results.filter((result) => result.status === "rejected") as PromiseRejectedResult[]) {
      expect((result.reason as MediaError).code).toBe("SHOT_CHANGED");
    }
    expect(h.repo.shots.get(shot.id)?.revision).toBe(2);
  });

  it("refuses other users' shots, bad input and failed writes; gated like every change", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    const mine = await h.seedShot();
    const theirs = await h.seedShot({ userId: OTHER_USER });
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 1, ...DIRECTION }), "NO_MEDIA_ACCESS");
    expect(h.repo.callsOf("findShot")).toHaveLength(0);
    h.repo.grantAccess(USER);

    await expectMediaError(h.service.updateShot(USER, { shotId: theirs.id, shotRevision: 1, ...DIRECTION }), "SHOT_NOT_FOUND");
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 1, ...DIRECTION, durationSeconds: 6 as 5 }), "SAVE_FAILED");
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 0, ...DIRECTION }), "SAVE_FAILED");
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 1, ...DIRECTION, prompt: " " }), "SAVE_FAILED");
    h.repo.failNext("updateShot");
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 1, ...DIRECTION }), "SAVE_FAILED");
    expect(h.repo.shots.get(mine.id)?.revision).toBe(1);
    expect(h.repo.shots.get(theirs.id)?.revision).toBe(1);

    h.config.current = { ...h.config.current, enabled: false, reason: "disabled" };
    await expectMediaError(h.service.updateShot(USER, { shotId: mine.id, shotRevision: 1, ...DIRECTION }), "MEDIA_UNAVAILABLE");
  });
});

describe("removing a shot (only without jobs, P1.3)", () => {
  it("removes a shot nothing was generated for, with its character links", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story);
    const shot = await h.seedShot({ characters: [mara] });
    await expect(h.service.removeShot(USER, shot.id.toUpperCase())).resolves.toBeUndefined();
    expect(h.repo.shots.has(shot.id)).toBe(false);
    expect(h.repo.shotCharacters.filter((link) => link.shot_id === shot.id)).toEqual([]);
    await expectMediaError(h.service.removeShot(USER, shot.id), "SHOT_NOT_FOUND");
  });

  it("refuses a shot with jobs in any state (SHOT_IN_USE): it stays with its files and charges", async () => {
    const h = createMediaHarness();
    const queued = await h.seedShot({ keyframe: true });
    await h.start({ kind: "video_clip", subjectId: queued.id });
    await expectMediaError(h.service.removeShot(USER, queued.id), "SHOT_IN_USE");

    const failed = await h.seedShot();
    const job = await h.start({ kind: "keyframe", subjectId: failed.id });
    await h.service.cancelJob(USER, job.jobId);
    expect(h.repo.job(job.jobId)).toMatchObject({ status: "cancelled", credits_refunded: true });
    await expectMediaError(h.service.removeShot(USER, failed.id), "SHOT_IN_USE");
    expect(h.repo.shots.has(queued.id) && h.repo.shots.has(failed.id)).toBe(true);
  });

  it("can remove a shot whose only start was refused before any charge (the claim is gone)", async () => {
    const h = createMediaHarness({ caps: { ...ROOMY_CAPS, userDayMicros: 1 } });
    const shot = await h.seedShot({ keyframe: true });
    await expectMediaError(h.start({ kind: "video_clip", subjectId: shot.id }), "SPEND_LIMIT");
    await expect(h.service.removeShot(USER, shot.id)).resolves.toBeUndefined();
  });

  it("refuses other users' shots and bad ids, maps failures, and is gated", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    const mine = await h.seedShot();
    const theirs = await h.seedShot({ userId: OTHER_USER });
    await expectMediaError(h.service.removeShot(USER, mine.id), "NO_MEDIA_ACCESS");
    expect(h.repo.callsOf("removeShot")).toHaveLength(0);
    h.repo.grantAccess(USER);
    await expectMediaError(h.service.removeShot(USER, theirs.id), "SHOT_NOT_FOUND");
    await expectMediaError(h.service.removeShot(USER, "not-a-shot"), "SHOT_NOT_FOUND");
    h.repo.failNext("removeShot");
    await expectMediaError(h.service.removeShot(USER, mine.id), "SAVE_FAILED");
    expect(h.repo.shots.has(mine.id) && h.repo.shots.has(theirs.id)).toBe(true);
  });

  it("keeps new shots after the scene's last one even after a removal (positions stay unique)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id, scenes: [1, 2] });
    const input = { episodeVersionId: version.id, sceneNumber: 1, prompt: "p", durationSeconds: 5, audioMode: "off", characterIds: [] as string[] } as const;
    const shots = [];
    for (let i = 0; i < 3; i++) shots.push(await h.service.createShot(USER, { ...input, characterIds: [] }));
    expect(shots.map((shot) => shot.position)).toEqual([0, 1, 2]);
    await h.service.removeShot(USER, shots[1].id);
    await expect(h.service.createShot(USER, { ...input, characterIds: [] })).resolves.toMatchObject({ position: 3 });
    await expect(h.service.createShot(USER, { ...input, characterIds: [], sceneNumber: 2 })).resolves.toMatchObject({ position: 0 });
  });

  it("refuses the 61st shot of a version before writing it (SHOT_LIMIT)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const version = h.repo.seedVersion({ userId: USER, storyId: story.id });
    for (let i = 0; i < MEDIA_LIMITS.shotsPerVersion; i++) h.repo.seedShot({ userId: USER, storyId: story.id, version });
    await expectMediaError(
      h.service.createShot(USER, { episodeVersionId: version.id, sceneNumber: 1, prompt: "p", durationSeconds: 5, audioMode: "off", characterIds: [] }),
      "SHOT_LIMIT",
    );
    expect(h.repo.callsOf("insertShot")).toHaveLength(0);
  });
});

describe("approving a keyframe and selecting a take (P1.3)", () => {
  it("approves the shot's own generated keyframe, replaces it and clears it — free, the revision unchanged, no-ops write nothing", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const { jobId } = await h.start({ kind: "keyframe", subjectId: shot.id });
    await h.tick();
    const generated = h.repo.job(jobId).output_asset_id as string;
    expect(generated).toEqual(expect.any(String));
    const balance = h.ledger.balance(USER);

    await expect(h.service.approveKeyframe(USER, shot.id.toUpperCase(), generated.toUpperCase())).resolves.toMatchObject({
      shot: { id: shot.id, keyframe_asset_id: generated, revision: 1 },
      changed: true,
    });
    const other = await keyframeImage(h, shot);
    await expect(h.service.approveKeyframe(USER, shot.id, other.id)).resolves.toMatchObject({ shot: { keyframe_asset_id: other.id }, changed: true });
    const writes = h.repo.callsOf("approveKeyframe").length;
    await expect(h.service.approveKeyframe(USER, shot.id, other.id)).resolves.toMatchObject({ shot: { keyframe_asset_id: other.id }, changed: false });
    expect(h.repo.callsOf("approveKeyframe")).toHaveLength(writes);

    await expect(h.service.approveKeyframe(USER, shot.id, null)).resolves.toMatchObject({ shot: { keyframe_asset_id: null }, changed: true });
    await expect(h.service.approveKeyframe(USER, shot.id, null)).resolves.toMatchObject({ changed: false });
    expect(h.repo.callsOf("approveKeyframe")).toHaveLength(writes + 1);
    expect(h.repo.shots.get(shot.id)?.revision).toBe(1);
    expect(h.ledger.balance(USER)).toBe(balance);
    expect(h.repo.jobs.size).toBe(1);

    // A clip starts from the keyframe approved now.
    await h.service.approveKeyframe(USER, shot.id, generated);
    const clip = await h.start({ kind: "video_clip", subjectId: shot.id });
    expect(videoJobInputSchema.parse(h.repo.job(clip.jobId).input).keyframe.assetId).toBe(generated);
  });

  it("refuses anything but a ready keyframe of this shot the user owns (KEYFRAME_NOT_APPROVABLE)", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story);
    const shot = await h.seedShot({ characters: [mara] });
    const otherShot = await h.seedShot({ characters: [mara] });
    const theirShot = await h.seedShot({ userId: OTHER_USER });
    const otherShotsKeyframe = await keyframeImage(h, otherShot);
    const theirKeyframe = await keyframeImage(h, theirShot);
    const reference = await h.referenceImage(mara);
    const clip = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    const deleted = await keyframeImage(h, shot);
    (h.repo.assets.get(deleted.id) as MediaAssetRow).status = "deleted";
    // Not rows the database allows (a keyframe is an image); the check holds anyway.
    const video = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "keyframe", shotId: shot.id, mime: "video/mp4" });

    for (const assetId of [otherShotsKeyframe.id, theirKeyframe.id, reference.id, clip.id, deleted.id, video.id, randomUUID(), "nope", "", undefined]) {
      await expectMediaError(h.service.approveKeyframe(USER, shot.id, assetId as string), "KEYFRAME_NOT_APPROVABLE");
    }
    expect(h.repo.callsOf("approveKeyframe")).toHaveLength(0);
    expect(h.repo.shots.get(shot.id)?.keyframe_asset_id).toBeNull();

    await expectMediaError(h.service.approveKeyframe(USER, theirShot.id, theirKeyframe.id), "SHOT_NOT_FOUND");
    await expectMediaError(h.service.approveKeyframe(USER, theirShot.id, null), "SHOT_NOT_FOUND");
    await expectMediaError(h.service.approveKeyframe(USER, "nope", null), "SHOT_NOT_FOUND");
    await expectMediaError(h.service.approveKeyframe("nope", shot.id, null), "UNAUTHORIZED");
    expect(h.repo.shots.get(theirShot.id)?.keyframe_asset_id).toBeNull();
  });

  it("selects the shot's own clip as its take, replaces and clears it; refuses anything else (TAKE_NOT_SELECTABLE)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot({ keyframe: true });
    const keyframe = h.repo.shots.get(shot.id)?.keyframe_asset_id as string;
    const first = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    const second = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    const otherShot = await h.seedShot({ keyframe: true });
    const elsewhere = h.repo.seedAsset({ userId: USER, storyId: otherShot.story_id, kind: "video_clip", shotId: otherShot.id });
    const balance = h.ledger.balance(USER);

    await expect(h.service.selectTake(USER, shot.id, first.id)).resolves.toMatchObject({ shot: { selected_take_asset_id: first.id }, changed: true });
    await expect(h.service.selectTake(USER, shot.id, second.id.toUpperCase())).resolves.toMatchObject({
      shot: { selected_take_asset_id: second.id, keyframe_asset_id: keyframe, revision: 1 },
      changed: true,
    });
    const writes = h.repo.callsOf("selectTake").length;
    await expect(h.service.selectTake(USER, shot.id, second.id)).resolves.toMatchObject({ changed: false });
    expect(h.repo.callsOf("selectTake")).toHaveLength(writes);

    for (const assetId of [keyframe, elsewhere.id, randomUUID(), "x"]) {
      await expectMediaError(h.service.selectTake(USER, shot.id, assetId), "TAKE_NOT_SELECTABLE");
    }
    expect(h.repo.callsOf("selectTake")).toHaveLength(writes);
    await expect(h.service.selectTake(USER, shot.id, null)).resolves.toMatchObject({ shot: { selected_take_asset_id: null }, changed: true });
    await expect(h.service.selectTake(USER, shot.id, null)).resolves.toMatchObject({ changed: false });
    expect(h.ledger.balance(USER)).toBe(balance);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("maps the database's pointer rule (the file went away after the check) and outages", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const image = await keyframeImage(h, shot);
    const findAsset = h.repo.findAsset.bind(h.repo);
    h.repo.findAsset = async (userId, assetId) => {
      const row = await findAsset(userId, assetId);
      (h.repo.assets.get(image.id) as MediaAssetRow).status = "deleted";
      return row;
    };
    await expectMediaError(h.service.approveKeyframe(USER, shot.id, image.id), "KEYFRAME_NOT_APPROVABLE");
    expect(h.repo.callsOf("approveKeyframe")).toHaveLength(1);
    expect(h.repo.shots.get(shot.id)?.keyframe_asset_id).toBeNull();

    h.repo.findAsset = findAsset;
    const usable = await keyframeImage(h, shot);
    h.repo.failNext("approveKeyframe");
    await expectMediaError(h.service.approveKeyframe(USER, shot.id, usable.id), "SAVE_FAILED");
    const take = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    h.repo.failNext("selectTake");
    await expectMediaError(h.service.selectTake(USER, shot.id, take.id), "SAVE_FAILED");
    expect(h.repo.shots.get(shot.id)).toMatchObject({ keyframe_asset_id: null, selected_take_asset_id: null });
  });

  it("are gated like every change (no access, media off) before anything is read", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    const shot = await h.seedShot();
    const image = await keyframeImage(h, shot);
    const before = h.repo.calls.length;
    await expectMediaError(h.service.approveKeyframe(USER, shot.id, image.id), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.selectTake(USER, shot.id, null), "NO_MEDIA_ACCESS");
    expect(h.repo.calls.slice(before).map((call) => call.method)).toEqual(["getMediaAccess", "getMediaAccess"]);
    h.repo.grantAccess(USER);
    h.config.current = { ...h.config.current, spendCaps: null };
    await expectMediaError(h.service.approveKeyframe(USER, shot.id, image.id), "MEDIA_UNAVAILABLE");
    expect(h.repo.shots.get(shot.id)?.keyframe_asset_id).toBeNull();
  });

  it("the in-memory repository enforces the database's shot rules (media_shots_guard)", async () => {
    const h = createMediaHarness();
    const shot = await h.seedShot();
    const other = await h.seedShot();
    const own = await keyframeImage(h, shot);
    const foreign = await keyframeImage(h, other);
    const take = h.repo.seedAsset({ userId: USER, storyId: shot.story_id, kind: "video_clip", shotId: shot.id });
    for (const [method, assetId] of [
      ["approveKeyframe", foreign.id],
      ["approveKeyframe", take.id],
      ["selectTake", own.id],
      ["selectTake", randomUUID()],
    ] as const) {
      const error = await h.repo[method](USER, shot.id, assetId).catch((caught: unknown) => caught);
      expect(error, `${method} ${assetId}`).toBeInstanceOf(MediaRuleError);
      expect((error as MediaRuleError).hint).toBe("media_asset_pointer");
    }
    await expect(h.repo.approveKeyframe(OTHER_USER, shot.id, own.id)).resolves.toBeNull();
    await expect(h.repo.approveKeyframe(USER, shot.id, own.id)).resolves.toMatchObject({ keyframe_asset_id: own.id, revision: 1 });
    // The revision: a compare-and-swap that bumps it once per changed direction.
    const direction = { prompt: "x", durationSeconds: 5, audioMode: "native" } as const;
    await expect(h.repo.updateShot(USER, shot.id, 1, direction)).resolves.toMatchObject({ prompt: "x", revision: 2 });
    await expect(h.repo.updateShot(USER, shot.id, 1, direction)).resolves.toBeNull();
    await expect(h.repo.updateShot(USER, shot.id, 2, direction)).resolves.toMatchObject({ revision: 2 });
    await expect(h.repo.updateShot(OTHER_USER, shot.id, 2, { ...direction, prompt: "y" })).resolves.toBeNull();
    // Removing: only without jobs.
    await h.start({ kind: "keyframe", subjectId: other.id });
    await expect(h.repo.removeShot(USER, other.id)).resolves.toBe("in_use");
    await expect(h.repo.removeShot(OTHER_USER, shot.id)).resolves.toBe("not_found");
    await expect(h.repo.removeShot(USER, shot.id)).resolves.toBe("removed");
    expect(h.repo.assets.has(own.id)).toBe(false);
    expect([...h.repo.tombstones.values()].some((row) => row.path === own.path)).toBe(true);
  });
});

describe("location reference images (review item R-15, phase 3)", () => {
  it("charges once, freezes an empty-place prompt of the saved text, and stores the image for the location", async () => {
    const h = createMediaHarness();
    const location = h.seedLocation();

    const outcome = await h.start({ kind: "location_reference", subjectId: location.id });
    expect(outcome).toMatchObject({ kind: "location_reference", status: "queued", creditsCharged: MEDIA_CREDIT_COSTS.IMAGE, replayed: false });
    const job = h.repo.job(outcome.jobId);
    expect(job).toMatchObject({ location_id: location.id, character_id: null, shot_id: null, estimate_usd_micros: FAKE_IMAGE_PRICES["1K"] });
    const input = imageJobInputSchema.parse(job.input);
    expect(input).toMatchObject({ storyId: location.story_id, size: "1K", references: [] });
    expect(input.prompt).toContain("<location>Harbor office</location>");
    expect(input.prompt).toContain("Show the place only: no people at all");
    expect(h.ledger.deductCalls).toEqual([
      {
        userId: USER,
        amount: MEDIA_CREDIT_COSTS.IMAGE,
        referenceId: mediaCreditReference(outcome.jobId),
        type: "generation",
        description: "Location reference image",
        metadata: { media_job_id: outcome.jobId, operation: "image" },
      },
    ]);

    // The worker stores the result as the location's image.
    await h.tick();
    expect(h.repo.job(outcome.jobId).status).toBe("completed");
    const stored = h.repo.assets.get(h.repo.job(outcome.jobId).output_asset_id as string);
    expect(stored).toMatchObject({ kind: "location_reference", location_id: location.id, character_id: null, shot_id: null, status: "ready" });

    // A replay of the same request charges nothing again.
    const replay = await h.start({ kind: "location_reference", subjectId: location.id, requestId: job.request_id });
    expect(replay).toMatchObject({ jobId: outcome.jobId, replayed: true });
    expect(h.chargesOf(outcome.jobId)).toBe(1);
  });

  it("refuses a stale page, a location without a description and another user's location — before anything is claimed or charged", async () => {
    const h = createMediaHarness();
    const location = h.seedLocation();
    await expectMediaError(h.start({ kind: "location_reference", subjectId: location.id, shownRevision: location.revision + 1 }), "LOCATION_CHANGED");
    h.repo.editLocation(location.id, { description: "  " });
    await expectMediaError(h.start({ kind: "location_reference", subjectId: location.id }), "DESCRIPTION_REQUIRED");
    const other = h.seedLocation(OTHER_USER);
    await expectMediaError(h.start({ kind: "location_reference", subjectId: other.id }), "LOCATION_NOT_FOUND");
    // The revision is required for a location reference.
    await expectMediaError(h.service.startJob(USER, { kind: "location_reference", subjectId: location.id, requestId: randomUUID() }), "START_FAILED");
    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("undoes the claim when the location's text is saved between the check and the claim (LOCATION_CHANGED), charging nothing", async () => {
    const h = createMediaHarness();
    const location = h.seedLocation();
    const claim = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      const claimed = await claim(job);
      h.repo.editLocation(location.id, { description: "A different hall." });
      return claimed;
    };
    await expectMediaError(h.start({ kind: "location_reference", subjectId: location.id }), "LOCATION_CHANGED");
    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("allows one active job per location and counts location jobs toward the story's in-flight limit", async () => {
    const h = createMediaHarness({ maxRunning: 10 });
    const story = h.seedStory();
    const hall = h.seedLocation(USER, story, "Banquet hall");
    const office = h.seedLocation(USER, story, "Harbor office");
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    await h.start({ kind: "location_reference", subjectId: hall.id });
    await expectMediaError(h.start({ kind: "location_reference", subjectId: hall.id }), "GENERATION_IN_PROGRESS");
    await h.start({ kind: "location_reference", subjectId: office.id });
    // Two of the story's jobs are in progress: a character of the same story is refused.
    await expectMediaError(h.start({ kind: "character_reference", subjectId: mara.id }), "STORY_BUSY");
    expect(h.ledger.deductCalls).toHaveLength(2);
  });

  it("approves only a ready reference image of that location (free, revision unchanged), clears it, and a no-op changes nothing", async () => {
    const h = createMediaHarness();
    const location = h.seedLocation();
    const outcome = await h.start({ kind: "location_reference", subjectId: location.id });
    await h.tick();
    const imageId = h.repo.job(outcome.jobId).output_asset_id as string;

    const approval = await h.service.approveLocationReference(USER, location.id, imageId);
    expect(approval).toMatchObject({ changed: true, location: { approved_asset_id: imageId, revision: location.revision } });
    await expect(h.service.approveLocationReference(USER, location.id, imageId)).resolves.toMatchObject({ changed: false });

    // Another location's image, a character's image and another user's location are refused.
    const other = h.seedLocation(USER, h.seedStory(), "Lighthouse");
    await expectMediaError(h.service.approveLocationReference(USER, other.id, imageId), "LOCATION_REFERENCE_NOT_APPROVABLE");
    const character = h.seedCharacter();
    const portrait = await h.referenceImage(character);
    await expectMediaError(h.service.approveLocationReference(USER, location.id, portrait.id), "LOCATION_REFERENCE_NOT_APPROVABLE");
    await expectMediaError(h.service.approveLocationReference(OTHER_USER, location.id, imageId), "LOCATION_NOT_FOUND");

    await expect(h.service.clearLocationReference(USER, location.id)).resolves.toMatchObject({ approved_asset_id: null });
    // Deleting the image (retention) clears an approval of it.
    await h.service.approveLocationReference(USER, location.id, imageId);
    await h.repo.deleteAsset(imageId);
    expect(h.repo.locations.get(location.id)?.approved_asset_id).toBeNull();
  });

  it("is gated like every other media write (no access → NO_MEDIA_ACCESS, media off → MEDIA_UNAVAILABLE)", async () => {
    const h = createMediaHarness({ access: [OTHER_USER] });
    const location = h.seedLocation();
    await expectMediaError(h.start({ kind: "location_reference", subjectId: location.id }), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.approveLocationReference(USER, location.id, randomUUID()), "NO_MEDIA_ACCESS");
    await expectMediaError(h.service.clearLocationReference(USER, location.id), "NO_MEDIA_ACCESS");
    h.config.current = { ...h.config.current, enabled: false };
    await expectMediaError(h.service.clearLocationReference(USER, location.id), "MEDIA_UNAVAILABLE");
  });
});

describe("a shot's location in its keyframes (review item R-15, phase 4)", () => {
  /** A location of a story, with an approved reference image (stored file + ready asset), and a shot there. */
  async function shotAtLocation(h: MediaHarness, options: { approved?: boolean; timeOfDay?: string } = {}) {
    const story = h.seedStory();
    const location = h.repo.seedLocation({
      userId: USER,
      storyId: story.id,
      name: "Harbor office",
      description: "A cramped harbor office with salt-stained windows.",
      dayNotes: "Grey daylight through the windows.",
      nightNotes: "A single desk lamp; the harbor lights outside.",
    });
    let plate: MediaAssetRow | null = null;
    if (options.approved) {
      plate = h.repo.seedAsset({ userId: USER, storyId: story.id, kind: "location_reference", locationId: location.id });
      await h.storage.upload(plate.path, pngBytes(), "image/png");
      h.repo.locations.get(location.id)!.approved_asset_id = plate.id;
    }
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    await h.approvedReference(mara);
    const shot = await h.seedShot({ characters: [mara], location });
    if (options.timeOfDay) {
      h.repo.versions.get(shot.episode_version_id)!.content = { scenes: [{ number: 1, timeOfDay: options.timeOfDay }] };
    }
    return { story, location, plate, mara, shot };
  }

  it("adds the location's text, the scene's time of day with its notes, and its approved image after the characters'", async () => {
    const h = createMediaHarness();
    const { location, plate, shot } = await shotAtLocation(h, { approved: true, timeOfDay: "night" });
    const outcome = await h.start({ kind: "keyframe", subjectId: shot.id });
    const job = h.repo.job(outcome.jobId);
    const input = imageJobInputSchema.parse(job.input);
    expect(input.references).toHaveLength(2);
    expect(input.references[1]?.assetId).toBe(plate!.id);
    expect(input.prompt).toContain("The first 1 reference images show the characters in <cast>");
    expect(input.prompt).toContain("The last reference image shows the place in <location>");
    expect(input.prompt).toContain(`<location>${location.name}</location>`);
    expect(input.prompt).toContain("<time>night</time>");
    expect(input.prompt).toContain("<notes>\nA single desk lamp; the harbor lights outside.\n</notes>");
    expect(input.prompt).not.toContain("Grey daylight");
    // Priced with both reference images.
    expect(job.estimate_usd_micros).toBe(h.image.estimateUsdMicros({ size: "1K", referenceImageCount: 2 }));
  });

  it("works without an approved image (text only) and without a time of day", async () => {
    const h = createMediaHarness();
    const { shot } = await shotAtLocation(h);
    const input = imageJobInputSchema.parse(h.repo.job((await h.start({ kind: "keyframe", subjectId: shot.id })).jobId).input);
    expect(input.references).toHaveLength(1);
    expect(input.prompt).toContain("The shot takes place in <location>, described below: show that place, lit as the shot describes.");
    expect(input.prompt).not.toContain("<time>");
    expect(input.prompt).not.toContain("<notes>");
  });

  it("refuses as SHOT_CHANGED, before any charge, when the location's text or image changes between the plan and the claim", async () => {
    const h = createMediaHarness();
    const { location, shot } = await shotAtLocation(h, { approved: true, timeOfDay: "day" });
    const claim = h.repo.claimJob.bind(h.repo);
    h.repo.claimJob = async (job) => {
      const claimed = await claim(job);
      h.repo.editLocation(location.id, { description: "Another office entirely." });
      return claimed;
    };
    await expectMediaError(h.start({ kind: "keyframe", subjectId: shot.id }), "SHOT_CHANGED");
    expect(h.repo.jobs.size).toBe(0);
    expect(h.ledger.deductCalls).toHaveLength(0);
  });

  it("creates and edits a shot's location only within its story; an edit moves the revision, and a form without the field keeps it", async () => {
    const h = createMediaHarness();
    const { location, shot, mara, story } = await shotAtLocation(h);
    const elsewhere = h.seedLocation(USER, h.seedStory(), "Lighthouse");
    const version = h.repo.versions.get(shot.episode_version_id)!;
    const direction = { prompt: shot.prompt, durationSeconds: 5 as const, audioMode: "native" as const };

    await expectMediaError(
      h.service.createShot(USER, { episodeVersionId: version.id, sceneNumber: 1, ...direction, characterIds: [mara.id], locationId: elsewhere.id }),
      "LOCATION_NOT_FOUND",
    );
    const created = await h.service.createShot(USER, { episodeVersionId: version.id, sceneNumber: 1, ...direction, characterIds: [], locationId: location.id });
    expect(created.location_id).toBe(location.id);

    // Clearing it is an edit (a new revision); an edit without the field keeps it.
    const cleared = await h.service.updateShot(USER, { shotId: shot.id, shotRevision: shot.revision, ...direction, locationId: null });
    expect(cleared).toMatchObject({ location_id: null, revision: shot.revision + 1 });
    const set = await h.service.updateShot(USER, { shotId: shot.id, shotRevision: cleared.revision, ...direction, locationId: location.id });
    const kept = await h.service.updateShot(USER, { shotId: shot.id, shotRevision: set.revision, ...direction, prompt: "New direction." });
    expect(kept).toMatchObject({ location_id: location.id, prompt: "New direction." });
    await expectMediaError(
      h.service.updateShot(USER, { shotId: shot.id, shotRevision: kept.revision, ...direction, locationId: elsewhere.id }),
      "LOCATION_NOT_FOUND",
    );
    // A shot's location keeps it in use: the visual bible can't remove it.
    expect(() => h.repo.removeLocation(location.id)).toThrow(/media_shots_location_fk/);
    expect(story.id).toBe(location.story_id);
  });
});
