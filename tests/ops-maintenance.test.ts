import { beforeEach, describe, expect, it, vi } from "vitest";

// The production dependencies (createMaintenanceDeps), faked: the service-role
// client's RPC and each paid tool's settleUnfinished.
const prod = vi.hoisted(() => ({
  rpc: vi.fn(),
  settleAnalyzer: vi.fn(),
  settleStories: vi.fn(),
  settleEpisodes: vi.fn(),
  settleVisualBible: vi.fn(),
  settleMedia: vi.fn(),
  pruneRateLimits: vi.fn(),
  drainMediaTombstones: vi.fn(),
  mediaRepository: { sentinel: "media repository" },
  mediaStorage: { sentinel: "media storage" },
  /** The service-role client createMediaRetentionStore was built over (the sweep's own). */
  retentionClients: [] as unknown[],
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: prod.rpc }) }));
vi.mock("@/lib/analyzer/service", () => ({ getAnalyzerService: () => ({ settleUnfinished: prod.settleAnalyzer }) }));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ settleUnfinished: prod.settleStories }) }));
vi.mock("@/lib/episodes/service", () => ({ getEpisodeService: () => ({ settleUnfinished: prod.settleEpisodes }) }));
vi.mock("@/lib/visual-bible/service", () => ({ getVisualBibleService: () => ({ settleUnfinished: prod.settleVisualBible }) }));
vi.mock("@/lib/media/service", () => ({ getMediaService: () => ({ settleUnfinished: prod.settleMedia }) }));
vi.mock("@/lib/rate-limit", () => ({ pruneRateLimits: prod.pruneRateLimits }));
vi.mock("@/lib/media/tombstones", () => ({ drainMediaTombstones: prod.drainMediaTombstones }));
vi.mock("@/lib/media/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/repository")>();
  return {
    getMediaRepository: () => prod.mediaRepository,
    // The real store over the faked service-role client: retention's RPC is checked by name and arguments.
    createMediaRetentionStore: (db: Parameters<typeof actual.createMediaRetentionStore>[0]) => {
      prod.retentionClients.push(db);
      return actual.createMediaRetentionStore(db);
    },
  };
});
vi.mock("@/lib/media/storage", () => ({ createSupabaseMediaStorage: () => prod.mediaStorage }));

import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { EPISODE_GENERATION_STALE_AFTER_MS } from "@/lib/config/episodes";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import { MEDIA_RETENTION_BATCH, MEDIA_RETENTION_CUTOFF_MARGIN_MS, type MediaRetentionRun } from "@/lib/media/retention";
import {
  MAINTENANCE_LIMITS,
  SWEEP_STALE_AFTER_MS,
  createMaintenanceDeps,
  runMaintenance,
  type Cursor,
  type MaintenanceDeps,
  type MaintenanceLimits,
  type Tool,
  type UnsettledUser,
} from "@/lib/ops/maintenance";

const NOW = new Date("2026-10-03T12:00:00.000Z");

/** Retention with no rule configured (the default): nothing read or written. */
const RETENTION_SKIPPED: MediaRetentionRun = {
  status: "skipped",
  unapprovedDays: null,
  approvedDays: null,
  unapproved: null,
  approved: null,
  more: false,
};

function userId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function user(
  n: number,
  counts: Partial<Pick<UnsettledUser, "analyses" | "stories" | "episodes" | "visualBible" | "media">> = {},
): UnsettledUser {
  return {
    userId: userId(n),
    analyses: counts.analyses ?? 0,
    stories: counts.stories ?? 0,
    episodes: counts.episodes ?? 0,
    visualBible: counts.visualBible ?? 0,
    media: counts.media ?? 0,
    // Oldest first: user 1 has the oldest run; all of them waited past the stale threshold.
    oldestAt: new Date(NOW.getTime() - 60 * 60_000 + n * 1000).toISOString(),
  };
}

/** Keyset-paged lookup over a fake ops_unsettled_users, like the SQL function. */
function fakeStore(initial: UnsettledUser[]) {
  let users = [...initial];
  const calls: { staleBefore: Date; limit: number; cursor: Cursor | null }[] = [];
  const after = (u: UnsettledUser, c: Cursor) =>
    u.oldestAt > c.oldestAt || (u.oldestAt === c.oldestAt && u.userId > c.userId);
  return {
    calls,
    settled(id: string) {
      users = users.filter((u) => u.userId !== id);
    },
    update(id: string, change: Partial<UnsettledUser>) {
      users = users.map((u) => (u.userId === id ? { ...u, ...change } : u));
    },
    has(id: string) {
      return users.some((u) => u.userId === id);
    },
    find: vi.fn(async (staleBefore: Date, limit: number, cursor: Cursor | null) => {
      calls.push({ staleBefore, limit, cursor });
      return users
        .filter((u) => !cursor || after(u, cursor))
        .sort((a, b) => (a.oldestAt === b.oldestAt ? a.userId.localeCompare(b.userId) : a.oldestAt.localeCompare(b.oldestAt)))
        .slice(0, limit);
    }),
  };
}

function makeDeps(store: ReturnType<typeof fakeStore>, overrides: Partial<MaintenanceDeps> = {}) {
  const settleCalls: { tool: Tool; userId: string }[] = [];
  const settleWith = (tool: Tool) =>
    vi.fn(async (id: string) => {
      settleCalls.push({ tool, userId: id });
      store.settled(id);
    });
  const deps: MaintenanceDeps = {
    findUnsettledUsers: store.find,
    settle: {
      analyzer: settleWith("analyzer"),
      stories: settleWith("stories"),
      episodes: settleWith("episodes"),
      visual_bible: settleWith("visual_bible"),
      media: settleWith("media"),
    },
    pruneRateLimits: vi.fn(async () => 7),
    applyMediaRetention: vi.fn(async () => RETENTION_SKIPPED),
    drainMediaTombstones: vi.fn(async () => ({ removed: 0, failed: false })),
    now: () => NOW,
    ...overrides,
  };
  return { deps, settleCalls };
}

/** Settles with every refund failing: the user's runs stay unsettled. */
function failingSettle() {
  return vi.fn(async () => undefined);
}

const SMALL: MaintenanceLimits = { batchSize: 2, scanLimit: 100, maxUsers: 100, concurrency: 2, timeBudgetMs: 40_000 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runMaintenance", () => {
  it("uses the tools' stale threshold and has bounded defaults", () => {
    expect(SWEEP_STALE_AFTER_MS).toBe(
      Math.max(ANALYSIS_STALE_AFTER_MS, STORY_GENERATION_STALE_AFTER_MS, EPISODE_GENERATION_STALE_AFTER_MS, VISUAL_BIBLE_STALE_AFTER_MS),
    );
    expect(MAINTENANCE_LIMITS.batchSize).toBeLessThanOrEqual(500); // ops_unsettled_users caps at 500
    expect(MAINTENANCE_LIMITS.maxUsers).toBeLessThanOrEqual(MAINTENANCE_LIMITS.scanLimit);
    expect(MAINTENANCE_LIMITS.scanLimit / MAINTENANCE_LIMITS.batchSize).toBeLessThanOrEqual(5); // a few lookups per scan
    expect(MAINTENANCE_LIMITS.timeBudgetMs).toBeLessThan(60_000); // the route's maxDuration
  });

  it("settles each user only in the tools with runs to settle, and prunes rate limits", async () => {
    const store = fakeStore([user(1, { analyses: 2, episodes: 1 }), user(2, { stories: 1 })]);
    const { deps, settleCalls } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(settleCalls).toHaveLength(3);
    expect(settleCalls).toEqual(
      expect.arrayContaining([
        { tool: "analyzer", userId: user(1).userId },
        { tool: "episodes", userId: user(1).userId },
        { tool: "stories", userId: user(2).userId },
      ]),
    );
    expect(store.calls[0].staleBefore).toEqual(new Date(NOW.getTime() - SWEEP_STALE_AFTER_MS));
    expect(deps.pruneRateLimits).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({
      ok: true,
      durationMs: 0,
      settlement: {
        usersFound: 2,
        users: 2,
        runsFound: { analyses: 2, stories: 1, episodes: 1, visualBible: 0, media: 0 },
        failedCalls: 0,
        batches: 2, // a full page, then an empty one
        stoppedEarly: false,
        lookupFailed: false,
        remainingUsers: 0,
        progressedUsers: 2,
        stalled: false,
      },
      rateLimits: { pruned: 7, failed: false },
      mediaRetention: RETENTION_SKIPPED,
      mediaTombstones: { removed: 0, failed: false },
    });
    expect(deps.applyMediaRetention).toHaveBeenCalledTimes(1);
    expect(deps.drainMediaTombstones).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("does nothing but prune when nobody has runs to settle", async () => {
    const store = fakeStore([]);
    const { deps, settleCalls } = makeDeps(store);
    const summary = await runMaintenance(deps, SMALL);
    expect(settleCalls).toEqual([]);
    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({
      usersFound: 0,
      users: 0,
      batches: 1,
      remainingUsers: 0,
      progressedUsers: 0,
      stalled: false,
    });
    expect(logger.info).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("reads every page with the keyset cursor, then counts again", async () => {
    const users = [1, 2, 3, 4, 5].map((n) => user(n, { analyses: 1 }));
    const store = fakeStore(users);
    // Users 1 and 2 never settle (e.g. the refund keeps failing).
    const stuck = new Set([users[0].userId, users[1].userId]);
    const { deps } = makeDeps(store);
    deps.settle.analyzer = vi.fn(async (id: string) => {
      if (!stuck.has(id)) store.settled(id);
    });

    const summary = await runMaintenance(deps, SMALL);

    expect(deps.settle.analyzer).toHaveBeenCalledTimes(5);
    expect(store.calls.map((c) => c.cursor?.userId ?? null)).toEqual([
      // the scan: 2 + 2 + 1 users
      null,
      users[1].userId,
      users[3].userId,
      // the recount: the two stuck users, then an empty page
      null,
      users[1].userId,
    ]);
    expect(summary.settlement).toMatchObject({
      usersFound: 5,
      users: 5,
      batches: 3,
      remainingUsers: 2,
      progressedUsers: 3,
      stalled: false,
      stoppedEarly: false,
    });
    // Some users made progress: not a failed run, but users left over are worth a look.
    expect(summary.ok).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("rotates the order between runs, so users that can't be settled never keep the others waiting", async () => {
    // Ten users whose refunds keep failing hold the oldest runs; a newer user is behind them.
    const stuck = Array.from({ length: 10 }, (_, i) => user(i + 1, { analyses: 1 }));
    const newer = user(11, { stories: 1 });
    const store = fakeStore([...stuck, newer]);
    const attemptedPerRun: string[][] = [];
    let attempted: string[] = [];
    let clock = NOW.getTime();
    const { deps } = makeDeps(store, { now: () => new Date(clock) });
    deps.settle.analyzer = vi.fn(async (id: string) => {
      attempted.push(id); // the refund fails again: still unsettled
    });
    deps.settle.stories = vi.fn(async (id: string) => {
      attempted.push(id);
      store.settled(id);
    });

    // Every run settles at most 3 users; oldest first, the newer user would never be reached.
    let runs = 0;
    while (store.has(newer.userId) && runs < 30) {
      attempted = [];
      await runMaintenance(deps, { ...SMALL, maxUsers: 3 });
      attemptedPerRun.push(attempted);
      runs += 1;
      clock += 15 * 60_000; // the next cron run
    }

    expect(store.has(newer.userId)).toBe(false);
    expect(runs).toBeLessThan(30);
    expect(attemptedPerRun.every((ids) => ids.length === 3)).toBe(true);
    // Not always the same three: the start of the order moves every run.
    expect(new Set(attemptedPerRun.map((ids) => [...ids].sort().join())).size).toBeGreaterThan(1);
    expect(attemptedPerRun[0].sort()).not.toEqual(stuck.slice(0, 3).map((u) => u.userId));
  });

  it("gives every stuck user a turn over a few runs", async () => {
    const users = Array.from({ length: 12 }, (_, i) => user(i + 1, { episodes: 1 }));
    const store = fakeStore(users);
    let clock = NOW.getTime();
    const { deps } = makeDeps(store, { now: () => new Date(clock) });
    const attempts = new Map<string, number>();
    deps.settle.episodes = vi.fn(async (id: string) => {
      attempts.set(id, (attempts.get(id) ?? 0) + 1);
    });

    for (let run = 0; run < 24; run += 1) {
      await runMaintenance(deps, { ...SMALL, maxUsers: 3 });
      clock += 15 * 60_000;
    }

    expect(attempts.size).toBe(12);
  });

  it("uses one order within a run (overlapping runs started together pick the same users)", async () => {
    const users = Array.from({ length: 8 }, (_, i) => user(i + 1, { analyses: 1 }));
    const orders: string[][] = [];
    for (let i = 0; i < 2; i += 1) {
      const store = fakeStore(users);
      const { deps } = makeDeps(store);
      const order: string[] = [];
      deps.settle.analyzer = vi.fn(async (id: string) => {
        order.push(id);
      });
      await runMaintenance(deps, { ...SMALL, maxUsers: 4, concurrency: 1 });
      orders.push(order);
    }
    expect(orders[0]).toEqual(orders[1]);
  });

  it("never settles a user twice in one run when they show up again on a later page", async () => {
    const a = user(1, { analyses: 1 });
    const b = user(2, { analyses: 1 });
    const c = user(3, { analyses: 1 });
    const store = fakeStore([]);
    // A page visit settled part of `a` concurrently, which moved its oldest run behind the cursor.
    const moved = { ...a, oldestAt: NOW.toISOString() };
    store.find
      .mockResolvedValueOnce([a, b])
      .mockResolvedValueOnce([moved, c])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]); // the recount
    const { deps } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(vi.mocked(deps.settle.analyzer).mock.calls.map(([id]) => id).sort()).toEqual(
      [a.userId, b.userId, c.userId].sort(),
    );
    expect(store.find.mock.calls.map(([, , cursor]) => cursor)).toEqual([
      null,
      { oldestAt: b.oldestAt, userId: b.userId },
      { oldestAt: c.oldestAt, userId: c.userId },
      null,
    ]);
    expect(summary.settlement).toMatchObject({ usersFound: 3, users: 3, batches: 3, remainingUsers: 0 });
  });

  it("stops at maxUsers and reports that it stopped early", async () => {
    const store = fakeStore([1, 2, 3, 4, 5].map((n) => user(n, { stories: 1 })));
    const { deps } = makeDeps(store);

    const summary = await runMaintenance(deps, { ...SMALL, maxUsers: 3 });

    expect(deps.settle.stories).toHaveBeenCalledTimes(3);
    expect(summary.settlement).toMatchObject({
      usersFound: 5,
      users: 3,
      stoppedEarly: true,
      remainingUsers: 2,
      progressedUsers: 3,
    });
    expect(summary.ok).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("reads at most scanLimit users", async () => {
    const store = fakeStore([1, 2, 3, 4, 5].map((n) => user(n, { stories: 1 })));
    const { deps } = makeDeps(store);

    const summary = await runMaintenance(deps, { ...SMALL, scanLimit: 3, maxUsers: 2 });

    expect(store.calls.slice(0, 2).map((c) => c.limit)).toEqual([2, 1]);
    expect(deps.settle.stories).toHaveBeenCalledTimes(2);
    expect(summary.settlement).toMatchObject({ usersFound: 3, users: 2, batches: 2, stoppedEarly: true });
  });

  it("starts no new user after the time budget", async () => {
    const store = fakeStore([1, 2, 3, 4].map((n) => user(n, { analyses: 1 })));
    let clock = NOW.getTime();
    const { deps } = makeDeps(store, { now: () => new Date(clock) });
    deps.settle.analyzer = vi.fn(async (id: string) => {
      clock += 25_000; // each user takes 25 s
      store.settled(id);
    });

    const summary = await runMaintenance(deps, { ...SMALL, concurrency: 1, timeBudgetMs: 40_000 });

    expect(deps.settle.analyzer).toHaveBeenCalledTimes(2);
    expect(summary.settlement).toMatchObject({ users: 2, stoppedEarly: true, remainingUsers: 2, progressedUsers: 2 });
    expect(summary.durationMs).toBe(50_000);
  });

  it("stops reading users when the time budget is used up", async () => {
    const store = fakeStore([1, 2, 3, 4, 5].map((n) => user(n, { analyses: 1 })));
    let clock = NOW.getTime();
    const find = store.find.getMockImplementation()!;
    store.find.mockImplementation(async (...args) => {
      clock += 30_000; // a slow lookup
      return find(...args);
    });
    const { deps } = makeDeps(store, { now: () => new Date(clock) });

    const summary = await runMaintenance(deps, { ...SMALL, timeBudgetMs: 40_000 });

    expect(summary.settlement).toMatchObject({ usersFound: 4, batches: 2, users: 0, stoppedEarly: true });
  });

  it("limits how many users are settled at the same time", async () => {
    const store = fakeStore([1, 2, 3, 4, 5, 6].map((n) => user(n, { episodes: 1 })));
    let active = 0;
    let peak = 0;
    const { deps } = makeDeps(store);
    deps.settle.episodes = vi.fn(async (id: string) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      store.settled(id);
    });

    await runMaintenance(deps, { ...SMALL, batchSize: 6, concurrency: 3 });

    expect(deps.settle.episodes).toHaveBeenCalledTimes(6);
    expect(peak).toBe(3);
  });

  it("counts a settle call that throws, keeps going and fails the run", async () => {
    const store = fakeStore([user(1, { analyses: 1, stories: 1 }), user(2, { analyses: 1 })]);
    const { deps } = makeDeps(store);
    deps.settle.analyzer = vi.fn(async (id: string) => {
      if (id === user(1).userId) throw new Error("db down");
      store.settled(id);
    });

    const summary = await runMaintenance(deps, SMALL);

    expect(deps.settle.stories).toHaveBeenCalledWith(user(1).userId); // the other tool still runs
    expect(deps.settle.analyzer).toHaveBeenCalledWith(user(2).userId);
    expect(summary.ok).toBe(false);
    expect(summary.settlement.failedCalls).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      "ops.settle_failed",
      expect.objectContaining({ tool: "analyzer", userId: user(1).userId }),
    );
    expect(logger.error).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("fails the run when no attempted user made progress (e.g. every refund fails)", async () => {
    const store = fakeStore([user(1, { analyses: 1 }), user(2, { stories: 2 }), user(3, { episodes: 1 })]);
    const { deps } = makeDeps(store);
    // settleUnfinished logs and swallows a failed refund: nothing throws, nothing settles.
    deps.settle = {
      analyzer: failingSettle(),
      stories: failingSettle(),
      episodes: failingSettle(),
      visual_bible: failingSettle(),
      media: failingSettle(),
    };

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.ok).toBe(false);
    expect(summary.settlement).toMatchObject({
      users: 3,
      failedCalls: 0,
      remainingUsers: 3,
      progressedUsers: 0,
      stalled: true,
    });
    expect(logger.error).toHaveBeenCalledWith("ops.settle_stalled", { users: 3, overdue: 3 });
    expect(logger.error).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("counts a processing run moved to failed with its refund still pending as no progress", async () => {
    const store = fakeStore([user(1, { analyses: 1 })]);
    const { deps } = makeDeps(store);
    // markFailed bumped updated_at, the refund failed: the user is still listed, now at the end.
    deps.settle.analyzer = vi.fn(async (id: string) => store.update(id, { oldestAt: NOW.toISOString() }));

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.ok).toBe(false);
    expect(summary.settlement).toMatchObject({ progressedUsers: 0, stalled: true });
  });

  it("treats fewer runs left as progress", async () => {
    const store = fakeStore([user(1, { analyses: 2 }), user(2, { stories: 1 })]);
    const { deps } = makeDeps(store);
    deps.settle = {
      analyzer: vi.fn(async (id: string) => store.update(id, { analyses: 1 })), // one of two refunds went through
      stories: failingSettle(),
      episodes: failingSettle(),
      visual_bible: failingSettle(),
      media: failingSettle(),
    };

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({ progressedUsers: 1, remainingUsers: 2, stalled: false });
    expect(logger.warn).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("doesn't call it stalled when only recent refunds were deferred", async () => {
    // Failed two minutes ago: a refund may still be deferred while the charge could be landing.
    const recent = { ...user(1, { analyses: 1 }), oldestAt: new Date(NOW.getTime() - 2 * 60_000).toISOString() };
    const store = fakeStore([recent]);
    const { deps } = makeDeps(store);
    deps.settle.analyzer = failingSettle();

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({ users: 1, progressedUsers: 0, stalled: false, remainingUsers: 1 });
    expect(logger.error).not.toHaveBeenCalledWith("ops.settle_stalled", expect.anything());
    expect(logger.warn).toHaveBeenCalledWith("ops.maintenance", summary);
  });

  it("doesn't judge progress from a recount that was cut off before the attempted users", async () => {
    const users = [1, 2, 3, 4].map((n) => user(n, { analyses: 1 }));
    const store = fakeStore(users);
    const { deps } = makeDeps(store);
    // Every attempted user moves to the end of the list, past what the recount reads.
    deps.settle.analyzer = vi.fn(async (id: string) => store.update(id, { oldestAt: NOW.toISOString() }));

    const summary = await runMaintenance(deps, { ...SMALL, scanLimit: 2, maxUsers: 2 });

    expect(summary.settlement).toMatchObject({ users: 2, remainingUsers: 2, progressedUsers: null, stalled: false });
  });

  it("reports a failed user lookup", async () => {
    const store = fakeStore([]);
    store.find.mockRejectedValue(new Error("rpc failed"));
    const { deps, settleCalls } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(settleCalls).toEqual([]);
    expect(summary.ok).toBe(false);
    expect(summary.settlement).toMatchObject({
      lookupFailed: true,
      remainingUsers: null,
      progressedUsers: null,
      batches: 0,
      stalled: false,
    });
    expect(summary.rateLimits).toEqual({ pruned: 7, failed: false });
    expect(logger.error).toHaveBeenCalledWith("ops.unsettled_lookup_failed", expect.anything());
  });

  it("still settles the users read before a later page failed", async () => {
    const store = fakeStore([1, 2, 3].map((n) => user(n, { analyses: 1 })));
    const find = store.find.getMockImplementation()!;
    store.find.mockImplementationOnce(find).mockRejectedValueOnce(new Error("rpc failed"));
    const { deps } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(deps.settle.analyzer).toHaveBeenCalledTimes(2);
    expect(summary.ok).toBe(false);
    expect(summary.settlement).toMatchObject({ usersFound: 2, users: 2, lookupFailed: true, remainingUsers: null });
  });

  it("still settles when pruning rate limits fails", async () => {
    const store = fakeStore([user(1, { analyses: 1 })]);
    const { deps } = makeDeps(store, { pruneRateLimits: vi.fn(async () => Promise.reject(new Error("no table"))) });

    const summary = await runMaintenance(deps, SMALL);

    expect(deps.settle.analyzer).toHaveBeenCalledTimes(1);
    expect(summary.ok).toBe(false);
    expect(summary.rateLimits).toEqual({ pruned: null, failed: true });
    expect(logger.error).toHaveBeenCalledWith("ops.rate_limit_prune_failed", expect.anything());
  });

  it("removes deleted media files every run, before settling, even with nobody to settle", async () => {
    const order: string[] = [];
    const store = fakeStore([user(1, { analyses: 1 })]);
    const { deps } = makeDeps(store, {
      drainMediaTombstones: vi.fn(async () => {
        order.push("tombstones");
        return { removed: 3, failed: false };
      }),
    });
    deps.settle.analyzer = vi.fn(async (id: string) => {
      order.push("settle");
      store.settled(id);
    });

    const summary = await runMaintenance(deps, SMALL);
    expect(order).toEqual(["tombstones", "settle"]);
    expect(summary.ok).toBe(true);
    expect(summary.mediaTombstones).toEqual({ removed: 3, failed: false });

    const idle = makeDeps(fakeStore([]));
    const idleSummary = await runMaintenance(idle.deps, SMALL);
    expect(idle.deps.drainMediaTombstones).toHaveBeenCalledTimes(1);
    expect(idleSummary.mediaTombstones).toEqual({ removed: 0, failed: false });
  });

  it("still settles when removing deleted media files fails, and fails the run", async () => {
    for (const drain of [
      vi.fn(async () => ({ removed: 0, failed: true })),
      vi.fn(async () => Promise.reject(new Error("storage down"))),
    ]) {
      vi.mocked(logger.error).mockClear();
      const store = fakeStore([user(1, { analyses: 1 })]);
      const { deps } = makeDeps(store, { drainMediaTombstones: drain });

      const summary = await runMaintenance(deps, SMALL);

      expect(deps.settle.analyzer).toHaveBeenCalledTimes(1);
      expect(summary.ok).toBe(false);
      expect(summary.mediaTombstones.failed).toBe(true);
      expect(logger.error).toHaveBeenCalledWith("ops.maintenance", summary);
    }
    expect(logger.error).toHaveBeenCalledWith("ops.media_tombstones_failed", expect.anything());
  });

  it("applies media retention every run, after pruning and before the tombstone drain (its files go in the same run)", async () => {
    const order: string[] = [];
    const marked: MediaRetentionRun = {
      status: "ran",
      unapprovedDays: 30,
      approvedDays: null,
      unapproved: 4,
      approved: 0,
      more: false,
    };
    const store = fakeStore([user(1, { analyses: 1 })]);
    const { deps } = makeDeps(store, {
      pruneRateLimits: vi.fn(async () => {
        order.push("prune");
        return 0;
      }),
      applyMediaRetention: vi.fn(async () => {
        order.push("retention");
        return marked;
      }),
      drainMediaTombstones: vi.fn(async () => {
        order.push("tombstones");
        return { removed: 4, failed: false };
      }),
    });
    deps.settle.analyzer = vi.fn(async (id: string) => {
      order.push("settle");
      store.settled(id);
    });

    const summary = await runMaintenance(deps, SMALL);
    expect(order).toEqual(["prune", "retention", "tombstones", "settle"]);
    expect(summary.ok).toBe(true);
    expect(summary.mediaRetention).toEqual(marked);

    // Off (the default) is a normal, successful run that reports "skipped".
    const idle = makeDeps(fakeStore([]));
    const idleSummary = await runMaintenance(idle.deps, SMALL);
    expect(idle.deps.applyMediaRetention).toHaveBeenCalledTimes(1);
    expect(idleSummary.ok).toBe(true);
    expect(idleSummary.mediaRetention).toEqual(RETENTION_SKIPPED);
  });

  it("still drains and settles when retention fails, and fails the run", async () => {
    const failed: MediaRetentionRun = { ...RETENTION_SKIPPED, status: "failed", unapprovedDays: 30 };
    for (const applyMediaRetention of [
      vi.fn(async () => failed),
      // runMediaRetention never throws; the sweep has a backstop anyway.
      vi.fn(async () => Promise.reject(new Error("rpc crashed"))),
    ]) {
      vi.mocked(logger.error).mockClear();
      const store = fakeStore([user(1, { analyses: 1 })]);
      const { deps } = makeDeps(store, { applyMediaRetention });

      const summary = await runMaintenance(deps, SMALL);

      expect(deps.drainMediaTombstones).toHaveBeenCalledTimes(1);
      expect(deps.settle.analyzer).toHaveBeenCalledTimes(1);
      expect(summary.ok).toBe(false);
      expect(summary.mediaRetention.status).toBe("failed");
      expect(logger.error).toHaveBeenCalledWith("ops.maintenance", summary);
    }
    expect(logger.error).toHaveBeenCalledWith("ops.media_retention_failed", expect.anything());
  });

  it("puts counts only in its summary and logs, never user ids", async () => {
    const store = fakeStore([user(1, { analyses: 1 }), user(2, { stories: 1 })]);
    const { deps } = makeDeps(store);
    deps.settle = {
      analyzer: failingSettle(),
      stories: failingSettle(),
      episodes: failingSettle(),
      visual_bible: failingSettle(),
      media: failingSettle(),
    };

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.settlement.stalled).toBe(true);
    const logged = JSON.stringify([summary, vi.mocked(logger.error).mock.calls, vi.mocked(logger.warn).mock.calls]);
    expect(logged).toContain("ops.settle_stalled");
    expect(logged).not.toContain(user(1).userId);
    expect(logged).not.toContain(user(2).userId);
  });
});

describe("media jobs in the sweep", () => {
  it("settles a user's media jobs through the media tool, after the text tools, and counts them", async () => {
    const store = fakeStore([user(1, { analyses: 1, media: 2 }), user(2, { media: 1 })]);
    const { deps, settleCalls } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(settleCalls.filter((call) => call.userId === user(1).userId).map((call) => call.tool)).toEqual(["analyzer", "media"]);
    expect(settleCalls).toEqual(expect.arrayContaining([{ tool: "media", userId: user(2).userId }]));
    expect(deps.settle.stories).not.toHaveBeenCalled();
    expect(deps.settle.episodes).not.toHaveBeenCalled();
    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({
      users: 2,
      runsFound: { analyses: 1, stories: 0, episodes: 0, visualBible: 0, media: 3 },
      remainingUsers: 0,
      progressedUsers: 2,
      stalled: false,
    });
  });

  it("counts settled media jobs as progress, and stalls the run when no media refund goes through", async () => {
    // One of two pending media refunds went through: progress.
    const partial = fakeStore([user(1, { media: 2 })]);
    const first = makeDeps(partial);
    first.deps.settle.media = vi.fn(async (id: string) => partial.update(id, { media: 1 }));
    const progressed = await runMaintenance(first.deps, SMALL);
    expect(progressed.ok).toBe(true);
    expect(progressed.settlement).toMatchObject({ progressedUsers: 1, remainingUsers: 1, stalled: false });

    // Every media refund fails (settleUnfinished swallows it): the run fails like for any tool.
    const stuck = fakeStore([user(1, { media: 1 })]);
    const second = makeDeps(stuck);
    second.deps.settle.media = failingSettle();
    const stalled = await runMaintenance(second.deps, SMALL);
    expect(stalled.ok).toBe(false);
    expect(stalled.settlement).toMatchObject({ users: 1, progressedUsers: 0, stalled: true });
  });

  it("keeps the text tools' threshold: media's own criteria live in ops_unsettled_users, not in it", () => {
    // Folding media's 10-minute claim threshold in would delay every text-tool settlement.
    expect(SWEEP_STALE_AFTER_MS).toBe(
      Math.max(ANALYSIS_STALE_AFTER_MS, STORY_GENERATION_STALE_AFTER_MS, EPISODE_GENERATION_STALE_AFTER_MS, VISUAL_BIBLE_STALE_AFTER_MS),
    );
    expect(SWEEP_STALE_AFTER_MS).toBeLessThan(MEDIA_TIMINGS.claimedStaleMs);
  });
});

describe("visual-bible runs in the sweep", () => {
  it("settles a user's visual-bible runs through its own tool, after episodes and before media, and counts them", async () => {
    const store = fakeStore([user(1, { episodes: 1, visualBible: 2, media: 1 }), user(2, { visualBible: 1 })]);
    const { deps, settleCalls } = makeDeps(store);

    const summary = await runMaintenance(deps, SMALL);

    expect(settleCalls.filter((call) => call.userId === user(1).userId).map((call) => call.tool)).toEqual([
      "episodes",
      "visual_bible",
      "media",
    ]);
    expect(settleCalls).toEqual(expect.arrayContaining([{ tool: "visual_bible", userId: user(2).userId }]));
    expect(deps.settle.analyzer).not.toHaveBeenCalled();
    expect(deps.settle.stories).not.toHaveBeenCalled();
    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({
      users: 2,
      runsFound: { analyses: 0, stories: 0, episodes: 1, visualBible: 3, media: 1 },
      remainingUsers: 0,
      progressedUsers: 2,
      stalled: false,
    });
  });

  it("counts settled visual-bible runs as progress, and stalls the run when none of their refunds goes through", async () => {
    const partial = fakeStore([user(1, { visualBible: 2 })]);
    const first = makeDeps(partial);
    first.deps.settle.visual_bible = vi.fn(async (id: string) => partial.update(id, { visualBible: 1 }));
    const progressed = await runMaintenance(first.deps, SMALL);
    expect(progressed.ok).toBe(true);
    expect(progressed.settlement).toMatchObject({ progressedUsers: 1, remainingUsers: 1, stalled: false });

    const stuck = fakeStore([user(1, { visualBible: 1 })]);
    const second = makeDeps(stuck);
    second.deps.settle.visual_bible = failingSettle();
    const stalled = await runMaintenance(second.deps, SMALL);
    expect(stalled.ok).toBe(false);
    expect(stalled.settlement).toMatchObject({ users: 1, progressedUsers: 0, stalled: true });
  });

  it("treats a visual-bible run as interrupted no earlier than its own threshold", () => {
    expect(SWEEP_STALE_AFTER_MS).toBeGreaterThanOrEqual(VISUAL_BIBLE_STALE_AFTER_MS);
  });
});

describe("createMaintenanceDeps", () => {
  const ROW = {
    user_id: userId(1),
    analyses: 1,
    stories: 0,
    episodes: 2,
    visual_bible: 4,
    media: 3,
    oldest_at: "2026-10-03T11:00:00.000Z",
  };

  beforeEach(() => {
    prod.rpc.mockResolvedValue({ data: [ROW], error: null });
    for (const settle of [prod.settleAnalyzer, prod.settleStories, prod.settleEpisodes, prod.settleVisualBible, prod.settleMedia]) {
      settle.mockResolvedValue(undefined);
    }
    prod.drainMediaTombstones.mockResolvedValue({ removed: 0, failed: false });
  });

  it("drains media tombstones with the media repository and storage (Storage only; no media configuration needed)", async () => {
    prod.drainMediaTombstones.mockResolvedValueOnce({ removed: 4, failed: false });
    const deps = createMaintenanceDeps();
    await expect(deps.drainMediaTombstones()).resolves.toEqual({ removed: 4, failed: false });
    expect(prod.drainMediaTombstones).toHaveBeenCalledWith({ repo: prod.mediaRepository, storage: prod.mediaStorage });
  });

  it("wires retention off by default: no database call, reported as skipped", async () => {
    vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "");
    vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "");
    try {
      const deps = createMaintenanceDeps();
      await expect(deps.applyMediaRetention()).resolves.toEqual(RETENTION_SKIPPED);
      expect(prod.rpc).not.toHaveBeenCalled();

      // An invalid value is off too (never a deletion on a bad setting).
      vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "3");
      vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "forever");
      await expect(deps.applyMediaRetention()).resolves.toEqual(RETENTION_SKIPPED);
      expect(prod.rpc).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("wires retention to media_retention_sweep over the sweep's service-role client when days are set (read each run)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "30");
    vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "");
    try {
      prod.retentionClients.length = 0;
      prod.rpc.mockResolvedValueOnce({ data: [{ unapproved: 2, approved: 0 }], error: null });
      const deps = createMaintenanceDeps();
      await expect(deps.applyMediaRetention()).resolves.toEqual({
        status: "ran",
        unapprovedDays: 30,
        approvedDays: null,
        unapproved: 2,
        approved: 0,
        more: false,
      });
      expect(prod.rpc).toHaveBeenCalledWith("media_retention_sweep", {
        p_unapproved_before: new Date(NOW.getTime() - 30 * 86_400_000 - MEDIA_RETENTION_CUTOFF_MARGIN_MS).toISOString(),
        p_approved_before: null,
        p_limit: MEDIA_RETENTION_BATCH,
      });
      expect(prod.retentionClients).toEqual([expect.objectContaining({ rpc: prod.rpc })]);

      // Settings are read on every run: switching the rule off stops it without a restart.
      vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "");
      prod.rpc.mockClear();
      await expect(deps.applyMediaRetention()).resolves.toEqual(RETENTION_SKIPPED);
      expect(prod.rpc).not.toHaveBeenCalled();

      // A database error is reported, never thrown.
      vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "90");
      prod.rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "bad cutoff" } });
      await expect(deps.applyMediaRetention()).resolves.toMatchObject({ status: "failed", approvedDays: 90 });
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it("reads ops_unsettled_users by name, including the visual-bible and media counts", async () => {
    const deps = createMaintenanceDeps();
    const staleBefore = new Date("2026-10-03T11:54:00.000Z");

    const users = await deps.findUnsettledUsers(staleBefore, 50, { oldestAt: "2026-10-03T10:00:00.000Z", userId: userId(9) });

    expect(prod.rpc).toHaveBeenCalledWith("ops_unsettled_users", {
      p_stale_before: staleBefore.toISOString(),
      p_limit: 50,
      p_after_oldest: "2026-10-03T10:00:00.000Z",
      p_after_user: userId(9),
    });
    expect(users).toEqual([
      { userId: userId(1), analyses: 1, stories: 0, episodes: 2, visualBible: 4, media: 3, oldestAt: "2026-10-03T11:00:00.000Z" },
    ]);

    prod.rpc.mockResolvedValueOnce({ data: null, error: new Error("rpc failed") });
    await expect(deps.findUnsettledUsers(staleBefore, 50, null)).rejects.toThrow("rpc failed");
  });

  it("settles media through the media service's settleUnfinished, and each text tool through its own", async () => {
    const deps = createMaintenanceDeps();

    await deps.settle.media(userId(1));
    expect(prod.settleMedia).toHaveBeenCalledWith(userId(1));
    expect(prod.settleAnalyzer).not.toHaveBeenCalled();

    await deps.settle.analyzer(userId(2));
    await deps.settle.stories(userId(3));
    await deps.settle.episodes(userId(4));
    await deps.settle.visual_bible(userId(5));
    expect(prod.settleAnalyzer).toHaveBeenCalledWith(userId(2));
    expect(prod.settleStories).toHaveBeenCalledWith(userId(3));
    expect(prod.settleEpisodes).toHaveBeenCalledWith(userId(4));
    expect(prod.settleVisualBible).toHaveBeenCalledWith(userId(5));
    expect(prod.settleMedia).toHaveBeenCalledTimes(1);
    expect(Object.keys(deps.settle).sort()).toEqual(["analyzer", "episodes", "media", "stories", "visual_bible"]);
  });

  it("runs a whole sweep over the production wiring: a media-only user is settled by the media service", async () => {
    // The first lookup lists the user; after settling, nobody is left.
    prod.rpc.mockResolvedValueOnce({ data: [{ ...ROW, analyses: 0, episodes: 0, visual_bible: 0 }], error: null });
    prod.rpc.mockResolvedValue({ data: [], error: null });
    prod.pruneRateLimits.mockResolvedValue(0);

    const summary = await runMaintenance(createMaintenanceDeps(), SMALL);

    expect(prod.settleMedia).toHaveBeenCalledWith(userId(1));
    expect(prod.settleAnalyzer).not.toHaveBeenCalled();
    expect(prod.settleVisualBible).not.toHaveBeenCalled();
    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({ users: 1, runsFound: { media: 3 }, progressedUsers: 1 });
  });

  it("runs a whole sweep over the production wiring: a visual-bible-only user is settled by the visual-bible service", async () => {
    prod.rpc.mockResolvedValueOnce({ data: [{ ...ROW, analyses: 0, episodes: 0, media: 0, visual_bible: 2 }], error: null });
    prod.rpc.mockResolvedValue({ data: [], error: null });
    prod.pruneRateLimits.mockResolvedValue(0);

    const summary = await runMaintenance(createMaintenanceDeps(), SMALL);

    expect(prod.settleVisualBible).toHaveBeenCalledWith(userId(1));
    expect(prod.settleMedia).not.toHaveBeenCalled();
    expect(prod.settleEpisodes).not.toHaveBeenCalled();
    expect(summary.ok).toBe(true);
    expect(summary.settlement).toMatchObject({ users: 1, runsFound: { visualBible: 2, media: 0 }, progressedUsers: 1 });
  });
});
