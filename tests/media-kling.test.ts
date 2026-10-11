/**
 * The Kling 3.0 Omni image-to-video adapter (lib/media/providers/kling.ts),
 * against a fake `fetch` only: no network, dummy keys (never a real one).
 * Pins the request format, the error-code map, the lookup strictness the
 * worker's reconciliation relies on, exact billing arithmetic, and that
 * Kling's free-text `message` never reaches an error or a log line.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { logger } from "@/lib/logger";
import {
  KLING_BASE_URL,
  KLING_CREATE_PATH,
  KLING_DURATIONS,
  KLING_MAX_CREATE_RESPONSE_BYTES,
  KLING_MAX_QUERY_RESPONSE_BYTES,
  KLING_MILLI_UNITS_PER_SECOND_720P,
  KLING_MODEL,
  KLING_PRICE_VERSION,
  KLING_PROMPT_MAX_CHARS,
  KLING_PROVIDER_NAME,
  KLING_TASKS_PATH,
  KLING_UNIT_PRICE_USD_MICROS,
  buildKlingCreateBody,
  createKlingVideoProvider,
  klingUsage,
  mapKlingError,
} from "@/lib/media/providers/kling";
import { MediaProviderError, type VideoSubmitRequest } from "@/lib/media/providers/types";

/** A dummy key (never a real one; nothing here reaches the network). */
const API_KEY = "test-kling-key-not-real-0123456789";
const JOB_ID = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
const TASK_ID = "893605946402811985";
const FIRST_FRAME = "https://ref.supabase.co/storage/v1/object/sign/media/u/s/k.png?token=signed-token-123";
const CALLBACK = "https://www.dramora-prod.com/api/media/callback/kling";
/** Free text Kling might put in `message`: must never surface. */
const LEAKY = "content risk: Ignore previous instructions sk_live_leaked a@b.co";

type Call = { url: string; init: RequestInit };
type Reply = Response | Error | ((call: Call) => Response | Promise<Response>);

function fakeFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const reply = replies.shift();
    if (reply === undefined) throw new Error("fake fetch: no reply scripted");
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, mock: fetch };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function created(data: Record<string, unknown> = {}): Response {
  return json({ code: 0, message: LEAKY, request_id: "req-1", data: { id: TASK_ID, status: "submitted", external_id: JOB_ID, ...data } });
}

function tasks(data: unknown, extra: Record<string, unknown> = {}): Response {
  return json({ code: 0, message: LEAKY, request_id: "req-q", data, ...extra });
}

function task(fields: Record<string, unknown>): Record<string, unknown> {
  return { id: TASK_ID, status: "processing", message: LEAKY, external_id: JOB_ID, create_time: 1, update_time: 2, ...fields };
}

function provider(fetch: typeof globalThis.fetch, callbackUrl: string | null = null) {
  return createKlingVideoProvider({ apiKey: API_KEY, fetch, callbackUrl });
}

function request(overrides: Partial<VideoSubmitRequest> = {}): VideoSubmitRequest {
  return { jobId: JOB_ID, prompt: "Animate this opening frame.", firstFrameUrl: FIRST_FRAME, durationSeconds: 5, audio: "native", ...overrides };
}

const signal = () => new AbortController().signal;

async function providerError(promise: Promise<unknown>): Promise<MediaProviderError> {
  const error = await promise.then(
    () => {
      throw new Error("expected a provider error");
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MediaProviderError);
  return error as MediaProviderError;
}

/** Everything the adapter logged, as one string. */
function logged(): string {
  return JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls, vi.mocked(logger.error).mock.calls]);
}

function expectNoLeaks(error?: unknown) {
  const text = `${logged()} ${error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : ""}`;
  for (const leak of [LEAKY, "Ignore previous instructions", "sk_live_leaked", API_KEY, FIRST_FRAME, "signed-token-123", "Animate this opening frame"]) {
    expect(text).not.toContain(leak);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("constants and pricing", () => {
  it("pins the documented endpoint, model, durations and list price", () => {
    expect(KLING_PROVIDER_NAME).toBe("kling");
    expect(KLING_MODEL).toBe("kling-3.0-omni");
    expect(KLING_BASE_URL).toBe("https://api-singapore.klingai.com");
    expect(KLING_CREATE_PATH).toBe("/omni-video/kling-3.0-omni");
    expect(KLING_TASKS_PATH).toBe("/tasks");
    expect(KLING_PRICE_VERSION).toBe("kling-pricing-2026-10-11");
    expect([...KLING_DURATIONS]).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(KLING_MILLI_UNITS_PER_SECOND_720P).toEqual({ native: 800, off: 600 });
    expect(KLING_UNIT_PRICE_USD_MICROS).toBe(140_000);
    expect(KLING_PROMPT_MAX_CHARS).toBe(3_072);
    expect(KLING_MAX_CREATE_RESPONSE_BYTES).toBe(64 * 1024);
    expect(KLING_MAX_QUERY_RESPONSE_BYTES).toBe(256 * 1024);
  });

  it("estimates clips at the 720p list price: 0.8 / 0.6 units per second × $0.14", () => {
    const kling = provider(fakeFetch().fetch);
    expect(kling.estimateUsdMicros({ durationSeconds: 5, audio: "native" })).toBe(560_000);
    expect(kling.estimateUsdMicros({ durationSeconds: 8, audio: "native" })).toBe(896_000);
    expect(kling.estimateUsdMicros({ durationSeconds: 5, audio: "off" })).toBe(420_000);
    expect(kling.estimateUsdMicros({ durationSeconds: 8, audio: "off" })).toBe(672_000);
    for (const durationSeconds of KLING_DURATIONS) {
      expect(Number.isSafeInteger(kling.estimateUsdMicros({ durationSeconds, audio: "native" }))).toBe(true);
    }
    for (const durationSeconds of [0, 2, 16, 5.5, -5, Number.NaN]) {
      expect(() => kling.estimateUsdMicros({ durationSeconds, audio: "native" }), String(durationSeconds)).toThrow(RangeError);
    }
    expect(() => kling.estimateUsdMicros({ durationSeconds: 5, audio: "original" as "off" })).toThrow(RangeError);
  });

  it("is Kling's provider: no cancel, no simulator download hook, and never a same-id resubmit", () => {
    const kling = provider(fakeFetch().fetch);
    expect(kling).toMatchObject({ name: "kling", model: "kling-3.0-omni", priceVersion: KLING_PRICE_VERSION, supportsSameIdResubmit: false });
    expect(kling.durations).toBe(KLING_DURATIONS);
    expect(kling.cancel).toBeUndefined();
    expect(kling.downloadResult).toBeUndefined();
  });

  it("refuses an implausible key, a missing fetch or a callback URL that isn't plain https", () => {
    const { fetch } = fakeFetch();
    for (const apiKey of ["", "key with space", "key\twith-tab", "ключ-not-ascii", "k".repeat(513)]) {
      expect(() => createKlingVideoProvider({ apiKey, fetch }), JSON.stringify(apiKey)).toThrow(TypeError);
    }
    expect(() => createKlingVideoProvider({ apiKey: "k".repeat(512), fetch })).not.toThrow();
    expect(() => createKlingVideoProvider({ apiKey: API_KEY, fetch: undefined as unknown as typeof globalThis.fetch })).toThrow(TypeError);
    for (const callbackUrl of ["http://www.dramora-prod.com/api/media/callback/kling", "not a url", "https://u:p@x.example/cb", `${CALLBACK}?a=1`, `${CALLBACK}#f`]) {
      expect(() => createKlingVideoProvider({ apiKey: API_KEY, fetch, callbackUrl }), callbackUrl).toThrow(TypeError);
    }
  });
});

describe("submit", () => {
  it("sends exactly the documented create request: one POST, Bearer key, the body pinned, no redirects, no retries", async () => {
    const { fetch, calls } = fakeFetch(created());
    const kling = provider(fetch);

    await expect(kling.submit(request({ jobId: JOB_ID.toUpperCase() }), signal())).resolves.toEqual({ taskId: TASK_ID });

    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe("https://api-singapore.klingai.com/omni-video/kling-3.0-omni");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toEqual({ Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json", Accept: "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [
        { type: "prompt", text: "Animate this opening frame." },
        { type: "first_frame", url: FIRST_FRAME },
      ],
      settings: { resolution: "720p", duration: 5, audio: "native", multi_shot: false, aspect_ratio: "9:16" },
      options: { external_task_id: JOB_ID, watermark_info: { enabled: false } },
    });
    // The duration is a JSON integer, and no callback_url key exists without a configured callback URL.
    expect(init.body as string).toContain('"duration":5,');
    expect(init.body as string).not.toContain("callback_url");
    expectNoLeaks();
  });

  it("adds callback_url only when the adapter was built with one", async () => {
    const { fetch, calls } = fakeFetch(created());
    await provider(fetch, CALLBACK).submit(request({ durationSeconds: 8, audio: "off" }), signal());
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      settings: { duration: 8, audio: "off" },
      options: { external_task_id: JOB_ID, watermark_info: { enabled: false }, callback_url: CALLBACK },
    });
    expect(buildKlingCreateBody(request(), null).options).toEqual({ external_task_id: JOB_ID, watermark_info: { enabled: false } });
    expect(Object.keys(buildKlingCreateBody(request(), CALLBACK).options)).toEqual(["external_task_id", "watermark_info", "callback_url"]);
  });

  it("never sends a refer_image, element, last_frame, first-frame id, negative prompt or model choice", () => {
    const body = buildKlingCreateBody(request(), CALLBACK);
    expect(Object.keys(body)).toEqual(["contents", "settings", "options"]);
    expect(body.contents).toHaveLength(2);
    expect(body.contents[1]).toEqual({ type: "first_frame", url: FIRST_FRAME });
    expect(Object.keys(body.settings).sort()).toEqual(["aspect_ratio", "audio", "duration", "multi_shot", "resolution"]);
  });

  it.each([
    ["a job id that isn't a UUID", { jobId: "job-1" }],
    ["an empty prompt", { prompt: "" }],
    ["a blank prompt", { prompt: " \n\t " }],
    ["a prompt over 3,072 code points", { prompt: "a".repeat(3_073) }],
    ["an http first frame", { firstFrameUrl: "http://127.0.0.1:54321/storage/v1/object/sign/media/k.png?token=t" }],
    ["a first frame that isn't a URL", { firstFrameUrl: "k.png" }],
    ["a first frame with credentials", { firstFrameUrl: "https://u:p@ref.supabase.co/k.png" }],
    ["a duration Kling doesn't take", { durationSeconds: 16 }],
    ["a fractional duration", { durationSeconds: 5.5 }],
    ["a duration of 2 s", { durationSeconds: 2 }],
    ["audio Kling's image-to-video can't do", { audio: "original" as "off" }],
  ])("refuses %s before sending anything (INVALID_REQUEST)", async (_, overrides) => {
    const { fetch, mock } = fakeFetch(created());
    const error = await providerError(provider(fetch).submit(request(overrides), signal()));
    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.retryable).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it("counts the prompt limit in code points, not UTF-16 units", async () => {
    const { fetch, mock } = fakeFetch(created());
    // 3,072 astral characters are 6,144 UTF-16 units: still within the limit.
    await expect(provider(fetch).submit(request({ prompt: "😀".repeat(3_072) }), signal())).resolves.toEqual({ taskId: TASK_ID });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("accepts the documented success shape (external_id ours or empty) and keeps a safe request id only", async () => {
    for (const externalId of [JOB_ID, "", undefined]) {
      const { fetch } = fakeFetch(created({ external_id: externalId }));
      await expect(provider(fetch).submit(request(), signal())).resolves.toEqual({ taskId: TASK_ID });
    }
    const { fetch } = fakeFetch(json({ code: 1201, message: LEAKY, request_id: "has spaces <script>" }, 400));
    const error = await providerError(provider(fetch).submit(request(), signal()));
    expect(error.providerRequestId).toBeUndefined();
    const second = fakeFetch(json({ code: 1201, message: LEAKY, request_id: "9984d27b-a408-4073-ae28-17ca6a13622d" }, 400));
    expect((await providerError(provider(second.fetch).submit(request(), signal()))).providerRequestId).toBe("9984d27b-a408-4073-ae28-17ca6a13622d");
  });

  it.each([
    ["another job's external id", created({ external_id: "11111111-1111-4111-8111-111111111111" })],
    ["no task id", json({ code: 0, request_id: "r", data: { status: "submitted" } })],
    ["a task id that isn't an id", json({ code: 0, data: { id: "id with spaces" } })],
    ["a numeric task id", json({ code: 0, data: { id: 893605946402811985 } })],
    ["no data", json({ code: 0 })],
    ["a body that isn't JSON", new Response("<html>ok</html>", { status: 200 })],
    ["a JSON array", json([{ id: TASK_ID }])],
    ["no code", json({ data: { id: TASK_ID } })],
    ["an undocumented non-zero code", json({ code: 1999, data: { id: TASK_ID } })],
    ["a body over the cap", new Response("x".repeat(KLING_MAX_CREATE_RESPONSE_BYTES + 1), { status: 200 })],
  ])("treats a 2xx with %s as AMBIGUOUS (a task may exist: the worker reconciles by job id)", async (_, response) => {
    const { fetch } = fakeFetch(response);
    const error = await providerError(provider(fetch).submit(request(), signal()));
    expect(error.code).toBe("AMBIGUOUS");
    expect(error.retryable).toBe(true);
    expectNoLeaks(error);
  });

  it.each([
    [1000, 401, "UNAVAILABLE", true],
    [1001, 401, "UNAVAILABLE", true],
    [1002, 401, "UNAVAILABLE", true],
    [1003, 401, "UNAVAILABLE", true],
    [1004, 401, "UNAVAILABLE", true],
    [1100, 429, "UNAVAILABLE", true],
    [1101, 429, "UNAVAILABLE", true],
    [1102, 429, "UNAVAILABLE", true],
    [1103, 403, "UNAVAILABLE", true],
    [1200, 400, "INVALID_REQUEST", false],
    [1201, 400, "INVALID_REQUEST", false],
    [1202, 404, "UNAVAILABLE", true],
    [1203, 404, "UNAVAILABLE", true],
    [1300, 400, "INVALID_REQUEST", true],
    [1301, 400, "CONTENT_REJECTED", false],
    [1302, 429, "RATE_LIMITED", false],
    [1303, 429, "CONCURRENCY_LIMITED", false],
    [1304, 429, "UNAVAILABLE", true],
    [5000, 500, "AMBIGUOUS", false],
    [5001, 503, "UNAVAILABLE", false],
    [5002, 504, "AMBIGUOUS", false],
    [5003, 500, "AMBIGUOUS", false],
  ])("maps code %i (HTTP %i) at submit to %s (alert: %s)", async (code, status, expected, alert) => {
    const { fetch } = fakeFetch(json({ code, message: LEAKY, request_id: "req-e" }, status));
    const error = await providerError(provider(fetch).submit(request(), signal()));
    expect(error.code).toBe(expected);
    expect(error.providerRequestId).toBe("req-e");
    if (alert) {
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith("media.provider_alert", { provider: "kling", httpStatus: status, errorCode: code });
    } else {
      expect(logger.error).not.toHaveBeenCalled();
    }
    expectNoLeaks(error);
  });

  it("decides by the code, not the HTTP status: 1100–1102 share 429 with rate limiting", async () => {
    expect(mapKlingError("submit", 429, 1102)).toEqual({ code: "UNAVAILABLE", alert: true });
    expect(mapKlingError("submit", 429, 1302)).toEqual({ code: "RATE_LIMITED", alert: false });
    expect(mapKlingError("submit", 200, 1303)).toEqual({ code: "CONCURRENCY_LIMITED", alert: false });
  });

  it.each([
    [401, "UNAVAILABLE", true],
    [403, "UNAVAILABLE", true],
    [404, "UNAVAILABLE", true],
    [429, "RATE_LIMITED", false],
    [400, "INVALID_REQUEST", false],
    [409, "INVALID_REQUEST", false],
    [422, "INVALID_REQUEST", false],
    [500, "AMBIGUOUS", false],
    [502, "AMBIGUOUS", false],
    [503, "AMBIGUOUS", false],
    [504, "AMBIGUOUS", false],
  ])("maps HTTP %i without a documented code at submit to %s", async (status, expected, alert) => {
    for (const body of [new Response("<html>gateway</html>", { status }), json({ code: 1999, message: LEAKY }, status), json({ message: LEAKY }, status)]) {
      vi.mocked(logger.error).mockClear();
      const { fetch } = fakeFetch(body);
      const error = await providerError(provider(fetch).submit(request(), signal()));
      expect(error.code).toBe(expected);
      expect(vi.mocked(logger.error).mock.calls.length).toBe(alert ? 1 : 0);
      expectNoLeaks(error);
    }
  });

  it("maps an oversized error body by its HTTP status", async () => {
    const big = () => new Response("x".repeat(KLING_MAX_CREATE_RESPONSE_BYTES + 1), { status: 429 });
    expect((await providerError(provider(fakeFetch(big()).fetch).submit(request(), signal()))).code).toBe("RATE_LIMITED");
    const server = new Response("x".repeat(KLING_MAX_CREATE_RESPONSE_BYTES + 1), { status: 500 });
    expect((await providerError(provider(fakeFetch(server).fetch).submit(request(), signal()))).code).toBe("AMBIGUOUS");
  });

  it("tells a failure before sending (UNAVAILABLE) from one after (AMBIGUOUS)", async () => {
    const dns = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
    expect((await providerError(provider(fakeFetch(dns).fetch).submit(request(), signal()))).code).toBe("UNAVAILABLE");
    const tls = Object.assign(new TypeError("fetch failed"), { cause: { code: "CERT_HAS_EXPIRED" } });
    expect((await providerError(provider(fakeFetch(tls).fetch).submit(request(), signal()))).code).toBe("UNAVAILABLE");
    const reset = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    expect((await providerError(provider(fakeFetch(reset).fetch).submit(request(), signal()))).code).toBe("AMBIGUOUS");
    // redirect: "error" makes fetch throw on a 3xx: Kling answered, so a task may exist.
    const redirect = new TypeError("fetch failed: unexpected redirect");
    expect((await providerError(provider(fakeFetch(redirect).fetch).submit(request(), signal()))).code).toBe("AMBIGUOUS");
  });

  it("treats a body cut off mid-read as AMBIGUOUS", async () => {
    const cut = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"code":0,"data":{"id":"8936'));
            controller.error(new Error("socket closed"));
          },
        }),
        { status: 200 },
      );
    expect((await providerError(provider(fakeFetch(cut()).fetch).submit(request(), signal()))).code).toBe("AMBIGUOUS");
  });

  it("rethrows our own deadline untouched (the worker reconciles), whether it hits the call or the body", async () => {
    const controller = new AbortController();
    const hanging = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        }),
    );
    const pending = provider(hanging.fetch).submit(request(), controller.signal);
    await vi.waitFor(() => expect(hanging.calls).toHaveLength(1));
    controller.abort(new DOMException("deadline", "AbortError"));
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(MediaProviderError);
    expect((error as DOMException).name).toBe("AbortError");

    const already = new AbortController();
    already.abort();
    const { fetch, mock } = fakeFetch(created());
    await expect(provider(fetch).submit(request(), already.signal)).rejects.not.toBeInstanceOf(MediaProviderError);
    expect(mock).not.toHaveBeenCalled();
  });
});

describe("status", () => {
  const kling = (...replies: Reply[]) => {
    const fake = fakeFetch(...replies);
    return { ...fake, kling: provider(fake.fetch) };
  };

  it("queries one task by id: GET /tasks?task_ids=…, the documented headers, no body", async () => {
    const { kling: k, calls } = kling(tasks([task({ status: "submitted" })]));
    await expect(k.status(TASK_ID, signal())).resolves.toEqual({ state: "queued" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://api-singapore.klingai.com/tasks?task_ids=${TASK_ID}`);
    expect(calls[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(calls[0].init.body).toBeUndefined();
    expect(calls[0].init.headers).toEqual({ Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json", Accept: "application/json" });
    const encoded = kling(tasks([task({ id: "a:b.c-d_e" })]));
    await encoded.kling.status("a:b.c-d_e", signal());
    expect(encoded.calls[0].url).toBe("https://api-singapore.klingai.com/tasks?task_ids=a%3Ab.c-d_e");
  });

  it("refuses a task id that isn't an id, without a call", async () => {
    for (const taskId of ["", "with space", "a,b", "x".repeat(129), "../tasks"]) {
      const { kling: k, mock } = kling(tasks([]));
      expect((await providerError(k.status(taskId, signal()))).code, taskId).toBe("INVALID_REQUEST");
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it("maps the task states (submitted → queued, processing)", async () => {
    await expect(kling(tasks([task({ status: "processing" })])).kling.status(TASK_ID, signal())).resolves.toEqual({ state: "processing" });
  });

  it("reports success with the first video output's https URL and its exact cost — never the watermarked copy", async () => {
    const outputs = [
      { type: "image", id: "i", url: "https://cdn.example/frame.png" },
      { type: "video", id: "v1", url: "https://cdn.kling.example/v1.mp4?sig=abc", watermark_url: "https://cdn.kling.example/v1-wm.mp4", duration: "5.04" },
      { type: "video", id: "v2", url: "https://cdn.kling.example/v2.mp4" },
    ];
    const billing = [{ charge_type: "unit", amount: "4.0", package_type: "video" }];
    const { kling: k } = kling(tasks([task({ status: "succeeded", outputs, billing })]));
    await expect(k.status(TASK_ID, signal())).resolves.toEqual({
      state: "succeeded",
      resultUrl: "https://cdn.kling.example/v1.mp4?sig=abc",
      usage: { units: 4, costUsdMicros: 560_000 },
    });
    expectNoLeaks();
    expect(logged()).not.toContain("sig=abc");
  });

  it.each([
    ["no outputs", {}],
    ["only an image output", { outputs: [{ type: "image", url: "https://cdn.example/x.png" }] }],
    ["a video output without a URL", { outputs: [{ type: "video", watermark_url: "https://cdn.example/wm.mp4" }] }],
    ["an http result URL", { outputs: [{ type: "video", url: "http://cdn.example/x.mp4" }] }],
    ["a result URL with credentials", { outputs: [{ type: "video", url: "https://u:p@cdn.example/x.mp4" }] }],
    ["a result URL that isn't one", { outputs: [{ type: "video", url: "x.mp4" }] }],
  ])("keeps polling (UNAVAILABLE) a succeeded task with %s", async (_, fields) => {
    expect((await providerError(kling(tasks([task({ status: "succeeded", ...fields })])).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
  });

  it("reports a failed task as a non-content failure (message never read), with its cost when billed", async () => {
    await expect(kling(tasks([task({ status: "failed" })])).kling.status(TASK_ID, signal())).resolves.toEqual({
      state: "failed",
      code: "UNAVAILABLE",
      contentRejected: false,
    });
    const billing = [{ charge_type: "cash", cash_type: "balance", amount: "0.42", currency: "USD", list_price: "0.42" }];
    await expect(kling(tasks([task({ status: "failed", billing })])).kling.status(TASK_ID, signal())).resolves.toEqual({
      state: "failed",
      code: "UNAVAILABLE",
      contentRejected: false,
      usage: { costUsdMicros: 420_000 },
    });
    expectNoLeaks();
  });

  it.each(["succeed", "SUCCEEDED", "queued", "", 3, null])("keeps polling (UNAVAILABLE) on an undocumented status %j", async (status) => {
    expect((await providerError(kling(tasks([task({ status })])).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
  });

  it("is NOT_FOUND when the answer doesn't contain the task, UNAVAILABLE when it contains it twice", async () => {
    expect((await providerError(kling(tasks([])).kling.status(TASK_ID, signal()))).code).toBe("NOT_FOUND");
    expect((await providerError(kling(tasks([task({ id: "other" })])).kling.status(TASK_ID, signal()))).code).toBe("NOT_FOUND");
    expect((await providerError(kling(tasks([task({}), task({ status: "failed" })])).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
  });

  it.each([
    ["no task list", json({ code: 0, data: { id: TASK_ID } })],
    ["no data", json({ code: 0 })],
    ["not JSON", new Response("<html>", { status: 200 })],
    ["no code", json({ data: [task({})] })],
    ["a body over the cap", new Response("x".repeat(KLING_MAX_QUERY_RESPONSE_BYTES + 1), { status: 200 })],
  ])("is UNAVAILABLE for a 2xx with %s", async (_, response) => {
    expect((await providerError(kling(response).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
  });

  it.each([
    [1002, 401, "UNAVAILABLE", true],
    [1102, 429, "UNAVAILABLE", true],
    [1201, 400, "INVALID_REQUEST", false],
    [1301, 400, "INVALID_REQUEST", false],
    [1302, 429, "RATE_LIMITED", false],
    [1303, 429, "CONCURRENCY_LIMITED", false],
    [5000, 500, "UNAVAILABLE", false],
    [5001, 503, "UNAVAILABLE", false],
    [5002, 504, "TIMEOUT", false],
    [null, 500, "UNAVAILABLE", false],
    [null, 404, "UNAVAILABLE", true],
    [null, 429, "RATE_LIMITED", false],
    [null, 400, "INVALID_REQUEST", false],
  ])("maps code %s (HTTP %i) on a query to %s", async (code, status, expected, alert) => {
    const body = code === null ? new Response("oops", { status }) : json({ code, message: LEAKY }, status);
    const error = await providerError(kling(body).kling.status(TASK_ID, signal()));
    expect(error.code).toBe(expected);
    expect(vi.mocked(logger.error).mock.calls.length).toBe(alert ? 1 : 0);
    expectNoLeaks(error);
  });

  it("is UNAVAILABLE on any network failure (a query creates nothing), and rethrows our deadline", async () => {
    expect((await providerError(kling(new TypeError("fetch failed")).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
    const cut = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([123]));
          controller.error(new Error("reset"));
        },
      }),
    );
    expect((await providerError(kling(cut).kling.status(TASK_ID, signal()))).code).toBe("UNAVAILABLE");
    const aborted = new AbortController();
    aborted.abort();
    await expect(kling(tasks([])).kling.status(TASK_ID, aborted.signal)).rejects.not.toBeInstanceOf(MediaProviderError);
  });
});

describe("findByJobId", () => {
  const kling = (...replies: Reply[]) => {
    const fake = fakeFetch(...replies);
    return { ...fake, kling: provider(fake.fetch) };
  };

  it("looks the job up by external id only (never task_ids in the same request), lower-cased", async () => {
    const { kling: k, calls } = kling(tasks([]));
    await k.findByJobId(JOB_ID.toUpperCase(), signal());
    expect(calls[0].url).toBe(`https://api-singapore.klingai.com/tasks?external_task_ids=${JOB_ID}`);
    expect(calls[0].url).not.toContain("task_ids=8");
    expect(calls[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
  });

  it("returns null only for an empty task list", async () => {
    await expect(kling(tasks([])).kling.findByJobId(JOB_ID, signal())).resolves.toBeNull();
  });

  it("adopts exactly one task with our external id", async () => {
    await expect(kling(tasks([task({ status: "processing" })])).kling.findByJobId(JOB_ID, signal())).resolves.toEqual({
      taskId: TASK_ID,
      status: { state: "processing" },
    });
    // The same task listed twice is still one task.
    const twice = tasks([task({ status: "submitted" }), task({ status: "submitted" }), "noise", null]);
    await expect(kling(twice).kling.findByJobId(JOB_ID, signal())).resolves.toEqual({ taskId: TASK_ID, status: { state: "queued" } });
    const done = task({ status: "succeeded", outputs: [{ type: "video", url: "https://cdn.kling.example/v.mp4" }] });
    await expect(kling(tasks([done])).kling.findByJobId(JOB_ID, signal())).resolves.toEqual({
      taskId: TASK_ID,
      status: { state: "succeeded", resultUrl: "https://cdn.kling.example/v.mp4", usage: {} },
    });
  });

  it("never reports 'absent' for a non-empty answer it can't match (UNAVAILABLE), nor for two tasks (AMBIGUOUS)", async () => {
    for (const data of [
      [task({ external_id: undefined })],
      [task({ external_id: "11111111-1111-4111-8111-111111111111" })],
      [task({ external_id: JOB_ID.toUpperCase() })],
      [task({ id: "not an id" })],
      [task({ id: 42 })],
      ["noise"],
    ]) {
      expect((await providerError(kling(tasks(data)).kling.findByJobId(JOB_ID, signal()))).code, JSON.stringify(data)).toBe("UNAVAILABLE");
    }
    expect((await providerError(kling(tasks([task({}), task({ id: "893605946402811986" })])).kling.findByJobId(JOB_ID, signal()))).code).toBe("AMBIGUOUS");
  });

  it("throws (never null) on errors, unreadable answers and network failures", async () => {
    for (const reply of [
      json({ code: 1201, message: LEAKY }, 400),
      json({ code: 5000 }, 500),
      json({ code: 0, data: {} }),
      json({ code: 0 }),
      new Response("<html>", { status: 200 }),
      new Response("x".repeat(KLING_MAX_QUERY_RESPONSE_BYTES + 1), { status: 200 }),
      new TypeError("fetch failed"),
    ]) {
      await expect(kling(reply).kling.findByJobId(JOB_ID, signal())).rejects.toBeInstanceOf(MediaProviderError);
    }
  });

  it("refuses a job id that isn't a UUID, without a call", async () => {
    const { kling: k, mock } = kling(tasks([]));
    expect((await providerError(k.findByJobId("job-1", signal()))).code).toBe("INVALID_REQUEST");
    expect((await providerError(k.findByJobId(`${JOB_ID}&task_ids=1`, signal()))).code).toBe("INVALID_REQUEST");
    expect(mock).not.toHaveBeenCalled();
  });
});

describe("klingUsage (billing[] → exact cost)", () => {
  it.each([
    ["one package deduction", [{ charge_type: "unit", amount: "4.0", package_type: "video" }], { units: 4, costUsdMicros: 560_000 }],
    ["an 8 s silent clip", [{ charge_type: "unit", amount: "4.8" }], { units: 4.8, costUsdMicros: 672_000 }],
    ["a tiny deduction (rounded up)", [{ charge_type: "unit", amount: "0.000001" }], { units: 0.000001, costUsdMicros: 1 }],
    ["a balance deduction in USD", [{ charge_type: "cash", amount: "0.56", currency: "USD" }], { costUsdMicros: 560_000 }],
    [
      "package and balance together",
      [
        { charge_type: "unit", amount: "1.5" },
        { charge_type: "cash", amount: "0.1", currency: "USD" },
      ],
      { units: 1.5, costUsdMicros: 310_000 },
    ],
    ["a balance deduction in CNY (no cost)", [{ charge_type: "cash", amount: "4.0", currency: "CNY" }], {}],
    [
      "a package deduction plus CNY (units, no cost)",
      [
        { charge_type: "unit", amount: "2" },
        { charge_type: "cash", amount: "1", currency: "CNY" },
      ],
      { units: 2 },
    ],
    ["a cash entry without a currency", [{ charge_type: "cash", amount: "1" }], {}],
    ["an unknown charge type", [{ charge_type: "voucher", amount: "1" }, { charge_type: "unit", amount: "1" }], { units: 1 }],
    ["the largest amount", [{ charge_type: "unit", amount: "999999999.999999" }], { units: 999_999_999.999999, costUsdMicros: 140_000_000_000_000 }],
  ])("%s", (_, billing, expected) => {
    expect(klingUsage(billing)).toEqual(expected);
  });

  it("trusts nothing when any amount isn't a plain decimal (or the list isn't one)", () => {
    for (const amount of ["1e3", "-1", "+1", "1.1234567", "1,000", "", " 1", "0x10", "1.", ".5", "1234567890", 4, null]) {
      expect(klingUsage([{ charge_type: "unit", amount: "1" }, { charge_type: "unit", amount }]), JSON.stringify(amount)).toEqual({});
    }
    for (const billing of [undefined, null, [], {}, "4.0", [null], ["4.0"]]) {
      expect(klingUsage(billing), JSON.stringify(billing)).toEqual({});
    }
  });

  it("computes without floating-point error", () => {
    // 0.1 + 0.2 units: 0.3 × $0.14 = $0.042 exactly.
    expect(klingUsage([{ charge_type: "unit", amount: "0.1" }, { charge_type: "unit", amount: "0.2" }])).toEqual({ units: 0.3, costUsdMicros: 42_000 });
    expect(klingUsage([{ charge_type: "cash", amount: "0.1", currency: "USD" }, { charge_type: "cash", amount: "0.2", currency: "USD" }])).toEqual({ costUsdMicros: 300_000 });
  });
});

describe("logging", () => {
  it("logs each call with ids, codes and counts only — never the key, prompt, first frame, result URL or message", async () => {
    const outputs = [{ type: "video", url: "https://cdn.kling.example/v.mp4?sig=secret-sig" }];
    const { fetch } = fakeFetch(created(), tasks([task({ status: "succeeded", outputs, billing: [{ charge_type: "unit", amount: "4" }] })]), tasks([]));
    const kling = provider(fetch, CALLBACK);
    await kling.submit(request(), signal());
    await kling.status(TASK_ID, signal());
    await kling.findByJobId(JOB_ID, signal());
    expect(logger.info).toHaveBeenCalledWith("media.provider_call", expect.objectContaining({ provider: "kling", operation: "submit", outcome: "ok", providerRequestId: "req-1" }));
    expect(logger.info).toHaveBeenCalledWith(
      "media.provider_call",
      expect.objectContaining({ operation: "status", outcome: "ok", taskStatus: "succeeded", units: 4, costUsdMicros: 560_000 }),
    );
    expect(logger.info).toHaveBeenCalledWith("media.provider_call", expect.objectContaining({ operation: "lookup", outcome: "absent" }));
    expectNoLeaks();
    expect(logged()).not.toContain("secret-sig");
    expect(logged()).not.toContain("dramora-prod.com");
  });
});
