import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { MEDIA_LIMITS } from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import { GEMINI_IMAGE_CONFIG, MEDIA_TIMINGS } from "@/lib/media/config";
import { GEMINI_IMAGE_MODEL, createGeminiImageProvider } from "@/lib/media/providers/gemini";
import { createSimulatedVideoProvider } from "@/lib/media/providers/simulated-video";
import { MediaProviderError, SIMULATED_RESULT_SCHEME, type VideoTaskStatus } from "@/lib/media/providers/types";
import type { MediaJobRow } from "@/lib/media/repository";
import {
  PROVIDER_CALL_TIMEOUT_MS,
  TASK_STORE_ATTEMPTS,
  deliverLateResult,
  deliveryWorstCaseMs,
  handleMediaCallback,
  jobWorstCaseMs,
  runMediaWorker,
  type MediaTimings,
} from "@/lib/media/worker";
import {
  FAKE_IMAGE_PRICES,
  FAKE_RESULT_HOST,
  FAKE_VIDEO_PRICES_PER_SECOND,
  FakeVideoProvider,
  mp4Bytes,
} from "@/tests/support/fake-media";
import { OTHER_USER, ROOMY_CAPS, USER, createMediaHarness, type MediaHarness } from "@/tests/support/media-harness";

const LEASE_MS = MEDIA_TIMINGS.leaseSeconds * 1000;

async function waitFor(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const statusOf = (h: MediaHarness, jobId: string) => h.repo.job(jobId).status;
/** The reasons logged with this job's media.expired lines (ops tell the 24 h horizon from the no-resubmit two-miss case). */
const expiredReasons = (jobId: string) =>
  vi
    .mocked(logger.warn)
    .mock.calls.filter(([event, context]) => event === "media.expired" && (context as { jobId?: string } | undefined)?.jobId === jobId)
    .map(([, context]) => (context as { reason?: unknown }).reason);
const settled = (h: MediaHarness, jobId: string) => ["completed", "failed", "cancelled"].includes(statusOf(h, jobId));

/** After the job settled: more ticks and sweeps change nothing — refunded exactly once. */
async function expectRefundedOnce(h: MediaHarness, jobId: string, code: string) {
  for (let i = 0; i < 3; i++) {
    h.clock.advance(MEDIA_TIMINGS.chargeSettledAfterMs);
    await h.tick();
    await h.service.settleUnfinished(USER);
  }
  expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: code, credits_refunded: true });
  expect(h.refundsOf(jobId)).toBe(1);
  expect(h.refundCallsOf(jobId)).toBe(1);
  expect(h.chargesOf(jobId)).toBe(1);
  expect(h.ledger.balance(USER)).toBe(1_000);
  expect(h.repo.assets.has(jobId)).toBe(false);
}

async function startReference(h: MediaHarness) {
  const character = h.seedCharacter();
  const outcome = await h.start({ kind: "character_reference", subjectId: character.id });
  return { character, jobId: outcome.jobId };
}

async function startClip(h: MediaHarness, options: { durationSeconds?: 5 | 8; audioMode?: "native" | "off" } = {}) {
  const shot = await h.seedShot({ keyframe: true, ...options });
  const outcome = await h.start({ kind: "video_clip", subjectId: shot.id });
  return { shot, jobId: outcome.jobId };
}

describe("image jobs", () => {
  it("generate, validate, store and succeed: one asset per job, actual cost recorded, no refund", async () => {
    const h = createMediaHarness();
    const { character, jobId } = await startReference(h);

    const summary = await h.tick();

    expect(summary).toEqual({ claimed: 1, completed: 1, failed: 0, reconciling: 0, deferred: 0, tombstonesRemoved: 0 });
    const job = h.repo.job(jobId);
    expect(job).toMatchObject({
      status: "completed",
      output_asset_id: jobId,
      actual_usd_micros: FAKE_IMAGE_PRICES["1K"],
      lease_owner: null,
      error_code: null,
    });
    expect(job.completed_at).not.toBeNull();
    const asset = h.repo.assets.get(jobId);
    expect(asset).toMatchObject({
      id: jobId,
      job_id: jobId,
      kind: "character_reference",
      character_id: character.id,
      user_id: USER,
      story_id: character.story_id,
      bucket: "media",
      mime: "image/png",
      width: 768,
      height: 1376,
      status: "ready",
      provider: h.image.name,
      model: h.image.model,
    });
    expect(asset?.path).toMatch(new RegExp(`^${USER}/${character.story_id}/[0-9a-f-]{36}\\.png$`));
    expect(h.storage.has(asset?.path as string)).toBe(true);
    expect(asset?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: FAKE_IMAGE_PRICES["1K"], released_at: null });
    expect(h.image.requests[0]).toMatchObject({ size: "1K", referenceImages: [] });
    expect(h.image.requests[0].prompt).toContain("Mara Quinn");
    expect(h.refundCallsOf(jobId)).toBe(0);

    // Nothing more happens to it.
    h.clock.advance(3_600_000);
    expect(await h.tick()).toMatchObject({ claimed: 0 });
    expect(h.image.calls).toBe(1);
  });

  it("sends a keyframe's approved references to the provider", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    const mara = h.seedCharacter(USER, story, "Mara Quinn");
    const elias = h.seedCharacter(USER, story, "Elias Venn");
    await h.approvedReference(mara);
    await h.approvedReference(elias);
    const shot = await h.seedShot({ characters: [mara, elias] });
    const { jobId } = await h.start({ kind: "keyframe", subjectId: shot.id });

    await h.tick();

    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.image.requests[0].referenceImages).toHaveLength(2);
    expect(h.image.requests[0].referenceImages.every((image) => image.mime === "image/png" && image.bytes.byteLength > 0)).toBe(true);
    expect(h.repo.assets.get(jobId)).toMatchObject({ kind: "keyframe", shot_id: shot.id, character_id: null });
  });

  it.each([
    ["content rejected", (h: MediaHarness) => h.image.rejectContent(), "REFUSED", 1],
    ["request rejected", (h: MediaHarness) => h.image.failWith("INVALID_REQUEST"), "PROVIDER_REJECTED", 0],
    ["provider-side timeout", (h: MediaHarness) => h.image.failWith("TIMEOUT"), "TIMEOUT", 1],
    ["unknown model/task", (h: MediaHarness) => h.image.failWith("NOT_FOUND"), "PROVIDER_FAILED", 0],
    ["HTML instead of an image", (h: MediaHarness) => h.image.respondHtml(), "INVALID_OUTPUT", 1],
    ["SVG instead of an image", (h: MediaHarness) => h.image.respondSvg(), "INVALID_OUTPUT", 1],
    ["a size that isn't 9:16", (h: MediaHarness) => h.image.respondWrongSize(), "INVALID_OUTPUT", 1],
    ["an oversized file", (h: MediaHarness) => h.image.respondOversize(), "INVALID_OUTPUT", 1],
    ["PNG bytes declared as JPEG", (h: MediaHarness) => h.image.respondWrongSignature(), "INVALID_OUTPUT", 1],
    ["a truncated file", (h: MediaHarness) => h.image.respondTruncated(), "INVALID_OUTPUT", 1],
  ])("settles %s as %s and refunds exactly once", async (_name, script, code, counted) => {
    const h = createMediaHarness();
    script(h);
    const { jobId } = await startReference(h);

    expect(await h.tick()).toMatchObject({ claimed: 1, failed: 1, completed: 0 });

    await expectRefundedOnce(h, jobId, code);
    expect(h.image.calls).toBe(1);
    expect(h.counters.used("mediaFailures", USER)).toBe(counted);
    expect(h.storage.uploads).toHaveLength(0);
  });

  it.each([
    ["content rejected", (h: MediaHarness) => h.image.rejectContent(), "REFUSED"],
    ["provider-side timeout", (h: MediaHarness) => h.image.failWith("TIMEOUT"), "TIMEOUT"],
    ["unknown model/task", (h: MediaHarness) => h.image.failWith("NOT_FOUND"), "PROVIDER_FAILED"],
    ["a file that isn't a valid image", (h: MediaHarness) => h.image.respondTruncated(), "INVALID_OUTPUT"],
  ])("settles a location reference (R-15 phase 3) whose call ends in %s as %s and refunds exactly once", async (_name, script, code) => {
    const h = createMediaHarness();
    script(h);
    const location = h.seedLocation();
    const { jobId } = await h.start({ kind: "location_reference", subjectId: location.id });

    expect(await h.tick()).toMatchObject({ claimed: 1, failed: 1, completed: 0 });

    await expectRefundedOnce(h, jobId, code);
    expect(h.image.calls).toBe(1);
    expect(h.storage.uploads).toHaveLength(0);
    expect(h.repo.locations.get(location.id)?.approved_asset_id).toBeNull();
  });

  it("stores a location reference as the location's image (R-15 phase 3), charged once and never refunded", async () => {
    const h = createMediaHarness();
    const location = h.seedLocation();
    const { jobId } = await h.start({ kind: "location_reference", subjectId: location.id });
    expect(await h.tick()).toMatchObject({ claimed: 1, completed: 1 });
    expect(h.repo.assets.get(jobId)).toMatchObject({ kind: "location_reference", location_id: location.id, status: "ready" });
    expect(h.chargesOf(jobId)).toBe(1);
    expect(h.refundsOf(jobId)).toBe(0);
  });

  it("aborts a call that takes too long (TIMEOUT, counted) and refunds once", async () => {
    const h = createMediaHarness({ timings: { imageCallTimeoutMs: 20 } });
    h.image.hang();
    const { jobId } = await startReference(h);

    await h.tick();

    await expectRefundedOnce(h, jobId, "TIMEOUT");
    expect(h.counters.used("mediaFailures", USER)).toBe(1);
  });

  it("retries transient errors with backoff, then gives up as PROVIDER_UNAVAILABLE (not counted), refunded once", async () => {
    const h = createMediaHarness();
    h.image.failTransiently(MEDIA_TIMINGS.submitMaxAttempts);
    const { jobId } = await startReference(h);

    await h.tick();
    const requeued = h.repo.job(jobId);
    expect(requeued).toMatchObject({ status: "queued", attempts: 1, lease_owner: null });
    // Backoff: base 20 s × (0.5 + 0.5 × 0.5).
    expect(Date.parse(requeued.next_run_at as string) - h.clock.nowMs).toBe(15_000);
    expect(await h.tick()).toMatchObject({ claimed: 0 });

    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
    expect(h.image.calls).toBe(MEDIA_TIMINGS.submitMaxAttempts);
    await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
    expect(h.counters.used("mediaFailures", USER)).toBe(0);
  });

  it("succeeds after transient errors and crashes without a refund", async () => {
    const h = createMediaHarness();
    h.image.failTransiently(1).crashWith(new Error("socket hang up"));
    const { jobId } = await startReference(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });

    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", attempts: 3 });
    expect(h.image.calls).toBe(3);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("retries storing the result while it holds the bytes; SAVE_FAILED (refunded once, not counted) when it never works", async () => {
    const ok = createMediaHarness();
    ok.storage.failNext("upload", MEDIA_TIMINGS.saveMaxAttempts - 1);
    const first = await startReference(ok);
    await ok.tick();
    expect(statusOf(ok, first.jobId)).toBe("completed");
    expect(ok.storage.uploads).toHaveLength(1);
    expect(ok.image.calls).toBe(1);

    const h = createMediaHarness();
    h.storage.failNext("upload", MEDIA_TIMINGS.saveMaxAttempts);
    const { jobId } = await startReference(h);
    await h.tick();
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
    expect(h.storage.objects.size).toBe(0);
    expect(h.counters.used("mediaFailures", USER)).toBe(0);
  });

  it("drops the stored file when the asset row can't be written", async () => {
    const h = createMediaHarness();
    h.repo.failNext("insertAsset", MEDIA_TIMINGS.saveMaxAttempts);
    const { jobId } = await startReference(h);
    await h.tick();
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
    expect(h.storage.uploads).toHaveLength(1);
    expect(h.storage.objects.size).toBe(0);
    expect(h.storage.removed).toEqual([h.storage.uploads[0].path]);
  });

  it("keeps one asset when an insert's answer was lost", async () => {
    const h = createMediaHarness();
    h.repo.loseNext("insertAsset");
    const { jobId } = await startReference(h);
    await h.tick();
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.repo.assets.size).toBe(1);
    expect(h.storage.objects.size).toBe(1);
  });

  it("completes a job whose asset was stored but not marked completed (on recovery, never calling again)", async () => {
    const h = createMediaHarness();
    h.repo.failNext("markCompleted", MEDIA_TIMINGS.saveMaxAttempts);
    const { jobId } = await startReference(h);

    // Handed back (it is due again at once: the same tick leaves it to the next one).
    expect(await h.tick()).toMatchObject({ completed: 0, failed: 0 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "running", lease_owner: null });

    expect(await h.tick()).toMatchObject({ claimed: 1, completed: 1 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", output_asset_id: jobId });
    expect(h.image.calls).toBe(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("keeps its lease through a long call: no other worker interrupts a call still within its time limit", async () => {
    const h = createMediaHarness({ timings: { imageCallTimeoutMs: MEDIA_TIMINGS.imageCallTimeoutMs } });
    const { jobId } = await startReference(h);
    const generate = h.image.generate.bind(h.image);
    let other: Awaited<ReturnType<MediaHarness["tick"]>> | undefined;
    h.image.generate = async (request, signal) => {
      // The call takes (in the clock's time) longer than one lease, but less than the call limit.
      expect(LEASE_MS).toBeLessThan(MEDIA_TIMINGS.imageCallTimeoutMs + 10_000);
      h.clock.advance(LEASE_MS + 10_000);
      other = await h.tick("worker-b");
      return generate(request, signal);
    };

    await h.tick("worker-a");

    expect(other).toMatchObject({ claimed: 0 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("recovers a job whose worker died mid-call as INTERRUPTED (refunded once), never calling the provider again; the stale worker's late writes are ignored", async () => {
    const h = createMediaHarness({ timings: { imageCallTimeoutMs: 150 } });
    h.image.hang();
    const { jobId } = await startReference(h);

    const stale = h.tick("worker-a");
    await waitFor(() => h.image.calls === 1);
    expect(h.repo.job(jobId)).toMatchObject({ status: "running", lease_owner: "worker-a" });

    // Worker A "died": its lease (call timeout + lease) runs out.
    h.clock.advance(MEDIA_TIMINGS.imageCallTimeoutMs + LEASE_MS + 1);
    expect(await h.tick("worker-b")).toMatchObject({ claimed: 1, failed: 1 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "INTERRUPTED" });

    // A's call now times out; its TIMEOUT settlement is ignored (it lost the lease).
    expect(await stale).toMatchObject({ failed: 0 });
    expect(h.repo.job(jobId).error_code).toBe("INTERRUPTED");
    expect(h.image.calls).toBe(1);
    await expectRefundedOnce(h, jobId, "INTERRUPTED");
    expect(h.counters.used("mediaFailures", USER)).toBe(0);
  });

  it("ignores a stale worker's result: nothing stored for a job another worker settled", async () => {
    const h = createMediaHarness();
    h.image.latencyMs = 30;
    const { jobId } = await startReference(h);

    const stale = h.tick("worker-a");
    await waitFor(() => h.image.calls === 1);
    h.clock.advance(MEDIA_TIMINGS.imageCallTimeoutMs + LEASE_MS + 1);
    await h.tick("worker-b");
    expect(statusOf(h, jobId)).toBe("failed");

    expect(await stale).toMatchObject({ completed: 0 });
    expect(h.storage.uploads).toHaveLength(0);
    expect(h.repo.assets.size).toBe(0);
    await expectRefundedOnce(h, jobId, "INTERRUPTED");
  });
});

describe("a Gemini answer without an image (a soft refusal the user's own text can provoke; P1.4 review)", () => {
  /** HTTP 200, status completed, the model answered with text only (no blocked code). */
  const textOnly = () =>
    new Response(
      JSON.stringify({
        id: "v1_soft",
        model: GEMINI_IMAGE_MODEL,
        object: "interaction",
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "I can't create that image." }] }],
        usage: { total_input_tokens: 400, total_output_tokens: 20, total_thought_tokens: 900 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  it("is one call per job, REFUSED (counted, refunded once), never retried: the failure budget stops the next start", async () => {
    const h = createMediaHarness({ balance: 1_000 });
    let calls = 0;
    // The real adapter over a fake fetch (dummy key; nothing leaves the process).
    const gemini = createGeminiImageProvider({
      ...GEMINI_IMAGE_CONFIG,
      apiKey: "test-gemini-key-not-real-0123456789",
      fetch: (async () => {
        calls++;
        return textOnly();
      }) as typeof fetch,
    });
    h.config.current = { ...h.config.current, providers: { ...h.config.current.providers, image: gemini } };
    const character = h.seedCharacter();

    const budget = RATE_LIMITS.mediaFailures.limit;
    // More jobs than the per-subject regeneration limit: failures never count toward it, the failure budget bounds them.
    expect(budget).toBeGreaterThan(MEDIA_LIMITS.regenerationsPerSubject);
    for (let i = 1; i <= budget; i++) {
      const { jobId } = await h.start({ kind: "character_reference", subjectId: character.id });
      await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
      expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "REFUSED", attempts: 1, credits_refunded: true });
      expect(calls, `job ${i}`).toBe(i);
      expect(h.refundsOf(jobId)).toBe(1);
      expect(h.counters.used("mediaFailures", USER)).toBe(i);
      // One call, counted once at its estimate (never re-reserved for retries).
      expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null });
    }

    const claims = h.repo.callsOf("claimJob").length;
    await expect(h.start({ kind: "character_reference", subjectId: character.id })).rejects.toMatchObject({ code: "FAILURE_LIMIT" });
    expect(h.repo.callsOf("claimJob")).toHaveLength(claims);
    expect(calls).toBe(budget);
    expect(h.ledger.balance(USER)).toBe(1_000);
  });
});

describe("video jobs", () => {
  it("submit (once, with the job id and a signed first frame), poll, fetch from the allowed host, validate, store", async () => {
    const h = createMediaHarness();
    const { shot, jobId } = await startClip(h);

    expect(await h.tick()).toMatchObject({ claimed: 1, deferred: 1 });
    const submitted = h.repo.job(jobId);
    expect(submitted).toMatchObject({ status: "provider_processing", provider_task_id: "fake-task-1", attempts: 0, lease_owner: null });
    expect(Date.parse(submitted.deadline_at as string) - Date.parse(submitted.submitted_at as string)).toBe(MEDIA_TIMINGS.videoDeadlineMs);
    expect(Date.parse(submitted.reconcile_until as string) - Date.parse(submitted.submitted_at as string)).toBe(MEDIA_TIMINGS.reconcileHorizonMs);
    expect(h.video.submits).toHaveLength(1);
    expect(h.video.submits[0]).toMatchObject({ jobId, durationSeconds: 5, audio: "native", outcome: "accepted" });
    expect(h.storage.signed).toHaveLength(1);
    expect(h.storage.signed[0]).toMatchObject({ ttlSeconds: MEDIA_TIMINGS.signedUrlProviderSeconds, url: h.video.submits[0].firstFrameUrl });

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", output_asset_id: jobId, actual_usd_micros: 5 * FAKE_VIDEO_PRICES_PER_SECOND.native });
    expect(h.repo.assets.get(jobId)).toMatchObject({
      kind: "video_clip",
      shot_id: shot.id,
      mime: "video/mp4",
      duration_ms: 5000,
      has_audio: true,
      video_codec: "avc1",
      width: 720,
      height: 1280,
    });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.video.fetches.length).toBeGreaterThan(0);
    expect(h.video.fetches.every((url) => new URL(url).hostname === FAKE_RESULT_HOST)).toBe(true);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it.each([
    ["content rejected at submit", (h: MediaHarness) => h.video.rejectContentAtSubmit(), "REFUSED", true],
    ["request rejected at submit", (h: MediaHarness) => h.video.onSubmit({ kind: "error", code: "INVALID_REQUEST" }), "PROVIDER_REJECTED", true],
    [
      "task failed on its content",
      (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "failed", contentRejected: true } }),
      "REFUSED",
      false,
    ],
    [
      "task failed otherwise",
      (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "failed", contentRejected: false } }),
      "PROVIDER_FAILED",
      false,
    ],
    ["oversized result", (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "completed", output: { kind: "oversize" } } }), "INVALID_OUTPUT", false],
    [
      "wrong duration",
      (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "completed", output: { kind: "wrong_duration" } } }),
      "INVALID_OUTPUT",
      false,
    ],
    [
      "missing audio",
      (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "completed", output: { kind: "missing_audio" } } }),
      "INVALID_OUTPUT",
      false,
    ],
    [
      "not an MP4",
      (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "completed", output: { kind: "wrong_signature" } } }),
      "INVALID_OUTPUT",
      false,
    ],
    [
      "a redirect off the allowed hosts",
      (h: MediaHarness) =>
        h.video.nextTask({ outcome: { kind: "completed", output: { kind: "redirect", location: "https://evil.example/clip.mp4" } } }),
      "PROVIDER_FAILED",
      false,
    ],
  ])("settles %s as %s and refunds exactly once", async (_name, script, code, released) => {
    const h = createMediaHarness();
    script(h);
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    await expectRefundedOnce(h, jobId, code);
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.video.fetches.every((url) => new URL(url).hostname === FAKE_RESULT_HOST)).toBe(true);
    expect(h.repo.reservations.get(jobId)?.released_at !== null).toBe(released);
  });

  it("retries a submit refused before any task exists, then PROVIDER_UNAVAILABLE (refunded once, spend released)", async () => {
    const h = createMediaHarness();
    h.video.failSubmitTransiently(2, "RATE_LIMITED").failSubmitTransiently(2, "CONCURRENCY_LIMITED");
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });

    expect(h.video.submitsFor(jobId)).toHaveLength(MEDIA_TIMINGS.submitMaxAttempts);
    expect(h.video.tasksFor(jobId)).toHaveLength(0);
    await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
    expect(h.repo.reservations.get(jobId)?.released_at).not.toBeNull();
  });

  it("follows redirects only onto allow-listed hosts", async () => {
    const h = createMediaHarness();
    const status = FakeVideoProvider.prototype.status;
    h.video.status = async function (taskId, signal): Promise<VideoTaskStatus> {
      const result = await status.call(this, taskId, signal);
      return result.state === "completed" ? { ...result, resultUrl: result.resultUrl.replace("/results/", "/hop/") } : result;
    };
    const serve = h.video.fetch;
    h.workerDeps.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith("/hop/")) {
        h.video.fetches.push(url.href);
        return new Response(null, { status: 302, headers: { location: url.pathname.replace("/hop/", "/results/") + url.search } });
      }
      return serve(input, init);
    }) as typeof fetch;
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.fetches.map((url) => new URL(url).pathname.split("/")[1])).toEqual(["hop", "results"]);
  });

  it("refuses result URLs that aren't https on an allowed host, without fetching them", async () => {
    for (const bad of ["http://results.fake-video.test/x.mp4", "https://user:pw@results.fake-video.test/x.mp4", "https://results.fake-video.test:8443/x.mp4", "https://169.254.169.254/latest", "not a url"]) {
      const h = createMediaHarness();
      h.video.status = async (): Promise<VideoTaskStatus> => ({ state: "completed", resultUrl: bad, usage: {} });
      const { jobId } = await startClip(h);
      await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
      await expectRefundedOnce(h, jobId, "PROVIDER_FAILED");
      expect(h.video.fetches).toEqual([]);
    }
  });

  it("refuses an endless redirect chain", async () => {
    const h = createMediaHarness();
    h.workerDeps.fetch = (async (input: string | URL | Request) => {
      h.video.fetches.push(String(input));
      return new Response(null, { status: 302, headers: { location: String(input) } });
    }) as typeof fetch;
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    await expectRefundedOnce(h, jobId, "PROVIDER_FAILED");
    expect(h.video.fetches).toHaveLength(4);
  });

  it("stops reading a result at the byte cap even without a Content-Length (streamed)", async () => {
    const h = createMediaHarness();
    let pulled = 0;
    h.workerDeps.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            // 100 MiB in 1 MiB chunks: twice the cap, so reading it all is detectable (and finite).
            if (++pulled > 100) controller.close();
            else controller.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
        { status: 200, headers: { "content-type": "video/mp4" } },
      )) as typeof fetch;
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    await expectRefundedOnce(h, jobId, "INVALID_OUTPUT");
    expect(pulled).toBeLessThanOrEqual(MEDIA_LIMITS.maxClipBytes / (1024 * 1024) + 3);
  });

  it("retries fetching a result that isn't available across ticks, then SAVE_FAILED (refunded once)", async () => {
    const h = createMediaHarness();
    h.video.nextTask({ outcome: { kind: "completed", output: { kind: "gone" } } });
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });

    expect(h.video.fetches).toHaveLength(MEDIA_TIMINGS.saveMaxAttempts);
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("stores a result after a failed upload on a later tick", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    h.storage.failNext("upload", 1);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.fetches).toHaveLength(2);
    expect(h.storage.objects.size).toBe(2); // the keyframe and the clip
  });

  it("shares the provider's concurrency slots between jobs", async () => {
    const h = createMediaHarness({ slots: 1 });
    const first = await startClip(h);
    const second = await startClip(h);

    await h.tick();
    expect([statusOf(h, first.jobId), statusOf(h, second.jobId)].sort()).toEqual(["provider_processing", "queued"]);
    expect(h.video.submits).toHaveLength(1);

    await h.tickUntil(() => settled(h, first.jobId) && settled(h, second.jobId), { stepMs: 60_000 });
    expect(statusOf(h, first.jobId)).toBe("completed");
    expect(statusOf(h, second.jobId)).toBe("completed");
    expect(h.video.submits).toHaveLength(2);
  });
});

describe("reconciliation", () => {
  it("adopts the task an ambiguous submit created: no second submit", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitCreated();
    const { jobId } = await startClip(h);

    expect(await h.tick()).toMatchObject({ reconciling: 1 });
    const reconciling = h.repo.job(jobId);
    expect(reconciling).toMatchObject({ status: "reconciling", provider_task_id: null, lease_owner: null });
    expect(reconciling.submitted_at).not.toBeNull();
    expect(Date.parse(reconciling.next_run_at as string) - h.clock.nowMs).toBe(MEDIA_TIMINGS.reconcileLookupGapMs);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", provider_task_id: "fake-task-1" });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.video.tasksFor(jobId)).toHaveLength(1);
    expect(h.video.lookups).toContain(jobId);
    expect(h.chargesOf(jobId)).toBe(1);
  });

  it("resubmits once, with the same job id, only after two lookups reconcileLookupGapMs apart found nothing", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    expect(statusOf(h, jobId)).toBe("reconciling");

    // First lookup: nothing yet.
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling" });
    expect(h.video.lookups).toHaveLength(1);

    // Woken early (a callback): a second miss too soon doesn't count.
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs / 2);
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("woken");
    await h.tick();
    expect(h.video.lookups).toHaveLength(2);
    expect(statusOf(h, jobId)).toBe("reconciling");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);

    // Two misses far enough apart: resubmitted with the same job id.
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs);
    await h.tick();
    expect(statusOf(h, jobId)).toBe("queued");
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId).map((submit) => [submit.jobId, submit.outcome])).toEqual([
      [jobId, "ambiguous_not_created"],
      [jobId, "accepted"],
    ]);
    expect(h.video.tasksFor(jobId)).toHaveLength(1);
    expect(h.chargesOf(jobId)).toBe(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("treats a resubmit refused as a duplicate as proof the task exists: reconciled again, adopted, not failed", async () => {
    const h = createMediaHarness();
    // The task exists, but two lookups miss it; the resubmit with the same id is refused as a duplicate.
    h.video.ambiguousSubmitCreated({ hiddenFromLookups: 2 });
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs });

    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId).map((submit) => submit.outcome)).toEqual(["ambiguous_created", "duplicate"]);
    expect(h.video.tasksFor(jobId)).toHaveLength(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("finds a task a lookup missed at first (eventual consistency) without resubmitting", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitCreated({ hiddenFromLookups: 1 });
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.video.lookups.length).toBeGreaterThanOrEqual(2);
  });

  it("reconciles a submit whose call timed out (abort after sending)", async () => {
    const h = createMediaHarness();
    h.video.onSubmit({ kind: "ambiguous", created: true, code: "TIMEOUT" });
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("reconciles a submit that crashed after sending (not a provider error): adopted, never resubmitted", async () => {
    const h = createMediaHarness();
    const submit = FakeVideoProvider.prototype.submit;
    h.video.submit = async function (request, signal) {
      await submit.call(this, request, signal);
      throw new TypeError("fetch failed: socket closed");
    };
    const { jobId } = await startClip(h);
    await h.tick();
    expect(statusOf(h, jobId)).toBe("reconciling");
    delete (h.video as { submit?: unknown }).submit;
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("recovers a worker killed after the submit but before the task id was stored: the task is adopted, never submitted again", async () => {
    const h = createMediaHarness();
    const submit = FakeVideoProvider.prototype.submit;
    let killed = false;
    h.video.submit = async function (request, signal) {
      const result = await submit.call(this, request, signal);
      if (!killed) {
        killed = true;
        // Every attempt to record the task fails: the worker "dies" holding the lease.
        h.repo.failNext("updateLeased", TASK_STORE_ATTEMPTS);
      }
      return result;
    };
    const { jobId } = await startClip(h);

    await h.tick("worker-a");
    expect(h.repo.job(jobId)).toMatchObject({ status: "running", provider_task_id: null, lease_owner: "worker-a" });

    // Its lease is still live: nobody else touches it.
    expect(await h.tick("worker-b")).toMatchObject({ claimed: 0 });

    h.clock.advance(PROVIDER_CALL_TIMEOUT_MS + LEASE_MS + 1);
    await h.tick("worker-c");
    expect(h.repo.job(jobId)).toMatchObject({ provider_task_id: "fake-task-1" });
    expect(["provider_processing", "completed"]).toContain(statusOf(h, jobId));

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.video.tasksFor(jobId)).toHaveLength(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("moves a running clip with a known task back to polling after its worker died", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    // An (otherwise unreachable) running row with a task id and an expired lease.
    const row = h.repo.jobs.get(jobId) as MediaJobRow;
    Object.assign(row, { status: "running", lease_owner: "worker-dead", lease_expires_at: new Date(h.clock.nowMs - 1).toISOString() });

    await h.tick();
    expect(["provider_processing", "completed"]).toContain(statusOf(h, jobId));
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("expires after the horizon when lookups keep failing (refunded once), then delivers a late result free", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitCreated();
    h.video.findByJobId = async () => {
      throw new MediaProviderError("UNAVAILABLE");
    };
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 2 * 3_600_000 });
    const expired = h.repo.job(jobId);
    expect(expired).toMatchObject({ status: "failed", error_code: "EXPIRED" });
    expect(Date.parse(expired.completed_at as string)).toBeGreaterThanOrEqual(Date.parse(expired.submitted_at as string) + MEDIA_TIMINGS.reconcileHorizonMs);
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(expiredReasons(jobId)).toEqual(["horizon"]);
    // The estimate keeps counting against the caps until a cost is known.
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null, actual_micros: null });
    expect(h.counters.used("mediaFailures", USER)).toBe(0);

    // The provider finished after all: delivered without charging again, cost recorded.
    delete (h.video as { findByJobId?: unknown }).findByJobId;
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("delivered");

    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED", credits_refunded: true, actual_usd_micros: 5 * FAKE_VIDEO_PRICES_PER_SECOND.native });
    expect(h.repo.assets.get(jobId)).toMatchObject({ job_id: jobId, kind: "video_clip", status: "ready" });
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: 5 * FAKE_VIDEO_PRICES_PER_SECOND.native });
    expect(h.ledger.deductCalls).toHaveLength(1);
    expect(h.refundsOf(jobId)).toBe(1);
    expect(h.ledger.balance(USER)).toBe(1_000);

    // Duplicate callbacks deliver nothing more.
    expect(await deliverLateResult(h.workerDeps, jobId)).toBe("already_delivered");
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("already_delivered");
    expect([...h.repo.assets.values()].filter((asset) => asset.job_id === jobId)).toHaveLength(1);
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("past its deadline a clip is reconciled (polled until the horizon), then EXPIRED; a late success is delivered once", async () => {
    const h = createMediaHarness();
    h.video.nextTask({ outcome: { kind: "never" } });
    const { jobId } = await startClip(h);
    await h.tick();

    await h.tickUntil(() => statusOf(h, jobId) === "reconciling", { stepMs: 10 * 60_000 });
    const reconciling = h.repo.job(jobId);
    expect(reconciling.provider_task_id).toBe("fake-task-1");
    expect(h.clock.nowMs).toBeGreaterThanOrEqual(Date.parse(reconciling.deadline_at as string));

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60 * 60_000 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(expiredReasons(jobId)).toEqual(["horizon"]);
    expect(h.video.submitsFor(jobId)).toHaveLength(1);

    h.video.setOutcome("fake-task-1", { kind: "completed" });
    const results = await Promise.all([
      handleMediaCallback(h.workerDeps, { provider: h.video.name, taskId: "fake-task-1" }),
      handleMediaCallback(h.workerDeps, { provider: h.video.name, taskId: "fake-task-1" }),
    ]);
    expect(results.sort()).toEqual(["already_delivered", "delivered"]);
    expect([...h.repo.assets.values()].filter((asset) => asset.job_id === jobId)).toHaveLength(1);
    // The losing delivery's file is removed: only the keyframe and the clip remain.
    expect(h.storage.objects.size).toBe(2);
    expect(h.ledger.deductCalls).toHaveLength(1);
  });
});

describe("callbacks, tombstones and the budget", () => {
  it("callbacks only wake the job they name (idempotently) and never trust a mismatched task", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    const due = Date.parse(h.repo.job(jobId).next_run_at as string);
    expect(due).toBeGreaterThan(h.clock.nowMs);

    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, taskId: "fake-task-1" })).toBe("woken");
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId, taskId: "fake-task-1" })).toBe("woken");
    expect(Date.parse(h.repo.job(jobId).next_run_at as string)).toBe(h.clock.nowMs);
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId, taskId: "fake-task-999" })).toBe("ignored");
    expect(await handleMediaCallback(h.workerDeps, { provider: "other-provider", jobId })).toBe("ignored");
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId: "00000000-0000-4000-8000-000000000000" })).toBe("ignored");
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name })).toBe("ignored");
    expect(h.video.submits).toHaveLength(1);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("ignored");
  });

  it("drains storage tombstones (retrying when removal fails)", async () => {
    const h = createMediaHarness();
    const { jobId } = await startReference(h);
    await h.tick();
    const path = h.repo.assets.get(jobId)?.path as string;
    await h.repo.deleteAsset(jobId);
    expect(h.repo.job(jobId).output_asset_id).toBeNull();
    expect(h.repo.tombstones.size).toBe(1);

    h.storage.failNext("remove");
    expect(await h.tick()).toMatchObject({ tombstonesRemoved: 0 });
    expect([...h.repo.tombstones.values()][0].attempts).toBe(1);
    expect(h.storage.has(path)).toBe(true);

    expect(await h.tick()).toMatchObject({ tombstonesRemoved: 1 });
    expect(h.repo.tombstones.size).toBe(0);
    expect(h.storage.has(path)).toBe(false);
  });

  it("starts no provider work once the budget is spent", async () => {
    const h = createMediaHarness();
    const { jobId } = await startReference(h);
    expect(await runMediaWorker(h.workerDeps, { workerId: "w", budgetMs: 0 })).toMatchObject({ claimed: 0 });
    expect(statusOf(h, jobId)).toBe("queued");
    expect(h.image.calls).toBe(0);
  });

  it("hands back leased jobs it doesn't reach within the budget", async () => {
    const h = createMediaHarness();
    const story = h.seedStory();
    for (const name of ["Mara Quinn", "Elias Venn"]) {
      await h.start({ kind: "character_reference", subjectId: h.seedCharacter(USER, story, name).id });
    }
    // The clock jumps past the budget during the first job.
    h.image.generate = (async function (this: typeof h.image, request, signal) {
      h.clock.advance(MEDIA_TIMINGS.workerBudgetMs + 1);
      return Object.getPrototypeOf(this).generate.call(this, request, signal);
    }) as typeof h.image.generate;
    const summary = await h.tick();
    expect(summary).toMatchObject({ claimed: 2, completed: 1, deferred: 1 });
    const jobs = [...h.repo.jobs.values()];
    expect(jobs.map((job) => job.status).sort()).toEqual(["completed", "queued"]);
    expect(jobs.every((job) => job.lease_owner === null)).toBe(true);
  });

  it("never throws: a claim failure ends the tick", async () => {
    const h = createMediaHarness();
    await startReference(h);
    h.repo.failNext("claimJobs");
    await expect(h.tick()).resolves.toMatchObject({ claimed: 0 });
  });

  it("validates clips against the shot's duration and audio mode", async () => {
    const h = createMediaHarness();
    h.video.nextTask({ outcome: { kind: "completed", output: { kind: "valid", audio: false } } });
    const { jobId } = await startClip(h, { durationSeconds: 8, audioMode: "off" });
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(h.repo.assets.get(jobId)).toMatchObject({ duration_ms: 8000, has_audio: false });
    expect(MEDIA_LIMITS.durationToleranceMs).toBe(1000);
  });

});

/** The worker's timings in a harness (its overrides on top of MEDIA_TIMINGS). */
const timingsOf = (h: MediaHarness): MediaTimings => ({ ...MEDIA_TIMINGS, ...h.workerDeps.timings });

/** Switches the wired video provider (as getMediaConfig would build it: slots only for the wired one). */
function rewireVideo(h: MediaHarness, video: FakeVideoProvider | null) {
  const base = h.config.current;
  h.config.current = {
    ...base,
    providers: { ...base.providers, video },
    providerSlots: video ? { [video.name]: 3 } : {},
  };
}

describe("a clip whose provider task may exist is never settled early", () => {
  it("keeps looking up a clip the provider confirmed (its resubmit refused as a duplicate) while lookups miss it: no more submits, no PROVIDER_UNAVAILABLE refund, EXPIRED at the horizon, then a late success is delivered", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitCreated({ hiddenFromLookups: 1_000_000 });
    const { jobId } = await startClip(h);

    // The ambiguous submit, two misses, and the resubmit refused as a duplicate (the task exists).
    await h.tickUntil(() => h.video.submitsFor(jobId).length === 2, { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 10 });
    expect(h.video.submitsFor(jobId).map((submit) => submit.outcome)).toEqual(["ambiguous_created", "duplicate"]);
    const confirmed = h.repo.job(jobId);
    expect(confirmed).toMatchObject({ status: "reconciling", attempts: MEDIA_TIMINGS.submitMaxAttempts, credits_refunded: false });
    const horizon = Date.parse(confirmed.reconcile_until as string);

    // Hours of misses: only looked up — never submitted again, never refunded before the horizon.
    while (h.clock.nowMs < horizon - 10 * 60_000) {
      h.clock.advance(10 * 60_000);
      await h.tick();
      expect(statusOf(h, jobId)).toBe("reconciling");
    }
    expect(h.video.submitsFor(jobId)).toHaveLength(2);
    expect(h.refundCallsOf(jobId)).toBe(0);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 10 * 60_000 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(h.video.submitsFor(jobId)).toHaveLength(2);
    expect(h.video.tasksFor(jobId)).toHaveLength(1);
    // The task may still bill: its estimate keeps counting.
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null });

    // The provider finally lists the task and it completed: delivered free on its callback.
    const task = h.video.tasks.get("fake-task-1");
    if (!task) throw new Error("no task");
    task.hiddenFromLookups = 0;
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("delivered");
    expect(h.repo.assets.get(jobId)).toMatchObject({ status: "ready", job_id: jobId });
    expect(h.ledger.deductCalls).toHaveLength(1);
  });

  it("doesn't settle a clip by the submit-attempt cap once a send's outcome was unknown: resubmits refused until the cap → only looked up until the horizon", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated().failSubmitTransiently(MEDIA_TIMINGS.submitMaxAttempts, "RATE_LIMITED");
    const { jobId } = await startClip(h);

    await h.tickUntil(() => h.video.submitsFor(jobId).length === MEDIA_TIMINGS.submitMaxAttempts, { stepMs: 5 * 60_000, max: 20 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling", attempts: MEDIA_TIMINGS.submitMaxAttempts, credits_refunded: false });
    expect(h.refundCallsOf(jobId)).toBe(0);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 30 * 60_000, max: 100 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(h.video.submitsFor(jobId)).toHaveLength(MEDIA_TIMINGS.submitMaxAttempts);
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null });
  });

  it("never resubmits a queued clip past its first send's horizon: EXPIRED, refunded once", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    await h.tickUntil(() => statusOf(h, jobId) === "queued", { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 5 });
    expect(h.repo.job(jobId).submitted_at).not.toBeNull();

    // No tick ran it before its horizon passed (e.g. the cron was down).
    h.clock.advance(MEDIA_TIMINGS.reconcileHorizonMs);
    expect(await h.tick()).toMatchObject({ failed: 1 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("settles a queued clip whose video provider isn't wired in any more, before any call: never sent → PROVIDER_UNAVAILABLE, refunded once, spend released", async () => {
    for (const replacement of [new FakeVideoProvider("fake-video-2"), null]) {
      const h = createMediaHarness();
      const { jobId } = await startClip(h);
      rewireVideo(h, replacement);

      expect(await h.tick()).toMatchObject({ claimed: 1, failed: 1 });
      await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
      expect(h.repo.reservations.get(jobId)?.released_at).not.toBeNull();
      expect(h.video.submits).toHaveLength(0);
      expect(replacement?.submits ?? []).toHaveLength(0);
      // Its subject and the user's in-flight slot are free again.
      expect(await h.repo.countActiveJobs(USER, 10)).toBe(0);
    }
  });

  it("reconciles — never refunds early — a clip queued for a resubmit when its provider is gone, until its horizon", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    await h.tickUntil(() => statusOf(h, jobId) === "queued", { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 5 });
    const other = new FakeVideoProvider("fake-video-2");
    rewireVideo(h, other);

    h.clock.advance(60_000);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling", credits_refunded: false });
    await expect(h.service.cancelJob(USER, jobId)).rejects.toMatchObject({ code: "NOT_CANCELLABLE" });

    await h.tickUntil(() => settled(h, jobId), { stepMs: 30 * 60_000, max: 100 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(other.submits).toHaveLength(0);
    expect(await h.repo.countActiveJobs(USER, 10)).toBe(0);
  });

  it("never submits to a wired provider that has no concurrency slot entry", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    h.config.current = { ...h.config.current, providerSlots: {} };
    await h.tick();
    expect(h.video.submits).toHaveLength(0);
    await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
  });

  it("expires a reconciling clip without a task when a lookup misses past its horizon — in that tick, never resubmitted", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling" });
    expect(h.repo.job(jobId).deadline_at).not.toBeNull(); // the first miss

    h.clock.advance(MEDIA_TIMINGS.reconcileHorizonMs);
    expect(await h.tick()).toMatchObject({ failed: 1 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED" });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("keeps the first send's horizon through later ambiguous submits", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated().ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    const first = h.repo.job(jobId);
    expect(Date.parse(first.reconcile_until as string) - Date.parse(first.submitted_at as string)).toBe(MEDIA_TIMINGS.reconcileHorizonMs);

    await h.tickUntil(() => h.video.submitsFor(jobId).length === 2, { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 10 });
    const second = h.repo.job(jobId);
    expect(second.status).toBe("reconciling");
    expect(h.clock.nowMs).toBeGreaterThan(Date.parse(first.submitted_at as string) + 2 * MEDIA_TIMINGS.reconcileLookupGapMs);
    expect(second.reconcile_until).toBe(first.reconcile_until);
    expect(second.submitted_at).toBe(first.submitted_at);
  });

  it.each([
    ["SAVE_FAILED", (h: MediaHarness) => h.storage.failNext("upload", MEDIA_TIMINGS.saveMaxAttempts)],
    ["PROVIDER_FAILED", (h: MediaHarness) => h.video.nextTask({ outcome: { kind: "failed", contentRejected: false } })],
  ])("never delivers a result to a clip refunded as %s, whatever a callback says (only EXPIRED gets late results)", async (code, script) => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    script(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60 * 60_000 });
    await expectRefundedOnce(h, jobId, code);

    // The provider's result is (or becomes) fetchable, and storage works again.
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    const fetches = h.video.fetches.length;
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("ignored");
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, taskId: "fake-task-1" })).toBe("ignored");
    expect(await deliverLateResult(h.workerDeps, jobId)).toBe("ignored");
    expect(h.repo.assets.has(jobId)).toBe(false);
    expect(h.video.fetches).toHaveLength(fetches);
  });
});

describe("spend and stored results of settled jobs", () => {
  it("counts every image call against the spending caps (each may have been billed): the estimate per call, at once", async () => {
    const estimate = FAKE_IMAGE_PRICES["1K"];
    const h = createMediaHarness({ caps: { ...ROOMY_CAPS, userDayMicros: 5 * estimate - 1 } });
    for (let i = 0; i < MEDIA_TIMINGS.submitMaxAttempts; i++) h.image.crashWith(new Error("unexpected response shape"));
    const { jobId } = await startReference(h);

    await h.tick();
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: null, released_at: null });
    h.clock.advance(5 * 60_000);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 2 });
    // Counted while the job waits, not only once it settles.
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: 2 * estimate, released_at: null });

    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
    expect(h.image.calls).toBe(MEDIA_TIMINGS.submitMaxAttempts);
    await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: MEDIA_TIMINGS.submitMaxAttempts * estimate, released_at: null });
    // No cost was reported: the job row records none.
    expect(h.repo.job(jobId).actual_usd_micros).toBeNull();

    // The four calls fill the user's daily cap: the next job is refused, nothing charged.
    const other = h.seedCharacter(USER, h.seedStory(), "Elias Venn");
    await expect(h.start({ kind: "character_reference", subjectId: other.id })).rejects.toMatchObject({ code: "SPEND_LIMIT" });
    expect(h.ledger.deductCalls).toHaveLength(1);
  });

  describe("each later image call is checked against the caps before it is made (P1.4 review)", () => {
    const E = FAKE_IMAGE_PRICES["1K"];
    /** What every live reservation counts (the caps' sums). */
    const counted = (h: MediaHarness) =>
      [...h.repo.reservations.values()].filter((row) => row.released_at === null).reduce((sum, row) => sum + (row.actual_micros ?? row.estimate_micros), 0);

    it("a global cap of one estimate: after a transient failure there is no second call — refunded, the cap never exceeded", async () => {
      const h = createMediaHarness({ caps: { ...ROOMY_CAPS, globalDayMicros: E } });
      h.image.failTransiently(1);
      const { jobId } = await startReference(h);
      await h.tick();
      expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 1 });

      await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
      expect(h.image.calls).toBe(1);
      expect(h.repo.callsOf("extendSpend")).toEqual([[jobId, USER, 2 * E, expect.objectContaining({ globalDayMicros: E })]]);
      await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
      // The one call keeps counting at its estimate (it may have been billed); nothing more was added.
      expect(h.repo.reservations.get(jobId)).toMatchObject({ estimate_micros: E, actual_micros: null, released_at: null });
      expect(counted(h)).toBe(E);
      expect(h.counters.used("mediaFailures", USER)).toBe(0);
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith("media.retry_spend_refused", expect.objectContaining({ jobId, caps: true }));
    });

    it("two users fill the global cap and every call is ambiguous: one call each, never past the cap (the review's probe)", async () => {
      const h = createMediaHarness({ caps: { ...ROOMY_CAPS, globalDayMicros: 2 * E } });
      for (let i = 0; i < 2 * MEDIA_TIMINGS.submitMaxAttempts; i++) h.image.failWith("AMBIGUOUS");
      const a = await h.start({ kind: "character_reference", subjectId: h.seedCharacter(USER).id }, USER);
      const b = await h.start({ kind: "character_reference", subjectId: h.seedCharacter(OTHER_USER).id }, OTHER_USER);
      const third = h.seedCharacter(USER, h.seedStory(USER), "Elias Venn");
      await expect(h.start({ kind: "character_reference", subjectId: third.id }, USER)).rejects.toMatchObject({ code: "SPEND_LIMIT" });

      await h.tickUntil(() => settled(h, a.jobId) && settled(h, b.jobId), { stepMs: 5 * 60_000 });
      expect(h.image.calls).toBe(2);
      expect(counted(h)).toBeLessThanOrEqual(2 * E);
      for (const job of [a, b]) expect(h.repo.job(job.jobId)).toMatchObject({ status: "failed", error_code: "PROVIDER_UNAVAILABLE", credits_refunded: true });
    });

    it("room for exactly one more call: the second call is made, the third isn't", async () => {
      const h = createMediaHarness({ caps: { ...ROOMY_CAPS, userDayMicros: 2 * E } });
      h.image.failTransiently(MEDIA_TIMINGS.submitMaxAttempts);
      const { jobId } = await startReference(h);
      await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });
      expect(h.image.calls).toBe(2);
      expect(h.repo.callsOf("extendSpend").map(([, , total]) => total)).toEqual([2 * E, 3 * E]);
      await expectRefundedOnce(h, jobId, "PROVIDER_UNAVAILABLE");
      expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: 2 * E, released_at: null });
    });

    it("fails closed: the cap check failing, or no caps configured any more, settles the job without another call", async () => {
      const failing = createMediaHarness();
      failing.image.failTransiently(2);
      const one = await startReference(failing);
      await failing.tick();
      failing.repo.failNext("extendSpend");
      await failing.tickUntil(() => settled(failing, one.jobId), { stepMs: 5 * 60_000 });
      expect(failing.image.calls).toBe(1);
      await expectRefundedOnce(failing, one.jobId, "PROVIDER_UNAVAILABLE");
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith("media.retry_spend_failed", expect.objectContaining({ jobId: one.jobId }));

      const uncapped = createMediaHarness();
      uncapped.image.failTransiently(2);
      const two = await startReference(uncapped);
      await uncapped.tick();
      uncapped.config.current = { ...uncapped.config.current, spendCaps: null };
      await uncapped.tickUntil(() => settled(uncapped, two.jobId), { stepMs: 5 * 60_000 });
      expect(uncapped.image.calls).toBe(1);
      expect(uncapped.repo.callsOf("extendSpend")).toHaveLength(0);
      await expectRefundedOnce(uncapped, two.jobId, "PROVIDER_UNAVAILABLE");
    });

    it("a first call needs no extension (its start reserved it); clips are never extended", async () => {
      const h = createMediaHarness();
      const { jobId } = await startReference(h);
      await h.tick();
      expect(h.repo.job(jobId).status).toBe("completed");
      const clip = await startClip(h);
      await h.tickUntil(() => settled(h, clip.jobId));
      expect(h.repo.job(clip.jobId).status).toBe("completed");
      expect(h.repo.callsOf("extendSpend")).toHaveLength(0);
    });
  });

  it("counts the earlier calls at the estimate plus the reported cost when an image job succeeds after failed calls; the job keeps the reported cost", async () => {
    const h = createMediaHarness();
    h.image.failTransiently(2);
    const { jobId } = await startReference(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 5 * 60_000 });

    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", attempts: 3, actual_usd_micros: FAKE_IMAGE_PRICES["1K"] });
    expect(h.repo.reservations.get(jobId)).toMatchObject({ actual_micros: 3 * FAKE_IMAGE_PRICES["1K"], released_at: null });
  });

  it("drops a result stored for an image job another worker interrupted and refunded meanwhile: no free result", async () => {
    const h = createMediaHarness();
    const { jobId } = await startReference(h);

    // Worker A's upload is slow: longer than its renewed lease.
    let releaseUpload!: () => void;
    const uploadGate = new Promise<void>((resolve) => (releaseUpload = resolve));
    let uploadStarted = false;
    const upload = h.storage.upload.bind(h.storage);
    let first = true;
    h.storage.upload = async (path, bytes, mime) => {
      if (first) {
        first = false;
        uploadStarted = true;
        await uploadGate;
      }
      return upload(path, bytes, mime);
    };
    let aDone = false;
    const tickA = h.tick("worker-a").then((summary) => {
      aDone = true;
      return summary;
    });
    await waitFor(() => uploadStarted);

    // A's lease runs out; worker B recovers the "dead" running job. Between B's look for a stored
    // result and B's settlement, A finishes its store (its success write misses: B holds the lease).
    h.clock.advance(LEASE_MS + 1);
    const findAssetById = h.repo.findAssetById.bind(h.repo);
    let interleaved = false;
    h.repo.findAssetById = async (id: string) => {
      const result = await findAssetById(id);
      if (!interleaved) {
        interleaved = true;
        releaseUpload();
        await waitFor(() => aDone);
      }
      return result;
    };
    expect(await h.tick("worker-b")).toMatchObject({ failed: 1 });
    await tickA;

    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(h.refundsOf(jobId)).toBe(1);
    expect(h.ledger.balance(USER)).toBe(1_000);
    // The result A stored is marked deleted with the settlement (the database's rule): nobody can get it.
    const asset = h.repo.assets.get(jobId);
    expect(asset).toMatchObject({ job_id: jobId, status: "deleted" });
    expect(await h.service.getOwnedAsset(USER, jobId)).toBeNull();
    // Its file is tombstoned and goes with the next drain; later ticks and sweeps change nothing else.
    const path = asset?.path as string;
    for (let i = 0; i < 3; i++) {
      h.clock.advance(MEDIA_TIMINGS.chargeSettledAfterMs);
      await h.tick();
      await h.service.settleUnfinished(USER);
    }
    expect(h.storage.has(path)).toBe(false);
    expect(h.repo.tombstones.size).toBe(0);
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "INTERRUPTED" });
    expect(h.refundCallsOf(jobId)).toBe(1);
  });

  it("leaves a tombstone for a result file it couldn't remove, so the drain removes it later", async () => {
    const h = createMediaHarness();
    h.repo.failNext("insertAsset", MEDIA_TIMINGS.saveMaxAttempts);
    // The worker's own removal fails, and so does the drain at the end of that tick.
    h.storage.failNext("remove", 2);
    const { jobId } = await startReference(h);
    await h.tick();

    const path = h.storage.uploads[0].path;
    expect(h.repo.assets.has(jobId)).toBe(false);
    expect(h.storage.has(path)).toBe(true);
    expect([...h.repo.tombstones.values()].map((row) => row.path)).toEqual([path]);

    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
    expect(h.storage.has(path)).toBe(false);
    expect(h.repo.tombstones.size).toBe(0);
  });

  it("keeps a late result whose asset insert went in although its answer was lost (never deletes an asset's file)", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitCreated();
    h.video.findByJobId = async () => {
      throw new MediaProviderError("UNAVAILABLE");
    };
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 2 * 3_600_000 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED" });

    delete (h.video as { findByJobId?: unknown }).findByJobId;
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    h.repo.loseNext("insertAsset");
    expect(await deliverLateResult(h.workerDeps, jobId)).toBe("delivered");
    const asset = h.repo.assets.get(jobId);
    expect(asset).toMatchObject({ status: "ready", job_id: jobId });
    expect(h.storage.has(asset?.path as string)).toBe(true);
    expect(h.repo.tombstones.size).toBe(0);
  });

  it("tombstones a late duplicate's file when removing it fails", async () => {
    const h = createMediaHarness();
    h.video.nextTask({ outcome: { kind: "never" } });
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60 * 60_000 });
    expect(h.repo.job(jobId).error_code).toBe("EXPIRED");
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    expect(await deliverLateResult(h.workerDeps, jobId)).toBe("delivered");

    // A second delivery that raced past the "already delivered" check: its file is a duplicate.
    const findAssetById = h.repo.findAssetById.bind(h.repo);
    let hidden = true;
    h.repo.findAssetById = async (id: string) => (hidden ? ((hidden = false), null) : findAssetById(id));
    const output = h.repo.job(jobId);
    h.repo.jobs.set(jobId, { ...output, output_asset_id: null });
    h.storage.failNext("remove", 1);
    expect(await deliverLateResult(h.workerDeps, jobId)).toBe("already_delivered");
    const duplicate = h.storage.uploads[h.storage.uploads.length - 1].path;
    expect(duplicate).not.toBe(h.repo.assets.get(jobId)?.path);
    expect([...h.repo.tombstones.values()].map((row) => row.path)).toEqual([duplicate]);
  });

  it("leaves the spend reservation alone when a stale worker's failure isn't applied (it lost its lease)", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    let releaseSubmit!: () => void;
    const gate = new Promise<void>((resolve) => (releaseSubmit = resolve));
    let submitting = false;
    h.video.submit = async () => {
      submitting = true;
      await gate;
      throw new MediaProviderError("CONTENT_REJECTED");
    };
    const stale = h.tick("worker-a");
    await waitFor(() => submitting);

    // A's lease runs out; B takes the running clip over and reconciles it (A's submit may have gone through).
    h.clock.advance(PROVIDER_CALL_TIMEOUT_MS + LEASE_MS + 1);
    await h.tick("worker-b");
    expect(statusOf(h, jobId)).toBe("reconciling");

    // A's submit now answers "refused": its settlement doesn't apply, and it must not release B's job's spend.
    releaseSubmit();
    expect(await stale).toMatchObject({ failed: 0 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling", credits_refunded: false });
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null, actual_micros: null });
    expect(h.refundCallsOf(jobId)).toBe(0);
  });
});

describe("time: deadlines, leases and timeouts", () => {
  it("retries storing a clip result over about an hour, not minutes (decision record D-2)", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    h.storage.failNext("upload", 1_000);

    let firstFailure: number | null = null;
    for (let minute = 0; minute < 180 && !settled(h, jobId); minute++) {
      h.clock.advance(60_000);
      await h.tick();
      if (firstFailure === null && h.repo.job(jobId).attempts > 0) firstFailure = h.clock.nowMs;
    }
    const done = h.repo.job(jobId);
    expect(done).toMatchObject({ status: "failed", error_code: "SAVE_FAILED" });
    const minutes = (Date.parse(done.completed_at as string) - (firstFailure as number)) / 60_000;
    expect(minutes).toBeGreaterThanOrEqual(30);
    expect(minutes).toBeLessThanOrEqual(90);
    expect(h.video.fetches).toHaveLength(MEDIA_TIMINGS.saveMaxAttempts);
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
  });

  it("starts a job only if its worst case ends before the tick's deadline; a later tick takes it", async () => {
    const h = createMediaHarness();
    const { jobId } = await startReference(h);
    const worst = jobWorstCaseMs({ kind: "character_reference", status: "queued" }, timingsOf(h));

    expect(await runMediaWorker(h.workerDeps, { workerId: "w-short", deadlineMs: worst - 1 })).toMatchObject({
      completed: 0,
      failed: 0,
      reconciling: 0,
    });
    expect(h.repo.job(jobId)).toMatchObject({ status: "queued", attempts: 0, lease_owner: null });
    expect(h.image.calls).toBe(0);

    expect(await runMediaWorker(h.workerDeps, { workerId: "w-full", deadlineMs: worst })).toMatchObject({ completed: 1 });
  });

  it("leaves a result's download to the next tick when this one can't fit it (the status is read again then)", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    h.clock.advance(5 * 60_000);

    expect(await runMediaWorker(h.workerDeps, { workerId: "w-short", deadlineMs: deliveryWorstCaseMs(timingsOf(h)) - 1 })).toMatchObject({
      completed: 0,
      failed: 0,
    });
    expect(h.video.fetches).toHaveLength(0);
    expect(h.repo.job(jobId)).toMatchObject({ status: "provider_processing", lease_owner: null, attempts: 0 });
    expect(Date.parse(h.repo.job(jobId).next_run_at as string)).toBe(h.clock.nowMs);

    await h.tick();
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.fetches).toHaveLength(1);
  });

  it("renews its lease before downloading a result: a slow download isn't taken over by another worker", async () => {
    const h = createMediaHarness();
    const { jobId } = await startClip(h);
    await h.tick();
    h.video.setOutcome("fake-task-1", { kind: "completed" });
    const serve = h.video.fetch;
    let other: Awaited<ReturnType<MediaHarness["tick"]>> | undefined;
    let slow = true;
    h.workerDeps.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (slow) {
        slow = false;
        // The download takes (in the clock's time) longer than the claim's lease, within its own timeout.
        h.clock.advance(LEASE_MS + 10_000);
        other = await h.tick("worker-b");
      }
      return serve(input, init);
    }) as typeof fetch;
    h.clock.advance(5 * 60_000);

    await h.tick("worker-a");

    expect(other).toMatchObject({ claimed: 0 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.fetches).toHaveLength(1);
  });

  it("times out an upload that hangs and stores the result on the next attempt (the bytes are held)", async () => {
    const h = createMediaHarness({ timings: { storageUploadTimeoutMs: 20 } });
    const upload = h.storage.upload.bind(h.storage);
    let hung = false;
    h.storage.upload = async (path, bytes, mime) => {
      if (!hung) {
        hung = true;
        return new Promise<void>(() => undefined);
      }
      return upload(path, bytes, mime);
    };
    const { jobId } = await startReference(h);

    await h.tick();

    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.storage.uploads).toHaveLength(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("gives up as SAVE_FAILED when every upload hangs, and tombstones the path (an upload may still land)", async () => {
    const h = createMediaHarness({ timings: { storageUploadTimeoutMs: 20 } });
    const paths = new Set<string>();
    h.storage.upload = async (path) => {
      paths.add(path);
      return new Promise<void>(() => undefined);
    };
    const { jobId } = await startReference(h);

    await h.tick();

    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "SAVE_FAILED" });
    expect(paths.size).toBe(1);
    const [path] = [...paths];
    // Removed and tombstoned (a hanging upload may still land later), the tombstone drained at the end of the tick.
    expect(h.storage.removed).toContain(path);
    expect(h.repo.callsOf("addTombstone")).toEqual([["media", path]]);
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
  });

  it("stops retrying an image result's store when the deadline leaves no room for another upload: SAVE_FAILED, never cut off mid-upload", async () => {
    const h = createMediaHarness();
    const t = timingsOf(h);
    h.storage.failNext("upload", MEDIA_TIMINGS.saveMaxAttempts);
    const uploads: string[] = [];
    const upload = h.storage.upload.bind(h.storage);
    h.storage.upload = async (path, bytes, mime) => {
      uploads.push(path);
      return upload(path, bytes, mime);
    };
    const generate = h.image.generate.bind(h.image);
    h.image.generate = async (request, signal) => {
      // The reference reads and the call used up their time: one upload (and its margin) is left.
      h.clock.advance(t.storageCallTimeoutMs + t.imageCallTimeoutMs);
      return generate(request, signal);
    };
    const { jobId } = await startReference(h);

    await runMediaWorker(h.workerDeps, { workerId: "w", deadlineMs: jobWorstCaseMs({ kind: "character_reference", status: "queued" }, t) });

    expect(uploads).toHaveLength(1);
    await expectRefundedOnce(h, jobId, "SAVE_FAILED");
  });
});

describe("a provider that can't take the same job id again (Kling: supportsSameIdResubmit false)", () => {
  /** A harness whose fake video provider behaves like Kling here: never resubmitted. */
  function noResubmit() {
    const h = createMediaHarness();
    h.video.supportsSameIdResubmit = false;
    return h;
  }

  it("never resubmits: two lookups reconcileLookupGapMs apart that find nothing → EXPIRED, refunded once, exactly one submit", async () => {
    const h = noResubmit();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);

    expect(await h.tick()).toMatchObject({ reconciling: 1 });
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling", credits_refunded: false });
    expect(h.video.lookups).toHaveLength(1);

    // A second miss too soon (woken early) doesn't count.
    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs / 2);
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("woken");
    await h.tick();
    expect(statusOf(h, jobId)).toBe("reconciling");

    h.clock.advance(MEDIA_TIMINGS.reconcileLookupGapMs);
    expect(await h.tick()).toMatchObject({ failed: 1 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED" });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    await expectRefundedOnce(h, jobId, "EXPIRED");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    // Logged as the two-miss case, right after media.resubmit_unsupported — not as the 24 h horizon.
    expect(expiredReasons(jobId)).toEqual(["absent_no_resubmit"]);
    const warned = vi.mocked(logger.warn).mock.calls.map(([event, context]) => [event, (context as { jobId?: string } | undefined)?.jobId]);
    const unsupportedAt = warned.findIndex(([event, id]) => event === "media.resubmit_unsupported" && id === jobId);
    expect(unsupportedAt).toBeGreaterThanOrEqual(0);
    expect(warned.findIndex(([event, id]) => event === "media.expired" && id === jobId)).toBe(unsupportedAt + 1);
    // Not the user's fault (not counted), and the task may still bill: its estimate keeps counting.
    expect(h.counters.used("mediaFailures", USER)).toBe(0);
    expect(h.repo.reservations.get(jobId)).toMatchObject({ released_at: null, actual_micros: null });
  });

  it("still delivers, free, a task the lookups missed when its verified callback names the job after EXPIRED", async () => {
    const h = noResubmit();
    h.video.ambiguousSubmitCreated({ hiddenFromLookups: 2 });
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 10 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED", credits_refunded: true });
    expect(h.video.submitsFor(jobId).map((submit) => submit.outcome)).toEqual(["ambiguous_created"]);

    h.video.setOutcome("fake-task-1", { kind: "completed" });
    expect(await handleMediaCallback(h.workerDeps, { provider: h.video.name, jobId })).toBe("delivered");
    expect(h.repo.assets.get(jobId)).toMatchObject({ job_id: jobId, kind: "video_clip", status: "ready" });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED", actual_usd_micros: 5 * FAKE_VIDEO_PRICES_PER_SECOND.native });
    expect(h.chargesOf(jobId)).toBe(1);
    expect(h.refundsOf(jobId)).toBe(1);
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });

  it("adopts a task a lookup does find, as before (only the resubmit is gone)", async () => {
    const h = noResubmit();
    h.video.ambiguousSubmitCreated({ hiddenFromLookups: 1 });
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    expect(h.refundCallsOf(jobId)).toBe(0);
  });

  it("reconciles a running clip whose worker died before it stored the task id, and expires it — never a second submit", async () => {
    const h = noResubmit();
    // The worker dies right after the submit's answer: the task exists, its id is never stored, and lookups miss it.
    h.video.nextTask({ hiddenFromLookups: 1_000 });
    const update = h.repo.updateLeased.bind(h.repo);
    let storeFails = true;
    h.repo.updateLeased = async (id, token, from, patch) => {
      if (storeFails && patch.status === "provider_processing") throw new Error("connection reset");
      return update(id, token, from, patch);
    };
    const { jobId } = await startClip(h);
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "running", provider_task_id: null });
    storeFails = false;

    await h.tickUntil(() => settled(h, jobId), { stepMs: LEASE_MS, max: 20 });
    expect(h.repo.job(jobId)).toMatchObject({ status: "failed", error_code: "EXPIRED" });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
    await expectRefundedOnce(h, jobId, "EXPIRED");
  });

  it("never resubmits a clip already queued for a resubmit when its provider can't take the same id: back to reconciling", async () => {
    const h = createMediaHarness();
    h.video.ambiguousSubmitNotCreated();
    const { jobId } = await startClip(h);
    await h.tick();
    await h.tickUntil(() => statusOf(h, jobId) === "queued", { stepMs: MEDIA_TIMINGS.reconcileLookupGapMs, max: 5 });
    expect(h.repo.job(jobId).submitted_at).not.toBeNull();

    h.video.supportsSameIdResubmit = false;
    await h.tick();
    expect(h.repo.job(jobId)).toMatchObject({ status: "reconciling", attempts: MEDIA_TIMINGS.submitMaxAttempts, credits_refunded: false });
    expect(h.video.submitsFor(jobId)).toHaveLength(1);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 30 * 60_000, max: 100 });
    await expectRefundedOnce(h, jobId, "EXPIRED");
    // "No more submits" is only looked up until the horizon.
    expect(expiredReasons(jobId)).toEqual(["horizon"]);
    expect(h.video.submitsFor(jobId)).toHaveLength(1);
  });
});

describe("simulated results (VideoProvider.downloadResult, the local simulator's hook)", () => {
  /** The fake reports a "simulated:" result URL and serves it through the hook. */
  function simulatedResults(h: MediaHarness, bytes: () => Uint8Array | Promise<Uint8Array> = () => mp4Bytes({ durationMs: 5_000, audio: true })) {
    const status = FakeVideoProvider.prototype.status;
    h.video.status = async function (taskId, signal): Promise<VideoTaskStatus> {
      const result = await status.call(this, taskId, signal);
      return result.state === "completed" ? { ...result, resultUrl: `${SIMULATED_RESULT_SCHEME}${taskId}` } : result;
    };
    const downloads: string[] = [];
    h.video.downloadResult = async (resultUrl, signal) => {
      downloads.push(resultUrl);
      signal.throwIfAborted();
      return bytes();
    };
    const fetch = vi.fn(h.workerDeps.fetch);
    h.workerDeps.fetch = fetch as unknown as typeof globalThis.fetch;
    return { downloads, fetch };
  }

  it("takes a simulated: result from the provider's hook — never the network — and validates and stores it like any clip", async () => {
    const h = createMediaHarness();
    const { downloads, fetch } = simulatedResults(h);
    const { jobId } = await startClip(h);

    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });

    expect(h.repo.job(jobId)).toMatchObject({ status: "completed", output_asset_id: jobId });
    expect(h.repo.assets.get(jobId)).toMatchObject({ kind: "video_clip", mime: "video/mp4", duration_ms: 5_000, has_audio: true });
    expect(downloads).toEqual(["simulated:fake-task-1"]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("validates hook bytes like a download: a wrong file is INVALID_OUTPUT, an oversized one too, a failing hook is retried then SAVE_FAILED", async () => {
    for (const [bytes, code] of [
      [() => mp4Bytes({ durationMs: 8_000, audio: true }), "INVALID_OUTPUT"],
      [() => new Uint8Array(MEDIA_LIMITS.maxClipBytes + 1), "INVALID_OUTPUT"],
      [() => Promise.reject(new MediaProviderError("UNAVAILABLE")), "SAVE_FAILED"],
    ] as const) {
      const h = createMediaHarness();
      const { downloads, fetch } = simulatedResults(h, bytes);
      const { jobId } = await startClip(h);
      await h.tickUntil(() => settled(h, jobId), { stepMs: 60 * 60_000 });
      await expectRefundedOnce(h, jobId, code);
      expect(downloads.length).toBe(code === "SAVE_FAILED" ? MEDIA_TIMINGS.saveMaxAttempts : 1);
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it("refuses a simulated: result from a provider without the hook (PROVIDER_FAILED), without fetching anything", async () => {
    const h = createMediaHarness();
    h.video.status = async (): Promise<VideoTaskStatus> => ({ state: "completed", resultUrl: "simulated:fake-task-1", usage: {} });
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    await expectRefundedOnce(h, jobId, "PROVIDER_FAILED");
    expect(h.video.fetches).toEqual([]);
  });

  it("never uses the hook for an https result: it is fetched from the allow-listed hosts (and refused off them)", async () => {
    const h = createMediaHarness();
    const hook = vi.fn(async () => mp4Bytes({ durationMs: 5_000, audio: true }));
    h.video.downloadResult = hook;
    const { jobId } = await startClip(h);
    await h.tickUntil(() => settled(h, jobId), { stepMs: 60_000 });
    expect(statusOf(h, jobId)).toBe("completed");
    expect(h.video.fetches.every((url) => new URL(url).hostname === FAKE_RESULT_HOST)).toBe(true);
    expect(h.video.fetches.length).toBeGreaterThan(0);
    expect(hook).not.toHaveBeenCalled();

    const off = createMediaHarness();
    off.video.downloadResult = hook;
    off.video.status = async (): Promise<VideoTaskStatus> => ({ state: "completed", resultUrl: "https://evil.example/clip.mp4", usage: {} });
    const { jobId: offJob } = await startClip(off);
    await off.tickUntil(() => settled(off, offJob), { stepMs: 60_000 });
    await expectRefundedOnce(off, offJob, "PROVIDER_FAILED");
    expect(off.video.fetches).toEqual([]);
    expect(hook).not.toHaveBeenCalled();
  });

  it("runs a clip end to end through the real simulator: a playable H.264 MP4 of the shot's duration, no network", async () => {
    for (const [durationSeconds, audioMode] of [
      [5, "native"],
      [8, "off"],
    ] as const) {
      const h = createMediaHarness();
      const simulator = createSimulatedVideoProvider({ now: () => h.clock.nowMs });
      h.config.current = {
        ...h.config.current,
        providers: { ...h.config.current.providers, video: simulator, resultHosts: {}, callbackSecrets: {} },
        providerSlots: { [simulator.name]: 1 },
      };
      const fetch = vi.fn(async () => {
        throw new Error("no network");
      });
      h.workerDeps.fetch = fetch as unknown as typeof globalThis.fetch;
      const { jobId } = await startClip(h, { durationSeconds, audioMode });
      expect(h.repo.job(jobId)).toMatchObject({ provider: "simulated-video", estimate_usd_micros: 1 });

      await h.tickUntil(() => settled(h, jobId), { stepMs: 5_000 });

      expect(h.repo.job(jobId)).toMatchObject({ status: "completed", actual_usd_micros: 0 });
      const asset = h.repo.assets.get(jobId);
      expect(asset).toMatchObject({
        kind: "video_clip",
        mime: "video/mp4",
        width: 360,
        height: 640,
        duration_ms: durationSeconds * 1000,
        has_audio: audioMode === "native",
        video_codec: "avc1",
        provider: "simulated-video",
      });
      expect(h.storage.objects.get(asset?.path as string)?.bytes.byteLength).toBe(asset?.byte_size);
      expect(fetch).not.toHaveBeenCalled();
      expect(h.refundCallsOf(jobId)).toBe(0);
    }
  });
});
