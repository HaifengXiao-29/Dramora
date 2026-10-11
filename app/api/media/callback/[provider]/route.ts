import { randomUUID } from "node:crypto";

import { after } from "next/server";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { MEDIA_CALLBACK_MAX_BYTES, parseCallbackHint, verifyStandardWebhook } from "@/lib/media/callbacks";
import { MEDIA_TIMINGS, getMediaConfig, type MediaConfig } from "@/lib/media/config";
import { isMediaValidationError, readCapped } from "@/lib/media/validate";
import { getMediaWorkerDeps, handleMediaCallback, runMediaWorker, type MediaWorkerDeps } from "@/lib/media/worker";

/**
 * Provider callbacks (decision record D-2): POST /api/media/callback/<provider>.
 * No session (outside the proxy, proxy.ts); authenticated only by the
 * provider's Standard Webhooks signature over the exact raw body
 * (lib/media/callbacks.ts), checked before anything is parsed.
 *
 * A verified callback is only a hint: it names a job (our job id or the
 * provider's task id), which is woken (next_run_at = now, only while it is
 * active) and the worker kicked with after(); the worker reads the task from
 * the provider itself, never from the callback. A result that arrives after
 * its job expired is delivered free (handleMediaCallback) — only this way:
 * expired jobs aren't polled, so a late result needs a callback. The body never
 * decides a status, URL or cost, so duplicate or replayed callbacks do no
 * more than an extra status read.
 *
 *   404  the provider isn't the wired video provider (`kling` once
 *        KLING_API_KEY and KLING_RESULT_HOSTS wire it)
 *   503  its callback secret isn't configured (a valid KLING_WEBHOOK_SECRET),
 *        or the worker can't run
 *   413  body over MEDIA_CALLBACK_MAX_BYTES (refused before verifying)
 *   400  unreadable body, or the signature doesn't verify
 *   200  { ok: true } for every verified callback, whether or not a job
 *        matched (idempotent; nothing to retry). While media is off the
 *        callback is acknowledged and nothing runs.
 */

// The work runs after the response (after(): this route's max duration).
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** A provider name is a short slug; anything else can never name a wired provider. */
const providerParam = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);

/** Reading a callback body stops after this (it is at most 64 KiB). */
const BODY_READ_TIMEOUT_MS = MEDIA_TIMINGS.callbackBodyReadTimeoutMs;

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/**
 * The callback's provider when it is the wired video provider (the only one
 * with tasks that call back), else null. The set of valid names comes from
 * the configuration, never from the request.
 */
function callbackProvider(raw: string, config: MediaConfig): string | null {
  const parsed = providerParam.safeParse(raw);
  const video = config.providers.video;
  return parsed.success && video && video.name === parsed.data ? parsed.data : null;
}

function callbackSecret(config: MediaConfig, provider: string): string | null {
  const secrets = config.providers.callbackSecrets;
  const secret = Object.hasOwn(secrets, provider) ? secrets[provider] : undefined;
  return typeof secret === "string" && secret.trim() ? secret : null;
}

type BodyResult = { ok: true; bytes: Uint8Array } | { ok: false; status: 400 | 413 };

/** The raw body, bounded: a declared or streamed size over the cap is refused (413) without reading on. */
async function readBody(request: Request): Promise<BodyResult> {
  const declared = request.headers.get("content-length")?.trim();
  if (declared && /^\d+$/.test(declared) && Number(declared) > MEDIA_CALLBACK_MAX_BYTES) {
    await request.body?.cancel().catch(() => undefined);
    return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };
  try {
    const bytes = await readCapped(request.body, MEDIA_CALLBACK_MAX_BYTES, AbortSignal.timeout(BODY_READ_TIMEOUT_MS));
    return { ok: true, bytes };
  } catch (error) {
    return { ok: false, status: isMediaValidationError(error) && error.reason === "too_large" ? 413 : 400 };
  }
}

/** UTF-8 text of the body for the hint (only after verification); invalid UTF-8 → "" (no hint). */
function bodyText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "";
  }
}

export async function POST(request: Request, context: { params: Promise<{ provider: string }> }): Promise<Response> {
  const startedAt = Date.now();
  const { provider: raw } = await context.params;
  const config = getMediaConfig();

  const provider = callbackProvider(raw, config);
  if (!provider) return reply(404, { ok: false, error: "not_found" });

  const secret = callbackSecret(config, provider);
  if (!secret) {
    logger.error("media.callback_not_configured", { provider });
    return reply(503, { ok: false, error: "not_configured" });
  }

  const body = await readBody(request);
  if (!body.ok) {
    logger.warn("media.callback_rejected", { provider, reason: body.status === 413 ? "too_large" : "unreadable" });
    return reply(body.status, { ok: false, error: body.status === 413 ? "too_large" : "invalid_request" });
  }

  // The exact bytes received are what was signed (never a re-encoded string).
  const verification = verifyStandardWebhook({ rawBody: body.bytes, headers: request.headers, secrets: [secret], now: new Date() });
  if (!verification.ok) {
    if (verification.reason === "no_secret") {
      // The configured secret isn't a usable signing key.
      logger.error("media.callback_not_configured", { provider });
      return reply(503, { ok: false, error: "not_configured" });
    }
    logger.warn("media.callback_rejected", { provider, reason: verification.reason });
    return reply(400, { ok: false, error: "invalid_signature" });
  }

  // Media off (e.g. turned off on purpose): acknowledged, nothing runs. Due
  // jobs are picked up by the worker once media is on again.
  if (!config.enabled) {
    logger.info("media.callback_skipped", { provider, reason: config.reason ?? "disabled" });
    return reply(200, { ok: true });
  }

  const hint = parseCallbackHint(bodyText(body.bytes));
  if (!hint.jobId && !hint.taskId) {
    logger.warn("media.callback_unmatched", { provider });
    return reply(200, { ok: true });
  }

  let deps: MediaWorkerDeps;
  try {
    deps = getMediaWorkerDeps();
  } catch (error) {
    // e.g. SUPABASE_SERVICE_ROLE_KEY missing: let the provider retry later.
    logger.error("media.worker_unavailable", { error });
    return reply(503, { ok: false, error: "unavailable" });
  }

  after(async () => {
    try {
      const action = await handleMediaCallback(deps, { provider, ...hint });
      logger.info("media.callback_handled", { provider, jobId: hint.jobId ?? null, action });
      if (action !== "woken") return;
      // Within this request's time: the same budget and deadline as a cron tick, less what is already spent.
      const elapsed = Date.now() - startedAt;
      const budgetMs = MEDIA_TIMINGS.workerBudgetMs - elapsed;
      if (budgetMs <= 0) return;
      await runMediaWorker(deps, {
        workerId: `callback-${randomUUID()}`,
        budgetMs,
        deadlineMs: MEDIA_TIMINGS.workerDeadlineMs - elapsed,
      });
    } catch (error) {
      logger.error("media.callback_failed", { provider, error });
    }
  });

  return reply(200, { ok: true });
}
