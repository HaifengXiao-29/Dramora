import { randomUUID } from "node:crypto";

import { logger } from "@/lib/logger";
import { getMediaConfig } from "@/lib/media/config";
import { getMediaWorkerDeps, runMediaWorker, type MediaWorkerDeps } from "@/lib/media/worker";
import { getCronSecret, isAuthorizedCronRequest } from "@/lib/ops/cron-auth";

/**
 * The media worker tick (decision record D-2), scheduled by Vercel Cron
 * (vercel.json, every minute; Production deployments only, best effort):
 * leases due media jobs and moves each one on (lib/media/worker.ts), then
 * drains storage tombstones. Jobs are also kicked with after() after a start
 * and after a verified provider callback; ticks may overlap safely (every
 * worker write is guarded by the job's status and the tick's own lease).
 *
 * Authorized only by `Authorization: Bearer <CRON_SECRET>`, like the
 * maintenance sweep (lib/ops/cron-auth.ts): 503 without a usable
 * CRON_SECRET, 401 for anything else.
 *
 * While media is unavailable (MEDIA_ENABLED off, spending caps missing or
 * invalid, or no provider wired in at all — no GEMINI_API_KEY and no local
 * simulator) the tick does nothing at all: 200 { ok: true, skipped:
 * "disabled" } without a database or provider call, so queued jobs (charged)
 * wait until media is back on. Deleted files are still removed meanwhile: the
 * maintenance sweep drains the storage tombstones whatever the media
 * configuration (lib/ops/maintenance.ts).
 *
 * Responses (no-store, counts only): 200 { ok: true, …tick summary }; 200
 * skipped; 401; 503 not configured or the service role missing; 500 crashed.
 */

// The worker stops starting provider work after MEDIA_TIMINGS.workerBudgetMs
// (150 s) and starts a job only if its worst case (jobWorstCaseMs) ends
// before MEDIA_TIMINGS.workerDeadlineMs (280 s), inside this limit
// (tests/media-cron-route.test.ts).
export const maxDuration = 300;

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request): Promise<Response> {
  const secret = getCronSecret();
  if (!secret) {
    logger.error("ops.cron_not_configured", { job: "media" });
    return Response.json({ ok: false, error: "not_configured" }, { status: 503, headers: NO_STORE });
  }
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), secret)) {
    logger.warn("ops.cron_unauthorized", { job: "media" });
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  // Environment only: no database call while media is off (it runs every minute).
  if (!getMediaConfig().enabled) {
    return Response.json({ ok: true, skipped: "disabled" }, { status: 200, headers: NO_STORE });
  }

  let deps: MediaWorkerDeps;
  try {
    deps = getMediaWorkerDeps();
  } catch (error) {
    // e.g. SUPABASE_SERVICE_ROLE_KEY or the Supabase URL missing.
    logger.error("media.worker_unavailable", { error });
    return Response.json({ ok: false, error: "unavailable" }, { status: 503, headers: NO_STORE });
  }

  try {
    const summary = await runMediaWorker(deps, { workerId: `cron-${randomUUID()}` });
    return Response.json({ ok: true, ...summary }, { status: 200, headers: NO_STORE });
  } catch (error) {
    // runMediaWorker never throws; a backstop.
    logger.error("media.worker_crashed", { error });
    return Response.json({ ok: false, error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
