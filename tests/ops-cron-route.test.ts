import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/ops/maintenance", () => ({
  createMaintenanceDeps: vi.fn(() => ({ fake: true })),
  runMaintenance: vi.fn(),
}));

import { GET, maxDuration } from "@/app/api/cron/maintenance/route";
import { isProtectedPath } from "@/lib/auth/redirect";
import { logger } from "@/lib/logger";
import { MIN_CRON_SECRET_LENGTH, getCronSecret, isAuthorizedCronRequest } from "@/lib/ops/cron-auth";
import {
  createMaintenanceDeps,
  runMaintenance,
  type MaintenanceDeps,
  type MaintenanceSummary,
} from "@/lib/ops/maintenance";

const SECRET = "cron-secret-0123456789abcdef";

const SUMMARY: MaintenanceSummary = {
  ok: true,
  durationMs: 12,
  settlement: {
    usersFound: 1,
    users: 1,
    runsFound: { analyses: 1, stories: 0, episodes: 0, visualBible: 0, media: 0 },
    failedCalls: 0,
    batches: 1,
    stoppedEarly: false,
    lookupFailed: false,
    remainingUsers: 0,
    progressedUsers: 1,
    stalled: false,
  },
  rateLimits: { pruned: 3, failed: false },
  mediaRetention: { status: "skipped", unapprovedDays: null, approvedDays: null, unapproved: null, approved: null, more: false },
  mediaTombstones: { removed: 0, failed: false },
};

function call(authorization?: string) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return GET(new Request("https://dramora.example/api/cron/maintenance", { headers }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runMaintenance).mockResolvedValue(SUMMARY);
  vi.stubEnv("CRON_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cron authorization", () => {
  it("reads CRON_SECRET, treating unset or short values as not configured", () => {
    expect(getCronSecret()).toBe(SECRET);
    vi.stubEnv("CRON_SECRET", `  ${SECRET}  `);
    expect(getCronSecret()).toBe(SECRET);
    vi.stubEnv("CRON_SECRET", "");
    expect(getCronSecret()).toBeNull();
    vi.stubEnv("CRON_SECRET", "x".repeat(MIN_CRON_SECRET_LENGTH - 1));
    expect(getCronSecret()).toBeNull();
    vi.stubEnv("CRON_SECRET", "x".repeat(MIN_CRON_SECRET_LENGTH));
    expect(getCronSecret()).toBe("x".repeat(MIN_CRON_SECRET_LENGTH));
    vi.stubEnv("CRON_SECRET", "two words-0123456789abcdef");
    expect(getCronSecret()).toBeNull();
  });

  it("accepts exactly `Bearer <secret>`", () => {
    expect(isAuthorizedCronRequest(`Bearer ${SECRET}`, SECRET)).toBe(true);
    for (const header of [
      null,
      "",
      SECRET,
      `bearer ${SECRET}`,
      `Basic ${SECRET}`,
      `Bearer  ${SECRET}`,
      `Bearer ${SECRET} `,
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.slice(0, -1)}`,
      `Bearer ${SECRET},Bearer ${SECRET}`,
      "Bearer ",
    ]) {
      expect(isAuthorizedCronRequest(header, SECRET), String(header)).toBe(false);
    }
    expect(isAuthorizedCronRequest("Bearer ", "")).toBe(false);
  });
});

describe("GET /api/cron/maintenance", () => {
  it("runs the sweep for Vercel Cron's bearer token and returns the summary", async () => {
    const response = await call(`Bearer ${SECRET}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(SUMMARY);
    expect(createMaintenanceDeps).toHaveBeenCalledTimes(1);
    expect(runMaintenance).toHaveBeenCalledWith({ fake: true });
  });

  it("returns 401 and runs nothing without the right token", async () => {
    for (const header of [undefined, "", `Bearer wrong-secret-0123456789`, SECRET, `Bearer ${SECRET}extra`]) {
      const response = await call(header);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    }
    expect(createMaintenanceDeps).not.toHaveBeenCalled();
    expect(runMaintenance).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("ops.cron_unauthorized", { job: "maintenance" });
    // The presented token is never logged.
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("wrong-secret");
  });

  it("refuses to run when CRON_SECRET is not configured, whatever the request carries", async () => {
    vi.stubEnv("CRON_SECRET", "");
    for (const header of [undefined, "Bearer ", "Bearer undefined", "Bearer null"]) {
      const response = await call(header);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ok: false, error: "not_configured" });
    }
    vi.stubEnv("CRON_SECRET", "too-short");
    expect((await call("Bearer too-short")).status).toBe(503);
    expect(runMaintenance).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("ops.cron_not_configured", { job: "maintenance" });
  });

  it("returns 503 when the service role isn't configured", async () => {
    vi.mocked(createMaintenanceDeps).mockImplementationOnce(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "unavailable" });
    expect(logger.error).toHaveBeenCalledWith("ops.maintenance_unavailable", expect.anything());
  });

  it("returns 500 with the summary when a step failed, and 500 when the sweep crashed", async () => {
    vi.mocked(runMaintenance).mockResolvedValueOnce({ ...SUMMARY, ok: false });
    const failed = await call(`Bearer ${SECRET}`);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ ok: false, settlement: SUMMARY.settlement });

    vi.mocked(runMaintenance).mockRejectedValueOnce(new Error("boom"));
    const crashed = await call(`Bearer ${SECRET}`);
    expect(crashed.status).toBe(500);
    expect(await crashed.json()).toEqual({ ok: false, error: "failed" });
    expect(logger.error).toHaveBeenCalledWith("ops.maintenance_crashed", expect.anything());
  });

  it("returns 500 when settling stalled (every refund failing), and 200 with users merely left over", async () => {
    const actual = await vi.importActual<typeof import("@/lib/ops/maintenance")>("@/lib/ops/maintenance");
    const oldestAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const stuck = { userId: "00000000-0000-4000-8000-000000000001", analyses: 1, stories: 0, episodes: 0, visualBible: 0, media: 0, oldestAt };
    const fixed = { ...stuck, userId: "00000000-0000-4000-8000-000000000002" };
    function depsFor(users: (typeof stuck)[], settles: (userId: string) => boolean): MaintenanceDeps {
      let unsettled = [...users];
      return {
        // One page holds everyone here (no cursor needed).
        findUnsettledUsers: async (_staleBefore, _limit, cursor) => (cursor ? [] : unsettled),
        settle: {
          analyzer: async (userId) => {
            if (settles(userId)) unsettled = unsettled.filter((u) => u.userId !== userId);
          },
          stories: async () => undefined,
          episodes: async () => undefined,
          visual_bible: async () => undefined,
          media: async () => undefined,
        },
        pruneRateLimits: async () => 0,
        applyMediaRetention: async () => SUMMARY.mediaRetention,
        drainMediaTombstones: async () => ({ removed: 0, failed: false }),
        now: () => new Date(),
      };
    }
    vi.mocked(runMaintenance).mockImplementation((deps) => actual.runMaintenance(deps));

    // settleUnfinished logs and swallows a failed refund: the sweep must still fail the cron run.
    vi.mocked(createMaintenanceDeps).mockReturnValueOnce(depsFor([stuck], () => false));
    const stalled = await call(`Bearer ${SECRET}`);
    expect(stalled.status).toBe(500);
    expect(await stalled.json()).toMatchObject({ ok: false, settlement: { users: 1, progressedUsers: 0, stalled: true } });

    // One settled, one still stuck: a warning, not a failed run.
    vi.mocked(createMaintenanceDeps).mockReturnValueOnce(depsFor([stuck, fixed], (id) => id === fixed.userId));
    const partial = await call(`Bearer ${SECRET}`);
    expect(partial.status).toBe(200);
    expect(await partial.json()).toMatchObject({ ok: true, settlement: { progressedUsers: 1, remainingUsers: 1 } });
    expect(logger.warn).toHaveBeenCalledWith("ops.maintenance", expect.objectContaining({ ok: true }));
  });

  it("returns 500 when media retention failed, and reports retention in the summary (skipped by default)", async () => {
    const actual = await vi.importActual<typeof import("@/lib/ops/maintenance")>("@/lib/ops/maintenance");
    const deps = (retention: MaintenanceSummary["mediaRetention"]): MaintenanceDeps => ({
      findUnsettledUsers: async () => [],
      settle: {
        analyzer: async () => undefined,
        stories: async () => undefined,
        episodes: async () => undefined,
        visual_bible: async () => undefined,
        media: async () => undefined,
      },
      pruneRateLimits: async () => 0,
      applyMediaRetention: async () => retention,
      drainMediaTombstones: async () => ({ removed: 0, failed: false }),
      now: () => new Date(),
    });
    vi.mocked(runMaintenance).mockImplementation((d) => actual.runMaintenance(d));

    vi.mocked(createMaintenanceDeps).mockReturnValueOnce(deps(SUMMARY.mediaRetention));
    const skipped = await call(`Bearer ${SECRET}`);
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toMatchObject({ ok: true, mediaRetention: { status: "skipped" } });

    const ran = { ...SUMMARY.mediaRetention, status: "ran" as const, unapprovedDays: 30, unapproved: 3, approved: 0 };
    vi.mocked(createMaintenanceDeps).mockReturnValueOnce(deps(ran));
    const marked = await call(`Bearer ${SECRET}`);
    expect(marked.status).toBe(200);
    expect(await marked.json()).toMatchObject({ ok: true, mediaRetention: ran });

    vi.mocked(createMaintenanceDeps).mockReturnValueOnce(deps({ ...SUMMARY.mediaRetention, status: "failed", unapprovedDays: 30 }));
    const failed = await call(`Bearer ${SECRET}`);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ ok: false, mediaRetention: { status: "failed" } });
  });

  it("is not behind the session gate (Vercel Cron sends no cookies)", () => {
    expect(isProtectedPath("/api/cron/maintenance")).toBe(false);
  });

  it("has a max duration valid on every Vercel plan, above the sweep's time budget", async () => {
    const { MAINTENANCE_LIMITS } = await vi.importActual<typeof import("@/lib/ops/maintenance")>("@/lib/ops/maintenance");
    expect(maxDuration).toBe(60);
    expect(MAINTENANCE_LIMITS.timeBudgetMs).toBeLessThan(maxDuration * 1000 - 10_000);
  });
});

describe("vercel.json", () => {
  const root = join(__dirname, "..");
  const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
    crons?: { path: string; schedule: string }[];
  };

  it("schedules the maintenance route every 15 minutes and the media worker every minute", () => {
    expect(config.crons).toEqual([
      { path: "/api/cron/maintenance", schedule: "*/15 * * * *" },
      // Decision record D-2/D-10: per-minute crons need a paid Vercel plan.
      { path: "/api/cron/media", schedule: "* * * * *" },
    ]);
  });

  it("only points crons at existing routes under /api/cron", () => {
    for (const cron of config.crons ?? []) {
      expect(cron.path).toMatch(/^\/api\/cron\/[a-z-]+$/);
      expect(existsSync(join(root, "app", `${cron.path}/route.ts`))).toBe(true);
    }
  });
});
