import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { EPISODE_GENERATION_STALE_AFTER_MS } from "@/lib/config/episodes";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { logger } from "@/lib/logger";
import {
  MAINTENANCE_LIMITS,
  SWEEP_STALE_AFTER_MS,
  runMaintenance,
  type Cursor,
  type MaintenanceDeps,
  type MaintenanceLimits,
  type Tool,
  type UnsettledUser,
} from "@/lib/ops/maintenance";

const NOW = new Date("2026-10-03T12:00:00.000Z");

function userId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function user(n: number, counts: Partial<Pick<UnsettledUser, "analyses" | "stories" | "episodes">> = {}): UnsettledUser {
  return {
    userId: userId(n),
    analyses: counts.analyses ?? 0,
    stories: counts.stories ?? 0,
    episodes: counts.episodes ?? 0,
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
    settle: { analyzer: settleWith("analyzer"), stories: settleWith("stories"), episodes: settleWith("episodes") },
    pruneRateLimits: vi.fn(async () => 7),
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
      Math.max(ANALYSIS_STALE_AFTER_MS, STORY_GENERATION_STALE_AFTER_MS, EPISODE_GENERATION_STALE_AFTER_MS),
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
        runsFound: { analyses: 2, stories: 1, episodes: 1 },
        failedCalls: 0,
        batches: 2, // a full page, then an empty one
        stoppedEarly: false,
        lookupFailed: false,
        remainingUsers: 0,
        progressedUsers: 2,
        stalled: false,
      },
      rateLimits: { pruned: 7, failed: false },
    });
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
    deps.settle = { analyzer: failingSettle(), stories: failingSettle(), episodes: failingSettle() };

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

  it("puts counts only in its summary and logs, never user ids", async () => {
    const store = fakeStore([user(1, { analyses: 1 }), user(2, { stories: 1 })]);
    const { deps } = makeDeps(store);
    deps.settle = { analyzer: failingSettle(), stories: failingSettle(), episodes: failingSettle() };

    const summary = await runMaintenance(deps, SMALL);

    expect(summary.settlement.stalled).toBe(true);
    const logged = JSON.stringify([summary, vi.mocked(logger.error).mock.calls, vi.mocked(logger.warn).mock.calls]);
    expect(logged).toContain("ops.settle_stalled");
    expect(logged).not.toContain(user(1).userId);
    expect(logged).not.toContain(user(2).userId);
  });
});
