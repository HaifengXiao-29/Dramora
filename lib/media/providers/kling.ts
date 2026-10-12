import "server-only";

import { logger } from "@/lib/logger";
import {
  MediaProviderError,
  type MediaProviderErrorCode,
  type MediaUsage,
  type VideoAudio,
  type VideoProvider,
  type VideoSubmitRequest,
  type VideoTaskStatus,
} from "@/lib/media/providers/types";
import { isMediaValidationError, readCapped } from "@/lib/media/validate";

/**
 * Kling 3.0 Omni image-to-video adapter (M11 P1.3, decision D-1): the shot's
 * approved keyframe is the clip's `first_frame`. Request, response and error
 * facts follow docs/milestones/M11-decision-record.md and the P1.3 Kling spec
 * §10 (official pages read 2026-10-11; nothing here has been verified against
 * the real API — the paid spike closes the gaps, see the decision record).
 *
 *   POST {base}/omni-video/kling-3.0-omni      create (never retried here)
 *   GET  {base}/tasks?task_ids=<id>            status
 *   GET  {base}/tasks?external_task_ids=<job>  lookup by our job id
 *   Authorization: Bearer <API key>
 *
 * The key (and the optional callback URL) are read only in lib/media/config.ts
 * and passed in. Kling has no cancel endpoint, and a same-id resubmit isn't
 * known to be safe (duplicate external ids and lookup consistency are
 * undocumented), so `supportsSameIdResubmit` is false: the worker never
 * resubmits a Kling clip.
 *
 * Everything the API returns is untrusted: bodies are read with a byte cap,
 * ids must look like ids, result URLs must be https (the worker fetches them
 * only from the allow-listed hosts), and the free-text `message` field is
 * never read, logged or thrown — only HTTP statuses, integer error codes and
 * request ids reach a log line.
 */

export const KLING_PROVIDER_NAME = "kling";
/** The new-API path segment (the capability map's model id is "kling-v3-omni"). */
export const KLING_MODEL = "kling-3.0-omni";
export const KLING_BASE_URL = "https://api-singapore.klingai.com";
export const KLING_CREATE_PATH = "/omni-video/kling-3.0-omni";
export const KLING_TASKS_PATH = "/tasks";
/** The price pages (pricing/base/video, dev/pricing) as read on 2026-10-11 (they carry no date). */
export const KLING_PRICE_VERSION = "kling-pricing-2026-10-11";
/** settings.duration accepts whole seconds 3–15. */
export const KLING_DURATIONS: readonly number[] = Object.freeze([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
/** Units per second at 720p, in thousandths: 0.8 with native audio, 0.6 silent (no video input). */
export const KLING_MILLI_UNITS_PER_SECOND_720P: Readonly<Record<VideoAudio, number>> = Object.freeze({ native: 800, off: 600 });
/** One unit at the list price ($0.14) — the highest documented price per unit, so caps reserve conservatively. */
export const KLING_UNIT_PRICE_USD_MICROS = 140_000;
/** The prompt's documented limit, counted in code points (the product's own limit, 2,000, is stricter). */
export const KLING_PROMPT_MAX_CHARS = 3_072;
/** Our caps on response bodies. */
export const KLING_MAX_CREATE_RESPONSE_BYTES = 64 * 1024;
export const KLING_MAX_QUERY_RESPONSE_BYTES = 256 * 1024;
/** Our cap on the API key (its format isn't documented): printable ASCII without whitespace. */
export const KLING_MAX_API_KEY_CHARS = 512;

/** Task ids, request ids: an id, never free text. */
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = new RegExp(`^[\\x21-\\x7e]{1,${KLING_MAX_API_KEY_CHARS}}$`);
/** A billing amount: a plain decimal (no sign, exponent or separators), at most six decimals. */
const AMOUNT = /^(\d{1,9})(?:\.(\d{1,6}))?$/;
/** Exact decimal arithmetic in millionths (BigInt, no floating point). */
const ZERO = BigInt(0);
const MILLION = BigInt(1_000_000);
const UNIT_PRICE = BigInt(KLING_UNIT_PRICE_USD_MICROS);

/** Connection failures before the request could be sent (DNS, TCP connect, TLS handshake): nothing reached Kling. */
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

export type KlingVideoProviderOptions = {
  apiKey: string;
  fetch: typeof fetch;
  /**
   * Where Kling sends task-status callbacks (options.callback_url), or
   * null / absent for none (polling only). lib/media/config.ts passes it only
   * when KLING_WEBHOOK_SECRET is configured and the app URL is a public https
   * origin: without a secret Kling sends unsigned callbacks, which the
   * callback route refuses.
   */
  callbackUrl?: string | null;
};

/** The create request's body; built only by buildKlingCreateBody. */
export type KlingCreateBody = {
  contents: [{ type: "prompt"; text: string }, { type: "first_frame"; url: string }];
  settings: { resolution: "720p"; duration: number; audio: VideoAudio; multi_shot: false; aspect_ratio: "9:16" };
  options: { external_task_id: string; watermark_info: { enabled: false }; callback_url?: string };
};

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidRequest(): MediaProviderError {
  return new MediaProviderError("INVALID_REQUEST");
}

function isAudio(value: unknown): value is VideoAudio {
  return value === "native" || value === "off";
}

function isDuration(value: unknown): value is number {
  return typeof value === "number" && KLING_DURATIONS.includes(value);
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/**
 * The create body (pure, spec §10.2): the prompt and the first frame, 720p,
 * the requested duration and audio, one shot (multi_shot defaults to true),
 * 9:16, our job id as the external task id, no watermark — and the callback
 * URL only when one is configured. Nothing else is ever sent (no refer_image,
 * element, last_frame or first_frame id).
 */
export function buildKlingCreateBody(request: VideoSubmitRequest, callbackUrl: string | null): KlingCreateBody {
  return {
    contents: [
      { type: "prompt", text: request.prompt },
      { type: "first_frame", url: request.firstFrameUrl },
    ],
    settings: {
      resolution: "720p",
      duration: request.durationSeconds,
      audio: request.audio,
      multi_shot: false,
      aspect_ratio: "9:16",
    },
    options: {
      external_task_id: request.jobId.toLowerCase(),
      watermark_info: { enabled: false },
      ...(callbackUrl ? { callback_url: callbackUrl } : {}),
    },
  };
}

/** Checks a submit before anything is sent (nothing is spent on a refusal); returns the lower-cased job id. */
function checkSubmit(request: VideoSubmitRequest): string {
  if (typeof request.jobId !== "string" || !UUID.test(request.jobId)) throw invalidRequest();
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") throw invalidRequest();
  if ([...request.prompt].length > KLING_PROMPT_MAX_CHARS) throw invalidRequest();
  if (typeof request.firstFrameUrl !== "string" || !isHttpsUrl(request.firstFrameUrl)) throw invalidRequest();
  if (!isDuration(request.durationSeconds)) throw invalidRequest();
  if (!isAudio(request.audio)) throw invalidRequest();
  return request.jobId.toLowerCase();
}

type Operation = "submit" | "query";
type Mapped = { code: MediaProviderErrorCode; alert: boolean };

/**
 * A failed call → our code (spec §10.3). The integer `code` in the body
 * decides when Kling documents it; otherwise the HTTP status does (1100–1102
 * share HTTP 429 with rate limiting, so a status alone never means "rate
 * limited" when a code says otherwise). `alert` marks account problems (key,
 * billing, access, IP allow-list, policy): ops alerts, not the user's error.
 * On submit, a server error after the request was sent may still have
 * created a task (AMBIGUOUS: the worker reconciles); a query just failed.
 */
export function mapKlingError(operation: Operation, httpStatus: number, code: number | null): Mapped {
  const submit = operation === "submit";
  if (code !== null) {
    if (code >= 1000 && code <= 1004) return { code: "UNAVAILABLE", alert: true };
    if (code >= 1100 && code <= 1103) return { code: "UNAVAILABLE", alert: true };
    if (code === 1200 || code === 1201) return { code: "INVALID_REQUEST", alert: false };
    if (code === 1202 || code === 1203) return { code: "UNAVAILABLE", alert: true };
    if (code === 1300) return { code: "INVALID_REQUEST", alert: true };
    if (code === 1301) return { code: submit ? "CONTENT_REJECTED" : "INVALID_REQUEST", alert: false };
    if (code === 1302) return { code: "RATE_LIMITED", alert: false };
    if (code === 1303) return { code: "CONCURRENCY_LIMITED", alert: false };
    if (code === 1304) return { code: "UNAVAILABLE", alert: true };
    if (code === 5001) return { code: "UNAVAILABLE", alert: false };
    if (code >= 5000 && code <= 5999) {
      return { code: submit ? "AMBIGUOUS" : code === 5002 ? "TIMEOUT" : "UNAVAILABLE", alert: false };
    }
  }
  // No code, or one Kling doesn't document: the HTTP status decides.
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) return { code: "UNAVAILABLE", alert: true };
  if (httpStatus === 429) return { code: "RATE_LIMITED", alert: false };
  if (httpStatus >= 400 && httpStatus < 500) return { code: "INVALID_REQUEST", alert: false };
  // 5xx, and anything else that isn't an answer we understand.
  return { code: submit ? "AMBIGUOUS" : "UNAVAILABLE", alert: false };
}

/** True when a fetch failure happened before the request was sent (DNS, connect, TLS): nothing can have been created. */
function failedBeforeSend(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && BEFORE_SEND_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** A body read that failed after Kling answered (the connection dropped mid-body). */
class BodyReadError extends Error {
  constructor(
    readonly httpStatus: number,
    cause: unknown,
  ) {
    super("Kling: response body unreadable", { cause });
    this.name = "BodyReadError";
  }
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

/** The body's integer error code (0 = success), or null when it has none. */
function codeOf(body: JsonObject | null): number | null {
  const code = body?.code;
  return typeof code === "number" && Number.isSafeInteger(code) ? code : null;
}

/** An exact decimal amount in millionths (digit by digit, no floating point), or null when it isn't one. */
function millionths(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const match = AMOUNT.exec(value);
  if (!match) return null;
  return BigInt(match[1]) * MILLION + BigInt((match[2] ?? "").padEnd(6, "0"));
}

/**
 * What a task's billing[] says it cost (spec §10.4), computed exactly:
 *   units          = Σ amount of the "unit" (resource package) entries
 *   costUsdMicros  = ⌈Σ unit amounts × the list price + Σ USD "cash" amounts⌉
 * Any amount that isn't a plain decimal → {} (nothing trusted). A cash entry
 * in another currency (or none), or an unknown charge type → no cost (the
 * worker then keeps counting the estimate). Not an array or empty → {}.
 */
export function klingUsage(billing: unknown): MediaUsage {
  if (!Array.isArray(billing) || billing.length === 0) return {};
  const entries: { type: unknown; currency: unknown; amount: bigint }[] = [];
  for (const entry of billing) {
    const amount = isObject(entry) ? millionths(entry.amount) : null;
    if (amount === null) return {};
    entries.push({ type: (entry as JsonObject).charge_type, currency: (entry as JsonObject).currency, amount });
  }
  let unitMillionths = ZERO;
  let sawUnit = false;
  let costTimesMillion = ZERO;
  let costKnown = true;
  for (const entry of entries) {
    if (entry.type === "unit") {
      sawUnit = true;
      unitMillionths += entry.amount;
      costTimesMillion += entry.amount * UNIT_PRICE;
    } else if (entry.type === "cash" && entry.currency === "USD") {
      // amount (USD, in millionths) × 1,000,000 µ$ per USD, kept in millionths like the unit term.
      costTimesMillion += entry.amount * MILLION;
    } else {
      costKnown = false;
    }
  }
  const usage: MediaUsage = {};
  if (sawUnit) usage.units = Math.round(Number(unitMillionths)) / 1_000_000;
  if (costKnown) {
    const cost = (costTimesMillion + MILLION - BigInt(1)) / MILLION;
    if (cost <= BigInt(Number.MAX_SAFE_INTEGER)) usage.costUsdMicros = Number(cost);
  }
  return usage;
}

/**
 * A task object from a query (spec §10.4): submitted → queued, processing →
 * processing, succeeded → completed with the first video output's https URL
 * (never the watermarked copy; the file itself is measured by the worker),
 * failed → PROVIDER_FAILED material (no failure code is documented and
 * `message` is free text, so content refusals are recognised only at submit).
 * Anything else — including the legacy "succeed" — throws UNAVAILABLE: keep
 * polling. Kling's own "succeeded" is spelled only here (and in the log's
 * TASK_STATUSES); everything after this mapping says "completed", as our
 * jobs do.
 */
export function parseKlingTask(item: JsonObject): VideoTaskStatus {
  switch (item.status) {
    case "submitted":
      return { state: "queued" };
    case "processing":
      return { state: "processing" };
    case "succeeded": {
      const outputs = Array.isArray(item.outputs) ? item.outputs : [];
      const video = outputs.find((output): output is JsonObject => isObject(output) && output.type === "video" && typeof output.url === "string");
      if (!video || !isHttpsUrl(video.url as string)) throw new MediaProviderError("UNAVAILABLE");
      return { state: "completed", resultUrl: video.url as string, usage: klingUsage(item.billing) };
    }
    case "failed": {
      const usage = klingUsage(item.billing);
      return { state: "failed", code: "UNAVAILABLE", contentRejected: false, ...(Object.keys(usage).length > 0 ? { usage } : {}) };
    }
    default:
      throw new MediaProviderError("UNAVAILABLE");
  }
}

function checkOptions(options: KlingVideoProviderOptions): string | null {
  if (typeof options.apiKey !== "string" || !KEY.test(options.apiKey)) throw new TypeError("Kling: invalid API key");
  if (typeof options.fetch !== "function") throw new TypeError("Kling: fetch is required");
  const callbackUrl = options.callbackUrl ?? null;
  if (callbackUrl !== null) {
    let url: URL;
    try {
      url = new URL(callbackUrl);
    } catch {
      throw new TypeError("Kling: invalid callback URL");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new TypeError("Kling: the callback URL must be a plain https URL");
    }
  }
  return callbackUrl;
}

type CallLog = {
  operation: "submit" | "status" | "lookup";
  outcome: "ok" | "absent" | MediaProviderErrorCode;
  httpStatus: number | null;
  errorCode?: number;
  providerRequestId?: string;
  network?: "before_send" | "after_send";
  taskStatus?: string;
  units?: number;
  costUsdMicros?: number;
};

type Answer = { httpStatus: number; ok: boolean; body: JsonObject | null; tooLarge: boolean };

const TASK_STATUSES: ReadonlySet<string> = new Set(["submitted", "processing", "succeeded", "failed"]);

/** Kling 3.0 Omni image-to-video behind the VideoProvider interface. */
export function createKlingVideoProvider(options: KlingVideoProviderOptions): VideoProvider {
  const callbackUrl = checkOptions(options);
  const { apiKey } = options;
  const fetchImpl = options.fetch;
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" };

  function logCall(started: number, entry: CallLog): void {
    const fields = { provider: KLING_PROVIDER_NAME, model: KLING_MODEL, durationMs: Date.now() - started, ...entry };
    if (entry.outcome === "ok" || entry.outcome === "absent") logger.info("media.provider_call", fields);
    else logger.warn("media.provider_call", fields);
  }

  /** Records the failure (codes and ids only), raises the ops alert when it is one, and returns the error to throw. */
  function failure(started: number, code: MediaProviderErrorCode, entry: Omit<CallLog, "outcome">, alert = false): MediaProviderError {
    if (alert) {
      logger.error("media.provider_alert", { provider: KLING_PROVIDER_NAME, httpStatus: entry.httpStatus, errorCode: entry.errorCode });
    }
    logCall(started, { outcome: code, ...entry });
    return new MediaProviderError(code, { providerRequestId: entry.providerRequestId });
  }

  /**
   * One HTTP call, the body read with a byte cap. Our deadline (signal) is
   * rethrown as it is; a network failure or a cut-off body is the caller's
   * to classify (submit: before / after sending; queries: unavailable).
   */
  async function call(url: string, init: RequestInit, maxBytes: number, signal: AbortSignal): Promise<Answer> {
    const response = await fetchImpl(url, { ...init, signal, redirect: "error", cache: "no-store", headers });
    let bytes: Uint8Array;
    try {
      bytes = await readCapped(response, maxBytes, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (isMediaValidationError(error) && error.reason === "too_large") {
        return { httpStatus: response.status, ok: response.ok, body: null, tooLarge: true };
      }
      throw new BodyReadError(response.status, error);
    }
    return { httpStatus: response.status, ok: response.ok, body: parseJson(bytes), tooLarge: false };
  }

  /** A query (status or lookup): `{ code: 0, data: [...] }`, else the mapped error. */
  async function query(
    operation: "status" | "lookup",
    url: string,
    signal: AbortSignal,
    started: number,
  ): Promise<{ data: unknown[]; httpStatus: number; providerRequestId?: string }> {
    let answer: Answer;
    try {
      answer = await call(url, { method: "GET" }, KLING_MAX_QUERY_RESPONSE_BYTES, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      const httpStatus = error instanceof BodyReadError ? error.httpStatus : null;
      throw failure(started, "UNAVAILABLE", { operation, httpStatus, network: failedBeforeSend(error) ? "before_send" : "after_send" });
    }
    const { httpStatus, body } = answer;
    const providerRequestId = safeId(body?.request_id);
    const code = codeOf(body);
    if (answer.ok && code === 0 && Array.isArray(body?.data)) return { data: body.data, httpStatus, providerRequestId };
    if (answer.ok && (answer.tooLarge || code === null || code === 0)) {
      // A 2xx we can't read (oversized, not JSON, no task list): try again later.
      throw failure(started, "UNAVAILABLE", { operation, httpStatus, providerRequestId });
    }
    const mapped = mapKlingError("query", httpStatus, code);
    throw failure(started, mapped.code, { operation, httpStatus, errorCode: code ?? undefined, providerRequestId }, mapped.alert);
  }

  return {
    name: KLING_PROVIDER_NAME,
    model: KLING_MODEL,
    durations: KLING_DURATIONS,
    priceVersion: KLING_PRICE_VERSION,
    supportsSameIdResubmit: false,

    estimateUsdMicros({ durationSeconds, audio }) {
      if (!isDuration(durationSeconds)) throw new RangeError("Kling: unsupported duration");
      if (!isAudio(audio)) throw new RangeError("Kling: unsupported audio mode");
      return (KLING_MILLI_UNITS_PER_SECOND_720P[audio] * durationSeconds * KLING_UNIT_PRICE_USD_MICROS) / 1_000;
    },

    async submit(request: VideoSubmitRequest, signal: AbortSignal): Promise<{ taskId: string }> {
      const jobId = checkSubmit(request);
      const body = JSON.stringify(buildKlingCreateBody({ ...request, jobId }, callbackUrl));
      signal.throwIfAborted();

      const started = Date.now();
      let answer: Answer;
      try {
        answer = await call(`${KLING_BASE_URL}${KLING_CREATE_PATH}`, { method: "POST", body }, KLING_MAX_CREATE_RESPONSE_BYTES, signal);
      } catch (error) {
        // Our deadline: the worker reconciles.
        if (signal.aborted) throw error;
        if (error instanceof BodyReadError) {
          // Kling answered, but the answer was cut off: a task may exist.
          throw failure(started, "AMBIGUOUS", { operation: "submit", httpStatus: error.httpStatus, network: "after_send" });
        }
        const beforeSend = failedBeforeSend(error);
        throw failure(started, beforeSend ? "UNAVAILABLE" : "AMBIGUOUS", {
          operation: "submit",
          httpStatus: null,
          network: beforeSend ? "before_send" : "after_send",
        });
      }

      const { httpStatus, body: parsed } = answer;
      const providerRequestId = safeId(parsed?.request_id);
      const code = codeOf(parsed);
      if (answer.ok && (answer.tooLarge || parsed === null || code === null || code === 0)) {
        // A 2xx: the task may exist even when we can't read its id.
        const data = isObject(parsed?.data) ? parsed.data : null;
        const taskId = code === 0 ? safeId(data?.id) : undefined;
        if (!taskId) throw failure(started, "AMBIGUOUS", { operation: "submit", httpStatus, errorCode: code ?? undefined, providerRequestId });
        const externalId = data?.external_id;
        if (typeof externalId === "string" && externalId !== "" && externalId !== jobId) {
          // Not the task for this job: the worker looks the job up by its id.
          throw failure(started, "AMBIGUOUS", { operation: "submit", httpStatus, providerRequestId });
        }
        logCall(started, {
          operation: "submit",
          outcome: "ok",
          httpStatus,
          providerRequestId,
          taskStatus: typeof data?.status === "string" && TASK_STATUSES.has(data.status) ? data.status : undefined,
        });
        return { taskId };
      }
      const mapped = mapKlingError("submit", httpStatus, code);
      throw failure(started, mapped.code, { operation: "submit", httpStatus, errorCode: code ?? undefined, providerRequestId }, mapped.alert);
    },

    async status(taskId: string, signal: AbortSignal): Promise<VideoTaskStatus> {
      if (typeof taskId !== "string" || !SAFE_ID.test(taskId)) throw invalidRequest();
      signal.throwIfAborted();
      const started = Date.now();
      const { data, httpStatus, providerRequestId } = await query("status", `${KLING_BASE_URL}${KLING_TASKS_PATH}?task_ids=${encodeURIComponent(taskId)}`, signal, started);
      const items = data.filter((item): item is JsonObject => isObject(item) && item.id === taskId);
      if (items.length === 0) throw failure(started, "NOT_FOUND", { operation: "status", httpStatus, providerRequestId });
      if (items.length > 1) throw failure(started, "UNAVAILABLE", { operation: "status", httpStatus, providerRequestId });
      let status: VideoTaskStatus;
      try {
        status = parseKlingTask(items[0]);
      } catch (error) {
        const code = error instanceof MediaProviderError ? error.code : "UNAVAILABLE";
        throw failure(started, code, { operation: "status", httpStatus, providerRequestId, taskStatus: taskStatusOf(items[0]) });
      }
      logCall(started, { operation: "status", outcome: "ok", httpStatus, providerRequestId, taskStatus: taskStatusOf(items[0]), ...usageLog(status) });
      return status;
    },

    async findByJobId(jobId: string, signal: AbortSignal): Promise<{ taskId: string; status: VideoTaskStatus } | null> {
      if (typeof jobId !== "string" || !UUID.test(jobId)) throw invalidRequest();
      const externalId = jobId.toLowerCase();
      signal.throwIfAborted();
      const started = Date.now();
      // Never task_ids in the same request: the two query methods can't be combined.
      const { data, httpStatus, providerRequestId } = await query("lookup", `${KLING_BASE_URL}${KLING_TASKS_PATH}?external_task_ids=${externalId}`, signal, started);
      // The only way to "no task": an empty list. Anything unclear throws (it must never look absent).
      if (data.length === 0) {
        logCall(started, { operation: "lookup", outcome: "absent", httpStatus, providerRequestId });
        return null;
      }
      const matches = data.filter((item): item is JsonObject => isObject(item) && item.external_id === externalId && safeId(item.id) !== undefined);
      const ids = new Set(matches.map((item) => item.id as string));
      if (ids.size === 0) throw failure(started, "UNAVAILABLE", { operation: "lookup", httpStatus, providerRequestId });
      if (ids.size > 1) throw failure(started, "AMBIGUOUS", { operation: "lookup", httpStatus, providerRequestId });
      const item = matches[0];
      let status: VideoTaskStatus;
      try {
        status = parseKlingTask(item);
      } catch (error) {
        const code = error instanceof MediaProviderError ? error.code : "UNAVAILABLE";
        throw failure(started, code, { operation: "lookup", httpStatus, providerRequestId, taskStatus: taskStatusOf(item) });
      }
      logCall(started, { operation: "lookup", outcome: "ok", httpStatus, providerRequestId, taskStatus: taskStatusOf(item), ...usageLog(status) });
      return { taskId: item.id as string, status };
    },
  };
}

/** A documented task status for the log (never free text). */
function taskStatusOf(item: JsonObject): string {
  return typeof item.status === "string" && TASK_STATUSES.has(item.status) ? item.status : "unrecognized";
}

function usageLog(status: VideoTaskStatus): { units?: number; costUsdMicros?: number } {
  const usage = status.state === "completed" || status.state === "failed" ? status.usage : undefined;
  return usage ? { units: usage.units, costUsdMicros: usage.costUsdMicros } : {};
}
