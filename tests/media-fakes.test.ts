import { describe, expect, it } from "vitest";

import { IMAGE_SIZES_9X16, MEDIA_LIMITS } from "@/lib/config/media";
import { verifyStandardWebhook } from "@/lib/media/callbacks";
import { MediaProviderError, type ImageGenerationRequest, type VideoSubmitRequest } from "@/lib/media/providers/types";
import { MediaValidationError, readCapped, validateImage, validateVideo } from "@/lib/media/validate";
import {
  FAKE_RESULT_HOST,
  FakeClock,
  FakeImageProvider,
  FakeMediaStorage,
  FakeStorageError,
  FakeVideoProvider,
  fakeCallbackSecret,
  fakeMediaProviders,
  mp4Bytes,
  pngBytes,
} from "@/tests/support/fake-media";

const signal = () => new AbortController().signal;
const IMAGE = { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: IMAGE_SIZES_9X16 };
const JOB = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
const OTHER_JOB = "0f8fad5b-d9cb-469f-a165-70867728950e";

function imageRequest(size: "1K" | "2K" = "1K"): ImageGenerationRequest {
  return { prompt: "A courier in the rain", referenceImages: [], size };
}

function videoRequest(overrides: Partial<VideoSubmitRequest> = {}): VideoSubmitRequest {
  return { jobId: JOB, prompt: "She turns", firstFrameUrl: "https://storage.fake.test/f.png?token=x", durationSeconds: 5, audio: "native", ...overrides };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

function validationReason(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MediaValidationError) return error.reason;
    throw error;
  }
  return "valid";
}

describe("FakeImageProvider", () => {
  it("returns a valid image of the requested size by default and records every request", async () => {
    const image = new FakeImageProvider();
    for (const size of ["1K", "2K"] as const) {
      const result = await image.generate(imageRequest(size), signal());
      expect(validateImage(result.bytes, { ...IMAGE, declaredMime: result.mime })).toMatchObject({
        width: size === "1K" ? 768 : 1536,
        height: size === "1K" ? 1376 : 2752,
      });
      expect(result.usage.costUsdMicros).toBe(image.estimateUsdMicros({ size, referenceImageCount: 0 }));
    }
    expect(image.calls).toBe(2);
    expect(image.requests.map((request) => request.size)).toEqual(["1K", "2K"]);
    expect(await image.generate(imageRequest(), signal()).then((r) => validateImage(r.bytes, IMAGE).mime)).toBe("image/png");
    const jpeg = await image.respondWithImage({ format: "jpeg" }).generate(imageRequest(), signal());
    expect(validateImage(jpeg.bytes, { ...IMAGE, declaredMime: jpeg.mime }).mime).toBe("image/jpeg");
  });

  it("injects provider failures", async () => {
    const image = new FakeImageProvider().rejectContent().failTransiently().failWith("RATE_LIMITED").crashWith(new Error("boom"));
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push(((await rejection(image.generate(imageRequest(), signal()))) as MediaProviderError).code);
    expect(codes).toEqual(["CONTENT_REJECTED", "UNAVAILABLE", "RATE_LIMITED"]);
    expect(await rejection(image.generate(imageRequest(), signal()))).toEqual(new Error("boom"));
  });

  it("hangs until the caller aborts, then times out", async () => {
    const image = new FakeImageProvider().hang();
    const controller = new AbortController();
    const pending = image.generate(imageRequest(), controller.signal);
    setTimeout(() => controller.abort(), 5);
    const error = await rejection(pending);
    expect(error).toBeInstanceOf(MediaProviderError);
    expect((error as MediaProviderError).code).toBe("TIMEOUT");
  });

  it("produces each kind of invalid output, refused by validateImage", async () => {
    const image = new FakeImageProvider().respondOversize().respondWrongSize().respondHtml().respondSvg().respondWrongSignature().respondTruncated();
    const reasons = [];
    for (let i = 0; i < 6; i++) {
      const result = await image.generate(imageRequest(), signal());
      reasons.push(validationReason(() => validateImage(result.bytes, { ...IMAGE, declaredMime: result.mime })));
    }
    expect(reasons).toEqual(["too_large", "size_not_allowed", "unsupported_type", "unsupported_type", "mime_mismatch", "truncated"]);
  });
});

describe("FakeVideoProvider", () => {
  it("walks a task through queued → processing → completed and serves a valid result", async () => {
    const video = new FakeVideoProvider();
    const { taskId } = await video.submit(videoRequest(), signal());
    expect((await video.status(taskId, signal())).state).toBe("queued");
    expect((await video.status(taskId, signal())).state).toBe("processing");
    const done = await video.status(taskId, signal());
    if (done.state !== "completed") throw new Error("expected success");
    expect(new URL(done.resultUrl).hostname).toBe(FAKE_RESULT_HOST);
    expect(done.usage.costUsdMicros).toBe(video.estimateUsdMicros({ durationSeconds: 5, audio: "native" }));

    const response = await video.fetch(done.resultUrl, { redirect: "manual" });
    const bytes = await readCapped(response, MEDIA_LIMITS.maxClipBytes);
    expect(validateVideo(bytes, { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: 5_000, toleranceMs: 1_000, requireAudio: true })).toMatchObject({
      durationMs: 5_000,
      hasAudio: true,
    });
    expect(video.submitsFor(JOB)).toHaveLength(1);
    expect(video.tasksFor(JOB)).toHaveLength(1);
    expect(video.fetches).toEqual([done.resultUrl]);
  });

  it("serves a silent clip for audio 'off'", async () => {
    const video = new FakeVideoProvider().nextTask({ states: [] });
    const { taskId } = await video.submit(videoRequest({ audio: "off", durationSeconds: 8 }), signal());
    const done = await video.status(taskId, signal());
    if (done.state !== "completed") throw new Error("expected success");
    const bytes = await readCapped(await video.fetch(done.resultUrl), MEDIA_LIMITS.maxClipBytes);
    expect(validateVideo(bytes, { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: 8_000, toleranceMs: 1_000, requireAudio: false }).hasAudio).toBe(false);
  });

  it.each([
    ["oversize", "too_large"],
    ["wrong_duration", "duration"],
    ["missing_audio", "missing_audio"],
    ["wrong_signature", "unsupported_type"],
  ] as const)("serves %s output that validateVideo refuses (%s)", async (kind, reason) => {
    const video = new FakeVideoProvider().nextTask({ states: [], outcome: { kind: "completed", output: { kind } } });
    const { taskId } = await video.submit(videoRequest(), signal());
    const done = await video.status(taskId, signal());
    if (done.state !== "completed") throw new Error("expected success");
    const response = await video.fetch(done.resultUrl);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    const read = async () => validateVideo(await readCapped(response, MEDIA_LIMITS.maxClipBytes), {
      maxBytes: MEDIA_LIMITS.maxClipBytes,
      expectedDurationMs: 5_000,
      toleranceMs: 1_000,
      requireAudio: true,
    });
    const error = await rejection(read());
    expect((error as MediaValidationError).reason).toBe(reason);
  });

  it("injects submit failures before any task exists", async () => {
    const video = new FakeVideoProvider().rejectContentAtSubmit().failSubmitTransiently(2, "CONCURRENCY_LIMITED").onSubmit({ kind: "error", code: "INVALID_REQUEST" });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push(((await rejection(video.submit(videoRequest(), signal()))) as MediaProviderError).code);
    expect(codes).toEqual(["CONTENT_REJECTED", "CONCURRENCY_LIMITED", "CONCURRENCY_LIMITED", "INVALID_REQUEST"]);
    expect(video.tasksFor(JOB)).toHaveLength(0);
    expect(video.submitsFor(JOB)).toHaveLength(4);
    expect(await video.findByJobId(JOB, signal())).toBeNull();
  });

  it("loses the answer of a submit that DID create a task (found by job id) and of one that did not", async () => {
    const video = new FakeVideoProvider().ambiguousSubmitCreated().ambiguousSubmitNotCreated();
    expect(((await rejection(video.submit(videoRequest(), signal()))) as MediaProviderError).code).toBe("AMBIGUOUS");
    const found = await video.findByJobId(JOB, signal());
    expect(found?.taskId).toBe(video.tasksFor(JOB)[0].taskId);
    expect(found?.status.state).toBe("queued");

    expect(((await rejection(video.submit(videoRequest({ jobId: OTHER_JOB }), signal()))) as MediaProviderError).code).toBe("AMBIGUOUS");
    expect(await video.findByJobId(OTHER_JOB, signal())).toBeNull();
    expect(video.submits.map((submit) => submit.outcome)).toEqual(["ambiguous_created", "ambiguous_not_created"]);
  });

  it("hangs a submit until aborted, with or without creating the task", async () => {
    const video = new FakeVideoProvider().onSubmit({ kind: "hang", created: true });
    const controller = new AbortController();
    const pending = video.submit(videoRequest(), controller.signal);
    controller.abort();
    expect(((await rejection(pending)) as MediaProviderError).code).toBe("TIMEOUT");
    expect(video.tasksFor(JOB)).toHaveLength(1);
  });

  it("refuses a second task for the same job id (or creates one, when told to)", async () => {
    const video = new FakeVideoProvider();
    await video.submit(videoRequest(), signal());
    expect(((await rejection(video.submit(videoRequest(), signal()))) as MediaProviderError).code).toBe("INVALID_REQUEST");
    expect(video.tasksFor(JOB)).toHaveLength(1);
    expect(video.submitsFor(JOB).map((submit) => submit.outcome)).toEqual(["accepted", "duplicate"]);

    video.duplicateJobId = "create";
    await video.submit(videoRequest(), signal());
    expect(video.tasksFor(JOB)).toHaveLength(2);
  });

  it("hides a new task from the first lookups, fails lookups and status calls on request", async () => {
    const video = new FakeVideoProvider().nextTask({ hiddenFromLookups: 2 }).failLookups(1).failStatus(1);
    const { taskId } = await video.submit(videoRequest(), signal());
    expect(((await rejection(video.findByJobId(JOB, signal()))) as MediaProviderError).code).toBe("UNAVAILABLE");
    expect(await video.findByJobId(JOB, signal())).toBeNull();
    expect(await video.findByJobId(JOB, signal())).toBeNull();
    expect((await video.findByJobId(JOB, signal()))?.taskId).toBe(taskId);
    expect(video.lookups).toEqual([JOB, JOB, JOB, JOB]);
    expect(((await rejection(video.status(taskId, signal()))) as MediaProviderError).code).toBe("UNAVAILABLE");
    expect(((await rejection(video.status("no-such-task", signal()))) as MediaProviderError).code).toBe("NOT_FOUND");
  });

  it("fails tasks (content or not), never finishes them, and allows a late outcome", async () => {
    const video = new FakeVideoProvider()
      .nextTask({ states: [], outcome: { kind: "failed", contentRejected: true } })
      .nextTask({ states: [], outcome: { kind: "failed", contentRejected: false } })
      .nextTask({ states: [], outcome: { kind: "never" } });
    const a = await video.submit(videoRequest({ jobId: JOB }), signal());
    const b = await video.submit(videoRequest({ jobId: OTHER_JOB }), signal());
    const c = await video.submit(videoRequest({ jobId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" }), signal());
    expect(await video.status(a.taskId, signal())).toEqual({ state: "failed", code: "CONTENT_REJECTED", contentRejected: true });
    expect(await video.status(b.taskId, signal())).toEqual({ state: "failed", code: "UNAVAILABLE", contentRejected: false });
    for (let i = 0; i < 5; i++) expect((await video.status(c.taskId, signal())).state).toBe("processing");
    video.setOutcome(c.taskId, { kind: "completed" });
    expect((await video.status(c.taskId, signal())).state).toBe("completed");
  });

  it("serves results only from its host, with the right token, and handles redirects like fetch", async () => {
    const video = new FakeVideoProvider().nextTask({ states: [], outcome: { kind: "completed", output: { kind: "redirect", location: "https://evil.example/x.mp4" } } });
    const { taskId } = await video.submit(videoRequest(), signal());
    const url = video.resultUrl(taskId);
    const manual = await video.fetch(url, { redirect: "manual" });
    expect(manual.status).toBe(302);
    expect(manual.headers.get("location")).toBe("https://evil.example/x.mp4");
    await expect(video.fetch(url, { redirect: "error" })).rejects.toThrow(TypeError);
    // Following the redirect reaches the other host (a worker must never do this): recorded.
    await expect(video.fetch(url)).rejects.toThrow(TypeError);
    expect(video.fetches).toContain("https://evil.example/x.mp4");

    expect((await video.fetch(url.replace(/token=[^&]+/, "token=wrong"))).status).toBe(404);
    expect((await video.fetch(`https://${FAKE_RESULT_HOST}/results/unknown.mp4`)).status).toBe(404);
  });

  it("builds signed callbacks the verifier accepts", async () => {
    const clock = new FakeClock();
    const providers = fakeMediaProviders();
    const video = providers.video as FakeVideoProvider;
    const { taskId } = await video.submit(videoRequest(), signal());
    const secret = providers.callbackSecrets[video.name];
    expect(secret).toBe(fakeCallbackSecret());
    const callback = video.callbackFor(taskId, { secret, now: clock.now() });
    expect(verifyStandardWebhook({ rawBody: callback.body, headers: callback.headers, secrets: [secret], now: clock.now() })).toEqual({ ok: true });
    expect(providers.resultHosts).toEqual({ [video.name]: [FAKE_RESULT_HOST] });
  });
});

describe("FakeMediaStorage", () => {
  it("stores privately, never overwrites, and removes", async () => {
    const storage = new FakeMediaStorage();
    const bytes = pngBytes();
    await storage.upload("u/s/a.png", bytes, "image/png");
    expect(storage.has("u/s/a.png")).toBe(true);
    expect(await rejection(storage.upload("u/s/a.png", bytes, "image/png"))).toEqual(new FakeStorageError("ALREADY_EXISTS"));
    await storage.remove(["u/s/a.png"]);
    expect(storage.has("u/s/a.png")).toBe(false);
    expect(storage.removed).toEqual(["u/s/a.png"]);
  });

  it("signs URLs that work until they expire (by the controllable clock)", async () => {
    const clock = new FakeClock();
    const storage = new FakeMediaStorage(clock);
    await storage.upload("u/s/a.png", pngBytes(), "image/png");
    const url = await storage.signedUrl("u/s/a.png", 300);
    expect(new URL(url).searchParams.get("token")).toMatch(/^[0-9a-f]{32}$/);
    expect(storage.resolveSignedUrl(url).status).toBe(200);
    clock.advance(299_999);
    expect(storage.resolveSignedUrl(url).status).toBe(200);
    clock.advance(1);
    expect(storage.resolveSignedUrl(url).status).toBe(400);
    expect(storage.resolveSignedUrl(url.replace(/token=[0-9a-f]+/, "token=guess")).status).toBe(404);
    expect(await rejection(storage.signedUrl("u/s/missing.png", 300))).toEqual(new FakeStorageError("NOT_FOUND"));
  });

  it("streams byte ranges: 200 without a range, 206 for a satisfiable one, 416 otherwise", async () => {
    const storage = new FakeMediaStorage();
    const bytes = mp4Bytes();
    await storage.upload("u/s/c.mp4", bytes, "video/mp4");
    const read = async (range?: string) => {
      const result = await storage.stream("u/s/c.mp4", { range, signal: signal() });
      const body = result.body ? new Uint8Array(await new Response(result.body).arrayBuffer()) : null;
      return { status: result.status, headers: Object.fromEntries(result.headers), body };
    };

    const full = await read();
    expect(full.status).toBe(200);
    expect(full.headers).toMatchObject({ "content-length": String(bytes.length), "accept-ranges": "bytes" });
    expect(full.headers).not.toHaveProperty("content-type");
    expect(full.body).toEqual(bytes);

    const first = await read("bytes=0-9");
    expect(first).toMatchObject({ status: 206, headers: { "content-range": `bytes 0-9/${bytes.length}`, "content-length": "10" } });
    expect(first.body).toEqual(bytes.subarray(0, 10));
    expect((await read("bytes=-4")).body).toEqual(bytes.subarray(bytes.length - 4));
    expect((await read(`bytes=10-`)).body).toEqual(bytes.subarray(10));
    expect((await read(`bytes=0-${bytes.length + 100}`)).headers["content-range"]).toBe(`bytes 0-${bytes.length - 1}/${bytes.length}`);

    expect(await read(`bytes=${bytes.length}-`)).toMatchObject({ status: 416, headers: { "content-range": `bytes */${bytes.length}` }, body: null });
    expect((await read("bytes=-0")).status).toBe(416);
    for (const ignored of ["bytes=5-2", "items=0-1", "bytes=0-1,4-5", "bytes=-", "nonsense"]) {
      expect((await read(ignored)).status, ignored).toBe(200);
    }
    expect(await rejection(storage.stream("u/s/none.mp4", { signal: signal() }))).toEqual(new FakeStorageError("NOT_FOUND"));
  });

  it("injects failures per operation and records calls", async () => {
    const storage = new FakeMediaStorage().failNext("upload", 2).failNext("remove");
    for (let i = 0; i < 2; i++) expect(await rejection(storage.upload("p", pngBytes(), "image/png"))).toEqual(new FakeStorageError("UNAVAILABLE"));
    await storage.upload("p", pngBytes(), "image/png");
    expect(storage.uploads).toEqual([{ path: "p", mime: "image/png", byteSize: pngBytes().length }]);
    expect(await rejection(storage.remove(["p"]))).toEqual(new FakeStorageError("UNAVAILABLE"));
    expect(storage.has("p")).toBe(true);
    const aborted = new AbortController();
    aborted.abort();
    await expect(storage.stream("p", { signal: aborted.signal })).rejects.toThrow(/abort/i);
  });
});

describe("FakeClock", () => {
  it("moves only when told to", () => {
    const clock = new FakeClock("2026-10-10T00:00:00.000Z");
    expect(clock.now().toISOString()).toBe("2026-10-10T00:00:00.000Z");
    clock.advance(60_000);
    expect(clock.nowMs).toBe(Date.parse("2026-10-10T00:01:00.000Z"));
    clock.set("2026-11-01T00:00:00.000Z");
    expect(clock.now().toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });
});
