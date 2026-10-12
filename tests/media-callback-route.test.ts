import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/media/callback/[provider]: the provider must be the wired video
 * provider (404), its secret configured (503), the body bounded (413) and its
 * Standard Webhooks signature valid over the exact bytes (400) before
 * anything is parsed. A verified callback is always 200 and only hands its
 * ids to the worker after the response (wake the job, then a worker tick).
 *
 * Signatures are real (lib/media/callbacks.ts, signed by the fakes' helper);
 * the configuration and the worker are faked.
 */

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getMediaConfig: vi.fn(),
  getMediaWorkerDeps: vi.fn(),
  handleMediaCallback: vi.fn(),
  runMediaWorker: vi.fn(),
}));

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/media/config")>()),
  getMediaConfig: mocks.getMediaConfig,
}));
vi.mock("@/lib/media/worker", () => ({
  getMediaWorkerDeps: mocks.getMediaWorkerDeps,
  handleMediaCallback: mocks.handleMediaCallback,
  runMediaWorker: mocks.runMediaWorker,
}));

import * as route from "@/app/api/media/callback/[provider]/route";
import { logger } from "@/lib/logger";
import { MEDIA_CALLBACK_MAX_BYTES } from "@/lib/media/callbacks";
import { MEDIA_TIMINGS, NO_MEDIA_PROVIDERS, type MediaConfig } from "@/lib/media/config";
import {
  FAKE_VIDEO_PROVIDER,
  FakeImageProvider,
  FakeVideoProvider,
  fakeCallbackSecret,
  fakeMediaProviders,
  signCallback,
  type SignedCallback,
} from "@/tests/support/fake-media";

const SECRET = fakeCallbackSecret();
const JOB_ID = "6a1f0c2e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const TASK_ID = "task_8f2c1a";
const DEPS = { fake: "worker deps" };

const SPEND_CAPS = { userDayMicros: 8_000_000, userMonthMicros: 40_000_000, globalDayMicros: 20_000_000, globalMonthMicros: 200_000_000 };

function config(overrides: Partial<MediaConfig> = {}): MediaConfig {
  return {
    enabled: true,
    spendCaps: SPEND_CAPS,
    providerSlots: { [FAKE_VIDEO_PROVIDER]: 5 },
    providers: fakeMediaProviders({ callbackSecret: SECRET }),
    ...overrides,
  };
}

/** The provider's current payload shape: { data: { task_id, task_info: { external_task_id } } }. */
function payload(jobId: string | null = JOB_ID, taskId: string | null = TASK_ID): string {
  return JSON.stringify({
    code: 0,
    data: {
      ...(taskId ? { task_id: taskId } : {}),
      task_status: "succeeded",
      task_info: jobId ? { external_task_id: jobId } : {},
      task_result: { videos: [{ url: "https://results.fake-video.test/v.mp4?token=abc" }] },
    },
  });
}

function signed(body = payload(), options: { secret?: string; now?: Date } = {}): SignedCallback {
  return signCallback({ secret: options.secret ?? SECRET, body, now: options.now ?? new Date() });
}

function post(callback: SignedCallback | { headers: Headers; body: BodyInit | null }, provider = FAKE_VIDEO_PROVIDER) {
  const request = new Request(`https://dramora.example/api/media/callback/${provider}`, {
    method: "POST",
    headers: callback.headers,
    body: callback.body,
    ...(callback.body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
  return route.POST(request, { params: Promise.resolve({ provider }) });
}

/** after() queues the task; flush() runs what was queued. */
let queued: (() => Promise<void>)[] = [];
const flush = async () => {
  const tasks = queued;
  queued = [];
  for (const task of tasks) await task();
};

async function expectReply(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

function expectNothingScheduled() {
  expect(mocks.after).not.toHaveBeenCalled();
  expect(mocks.getMediaWorkerDeps).not.toHaveBeenCalled();
  expect(mocks.handleMediaCallback).not.toHaveBeenCalled();
  expect(mocks.runMediaWorker).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  queued = [];
  mocks.after.mockImplementation((task: () => Promise<void>) => {
    queued.push(task);
  });
  mocks.getMediaConfig.mockReturnValue(config());
  mocks.getMediaWorkerDeps.mockReturnValue(DEPS);
  mocks.handleMediaCallback.mockResolvedValue("woken");
  mocks.runMediaWorker.mockResolvedValue({ claimed: 1, completed: 1, failed: 0, reconciling: 0, deferred: 0, tombstonesRemoved: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/media/callback/[provider]", () => {
  it("exposes only POST and its max duration", () => {
    expect(Object.keys(route).filter((key) => key !== "default").sort()).toEqual(["POST", "maxDuration"]);
    // The work after the response (a worker tick) fits the route's time.
    expect(MEDIA_TIMINGS.workerBudgetMs + MEDIA_TIMINGS.imageCallTimeoutMs).toBeLessThan(route.maxDuration * 1000);
    // A tick finishes every job it started by its deadline (each job's worst case is checked before it starts).
    expect(MEDIA_TIMINGS.workerDeadlineMs).toBeLessThanOrEqual(route.maxDuration * 1000 - 10_000);
  });

  it("acknowledges a verified callback, then wakes the job and runs a worker tick after the response", async () => {
    await expectReply(await post(signed()), 200, { ok: true });

    // Nothing has run yet: only scheduled.
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.handleMediaCallback).not.toHaveBeenCalled();

    await flush();
    // Only the ids reach the worker: never the status, result URL or anything else from the body.
    expect(mocks.handleMediaCallback).toHaveBeenCalledWith(DEPS, { provider: FAKE_VIDEO_PROVIDER, jobId: JOB_ID, taskId: TASK_ID });
    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
    const [deps, options] = mocks.runMediaWorker.mock.calls[0];
    expect(deps).toBe(DEPS);
    expect(options.workerId).toMatch(/^callback-[0-9a-f-]{36}$/);
    expect(options.budgetMs).toBeGreaterThan(0);
    expect(options.budgetMs).toBeLessThanOrEqual(MEDIA_TIMINGS.workerBudgetMs);
    expect(logger.info).toHaveBeenCalledWith("media.callback_handled", { provider: FAKE_VIDEO_PROVIDER, jobId: JOB_ID, action: "woken" });
  });

  it("accepts the provider's legacy shape (task fields at the top level)", async () => {
    const legacy = JSON.stringify({ task_id: TASK_ID, task_status: "processing", task_info: { external_task_id: JOB_ID.toUpperCase() } });
    await expectReply(await post(signed(legacy)), 200, { ok: true });
    await flush();
    expect(mocks.handleMediaCallback).toHaveBeenCalledWith(DEPS, { provider: FAKE_VIDEO_PROVIDER, jobId: JOB_ID, taskId: TASK_ID });

    vi.clearAllMocks();
    mocks.handleMediaCallback.mockResolvedValue("woken");
    await expectReply(await post(signed(JSON.stringify({ data: { task_id: TASK_ID } }))), 200, { ok: true });
    await flush();
    expect(mocks.handleMediaCallback).toHaveBeenCalledWith(DEPS, { provider: FAKE_VIDEO_PROVIDER, taskId: TASK_ID });
  });

  it("runs no worker tick when nothing was woken (no job, a finished job, or a late delivery)", async () => {
    for (const action of ["ignored", "already_delivered", "delivered", "not_ready"]) {
      mocks.handleMediaCallback.mockResolvedValueOnce(action);
      await expectReply(await post(signed()), 200, { ok: true });
      await flush();
    }
    expect(mocks.handleMediaCallback).toHaveBeenCalledTimes(4);
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
  });

  it("answers duplicate callbacks the same way; each is only a hint handed on again", async () => {
    const callback = signed();
    const first = await post({ headers: callback.headers, body: callback.body });
    const second = await post({ headers: callback.headers, body: callback.body });
    await expectReply(first, 200, { ok: true });
    await expectReply(second, 200, { ok: true });
    await flush();
    // handleMediaCallback is idempotent (only wakes an active job or finds the delivered asset).
    expect(mocks.handleMediaCallback).toHaveBeenCalledTimes(2);
    expect(mocks.handleMediaCallback.mock.calls[0]).toEqual(mocks.handleMediaCallback.mock.calls[1]);
  });

  it("acknowledges a verified callback that names no job, and does nothing", async () => {
    for (const body of [payload(null, null), "{}", "[]", "not json", JSON.stringify({ data: { task_info: { external_task_id: "not-a-uuid" } } })]) {
      await expectReply(await post(signed(body)), 200, { ok: true });
    }
    expectNothingScheduled();
  });

  it.each([
    ["an unknown provider", "kling"],
    ["the image provider (no callbacks)", "fake-image"],
    ["a malformed name", "Fake-Video"],
    ["a path-like name", "..%2Ffake-video"],
    ["a prototype key", "__proto__"],
    ["an object key", "constructor"],
    ["an empty name", ""],
  ])("returns 404 for %s, before reading or verifying anything", async (_label, provider) => {
    const callback = signed();
    await expectReply(await post(callback, provider), 404, { ok: false, error: "not_found" });
    expectNothingScheduled();
  });

  it("returns 404 for every provider when none is wired in (P1.1)", async () => {
    mocks.getMediaConfig.mockReturnValue(config({ enabled: false, reason: "no_provider", providers: NO_MEDIA_PROVIDERS }));
    for (const provider of [FAKE_VIDEO_PROVIDER, "kling", "veo"]) {
      await expectReply(await post(signed(), provider), 404, { ok: false, error: "not_found" });
    }
    expectNothingScheduled();
  });

  it("returns 503 when the provider's callback secret isn't configured (or isn't a usable key)", async () => {
    const video = new FakeVideoProvider();
    const providers = { image: new FakeImageProvider(), video, resultHosts: {} };
    for (const callbackSecrets of [{}, { [video.name]: "" }, { [video.name]: "   " }, { [video.name]: "whsec_c2hvcnQ=" }, { other: SECRET }]) {
      mocks.getMediaConfig.mockReturnValue(config({ providers: { ...providers, callbackSecrets } }));
      await expectReply(await post(signed()), 503, { ok: false, error: "not_configured" });
    }
    expectNothingScheduled();
    expect(logger.error).toHaveBeenCalledWith("media.callback_not_configured", { provider: FAKE_VIDEO_PROVIDER });
  });

  it.each([
    ["the wrong secret", () => signed(payload(), { secret: fakeCallbackSecret("another-key") })],
    [
      "a tampered body",
      () => {
        const callback = signed();
        return { headers: callback.headers, body: callback.body.replace(JOB_ID, "00000000-0000-4000-8000-000000000000") };
      },
    ],
    ["a stale timestamp", () => signed(payload(), { now: new Date(Date.now() - 10 * 60_000) })],
    ["a future timestamp", () => signed(payload(), { now: new Date(Date.now() + 10 * 60_000) })],
    [
      "no signature",
      () => {
        const callback = signed();
        callback.headers.delete("webhook-signature");
        return callback;
      },
    ],
    ["no headers at all", () => ({ headers: new Headers({ "content-type": "application/json" }), body: payload() })],
  ])("returns 400 for %s and hands nothing on", async (_label, make) => {
    await expectReply(await post(make()), 400, { ok: false, error: "invalid_signature" });
    expectNothingScheduled();
    // Only the reason is logged: never the body, the signature or the secret.
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    expect(logged).toContain("media.callback_rejected");
    expect(logged).not.toContain(JOB_ID);
    expect(logged).not.toContain("token=abc");
    expect(logged).not.toContain(SECRET.slice(6, 20));
  });

  it("verifies the exact bytes received (a non-ASCII body signed as sent)", async () => {
    const body = JSON.stringify({ data: { task_id: TASK_ID, task_info: { external_task_id: JOB_ID }, note: "第一集 – café" } });
    await expectReply(await post(signed(body)), 200, { ok: true });
    await flush();
    expect(mocks.handleMediaCallback).toHaveBeenCalledWith(DEPS, { provider: FAKE_VIDEO_PROVIDER, jobId: JOB_ID, taskId: TASK_ID });

    // The same characters with a different byte encoding don't verify.
    const callback = signed(body);
    const latin1 = Uint8Array.from(Array.from(callback.body, (char) => char.charCodeAt(0) & 0xff));
    await expectReply(await post({ headers: callback.headers, body: latin1 }), 400, { ok: false, error: "invalid_signature" });
  });

  it("verifies the raw bytes, not a decoded copy (invalid UTF-8 would not survive a round trip)", async () => {
    // Signed over bytes that aren't valid UTF-8: decoding and re-encoding them would change the signed bytes.
    const bytes = Uint8Array.from([...new TextEncoder().encode(payload()), 0xff, 0xfe]);
    const id = "msg_raw_bytes";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(SECRET.replace(/^whsec_/, ""), "base64");
    const signature = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(bytes).digest("base64");
    const headers = new Headers({ "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` });

    // Verified (200); the body isn't text, so it names no job and nothing runs.
    await expectReply(await post({ headers, body: bytes }), 200, { ok: true });
    expectNothingScheduled();
  });

  it("refuses bodies over the limit, declared or streamed, before verifying (413)", async () => {
    const big = JSON.stringify({ data: { task_id: TASK_ID }, padding: "x".repeat(MEDIA_CALLBACK_MAX_BYTES) });
    // Validly signed, but too big to be read at all.
    await expectReply(await post(signed(big)), 413, { ok: false, error: "too_large" });

    const callback = signed(big);
    const chunk = new TextEncoder().encode(big.slice(0, 8 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= MEDIA_CALLBACK_MAX_BYTES + chunk.byteLength) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const headers = new Headers(callback.headers);
    headers.delete("content-length");
    await expectReply(await post({ headers, body: stream }), 413, { ok: false, error: "too_large" });
    // Reading stopped right after the cap.
    expect(sent).toBeLessThanOrEqual(MEDIA_CALLBACK_MAX_BYTES + 2 * chunk.byteLength);
    expectNothingScheduled();
  });

  it("refuses a declared length over the limit without reading the body (413)", async () => {
    let pulled = 0;
    const callback = signed();
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(new TextEncoder().encode(callback.body));
          controller.close();
        },
      },
      { highWaterMark: 0 }, // pulled only when someone reads
    );
    const headers = new Headers(callback.headers);
    headers.set("content-length", String(MEDIA_CALLBACK_MAX_BYTES + 1));

    // A small, validly signed body, but declared too big: refused on the header alone.
    await expectReply(await post({ headers, body: stream }), 413, { ok: false, error: "too_large" });
    expect(pulled).toBe(0);
    expectNothingScheduled();
  });

  it("accepts a body exactly at the limit", async () => {
    const base = JSON.stringify({ data: { task_id: TASK_ID, task_info: { external_task_id: JOB_ID } }, padding: "" });
    const body = base.replace('"padding":""', `"padding":"${"x".repeat(MEDIA_CALLBACK_MAX_BYTES - base.length)}"`);
    expect(new TextEncoder().encode(body).byteLength).toBe(MEDIA_CALLBACK_MAX_BYTES);
    await expectReply(await post(signed(body)), 200, { ok: true });
    await flush();
    expect(mocks.handleMediaCallback).toHaveBeenCalledTimes(1);
  });

  it("acknowledges but runs nothing while media is off (e.g. switched off on purpose)", async () => {
    mocks.getMediaConfig.mockReturnValue(config({ enabled: false, reason: "disabled" }));
    await expectReply(await post(signed()), 200, { ok: true });
    expectNothingScheduled();
    expect(logger.info).toHaveBeenCalledWith("media.callback_skipped", { provider: FAKE_VIDEO_PROVIDER, reason: "disabled" });

    // Still authenticated first: an unsigned request is refused.
    await expectReply(await post(signed(payload(), { secret: fakeCallbackSecret("x") })), 400, { ok: false, error: "invalid_signature" });
  });

  it("returns 503 when the worker can't run (service role missing), so the provider retries", async () => {
    mocks.getMediaWorkerDeps.mockImplementationOnce(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    await expectReply(await post(signed()), 503, { ok: false, error: "unavailable" });
    expect(mocks.after).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("media.worker_unavailable", expect.anything());
  });

  it("never fails after the response: a failing wake or tick is logged", async () => {
    mocks.handleMediaCallback.mockRejectedValueOnce(new Error("db down"));
    await expectReply(await post(signed()), 200, { ok: true });
    await expect(flush()).resolves.toBeUndefined();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("media.callback_failed", expect.objectContaining({ provider: FAKE_VIDEO_PROVIDER }));

    mocks.runMediaWorker.mockRejectedValueOnce(new Error("boom"));
    await expectReply(await post(signed()), 200, { ok: true });
    await expect(flush()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it("gives the tick only what is left of the request's time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T12:00:00.000Z"));
    await expectReply(await post(signed()), 200, { ok: true });

    // The wake itself took most of the budget: the tick gets the rest.
    vi.setSystemTime(new Date(Date.now() + MEDIA_TIMINGS.workerBudgetMs - 5_000));
    await flush();
    expect(mocks.runMediaWorker.mock.calls[0][1].budgetMs).toBe(5_000);
    // …and only what is left of the worker's deadline (a job starts only if its worst case still fits).
    expect(mocks.runMediaWorker.mock.calls[0][1].deadlineMs).toBe(MEDIA_TIMINGS.workerDeadlineMs - (MEDIA_TIMINGS.workerBudgetMs - 5_000));

    // Nothing left: no tick (the next cron tick picks the job up).
    await expectReply(await post(signed()), 200, { ok: true });
    vi.setSystemTime(new Date(Date.now() + MEDIA_TIMINGS.workerBudgetMs));
    await flush();
    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
  });
});
