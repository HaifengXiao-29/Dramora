import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/cron/media (the media worker tick): CRON_SECRET only, nothing at
 * all while media is unavailable (no database, storage or provider call), and
 * otherwise one worker tick with a fresh lease token. The worker is faked; the
 * media configuration is the real one (environment stubs) unless a test
 * makes media available.
 */

const mocks = vi.hoisted(() => ({
  getMediaWorkerDeps: vi.fn(),
  runMediaWorker: vi.fn(),
  createAdminClient: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/worker", () => ({
  getMediaWorkerDeps: mocks.getMediaWorkerDeps,
  runMediaWorker: mocks.runMediaWorker,
}));
// Any service-role client would be a database call: none may be created while media is off.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/media/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/config")>();
  return { ...actual, getMediaConfig: vi.fn(actual.getMediaConfig) };
});

import * as route from "@/app/api/cron/media/route";
import { isProtectedPath } from "@/lib/auth/redirect";
import { logger } from "@/lib/logger";
import { MEDIA_JOB_KINDS } from "@/lib/config/media";
import { MEDIA_TIMINGS, NO_MEDIA_PROVIDERS, getMediaConfig, type MediaConfig } from "@/lib/media/config";
import type { MediaWorkerSummary } from "@/lib/media/worker";

const SECRET = "cron-secret-0123456789abcdef";
const DEPS = { fake: "deps" };

const SUMMARY: MediaWorkerSummary = { claimed: 3, succeeded: 1, failed: 1, reconciling: 0, deferred: 1, tombstonesRemoved: 2 };

const CAPS = {
  MEDIA_SPEND_USER_DAILY_USD: "8",
  MEDIA_SPEND_USER_MONTHLY_USD: "40",
  MEDIA_SPEND_GLOBAL_DAILY_USD: "20",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "200",
};

/** Media available: what getMediaConfig returns once a provider is wired in (P1.2/P1.3). */
const ENABLED: MediaConfig = {
  enabled: true,
  spendCaps: { userDayMicros: 8_000_000, userMonthMicros: 40_000_000, globalDayMicros: 20_000_000, globalMonthMicros: 200_000_000 },
  providerSlots: {},
  providers: NO_MEDIA_PROVIDERS,
};

function call(authorization?: string) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return route.GET(new Request("https://dramora.example/api/cron/media", { headers }));
}

function stubCaps() {
  for (const [name, value] of Object.entries(CAPS)) vi.stubEnv(name, value);
}

beforeEach(async () => {
  vi.clearAllMocks();
  // The real configuration, read from the environment, unless a test makes media available.
  const actual = await vi.importActual<typeof import("@/lib/media/config")>("@/lib/media/config");
  vi.mocked(getMediaConfig).mockReset().mockImplementation(actual.getMediaConfig);
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("MEDIA_ENABLED", "");
  for (const name of Object.keys(CAPS)) vi.stubEnv(name, "");
  mocks.getMediaWorkerDeps.mockReturnValue(DEPS);
  mocks.runMediaWorker.mockResolvedValue(SUMMARY);
  mocks.createAdminClient.mockImplementation(() => {
    throw new Error("no database call expected");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/cron/media", () => {
  it("exposes only GET and its max duration", () => {
    expect(Object.keys(route).filter((key) => key !== "default").sort()).toEqual(["GET", "maxDuration"]);
  });

  it("returns 401 and runs nothing without the right token", async () => {
    vi.mocked(getMediaConfig).mockReturnValue(ENABLED);
    for (const header of [undefined, "", "Bearer wrong-secret-0123456789", SECRET, `Bearer ${SECRET}extra`, `bearer ${SECRET}`]) {
      const response = await call(header);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    }
    expect(mocks.getMediaWorkerDeps).not.toHaveBeenCalled();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("ops.cron_unauthorized", { job: "media" });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("wrong-secret");
  });

  it("refuses to run when CRON_SECRET is not configured, whatever the request carries", async () => {
    vi.mocked(getMediaConfig).mockReturnValue(ENABLED);
    vi.stubEnv("CRON_SECRET", "");
    for (const header of [undefined, "Bearer ", "Bearer undefined"]) {
      const response = await call(header);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, error: "not_configured" });
    }
    vi.stubEnv("CRON_SECRET", "too-short");
    expect((await call("Bearer too-short")).status).toBe(503);
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("ops.cron_not_configured", { job: "media" });
  });

  it.each([
    ["MEDIA_ENABLED unset", {}],
    ["MEDIA_ENABLED=false", { MEDIA_ENABLED: "false" }],
    ["MEDIA_ENABLED invalid", { MEDIA_ENABLED: "yes" }],
    ["enabled without spending caps", { MEDIA_ENABLED: "true", withoutCaps: true }],
    // P1.1 wires no provider: even fully configured, media stays off.
    ["enabled with caps but no provider (P1.1)", { MEDIA_ENABLED: "true" }],
  ])("does nothing while media is off (%s): no database, storage or provider call", async (_label, env) => {
    const { withoutCaps, ...vars } = env as Record<string, string> & { withoutCaps?: boolean };
    if (!withoutCaps) stubCaps();
    for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);

    const response = await call(`Bearer ${SECRET}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, skipped: "disabled" });
    expect(getMediaConfig).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getMediaConfig).mock.results[0].value).toMatchObject({ enabled: false });
    expect(mocks.getMediaWorkerDeps).not.toHaveBeenCalled();
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("runs one worker tick with a fresh lease token when media is available, and returns its counts", async () => {
    vi.mocked(getMediaConfig).mockReturnValue(ENABLED);

    const response = await call(`Bearer ${SECRET}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, ...SUMMARY });
    expect(mocks.getMediaWorkerDeps).toHaveBeenCalledTimes(1);
    expect(mocks.runMediaWorker).toHaveBeenCalledTimes(1);
    const [deps, options] = mocks.runMediaWorker.mock.calls[0];
    expect(deps).toBe(DEPS);
    // The default budget (MEDIA_TIMINGS.workerBudgetMs) applies.
    expect(options).toEqual({ workerId: expect.stringMatching(/^cron-[0-9a-f-]{36}$/) });

    // Every tick leases with its own token (overlapping ticks never share a lease).
    await call(`Bearer ${SECRET}`);
    expect(mocks.runMediaWorker.mock.calls[1][1].workerId).not.toBe(options.workerId);
  });

  it("returns 503 when the worker's dependencies can't be built (service role missing)", async () => {
    vi.mocked(getMediaConfig).mockReturnValue(ENABLED);
    mocks.getMediaWorkerDeps.mockImplementationOnce(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });

    const response = await call(`Bearer ${SECRET}`);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "unavailable" });
    expect(mocks.runMediaWorker).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("media.worker_unavailable", expect.anything());
  });

  it("returns 500 when the tick crashed", async () => {
    vi.mocked(getMediaConfig).mockReturnValue(ENABLED);
    mocks.runMediaWorker.mockRejectedValueOnce(new Error("boom"));

    const response = await call(`Bearer ${SECRET}`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "failed" });
    expect(logger.error).toHaveBeenCalledWith("media.worker_crashed", expect.anything());
  });

  it("is not behind the session gate (Vercel Cron sends no cookies)", () => {
    expect(isProtectedPath("/api/cron/media")).toBe(false);
  });

  it("has a max duration above the worker budget plus a call started just before it", () => {
    expect(route.maxDuration).toBe(300);
    expect(MEDIA_TIMINGS.workerBudgetMs + MEDIA_TIMINGS.imageCallTimeoutMs).toBeLessThan(route.maxDuration * 1000);
  });

  it("finishes every job a tick starts inside its max duration: the worker's deadline covers each job's real worst case", async () => {
    const { jobWorstCaseMs, deliveryWorstCaseMs } = await vi.importActual<typeof import("@/lib/media/worker")>("@/lib/media/worker");
    // A job starts only if its worst case ends before workerDeadlineMs; the tick's last steps and the response fit after it.
    expect(MEDIA_TIMINGS.workerDeadlineMs).toBeLessThanOrEqual(route.maxDuration * 1000 - 10_000);
    for (const kind of MEDIA_JOB_KINDS) {
      for (const status of ["queued", "running", "provider_processing", "reconciling"] as const) {
        const worst = jobWorstCaseMs({ kind, status });
        // Every call the job may make, at its timeout: each can start at the beginning of a tick.
        expect(worst, `${kind} ${status}`).toBeLessThan(MEDIA_TIMINGS.workerDeadlineMs);
      }
    }
    // The slowest image path: its reference images, the call and one store (the old check counted only the call).
    expect(jobWorstCaseMs({ kind: "keyframe", status: "queued" })).toBeGreaterThanOrEqual(
      MEDIA_TIMINGS.storageCallTimeoutMs + MEDIA_TIMINGS.imageCallTimeoutMs + MEDIA_TIMINGS.storageUploadTimeoutMs,
    );
    // A poll that finds a result, then its download and store (checked again before downloading).
    expect(MEDIA_TIMINGS.providerCallTimeoutMs + deliveryWorstCaseMs()).toBeLessThan(MEDIA_TIMINGS.workerDeadlineMs);
    expect(deliveryWorstCaseMs()).toBeGreaterThanOrEqual(MEDIA_TIMINGS.resultFetchTimeoutMs + MEDIA_TIMINGS.storageUploadTimeoutMs);
  });
});
