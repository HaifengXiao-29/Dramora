import "server-only";

import { MEDIA_ASPECT, MEDIA_LIMITS, MEDIA_MIME } from "@/lib/config/media";
import { logger } from "@/lib/logger";
import {
  MediaProviderError,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProvider,
  type ImageSize,
  type MediaProviderErrorCode,
  type MediaUsage,
} from "@/lib/media/providers/types";
import { isMediaValidationError, readCapped } from "@/lib/media/validate";

/**
 * Google Gemini image adapter (M11 P1.2, decision D-1): `gemini-nano-banana-2.1`
 * through the Interactions API. Request, response and error facts follow
 * docs/milestones/M11-decision-record.md §3 and the P1.2 Gemini spec §8
 * (official pages read 2026-10-11).
 *
 *   POST {baseUrl}/v1beta/interactions   one synchronous call per job, never retried here
 *   x-goog-api-key: <key>                the key only in this header, never in a URL
 *   { store: false, … }                  every request opts out of server-side storage
 *
 * Settings (key, base URL, thinking level, token allowances) are read only in
 * lib/media/config.ts and passed in. Everything the API returns is untrusted:
 * the body is read with a byte cap, the image is strict base64 and the file
 * itself is validated by the worker (validateImage). Response text (messages,
 * text blocks, thought summaries) never reaches an error or a log line: only
 * the HTTP status, normalized error codes, the interaction id and token counts.
 */

export const GEMINI_PROVIDER_NAME = "gemini";
export const GEMINI_IMAGE_MODEL = "gemini-nano-banana-2.1";
/** The price table below (ai.google.dev/gemini-api/docs/pricing, page dated 2026-10-09). */
export const GEMINI_PRICE_VERSION = "gemini-pricing-2026-10-09";
export const GEMINI_INTERACTIONS_PATH = "/v1beta/interactions";

/** Thinking levels the model supports ("low" exists in the API enum but not for this model: never sent). */
export const GEMINI_THINKING_LEVELS = ["minimal", "medium", "high"] as const;
export type GeminiThinkingLevel = (typeof GEMINI_THINKING_LEVELS)[number];

/**
 * Approved references per call: this product's limit (MEDIA_LIMITS.maxReferenceImages — up to 3 characters and a
 * location); the model takes up to 14 and keeps up to 4 characters consistent (documented; the paid test checks it).
 */
export const GEMINI_MAX_REFERENCE_IMAGES = MEDIA_LIMITS.maxReferenceImages;
/** Largest reference file sent inline (a design limit; the per-image limit isn't documented for this API). */
export const GEMINI_MAX_REFERENCE_BYTES = 7_000_000;
/** Largest serialized request body (the documented 20 MB inline-request limit, read as decimal). */
export const GEMINI_MAX_REQUEST_BYTES = 20_000_000;
/** Largest response body read: base64 of the largest accepted image plus 1 MiB for the JSON around it. */
export const GEMINI_MAX_RESPONSE_BYTES = Math.ceil(MEDIA_LIMITS.maxImageBytes / 3) * 4 + 1024 * 1024;

/** Output tokens of one 9:16 image per size, and input tokens per reference image. */
export const GEMINI_OUTPUT_IMAGE_TOKENS: Readonly<Record<ImageSize, number>> = Object.freeze({ "1K": 1_120, "2K": 1_680 });
export const GEMINI_INPUT_IMAGE_TOKENS = 1_120;

/** Estimate defaults until staging measures them: prompt tokens and thinking tokens per call. */
export const GEMINI_DEFAULT_TEXT_TOKENS_ALLOWANCE = 2_000;
export const GEMINI_DEFAULT_THOUGHT_TOKENS_ALLOWANCE = 4_000;

/**
 * Paid Standard prices in micro-dollars per token, doubled so the math stays
 * in integers: input $1.50 / 1M (text and images), image output $30 / 1M,
 * text and thinking output $7.50 / 1M. Cost = ceil(sum / 2).
 */
const DOUBLED_MICROS_PER_TOKEN = { input: 3, image: 60, text: 15 } as const;

/** Error codes of a blocked generation (Interactions API errors page): the content, never retried. */
export const GEMINI_BLOCKED_CODES: ReadonlySet<string> = new Set([
  "safety",
  "recitation",
  "language",
  "prohibited_content",
  "spii",
  "blocklist",
  "image_safety",
  "image_prohibited_content",
  "image_recitation",
  "image_other",
  "content_blocked",
]);

/**
 * The model answered without an image (the `no_image` code, or a completed
 * answer whose output steps hold no image block): usually a soft refusal of
 * what the user described, and something the user's own text can provoke at
 * will. A content outcome like a block (CONTENT_REJECTED → REFUSED): one call,
 * never retried, counted toward the failure budget — never UNAVAILABLE, whose
 * bounded retry would make up to submitMaxAttempts billed calls per job
 * without using the failure budget (P1.4 review).
 */
export const GEMINI_NO_IMAGE_CODE = "no_image";

/** Generation errors that aren't the user's content: a bounded automatic retry (UNAVAILABLE). */
const GENERATION_ERROR_CODES: ReadonlySet<string> = new Set([
  "malformed_function_call",
  "malformed_tool_call",
  "unexpected_tool_call",
  "too_many_tool_calls",
  "missing_thought_signature",
]);

const INTERACTION_STATUSES: ReadonlySet<string> = new Set([
  "in_progress",
  "requires_action",
  "completed",
  "failed",
  "cancelled",
  "incomplete",
  "queued",
]);

/** The same shape types.ts keeps for provider request ids. */
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** A normalized error code we are willing to log (never free text). */
const SAFE_CODE = /^[a-z0-9_]{1,64}$/;
/** Header-safe key characters (printable ASCII, no spaces). */
const KEY_CHARS = /^[\x21-\x7e]+$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const BASE64_URL = /^[A-Za-z0-9_-]*={0,2}$/;
const DIGITS = /^\d{1,15}$/;
const MAX_ALLOWANCE = 1_000_000;

/** Connection failures before the request could be sent (DNS, TCP connect, TLS handshake). */
const BEFORE_SEND_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "EAI_NONAME",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

type ReferenceMime = typeof MEDIA_MIME.png | typeof MEDIA_MIME.jpeg;

/** The Interactions request body; built only by buildGeminiInteractionBody. */
export type GeminiInteractionBody = {
  model: typeof GEMINI_IMAGE_MODEL;
  store: false;
  input: ({ type: "text"; text: string } | { type: "image"; mime_type: ReferenceMime; data: string })[];
  response_format: { type: "image"; mime_type: "image/jpeg"; aspect_ratio: typeof MEDIA_ASPECT; image_size: ImageSize };
  generation_config: { thinking_level: GeminiThinkingLevel };
};

export type GeminiImageProviderOptions = {
  apiKey: string;
  fetch: typeof fetch;
  /** e.g. https://generativelanguage.googleapis.com (https only; the path is appended). */
  baseUrl: string;
  thinkingLevel: GeminiThinkingLevel;
  /** Prompt tokens assumed by estimateUsdMicros (default 2,000). */
  textTokensAllowance?: number;
  /** Thinking tokens assumed by estimateUsdMicros (default 4,000). */
  thoughtTokensAllowance?: number;
};

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isImageSize(value: unknown): value is ImageSize {
  return typeof value === "string" && Object.hasOwn(GEMINI_OUTPUT_IMAGE_TOKENS, value);
}

function isReferenceMime(value: unknown): value is ReferenceMime {
  return value === MEDIA_MIME.png || value === MEDIA_MIME.jpeg;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function invalidRequest(): MediaProviderError {
  return new MediaProviderError("INVALID_REQUEST");
}

/** Checks a request before anything is sent (nothing is spent on a refusal). */
function checkRequest(request: ImageGenerationRequest): void {
  if (!isImageSize(request.size)) throw invalidRequest();
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") throw invalidRequest();
  const references = request.referenceImages;
  if (!Array.isArray(references) || references.length > GEMINI_MAX_REFERENCE_IMAGES) throw invalidRequest();
  for (const reference of references) {
    if (!isReferenceMime(reference?.mime) || !(reference.bytes instanceof Uint8Array)) throw invalidRequest();
    if (reference.bytes.byteLength === 0 || reference.bytes.byteLength > GEMINI_MAX_REFERENCE_BYTES) throw invalidRequest();
  }
}

/**
 * The request body (pure): model, `store: false`, the prompt as the first
 * input block followed by the reference images, a 9:16 JPEG of the given
 * size, and the configured thinking level. Nothing else is ever sent — no
 * tools, safety settings, previous interaction, background, streaming,
 * token limit, sampling parameters, service tier or system instruction.
 */
export function buildGeminiInteractionBody(request: ImageGenerationRequest, thinkingLevel: GeminiThinkingLevel): GeminiInteractionBody {
  return {
    model: GEMINI_IMAGE_MODEL,
    store: false,
    input: [
      { type: "text", text: request.prompt },
      ...request.referenceImages.map((reference) => ({
        type: "image" as const,
        mime_type: reference.mime as ReferenceMime,
        data: toBase64(reference.bytes),
      })),
    ],
    response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: MEDIA_ASPECT, image_size: request.size },
    generation_config: { thinking_level: thinkingLevel },
  };
}

/** A non-negative integer token count (a number, or a digit string as proto3 JSON writes int64). */
function tokenCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === "string" && DIGITS.test(value)) return Number(value);
  return null;
}

/** Image output tokens from the modality breakdown, or null when it is missing, malformed or has no image entry. */
function imageTokensOf(breakdown: unknown): number | null {
  if (!Array.isArray(breakdown)) return null;
  let sum = 0;
  let sawImage = false;
  for (const entry of breakdown) {
    if (!isObject(entry) || typeof entry.modality !== "string") return null;
    const tokens = tokenCount(entry.tokens);
    if (tokens === null) return null;
    if (entry.modality.toLowerCase() === "image") {
      sawImage = true;
      sum += tokens;
    }
  }
  return sawImage && Number.isSafeInteger(sum) ? sum : null;
}

type UsageReport = { usage: MediaUsage; inputTokens?: number; imageTokens?: number; thoughtTokens?: number };

/**
 * The call's cost from `usage`, in integer micro-dollars:
 *   image = image output tokens (breakdown missing → all output at the image rate)
 *   text  = max(0, total_output_tokens − image)
 *   cost  = ceil(1.5·total_input_tokens + 30·image + 7.5·(text + total_thought_tokens))
 * Missing or malformed usage → `{}` (the worker then counts the estimate).
 */
export function geminiUsage(raw: unknown): UsageReport {
  if (!isObject(raw)) return { usage: {} };
  const inputTokens = tokenCount(raw.total_input_tokens);
  const outputTokens = tokenCount(raw.total_output_tokens);
  // proto3 JSON omits zero values: no thinking field means no thinking tokens.
  const thoughtTokens = raw.total_thought_tokens === undefined ? 0 : tokenCount(raw.total_thought_tokens);
  if (inputTokens === null || outputTokens === null || thoughtTokens === null) return { usage: {} };
  const imageTokens = imageTokensOf(raw.output_tokens_by_modality) ?? outputTokens;
  const textTokens = Math.max(0, outputTokens - imageTokens);
  const doubled =
    DOUBLED_MICROS_PER_TOKEN.input * inputTokens +
    DOUBLED_MICROS_PER_TOKEN.image * imageTokens +
    DOUBLED_MICROS_PER_TOKEN.text * (textTokens + thoughtTokens);
  if (!Number.isSafeInteger(doubled)) return { usage: {} };
  return { usage: { units: imageTokens, costUsdMicros: Math.ceil(doubled / 2) }, inputTokens, imageTokens, thoughtTokens };
}

/** An error code reduced to its last URI segment, lower-cased; null when absent or not code-shaped. */
function normalizeCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const segment = value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("#")) + 1).toLowerCase();
  return SAFE_CODE.test(segment) ? segment : null;
}

function codesOf(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((entry) => {
    const code = isObject(entry) ? normalizeCode(entry.code) : null;
    return code ? [code] : [];
  });
}

/** `error.code` (Interactions: a string) or `error.status` (generateContent: code is the HTTP number). */
function errorCodeOf(body: JsonObject | null): string | null {
  const error = body && isObject(body.error) ? body.error : null;
  if (!error) return null;
  return normalizeCode(error.code) ?? normalizeCode(error.status);
}

/** generateContent ErrorInfo reasons (e.g. API_KEY_INVALID), upper-case codes only. */
function errorReasonsOf(body: JsonObject | null): string[] {
  const error = body && isObject(body.error) ? body.error : null;
  if (!error || !Array.isArray(error.details)) return [];
  return error.details.flatMap((detail) =>
    isObject(detail) && typeof detail.reason === "string" && /^[A-Z_]{1,64}$/.test(detail.reason) ? [detail.reason] : [],
  );
}

type Mapped = { code: MediaProviderErrorCode; alert?: boolean };

/**
 * An HTTP error → our code (spec §4.2). A known error code decides first
 * (blocked content and no_image, generation errors, then the Interactions and
 * generateContent codes); otherwise the HTTP status does. `alert` marks
 * account problems (key, billing, quota, model access) for an ops alert: they
 * are ours, not the user's.
 */
export function mapGeminiHttpError(httpStatus: number, code: string | null, reasons: readonly string[], aborted: boolean): Mapped {
  if (code !== null && GEMINI_BLOCKED_CODES.has(code)) return { code: "CONTENT_REJECTED" };
  if (code === GEMINI_NO_IMAGE_CODE) return { code: "CONTENT_REJECTED" };
  if (code !== null && GENERATION_ERROR_CODES.has(code)) return { code: "UNAVAILABLE" };
  if (reasons.includes("API_KEY_INVALID")) return { code: "UNAVAILABLE", alert: true };
  switch (code) {
    case "invalid_request":
    case "parameter_unknown":
    case "invalid_argument":
    case "out_of_range":
    case "unimplemented":
      return { code: "INVALID_REQUEST" };
    case "failed_precondition":
    case "authentication":
    case "unauthenticated":
    case "payment_required":
    case "permission_denied":
    case "model_not_found":
    case "not_found":
      return { code: "UNAVAILABLE", alert: true };
    case "aborted":
    case "already_exists":
    case "api_error":
    case "internal":
    case "service_unavailable":
    case "unavailable":
      return { code: "UNAVAILABLE" };
    case "rate_limit_exceeded":
    case "too_many_requests":
      return { code: "RATE_LIMITED" };
    case "quota_exceeded":
      return { code: "RATE_LIMITED", alert: true };
    case "resource_exhausted":
      // generateContent: 402 = prepaid credit used up; 429 = a rate or spend limit.
      return httpStatus === 402 ? { code: "UNAVAILABLE", alert: true } : { code: "RATE_LIMITED" };
    case "cancelled":
      return { code: aborted ? "TIMEOUT" : "AMBIGUOUS" };
    case "deadline_exceeded":
      return { code: "TIMEOUT" };
  }
  switch (httpStatus) {
    case 400:
    case 416:
    case 501:
      return { code: "INVALID_REQUEST" };
    case 401:
    case 402:
    case 403:
    case 404:
      return { code: "UNAVAILABLE", alert: true };
    case 408:
    case 504:
      return { code: "TIMEOUT" };
    case 409:
    case 500:
    case 503:
      return { code: "UNAVAILABLE" };
    case 429:
      return { code: "RATE_LIMITED" };
    case 499:
      return { code: aborted ? "TIMEOUT" : "AMBIGUOUS" };
  }
  return { code: httpStatus >= 400 && httpStatus < 500 ? "INVALID_REQUEST" : "UNAVAILABLE" };
}

/** True when a fetch failure happened before the request was sent (DNS, connect, TLS): nothing can have been billed. */
function failedBeforeSend(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && BEFORE_SEND_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Strict base64 (standard or URL-safe alphabet, padded to a multiple of 4), or null; never decodes more than `maxBytes`. */
function decodeBase64(data: string, maxBytes: number): Uint8Array | null {
  if (data.length === 0 || data.length % 4 !== 0) return null;
  if (!BASE64.test(data) && !BASE64_URL.test(data)) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const expected = (data.length / 4) * 3 - padding;
  if (expected <= 0 || expected > maxBytes) return null;
  const decoded = Buffer.from(data, "base64");
  if (decoded.byteLength !== expected) return null;
  return new Uint8Array(decoded);
}

function parseJson(bytes: Uint8Array): JsonObject | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return isObject(value) ? value : null;
  } catch {
    // Never keep the parser's message: it quotes the response.
    return null;
  }
}

function safeId(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_ID.test(value) ? value : undefined;
}

function checkOptions(options: GeminiImageProviderOptions): { endpoint: string; text: number; thought: number } {
  if (typeof options.apiKey !== "string" || !KEY_CHARS.test(options.apiKey)) throw new TypeError("Gemini: invalid API key");
  if (typeof options.fetch !== "function") throw new TypeError("Gemini: fetch is required");
  if (!(GEMINI_THINKING_LEVELS as readonly string[]).includes(options.thinkingLevel)) throw new RangeError("Gemini: invalid thinking level");
  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new TypeError("Gemini: invalid base URL");
  }
  if (base.protocol !== "https:" || base.search || base.hash || base.username || base.password) {
    throw new TypeError("Gemini: the base URL must be a plain https URL");
  }
  const allowance = (value: number | undefined, fallback: number) => {
    const chosen = value ?? fallback;
    if (!Number.isSafeInteger(chosen) || chosen < 0 || chosen > MAX_ALLOWANCE) throw new RangeError("Gemini: invalid token allowance");
    return chosen;
  };
  return {
    endpoint: `${base.origin}${base.pathname.replace(/\/+$/, "")}${GEMINI_INTERACTIONS_PATH}`,
    text: allowance(options.textTokensAllowance, GEMINI_DEFAULT_TEXT_TOKENS_ALLOWANCE),
    thought: allowance(options.thoughtTokensAllowance, GEMINI_DEFAULT_THOUGHT_TOKENS_ALLOWANCE),
  };
}

type CallLog = {
  outcome: "ok" | MediaProviderErrorCode;
  httpStatus: number | null;
  status?: string;
  errorCode?: string;
  providerRequestId?: string;
  network?: "before_send" | "after_send";
  inputTokens?: number;
  imageTokens?: number;
  thoughtTokens?: number;
  costUsdMicros?: number;
};

/** Gemini `gemini-nano-banana-2.1` image generation behind the ImageProvider interface. */
export function createGeminiImageProvider(options: GeminiImageProviderOptions): ImageProvider {
  const { endpoint, text: textAllowance, thought: thoughtAllowance } = checkOptions(options);
  const { apiKey, thinkingLevel } = options;
  const fetchImpl = options.fetch;

  function logCall(started: number, entry: CallLog): void {
    const fields = { provider: GEMINI_PROVIDER_NAME, model: GEMINI_IMAGE_MODEL, durationMs: Date.now() - started, ...entry };
    if (entry.outcome === "ok") logger.info("media.provider_call", fields);
    else logger.warn("media.provider_call", fields);
  }

  /** Records the failure (codes and ids only) and returns the error to throw. */
  function failure(started: number, code: MediaProviderErrorCode, entry: Omit<CallLog, "outcome">): MediaProviderError {
    logCall(started, { outcome: code, ...entry });
    return new MediaProviderError(code, { providerRequestId: entry.providerRequestId });
  }

  return {
    name: GEMINI_PROVIDER_NAME,
    model: GEMINI_IMAGE_MODEL,
    priceVersion: GEMINI_PRICE_VERSION,

    estimateUsdMicros({ size, referenceImageCount }) {
      if (!isImageSize(size)) throw new RangeError("Gemini: unknown image size");
      if (!Number.isSafeInteger(referenceImageCount) || referenceImageCount < 0 || referenceImageCount > GEMINI_MAX_REFERENCE_IMAGES) {
        throw new RangeError("Gemini: invalid reference image count");
      }
      const inputTokens = textAllowance + GEMINI_INPUT_IMAGE_TOKENS * referenceImageCount;
      const doubled =
        DOUBLED_MICROS_PER_TOKEN.input * inputTokens +
        DOUBLED_MICROS_PER_TOKEN.image * GEMINI_OUTPUT_IMAGE_TOKENS[size] +
        DOUBLED_MICROS_PER_TOKEN.text * thoughtAllowance;
      return Math.ceil(doubled / 2);
    },

    async generate(request: ImageGenerationRequest, signal: AbortSignal): Promise<ImageGenerationResult> {
      checkRequest(request);
      const body = JSON.stringify(buildGeminiInteractionBody(request, thinkingLevel));
      if (Buffer.byteLength(body, "utf8") > GEMINI_MAX_REQUEST_BYTES) throw invalidRequest();
      signal.throwIfAborted();

      const started = Date.now();
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          signal,
          redirect: "error",
          cache: "no-store",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body,
        });
      } catch (error) {
        // Our deadline: the worker records TIMEOUT.
        if (signal.aborted) throw error;
        const beforeSend = failedBeforeSend(error);
        throw failure(started, beforeSend ? "UNAVAILABLE" : "AMBIGUOUS", {
          httpStatus: null,
          network: beforeSend ? "before_send" : "after_send",
        });
      }

      const httpStatus = response.status;
      let bytes: Uint8Array;
      try {
        bytes = await readCapped(response, GEMINI_MAX_RESPONSE_BYTES, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        if (isMediaValidationError(error) && error.reason === "too_large") {
          logger.warn("media.provider_oversize", { provider: GEMINI_PROVIDER_NAME, httpStatus });
          throw failure(started, "UNAVAILABLE", { httpStatus });
        }
        // The answer was cut off after the provider took the request.
        throw failure(started, "AMBIGUOUS", { httpStatus, network: "after_send" });
      }
      const parsed = parseJson(bytes);

      if (!response.ok) {
        const errorCode = errorCodeOf(parsed);
        const mapped = mapGeminiHttpError(httpStatus, errorCode, errorReasonsOf(parsed), signal.aborted);
        const providerRequestId = safeId(parsed?.id);
        if (mapped.alert) {
          logger.error("media.provider_alert", { provider: GEMINI_PROVIDER_NAME, httpStatus, errorCode: errorCode ?? undefined });
        }
        throw failure(started, mapped.code, { httpStatus, errorCode: errorCode ?? undefined, providerRequestId });
      }

      if (!parsed) throw failure(started, "UNAVAILABLE", { httpStatus });
      // store:false: the interaction can't be fetched again, the id only correlates logs.
      const providerRequestId = safeId(parsed.id);
      const status = typeof parsed.status === "string" && INTERACTION_STATUSES.has(parsed.status) ? parsed.status : "unrecognized";
      const errorCodes = codesOf(parsed.errors);
      const blockedCode = errorCodes.find((code) => GEMINI_BLOCKED_CODES.has(code));
      const noImage = errorCodes.includes(GEMINI_NO_IMAGE_CODE);
      const errorCode = blockedCode ?? (noImage ? GEMINI_NO_IMAGE_CODE : errorCodes[0]);
      const context = { httpStatus, status, providerRequestId, errorCode };

      if (parsed.status !== "completed") {
        throw failure(started, blockedCode || noImage ? "CONTENT_REJECTED" : "UNAVAILABLE", context);
      }

      // Only the model's output steps: thought steps (interim images, summaries) and text blocks are ignored.
      const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
      const images = steps
        .filter((step): step is JsonObject => isObject(step) && step.type === "model_output")
        .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
        .filter((block): block is JsonObject => isObject(block) && block.type === "image");
      if (images.length === 0) {
        // Blocked, or answered without an image (text only, thought images only): a content outcome either way.
        if (!blockedCode) logger.warn("media.provider_no_image", { provider: GEMINI_PROVIDER_NAME, providerRequestId });
        throw failure(started, "CONTENT_REJECTED", context);
      }

      // The last image block, like the SDK's output_image.
      const image = images[images.length - 1];
      const decoded = typeof image.data === "string" ? decodeBase64(image.data, MEDIA_LIMITS.maxImageBytes) : null;
      if (!decoded) throw failure(started, "UNAVAILABLE", context);

      const report = geminiUsage(parsed.usage);
      logCall(started, {
        outcome: "ok",
        httpStatus,
        status,
        providerRequestId,
        inputTokens: report.inputTokens,
        imageTokens: report.imageTokens,
        thoughtTokens: report.thoughtTokens,
        costUsdMicros: report.usage.costUsdMicros,
      });
      // The file's type, signature and size are checked by the worker (validateImage).
      return { bytes: decoded, mime: typeof image.mime_type === "string" ? image.mime_type : MEDIA_MIME.jpeg, usage: report.usage };
    },
  };
}
