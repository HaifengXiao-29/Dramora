import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { IMAGE_SIZES_9X16, MEDIA_LIMITS } from "@/lib/config/media";
import { logger } from "@/lib/logger";
import {
  GEMINI_BLOCKED_CODES,
  GEMINI_IMAGE_MODEL,
  GEMINI_MAX_REFERENCE_BYTES,
  GEMINI_MAX_RESPONSE_BYTES,
  GEMINI_PRICE_VERSION,
  GEMINI_PROVIDER_NAME,
  buildGeminiInteractionBody,
  createGeminiImageProvider,
  geminiUsage,
  mapGeminiHttpError,
  type GeminiImageProviderOptions,
} from "@/lib/media/providers/gemini";
import { MediaProviderError, type ImageGenerationRequest, type MediaProviderErrorCode } from "@/lib/media/providers/types";
import { validateImage } from "@/lib/media/validate";
import { jpegBytes, pngBytes } from "@/tests/support/fake-media";

/**
 * The Gemini adapter against a fake fetch only: no real key, no network.
 * Facts pinned here come from the P1.2 Gemini spec §2–§8 (official pages read
 * 2026-10-11).
 */

/** A dummy key: never a real one (and not AIza-shaped, so nothing could mistake it for one). */
const DUMMY_KEY = "test-gemini-key-not-real-0123456789";
const BASE_URL = "https://gemini.test";
const ENDPOINT = "https://gemini.test/v1beta/interactions";
/** Text that stands for a prompt or response text: it must never reach an error or a log line. */
const SECRET_TEXT = "PROMPT-ECHO the hero Lin Yue wears a red qipao";

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(respond: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls, fn };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

const IMAGE = jpegBytes();

function completed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "v1_ChdTest-123",
    model: GEMINI_IMAGE_MODEL,
    object: "interaction",
    status: "completed",
    steps: [
      { type: "thought", signature: "sig", summary: [] },
      { type: "model_output", content: [{ type: "image", mime_type: "image/jpeg", data: base64(IMAGE) }] },
    ],
    usage: {
      input_tokens_by_modality: [{ modality: "text", tokens: 410 }],
      output_tokens_by_modality: [{ modality: "image", tokens: 1120 }],
      total_input_tokens: 410,
      total_output_tokens: 1120,
      total_thought_tokens: 900,
      total_cached_tokens: 0,
      total_tool_use_tokens: 0,
      total_tokens: 2430,
    },
    ...overrides,
  };
}

function provider(fetch: typeof globalThis.fetch, overrides: Partial<GeminiImageProviderOptions> = {}) {
  return createGeminiImageProvider({ apiKey: DUMMY_KEY, fetch, baseUrl: BASE_URL, thinkingLevel: "minimal", ...overrides });
}

function request(overrides: Partial<ImageGenerationRequest> = {}): ImageGenerationRequest {
  return { prompt: `Character reference: ${SECRET_TEXT}`, referenceImages: [], size: "1K", ...overrides };
}

const signal = () => new AbortController().signal;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function providerError(promise: Promise<unknown>): Promise<MediaProviderError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(MediaProviderError);
  return error as MediaProviderError;
}

/** Everything the logger received, as one string. */
function logged(): string {
  return JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls, vi.mocked(logger.error).mock.calls]);
}

function alerts() {
  return vi.mocked(logger.error).mock.calls.filter(([event]) => event === "media.provider_alert");
}

const FORBIDDEN_KEYS = [
  "tools",
  "safety_settings",
  "safetySettings",
  "previous_interaction_id",
  "background",
  "stream",
  "max_output_tokens",
  "temperature",
  "top_p",
  "top_k",
  "seed",
  "service_tier",
  "system_instruction",
  "thinking_summaries",
  "generationConfig",
  "delivery",
  "resolution",
  "key",
];

function allKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) allKeys(item, keys);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      allKeys(child, keys);
    }
  }
  return keys;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the provider's identity", () => {
  it("names the model and the price table it estimates with", () => {
    const image = provider(fakeFetch(() => json(200, completed())).fetch);
    expect(image.name).toBe("gemini");
    expect(GEMINI_PROVIDER_NAME).toBe("gemini");
    expect(image.model).toBe("gemini-nano-banana-2.1");
    expect(image.priceVersion).toBe("gemini-pricing-2026-10-09");
    expect(GEMINI_PRICE_VERSION).toBe(image.priceVersion);
  });

  it("refuses unsafe settings at construction", () => {
    const { fetch } = fakeFetch(() => json(200, completed()));
    expect(() => provider(fetch, { baseUrl: "http://gemini.test" })).toThrow(TypeError);
    expect(() => provider(fetch, { baseUrl: "https://gemini.test/?key=x" })).toThrow(TypeError);
    expect(() => provider(fetch, { baseUrl: "https://user:pass@gemini.test" })).toThrow(TypeError);
    expect(() => provider(fetch, { baseUrl: "not a url" })).toThrow(TypeError);
    expect(() => provider(fetch, { apiKey: "" })).toThrow(TypeError);
    expect(() => provider(fetch, { apiKey: "has a space in it 0123456789" })).toThrow(TypeError);
    expect(() => provider(fetch, { apiKey: "non-ascii-ключ-0123456789" })).toThrow(TypeError);
    // "low" is in the API enum but not supported by this model: never sent.
    expect(() => provider(fetch, { thinkingLevel: "low" as "minimal" })).toThrow(RangeError);
    expect(() => provider(fetch, { thoughtTokensAllowance: -1 })).toThrow(RangeError);
    expect(() => provider(fetch, { textTokensAllowance: 1.5 })).toThrow(RangeError);
    expect(() => provider(undefined as unknown as typeof fetch)).toThrow(TypeError);
  });
});

describe("the request body", () => {
  it("is exactly the documented text-only body, with store:false", () => {
    const body = buildGeminiInteractionBody(request({ prompt: "A portrait" }), "minimal");
    expect(body).toStrictEqual({
      model: "gemini-nano-banana-2.1",
      store: false,
      input: [{ type: "text", text: "A portrait" }],
      response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "9:16", image_size: "1K" },
      generation_config: { thinking_level: "minimal" },
    });
    expect(body.store).toBe(false);
    expect(Object.keys(body).sort()).toEqual(["generation_config", "input", "model", "response_format", "store"]);
  });

  it("puts the text first, then the references in order as base64, and echoes the size", () => {
    const png = pngBytes();
    const jpeg = jpegBytes();
    const body = buildGeminiInteractionBody(
      request({
        prompt: "Image 1 is Lin, image 2 is Bo",
        size: "2K",
        referenceImages: [
          { bytes: png, mime: "image/png" },
          { bytes: jpeg, mime: "image/jpeg" },
        ],
      }),
      "medium",
    );
    expect(body.input).toStrictEqual([
      { type: "text", text: "Image 1 is Lin, image 2 is Bo" },
      { type: "image", mime_type: "image/png", data: base64(png) },
      { type: "image", mime_type: "image/jpeg", data: base64(jpeg) },
    ]);
    expect(body.response_format.image_size).toBe("2K");
    expect(body.generation_config).toEqual({ thinking_level: "medium" });
  });

  it("encodes a reference that is a view into a larger buffer correctly", () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    const view = backing.subarray(2, 5);
    const body = buildGeminiInteractionBody(request({ referenceImages: [{ bytes: view, mime: "image/png" }] }), "minimal");
    expect(body.input[1]).toEqual({ type: "image", mime_type: "image/png", data: base64(Uint8Array.of(1, 2, 3)) });
  });

  it("never carries a forbidden key", () => {
    const body = buildGeminiInteractionBody(
      request({ referenceImages: [{ bytes: pngBytes(), mime: "image/png" }], size: "2K" }),
      "high",
    );
    const keys = allKeys(body);
    for (const key of FORBIDDEN_KEYS) expect(keys.has(key), key).toBe(false);
  });

  it("is what generate sends, as JSON, to the Interactions endpoint with the key only in the header", async () => {
    const { fetch, calls } = fakeFetch(() => json(200, completed()));
    const controller = new AbortController();
    const req = request({ referenceImages: [{ bytes: pngBytes(), mime: "image/png" }] });
    await provider(fetch).generate(req, controller.signal);

    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe(ENDPOINT);
    expect(url).not.toContain(DUMMY_KEY);
    expect(url).not.toContain("key=");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBe(controller.signal);
    expect(init.headers).toEqual({ "x-goog-api-key": DUMMY_KEY, "Content-Type": "application/json" });
    expect(typeof init.body).toBe("string");
    const sent = JSON.parse(init.body as string);
    expect(sent).toStrictEqual(buildGeminiInteractionBody(req, "minimal"));
    expect(sent.store).toBe(false);
    for (const key of FORBIDDEN_KEYS) expect(allKeys(sent).has(key), key).toBe(false);
  });

  it("appends the path to a base URL with a path or a trailing slash", async () => {
    for (const [baseUrl, expected] of [
      ["https://gemini.test/", ENDPOINT],
      ["https://proxy.test/google", "https://proxy.test/google/v1beta/interactions"],
      ["https://proxy.test/google//", "https://proxy.test/google/v1beta/interactions"],
    ]) {
      const { fetch, calls } = fakeFetch(() => json(200, completed()));
      await provider(fetch, { baseUrl }).generate(request(), signal());
      expect(calls[0].url, baseUrl).toBe(expected);
    }
  });

  it("sends the configured thinking level", async () => {
    for (const thinkingLevel of ["minimal", "medium", "high"] as const) {
      const { fetch, calls } = fakeFetch(() => json(200, completed()));
      await provider(fetch, { thinkingLevel }).generate(request(), signal());
      expect(JSON.parse(calls[0].init.body as string).generation_config).toEqual({ thinking_level: thinkingLevel });
    }
  });
});

describe("requests refused before any call (nothing spent)", () => {
  const big = (bytes: number) => new Uint8Array(bytes).fill(7);

  it.each<[string, Partial<ImageGenerationRequest>]>([
    ["an unsupported size (4K)", { size: "4K" as "1K" }],
    ["512px", { size: "512" as "1K" }],
    ["a lower-case size", { size: "1k" as "1K" }],
    ["an empty prompt", { prompt: "" }],
    ["a blank prompt", { prompt: "  \n\t " }],
    // Up to 4 (three characters and a location, R-15 phase 4): a fifth is refused.
    ["five references", { referenceImages: Array.from({ length: 5 }, () => ({ bytes: pngBytes(), mime: "image/png" })) }],
    ["a WebP reference", { referenceImages: [{ bytes: pngBytes(), mime: "image/webp" }] }],
    ["an SVG reference", { referenceImages: [{ bytes: pngBytes(), mime: "image/svg+xml" }] }],
    ["an empty reference", { referenceImages: [{ bytes: new Uint8Array(0), mime: "image/png" }] }],
    ["a reference over 7 MB", { referenceImages: [{ bytes: big(GEMINI_MAX_REFERENCE_BYTES + 1), mime: "image/jpeg" }] }],
    ["a body over 20 MB", { referenceImages: Array.from({ length: 3 }, () => ({ bytes: big(GEMINI_MAX_REFERENCE_BYTES), mime: "image/jpeg" })) }],
  ])("refuses %s as INVALID_REQUEST without calling", async (_, overrides) => {
    const { fetch, fn } = fakeFetch(() => json(200, completed()));
    const error = await providerError(provider(fetch).generate(request(overrides), signal()));
    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.retryable).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it("accepts a reference of exactly 7 MB and three references", async () => {
    const { fetch, fn } = fakeFetch(() => json(200, completed()));
    await provider(fetch).generate(
      request({
        referenceImages: [
          { bytes: big(GEMINI_MAX_REFERENCE_BYTES), mime: "image/jpeg" },
          { bytes: pngBytes(), mime: "image/png" },
          { bytes: pngBytes(), mime: "image/png" },
        ],
      }),
      signal(),
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("a successful interaction", () => {
  it("returns the decoded image, its type and the cost from usage", async () => {
    const { fetch } = fakeFetch(() => json(200, completed()));
    const result = await provider(fetch).generate(request(), signal());
    expect(result.bytes).toEqual(IMAGE);
    expect(result.bytes).toBeInstanceOf(Uint8Array);
    expect(result.mime).toBe("image/jpeg");
    // ceil(1.5·410 + 30·1120 + 7.5·900) = ceil(615 + 33,600 + 6,750)
    expect(result.usage).toEqual({ units: 1120, costUsdMicros: 40_965 });
    // What the worker does next accepts it.
    expect(validateImage(result.bytes, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: IMAGE_SIZES_9X16, declaredMime: result.mime })).toMatchObject({
      width: 768,
      height: 1376,
    });
  });

  it("takes the last image block of the model's output steps and ignores thought images and text", async () => {
    const first = jpegBytes({ width: 1536, height: 2752 });
    const last = pngBytes();
    const thoughtImage = jpegBytes({ width: 100, height: 100 });
    const body = completed({
      steps: [
        { type: "model_output", content: [{ type: "text", text: SECRET_TEXT }, { type: "image", mime_type: "image/jpeg", data: base64(first) }] },
        { type: "thought", summary: [{ type: "image", mime_type: "image/jpeg", data: base64(thoughtImage) }, { type: "text", text: SECRET_TEXT }] },
        { type: "model_output", content: [{ type: "image", mime_type: "image/png", data: base64(last) }, { type: "text", text: SECRET_TEXT }] },
        { type: "thought", content: [{ type: "image", mime_type: "image/jpeg", data: base64(thoughtImage) }] },
      ],
    });
    const result = await provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal());
    expect(result.bytes).toEqual(last);
    expect(result.mime).toBe("image/png");
    expect(logged()).not.toContain("PROMPT-ECHO");
  });

  it("defaults the type to JPEG when the block doesn't declare one, and accepts URL-safe base64", async () => {
    const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff);
    const urlSafe = Buffer.from(bytes).toString("base64url").padEnd(Math.ceil(bytes.length / 3) * 4, "=");
    expect(urlSafe).toMatch(/[-_]/);
    const body = completed({ steps: [{ type: "model_output", content: [{ type: "image", data: urlSafe }] }] });
    const result = await provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal());
    expect(result.bytes).toEqual(bytes);
    expect(result.mime).toBe("image/jpeg");
  });

  it("returns empty usage when the response has none (the worker counts the estimate)", async () => {
    const body = completed();
    delete body.usage;
    const result = await provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal());
    expect(result.usage).toEqual({});
  });

  it("logs one provider_call line with ids, status and token counts only", async () => {
    await provider(fakeFetch(() => json(200, completed())).fetch).generate(request(), signal());
    expect(logger.info).toHaveBeenCalledWith(
      "media.provider_call",
      expect.objectContaining({
        provider: "gemini",
        model: "gemini-nano-banana-2.1",
        outcome: "ok",
        httpStatus: 200,
        status: "completed",
        providerRequestId: "v1_ChdTest-123",
        inputTokens: 410,
        imageTokens: 1120,
        thoughtTokens: 900,
        costUsdMicros: 40_965,
      }),
    );
    const text = logged();
    expect(text).not.toContain("PROMPT-ECHO");
    expect(text).not.toContain(DUMMY_KEY);
    expect(text).not.toContain(base64(IMAGE).slice(0, 40));
  });

  it("calls the provider exactly once (no retries in the adapter)", async () => {
    const { fetch, fn } = fakeFetch(() => json(503, { error: { code: "service_unavailable", message: SECRET_TEXT } }));
    await providerError(provider(fetch).generate(request(), signal()));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("cost (spec §3.3, integer micro-dollars)", () => {
  it("prices input at $1.50, image output at $30 and text and thinking at $7.50 per 1M tokens", () => {
    // 2K with 3 references: 2,000 text + 3 × 1,120 image input tokens; 1,680 image + 120 text output; 4,000 thinking.
    const usage = {
      total_input_tokens: 5_360,
      total_output_tokens: 1_800,
      total_thought_tokens: 4_000,
      output_tokens_by_modality: [
        { modality: "image", tokens: 1_680 },
        { modality: "text", tokens: 120 },
      ],
    };
    // 1.5·5,360 + 30·1,680 + 7.5·(120 + 4,000) = 8,040 + 50,400 + 30,900
    expect(geminiUsage(usage)).toMatchObject({ usage: { units: 1_680, costUsdMicros: 89_340 } });
  });

  it("prices all output at the image rate when the modality breakdown is missing (conservative)", () => {
    const usage = { total_input_tokens: 5_360, total_output_tokens: 1_800, total_thought_tokens: 4_000 };
    // 8,040 + 30·1,800 + 7.5·4,000
    expect(geminiUsage(usage).usage).toEqual({ units: 1_800, costUsdMicros: 92_040 });
    for (const breakdown of [[], [{ modality: "text", tokens: 1_800 }], [{ modality: "image", tokens: -1 }], [{ tokens: 5 }], "image", null]) {
      expect(geminiUsage({ ...usage, output_tokens_by_modality: breakdown }).usage, JSON.stringify(breakdown)).toEqual({
        units: 1_800,
        costUsdMicros: 92_040,
      });
    }
  });

  it("matches modalities case-insensitively and reads proto3 int64 strings", () => {
    const usage = {
      total_input_tokens: "1000",
      total_output_tokens: "1120",
      total_thought_tokens: "0",
      output_tokens_by_modality: [{ modality: "IMAGE", tokens: "1120" }],
    };
    // 1,500 + 33,600
    expect(geminiUsage(usage).usage).toEqual({ units: 1_120, costUsdMicros: 35_100 });
  });

  it("rounds up to a whole micro-dollar", () => {
    // 1.5·1 + 30·1 = 31.5 → 32
    expect(geminiUsage({ total_input_tokens: 1, total_output_tokens: 1 }).usage).toEqual({ units: 1, costUsdMicros: 32 });
  });

  it("treats missing thinking tokens as zero (proto3 omits zeros)", () => {
    expect(geminiUsage({ total_input_tokens: 2, total_output_tokens: 1_120, output_tokens_by_modality: [{ modality: "image", tokens: 1_120 }] }).usage).toEqual({
      units: 1_120,
      costUsdMicros: 33_603,
    });
  });

  it("returns no cost for missing or malformed usage", () => {
    for (const usage of [
      undefined,
      null,
      "lots",
      [],
      {},
      { total_input_tokens: 10 },
      { total_output_tokens: 10 },
      { total_input_tokens: -1, total_output_tokens: 10 },
      { total_input_tokens: 1.5, total_output_tokens: 10 },
      { total_input_tokens: "1e3", total_output_tokens: 10 },
      { total_input_tokens: 10, total_output_tokens: 10, total_thought_tokens: "many" },
      { total_input_tokens: Number.MAX_SAFE_INTEGER, total_output_tokens: 10 },
    ]) {
      expect(geminiUsage(usage).usage, JSON.stringify(usage)).toEqual({});
    }
  });
});

describe("estimateUsdMicros (spec §5)", () => {
  it("uses the token allowances, reference input tokens and the size's image tokens", () => {
    const image = provider(fakeFetch(() => json(200, completed())).fetch);
    // 1.5·2,000 + 30·1,120 + 7.5·4,000
    expect(image.estimateUsdMicros({ size: "1K", referenceImageCount: 0 })).toBe(66_600);
    // The spec's example: 2K, 3 refs: 1.5·5,360 + 30·1,680 + 7.5·4,000
    expect(image.estimateUsdMicros({ size: "2K", referenceImageCount: 3 })).toBe(88_440);
    expect(image.estimateUsdMicros({ size: "1K", referenceImageCount: 1 })).toBe(66_600 + 1_680);
  });

  it("follows configured allowances and never returns a non-positive or fractional estimate", () => {
    const image = provider(fakeFetch(() => json(200, completed())).fetch, { textTokensAllowance: 1, thoughtTokensAllowance: 1 });
    // ceil(1.5 + 33,600 + 7.5) = 33,609
    expect(image.estimateUsdMicros({ size: "1K", referenceImageCount: 0 })).toBe(33_609);
    for (const size of ["1K", "2K"] as const) {
      for (const referenceImageCount of [0, 1, 2, 3]) {
        const estimate = image.estimateUsdMicros({ size, referenceImageCount });
        expect(Number.isSafeInteger(estimate) && estimate > 0).toBe(true);
      }
    }
  });

  it("refuses inputs it can't price", () => {
    const image = provider(fakeFetch(() => json(200, completed())).fetch);
    expect(() => image.estimateUsdMicros({ size: "4K" as "1K", referenceImageCount: 0 })).toThrow(RangeError);
    for (const referenceImageCount of [-1, 5, 1.5, Number.NaN]) {
      expect(() => image.estimateUsdMicros({ size: "1K", referenceImageCount })).toThrow(RangeError);
    }
    // Four (three characters and a location) is priced, one input image's tokens more than three.
    expect(image.estimateUsdMicros({ size: "1K", referenceImageCount: 4 })).toBeGreaterThan(image.estimateUsdMicros({ size: "1K", referenceImageCount: 3 }));
  });
});

describe("HTTP errors (spec §4.2)", () => {
  type Row = [status: number, body: unknown, expected: MediaProviderErrorCode, alert: boolean];
  const interactions = (code: string) => ({ error: { code, message: `${SECRET_TEXT} AIza${"Q".repeat(35)}` } });
  const generateContent = (code: number, status: string, reason?: string) => ({
    error: {
      code,
      message: SECRET_TEXT,
      status,
      ...(reason ? { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com" }] } : {}),
    },
  });

  const rows: Row[] = [
    [400, interactions("invalid_request"), "INVALID_REQUEST", false],
    [400, interactions("parameter_unknown"), "INVALID_REQUEST", false],
    [400, interactions("failed_precondition"), "UNAVAILABLE", true],
    [401, interactions("authentication"), "UNAVAILABLE", true],
    [402, interactions("payment_required"), "UNAVAILABLE", true],
    [403, interactions("permission_denied"), "UNAVAILABLE", true],
    [404, interactions("model_not_found"), "UNAVAILABLE", true],
    [404, interactions("not_found"), "UNAVAILABLE", true],
    [408, interactions("request_timeout"), "TIMEOUT", false],
    [408, "", "TIMEOUT", false],
    [409, interactions("aborted"), "UNAVAILABLE", false],
    [409, interactions("already_exists"), "UNAVAILABLE", false],
    [416, interactions("out_of_range"), "INVALID_REQUEST", false],
    [429, interactions("rate_limit_exceeded"), "RATE_LIMITED", false],
    [429, interactions("too_many_requests"), "RATE_LIMITED", false],
    [429, interactions("quota_exceeded"), "RATE_LIMITED", true],
    [499, interactions("cancelled"), "AMBIGUOUS", false],
    [500, interactions("api_error"), "UNAVAILABLE", false],
    [501, interactions("unimplemented"), "INVALID_REQUEST", false],
    [503, interactions("service_unavailable"), "UNAVAILABLE", false],
    [504, interactions("deadline_exceeded"), "TIMEOUT", false],
    // No image: a content outcome the user's text can provoke (one call, counted, never retried).
    [500, interactions("no_image"), "CONTENT_REJECTED", false],
    [400, interactions("no_image"), "CONTENT_REJECTED", false],
    // Generation errors that aren't the user's content: bounded automatic retry.
    [400, interactions("malformed_function_call"), "UNAVAILABLE", false],
    [400, interactions("malformed_tool_call"), "UNAVAILABLE", false],
    [400, interactions("unexpected_tool_call"), "UNAVAILABLE", false],
    [400, interactions("too_many_tool_calls"), "UNAVAILABLE", false],
    [400, interactions("missing_thought_signature"), "UNAVAILABLE", false],
    // generateContent-shaped bodies (code is the HTTP number; status the canonical code).
    [400, generateContent(400, "INVALID_ARGUMENT"), "INVALID_REQUEST", false],
    [400, generateContent(400, "INVALID_ARGUMENT", "API_KEY_INVALID"), "UNAVAILABLE", true],
    [400, generateContent(400, "FAILED_PRECONDITION"), "UNAVAILABLE", true],
    [401, generateContent(401, "UNAUTHENTICATED"), "UNAVAILABLE", true],
    [402, generateContent(402, "RESOURCE_EXHAUSTED"), "UNAVAILABLE", true],
    [403, generateContent(403, "PERMISSION_DENIED"), "UNAVAILABLE", true],
    [404, generateContent(404, "NOT_FOUND"), "UNAVAILABLE", true],
    [429, generateContent(429, "RESOURCE_EXHAUSTED"), "RATE_LIMITED", false],
    [499, generateContent(499, "CANCELLED"), "AMBIGUOUS", false],
    [500, generateContent(500, "INTERNAL"), "UNAVAILABLE", false],
    [503, generateContent(503, "UNAVAILABLE"), "UNAVAILABLE", false],
    [504, generateContent(504, "DEADLINE_EXCEEDED"), "TIMEOUT", false],
    // Unlisted codes fall back to the HTTP status (Google's own fallback is the snake_case status name).
    [400, interactions("bad_request"), "INVALID_REQUEST", false],
    [401, interactions("unauthorized"), "UNAVAILABLE", true],
    [500, interactions("internal_server_error"), "UNAVAILABLE", false],
    [502, interactions("bad_gateway"), "UNAVAILABLE", false],
    [504, interactions("gateway_timeout"), "TIMEOUT", false],
    [413, interactions("payload_too_large"), "INVALID_REQUEST", false],
    [422, interactions("unprocessable_entity"), "INVALID_REQUEST", false],
  ];

  it.each(rows)("maps HTTP %i %j to %s", async (status, body, expected, alert) => {
    const response =
      typeof body === "string" ? new Response(body, { status }) : json(status, body);
    const error = await providerError(provider(fakeFetch(() => response).fetch).generate(request(), signal()));
    expect(error.code).toBe(expected);
    expect(alerts().length > 0, "ops alert").toBe(alert);
    if (alert) expect(alerts()[0][1]).toMatchObject({ provider: "gemini", httpStatus: status });
    expect(logger.warn).toHaveBeenCalledWith("media.provider_call", expect.objectContaining({ outcome: expected, httpStatus: status }));
    // Never the message, the prompt it may quote, or a key-like string it may echo.
    const everything = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)} ${logged()}`;
    expect(everything).not.toContain("PROMPT-ECHO");
    expect(everything).not.toContain("AIza");
    expect(error.cause).toBeUndefined();
  });

  it.each([...GEMINI_BLOCKED_CODES])("maps the blocked code %s to CONTENT_REJECTED on any status", async (code) => {
    for (const status of [400, 403, 500]) {
      const error = await providerError(provider(fakeFetch(() => json(status, interactions(code))).fetch).generate(request(), signal()));
      expect(error.code, `${status} ${code}`).toBe("CONTENT_REJECTED");
      expect(error.retryable).toBe(false);
    }
    expect(alerts()).toHaveLength(0);
  });

  it("reads URI-shaped codes by their last segment", async () => {
    for (const code of ["https://ai.google.dev/errors#image_safety", "type.googleapis.com/errors/prohibited_content", "SAFETY"]) {
      const error = await providerError(provider(fakeFetch(() => json(400, { error: { code } })).fetch).generate(request(), signal()));
      expect(error.code, code).toBe("CONTENT_REJECTED");
    }
  });

  it.each<[number, string, MediaProviderErrorCode]>([
    [429, "Too Many Requests", "RATE_LIMITED"],
    [400, "<html>Bad Request</html>", "INVALID_REQUEST"],
    [503, "<html>unavailable</html>", "UNAVAILABLE"],
    [502, "", "UNAVAILABLE"],
    [504, "upstream timeout", "TIMEOUT"],
    [404, "Not Found", "UNAVAILABLE"],
  ])("maps a non-JSON HTTP %i body by its status", async (status, body, expected) => {
    const error = await providerError(provider(fakeFetch(() => new Response(body, { status })).fetch).generate(request(), signal()));
    expect(error.code).toBe(expected);
  });

  it("keeps an id-shaped request id and drops anything else", async () => {
    const kept = await providerError(
      provider(fakeFetch(() => json(500, { id: "v1_abc-123", error: { code: "api_error" } })).fetch).generate(request(), signal()),
    );
    expect(kept.providerRequestId).toBe("v1_abc-123");
    const dropped = await providerError(
      provider(fakeFetch(() => json(500, { id: `${SECRET_TEXT}`, error: { code: "api_error" } })).fetch).generate(request(), signal()),
    );
    expect(dropped.providerRequestId).toBeUndefined();
    expect(logged()).not.toContain("PROMPT-ECHO");
  });

  it("maps a 499 to TIMEOUT when our own deadline fired, else AMBIGUOUS", () => {
    expect(mapGeminiHttpError(499, "cancelled", [], true)).toEqual({ code: "TIMEOUT" });
    expect(mapGeminiHttpError(499, "cancelled", [], false)).toEqual({ code: "AMBIGUOUS" });
    expect(mapGeminiHttpError(499, null, [], true)).toEqual({ code: "TIMEOUT" });
    expect(mapGeminiHttpError(499, null, [], false)).toEqual({ code: "AMBIGUOUS" });
  });
});

describe("refusals in both delivery forms (spec §8.2)", () => {
  it("HTTP error with a blocked code → CONTENT_REJECTED", async () => {
    const error = await providerError(
      provider(fakeFetch(() => json(400, { error: { code: "safety", message: SECRET_TEXT } })).fetch).generate(request(), signal()),
    );
    expect(error.code).toBe("CONTENT_REJECTED");
  });

  it("HTTP 200 with status failed and a blocked errors[] code → CONTENT_REJECTED", async () => {
    for (const code of ["image_safety", "https://ai.google.dev/gemini-api/docs/api-errors#prohibited_content", "content_blocked"]) {
      const body = { id: "v1_blocked", status: "failed", errors: [{ code: "quota_note", message: SECRET_TEXT }, { code, message: SECRET_TEXT }] };
      const error = await providerError(provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal()));
      expect(error.code, code).toBe("CONTENT_REJECTED");
      expect(error.providerRequestId).toBe("v1_blocked");
    }
    expect(logged()).not.toContain("PROMPT-ECHO");
  });

  it("HTTP 200 completed without an image block → CONTENT_REJECTED (a soft refusal the user can provoke), never a retried outage", async () => {
    const noImage = completed({ steps: [{ type: "model_output", content: [{ type: "text", text: SECRET_TEXT }] }] });
    const error = await providerError(provider(fakeFetch(() => json(200, noImage)).fetch).generate(request(), signal()));
    expect(error.code).toBe("CONTENT_REJECTED");
    expect(error.retryable).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith("media.provider_no_image", expect.objectContaining({ provider: "gemini" }));
    expect(logger.warn).toHaveBeenCalledWith("media.provider_call", expect.objectContaining({ outcome: "CONTENT_REJECTED", httpStatus: 200 }));

    const blocked = completed({ steps: [], errors: [{ code: "image_other" }] });
    expect((await providerError(provider(fakeFetch(() => json(200, blocked)).fetch).generate(request(), signal()))).code).toBe(
      "CONTENT_REJECTED",
    );
    // Only thought images: still no image.
    const thoughtOnly = completed({ steps: [{ type: "thought", summary: [{ type: "image", data: base64(IMAGE) }] }] });
    expect((await providerError(provider(fakeFetch(() => json(200, thoughtOnly)).fetch).generate(request(), signal()))).code).toBe(
      "CONTENT_REJECTED",
    );
    // No steps at all.
    expect((await providerError(provider(fakeFetch(() => json(200, completed({ steps: [] }))).fetch).generate(request(), signal()))).code).toBe(
      "CONTENT_REJECTED",
    );
    expect(logged()).not.toContain("PROMPT-ECHO");
  });

  it("HTTP 200 not completed with a no_image errors[] code → CONTENT_REJECTED; other codes stay UNAVAILABLE", async () => {
    for (const status of ["failed", "incomplete"]) {
      const body = { id: "v1_noimg", status, errors: [{ code: "no_image", message: SECRET_TEXT }] };
      const error = await providerError(provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal()));
      expect(error.code, status).toBe("CONTENT_REJECTED");
      expect(error.providerRequestId).toBe("v1_noimg");
    }
    const other = { id: "v1_other", status: "failed", errors: [{ code: "malformed_function_call" }] };
    expect((await providerError(provider(fakeFetch(() => json(200, other)).fetch).generate(request(), signal()))).code).toBe("UNAVAILABLE");
    expect(logged()).not.toContain("PROMPT-ECHO");
  });

  it.each(["failed", "incomplete", "cancelled", "in_progress", "queued", "requires_action", "COMPLETED", "done", undefined, 3])(
    "treats HTTP 200 with status %j (and an image) as UNAVAILABLE",
    async (status) => {
      const error = await providerError(provider(fakeFetch(() => json(200, completed({ status }))).fetch).generate(request(), signal()));
      expect(error.code).toBe("UNAVAILABLE");
    },
  );
});

describe("malformed success responses", () => {
  const withImage = (block: Record<string, unknown>) => completed({ steps: [{ type: "model_output", content: [{ type: "image", ...block }] }] });

  it.each<[string, Record<string, unknown>]>([
    ["a uri-only image", { mime_type: "image/jpeg", uri: "https://files.test/x.jpg" }],
    ["non-string data", { data: 12345 }],
    ["empty data", { data: "" }],
    ["base64 with invalid characters", { data: "AAAA!AAA" }],
    ["base64 of the wrong length", { data: "AAAAA" }],
    ["padding in the middle", { data: "AA==AAAA" }],
    ["three padding characters", { data: "A===" }],
    ["mixed standard and URL-safe alphabets", { data: "ab+_" }],
    ["whitespace in base64", { data: "AAAA AAA" }],
    ["line breaks in base64", { data: "AAAA\nAAA" }],
  ])("rejects %s as UNAVAILABLE", async (_, block) => {
    const error = await providerError(provider(fakeFetch(() => json(200, withImage(block))).fetch).generate(request(), signal()));
    expect(error.code).toBe("UNAVAILABLE");
  });

  it("rejects a decoded image larger than the image cap", async () => {
    const data = "A".repeat(Math.ceil((MEDIA_LIMITS.maxImageBytes + 1) / 3) * 4);
    const body = withImage({ data });
    expect(JSON.stringify(body).length).toBeLessThan(GEMINI_MAX_RESPONSE_BYTES);
    const error = await providerError(provider(fakeFetch(() => json(200, body)).fetch).generate(request(), signal()));
    expect(error.code).toBe("UNAVAILABLE");
  });

  it("accepts an image of exactly the image cap", async () => {
    const data = Buffer.alloc(MEDIA_LIMITS.maxImageBytes, 1).toString("base64");
    const result = await provider(fakeFetch(() => json(200, withImage({ data }))).fetch).generate(request(), signal());
    expect(result.bytes.byteLength).toBe(MEDIA_LIMITS.maxImageBytes);
  });

  it.each<[string, () => Response]>([
    ["non-JSON", () => new Response("<html>ok</html>", { status: 200 })],
    ["a JSON array", () => json(200, [completed()])],
    ["JSON null", () => json(200, null)],
    ["invalid UTF-8", () => new Response(Uint8Array.of(0x7b, 0xff, 0xfe, 0x7d), { status: 200 })],
    ["an empty body", () => new Response(null, { status: 200 })],
  ])("rejects %s as UNAVAILABLE", async (_, response) => {
    const error = await providerError(provider(fakeFetch(response).fetch).generate(request(), signal()));
    expect(error.code).toBe("UNAVAILABLE");
  });

  it("refuses a body over the read cap (declared or streamed) as UNAVAILABLE and logs provider_oversize", async () => {
    const declared = new Response("{}", { status: 200, headers: { "content-length": String(GEMINI_MAX_RESPONSE_BYTES + 1) } });
    expect((await providerError(provider(fakeFetch(() => declared).fetch).generate(request(), signal()))).code).toBe("UNAVAILABLE");

    const chunk = new Uint8Array(1024 * 1024).fill(0x41);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
        if (sent > GEMINI_MAX_RESPONSE_BYTES + chunk.byteLength) controller.close();
      },
    });
    const streamed = new Response(stream, { status: 200 });
    expect((await providerError(provider(fakeFetch(() => streamed).fetch).generate(request(), signal()))).code).toBe("UNAVAILABLE");
    expect(vi.mocked(logger.warn).mock.calls.filter(([event]) => event === "media.provider_oversize")).toHaveLength(2);
  });
});

describe("network failures and aborts", () => {
  const fetchFailed = (code?: string, depth = 1) => {
    let cause: unknown = code ? Object.assign(new Error(`connect ${code}`), { code }) : undefined;
    for (let i = 1; i < depth; i++) cause = new Error("wrapped", { cause });
    return new TypeError("fetch failed", cause === undefined ? undefined : { cause });
  };

  it.each<[string, Error, MediaProviderErrorCode]>([
    ["a DNS failure", fetchFailed("ENOTFOUND"), "UNAVAILABLE"],
    ["a temporary DNS failure", fetchFailed("EAI_AGAIN"), "UNAVAILABLE"],
    ["a refused connection (nested)", fetchFailed("ECONNREFUSED", 3), "UNAVAILABLE"],
    ["a connect timeout", fetchFailed("UND_ERR_CONNECT_TIMEOUT"), "UNAVAILABLE"],
    ["a TLS certificate failure", fetchFailed("CERT_HAS_EXPIRED"), "UNAVAILABLE"],
    ["a reset after sending", fetchFailed("ECONNRESET"), "AMBIGUOUS"],
    ["a socket error", fetchFailed("UND_ERR_SOCKET"), "AMBIGUOUS"],
    ["a headers timeout", fetchFailed("UND_ERR_HEADERS_TIMEOUT"), "AMBIGUOUS"],
    ["an unknown failure", fetchFailed(), "AMBIGUOUS"],
  ])("maps %s to %s", async (_, thrown, expected) => {
    const fetch = vi.fn(async () => {
      throw thrown;
    }) as unknown as typeof globalThis.fetch;
    const error = await providerError(provider(fetch).generate(request(), signal()));
    expect(error.code).toBe(expected);
    expect(error.cause).toBeUndefined();
  });

  it("maps a body cut off mid-read to AMBIGUOUS", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":"comp'));
        controller.error(new Error("socket hang up"));
      },
    });
    const error = await providerError(provider(fakeFetch(() => new Response(stream, { status: 200 })).fetch).generate(request(), signal()));
    expect(error.code).toBe("AMBIGUOUS");
  });

  it("rethrows an abort that happened before the call, without calling", async () => {
    const { fetch, fn } = fakeFetch(() => json(200, completed()));
    const controller = new AbortController();
    const reason = new DOMException("deadline", "TimeoutError");
    controller.abort(reason);
    expect(await rejection(provider(fetch).generate(request(), controller.signal))).toBe(reason);
    expect(fn).not.toHaveBeenCalled();
  });

  it("rethrows the abort during the call as is (the worker records TIMEOUT)", async () => {
    const controller = new AbortController();
    const abortError = new DOMException("This operation was aborted", "AbortError");
    const fetch = vi.fn(async () => {
      controller.abort();
      throw abortError;
    }) as unknown as typeof globalThis.fetch;
    const error = await rejection(provider(fetch).generate(request(), controller.signal));
    expect(error).toBe(abortError);
    expect(error).not.toBeInstanceOf(MediaProviderError);
  });

  it("rethrows an abort while the body is read, even on an error status", async () => {
    for (const status of [200, 499]) {
      const controller = new AbortController();
      const fetch = vi.fn(async () => {
        const response = json(status, status === 200 ? completed() : { error: { code: "cancelled" } });
        controller.abort();
        return response;
      }) as unknown as typeof globalThis.fetch;
      const error = await rejection(provider(fetch).generate(request(), controller.signal));
      expect(error, String(status)).not.toBeInstanceOf(MediaProviderError);
      expect(controller.signal.aborted).toBe(true);
    }
  });
});

describe("secrecy", () => {
  it("never puts response text, the prompt or the key in errors or logs", async () => {
    const responses: Response[] = [
      json(400, { error: { code: "safety", message: SECRET_TEXT } }),
      json(401, { error: { code: "authentication", message: `${SECRET_TEXT} ${DUMMY_KEY}` } }),
      json(200, { status: "failed", errors: [{ code: "image_safety", message: SECRET_TEXT }] }),
      json(200, completed({ steps: [{ type: "model_output", content: [{ type: "text", text: SECRET_TEXT }] }] })),
      new Response(`not json ${SECRET_TEXT}`, { status: 200 }),
      new Response(`{"broken": "${SECRET_TEXT}`, { status: 500 }),
    ];
    const errors: unknown[] = [];
    for (const response of responses) {
      errors.push(await rejection(provider(fakeFetch(() => response).fetch).generate(request(), signal())));
    }
    await provider(fakeFetch(() => json(200, completed())).fetch).generate(request(), signal());
    const everything = JSON.stringify([
      errors.map((error) => [String(error), (error as Error).stack, JSON.stringify(error), String((error as Error).cause)]),
      logged(),
    ]);
    expect(everything).not.toContain("PROMPT-ECHO");
    expect(everything).not.toContain("Lin Yue");
    expect(everything).not.toContain(DUMMY_KEY);
  });
});
