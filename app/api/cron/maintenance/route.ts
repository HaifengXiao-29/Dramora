import { logger } from "@/lib/logger";
import { getCronSecret, isAuthorizedCronRequest } from "@/lib/ops/cron-auth";
import { createMaintenanceDeps, runMaintenance, type MaintenanceDeps } from "@/lib/ops/maintenance";

/**
 * Maintenance sweep, scheduled by Vercel Cron (vercel.json, every 15 minutes):
 * settles interrupted AI runs and pending refunds of users who haven't come
 * back, and prunes expired rate-limit windows (lib/ops/maintenance.ts).
 *
 * Authorized only by `Authorization: Bearer <CRON_SECRET>` — Vercel sends it
 * when the project has a CRON_SECRET variable. Without CRON_SECRET the route
 * refuses to run (503); any other request gets 401. Every step is idempotent,
 * so a duplicate or overlapping invocation is harmless.
 *
 * Responses (no-store, counts only): 200 summary; 500 summary when a step
 * failed — a lookup, the rate-limit prune, a settle call that threw, or a
 * stalled settlement (users were attempted and none made progress, e.g. every
 * refund keeps failing; settleUnfinished swallows its own failures) — so
 * Vercel's cron log marks the run failed; 401; 503 not configured. Users left
 * over without a failure (the per-run cap, or some still stuck) stay 200 with
 * an ops.maintenance warning.
 */

// Valid on every Vercel plan; the sweep stops starting new work after 40 s.
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request): Promise<Response> {
  const secret = getCronSecret();
  if (!secret) {
    logger.error("ops.cron_not_configured", { job: "maintenance" });
    return Response.json({ ok: false, error: "not_configured" }, { status: 503, headers: NO_STORE });
  }
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), secret)) {
    logger.warn("ops.cron_unauthorized", { job: "maintenance" });
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  let deps: MaintenanceDeps;
  try {
    deps = createMaintenanceDeps();
  } catch (error) {
    // e.g. SUPABASE_SERVICE_ROLE_KEY or the Supabase URL missing.
    logger.error("ops.maintenance_unavailable", { error });
    return Response.json({ ok: false, error: "unavailable" }, { status: 503, headers: NO_STORE });
  }

  try {
    const summary = await runMaintenance(deps);
    return Response.json(summary, { status: summary.ok ? 200 : 500, headers: NO_STORE });
  } catch (error) {
    logger.error("ops.maintenance_crashed", { error });
    return Response.json({ ok: false, error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
