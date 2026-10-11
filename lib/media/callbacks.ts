import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

/**
 * Provider callbacks (POST /api/media/callback/[provider], decision D-2).
 * The video provider signs callbacks with Standard Webhooks
 * (https://www.standardwebhooks.com): HMAC-SHA256 over
 * `${webhook-id}.${webhook-timestamp}.${raw body}` with the base64 key after
 * "whsec_", sent as `webhook-signature: v1,<base64> [v1,<base64> …]`.
 *
 * A verified callback is only a hint that a task changed: it wakes the job,
 * and the worker re-reads the task from the provider. Its body never decides
 * a status, a result URL or a cost (parseCallbackHint returns only ids), so a
 * replayed or duplicated callback can't do more than an extra status read.
 */

/** Largest callback body the route reads (bounded before verification). */
export const MEDIA_CALLBACK_MAX_BYTES = 64 * 1024;

/** Accepted distance between webhook-timestamp and now, in seconds (either direction). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/** More signatures than this in one header are refused (a real sender lists one per active key). */
const MAX_SIGNATURES = 16;

/** Keys shorter than this are treated as not configured (Standard Webhooks keys are 24–64 bytes). */
const MIN_KEY_BYTES = 16;
const MAX_KEY_BYTES = 128;

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/**
 * A message id: printable ASCII without spaces or ".", so the signed
 * `${id}.${timestamp}.${body}` can't be re-split into a different id and timestamp.
 */
const MESSAGE_ID = /^[\x21-\x2d\x2f-\x7e]{1,256}$/;
const TIMESTAMP = /^\d{1,12}$/;

export type WebhookVerification =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "no_secret"
        | "missing_headers"
        | "invalid_id"
        | "invalid_timestamp"
        | "stale_timestamp"
        | "future_timestamp"
        | "invalid_signature";
    };

type HeaderSource = { get(name: string): string | null };

/** The signing key of a "whsec_<base64>" (or bare base64) secret, or null when it isn't one. */
function signingKey(secret: string): Buffer | null {
  const trimmed = secret.trim();
  const encoded = trimmed.startsWith("whsec_") ? trimmed.slice("whsec_".length) : trimmed;
  if (!encoded || !BASE64.test(encoded)) return null;
  const key = Buffer.from(encoded, "base64");
  return key.length >= MIN_KEY_BYTES && key.length <= MAX_KEY_BYTES ? key : null;
}

/** Whether a configured secret is a usable signing key (what verifyStandardWebhook would accept). Never logs it. */
export function isUsableWebhookSecret(secret: string): boolean {
  return typeof secret === "string" && signingKey(secret) !== null;
}

/** The v1 signatures of the header (other versions are ignored), decoded; null when there are too many. */
function v1Signatures(header: string): Buffer[] | null {
  const entries = header.trim().split(/\s+/).filter(Boolean);
  if (entries.length > MAX_SIGNATURES) return null;
  const signatures: Buffer[] = [];
  for (const entry of entries) {
    const comma = entry.indexOf(",");
    if (comma < 0 || entry.slice(0, comma) !== "v1") continue;
    const encoded = entry.slice(comma + 1);
    if (BASE64.test(encoded)) signatures.push(Buffer.from(encoded, "base64"));
  }
  return signatures;
}

function expectedSignature(key: Buffer, id: string, timestamp: string, rawBody: string | Uint8Array): Buffer {
  const hmac = createHmac("sha256", key);
  hmac.update(`${id}.${timestamp}.`, "utf8");
  hmac.update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody);
  return hmac.digest();
}

/**
 * Verifies a Standard Webhooks signature over the exact raw body (verify
 * before parsing anything). Every configured secret (several during a key
 * rotation) is tried against every v1 signature, compared in constant time.
 * Never throws; never logs (callers log only the reason).
 */
export function verifyStandardWebhook(input: {
  rawBody: string | Uint8Array;
  headers: HeaderSource;
  secrets: readonly string[];
  now: Date;
}): WebhookVerification {
  const keys = input.secrets.map(signingKey).filter((key): key is Buffer => key !== null);
  if (keys.length === 0) return { ok: false, reason: "no_secret" };

  const id = input.headers.get("webhook-id");
  const timestamp = input.headers.get("webhook-timestamp")?.trim() ?? null;
  const signatureHeader = input.headers.get("webhook-signature");
  if (!id || !timestamp || !signatureHeader) return { ok: false, reason: "missing_headers" };
  if (!MESSAGE_ID.test(id)) return { ok: false, reason: "invalid_id" };
  if (!TIMESTAMP.test(timestamp)) return { ok: false, reason: "invalid_timestamp" };

  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  const sentSeconds = Number(timestamp);
  if (nowSeconds - sentSeconds > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: "stale_timestamp" };
  if (sentSeconds - nowSeconds > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: "future_timestamp" };

  const signatures = v1Signatures(signatureHeader);
  if (!signatures || signatures.length === 0) return { ok: false, reason: "invalid_signature" };

  let matched = false;
  for (const key of keys) {
    const expected = expectedSignature(key, id, timestamp, input.rawBody);
    for (const signature of signatures) {
      // Lengths aren't secret (always 32 bytes); compare every candidate.
      if (signature.length === expected.length && timingSafeEqual(signature, expected)) matched = true;
    }
  }
  return matched ? { ok: true } : { ok: false, reason: "invalid_signature" };
}

/** The provider's task id: an id, never free text. */
const taskId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
/** Our job id, sent to the provider as its external task id. */
const jobId = z.guid().transform((value) => value.toLowerCase());

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** The legacy task fields, wherever a payload shape puts them (tolerant: unknown fields are ignored). */
const taskShape = z.object({
  task_id: optional(taskId),
  external_task_id: optional(jobId),
  task_info: optional(z.object({ external_task_id: optional(jobId) })),
});

/**
 * Kling's callback shapes (callbacks page, read 2026-10-11):
 *   new API: the task object itself — { id, status, external_id, outputs, … }
 *            (`id` is Kling's task id, `external_id` our job id; the test
 *            callback has no external_id);
 *   legacy:  { task_id, task_status, task_info: { external_task_id }, … };
 * and, as P1.1 assumed, the legacy fields inside a `data` wrapper.
 */
const callbackShape = taskShape.extend({
  id: optional(taskId),
  external_id: optional(jobId),
  data: optional(taskShape),
});

/**
 * The ids a callback names, for waking the job: only `{ jobId?, taskId? }`,
 * never a status, URL or anything else from the body (the worker reads the
 * task from the provider). Tolerant of the provider's new and legacy payload
 * shapes (the new shape's fields win when both appear); anything
 * unparseable or oversized is `{}`.
 */
export function parseCallbackHint(body: string | unknown): { jobId?: string; taskId?: string } {
  let data: unknown = body;
  if (typeof body === "string") {
    if (body.length > MEDIA_CALLBACK_MAX_BYTES) return {};
    try {
      data = JSON.parse(body);
    } catch {
      return {};
    }
  }
  const parsed = callbackShape.safeParse(data);
  if (!parsed.success) return {};
  const value = parsed.data;
  const resolvedJobId =
    value.external_id ??
    value.data?.task_info?.external_task_id ??
    value.data?.external_task_id ??
    value.task_info?.external_task_id ??
    value.external_task_id;
  const resolvedTaskId = value.id ?? value.data?.task_id ?? value.task_id;
  return {
    ...(resolvedJobId ? { jobId: resolvedJobId } : {}),
    ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
  };
}
