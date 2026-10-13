import "server-only";

import { createHash } from "node:crypto";

import { getAnalyzerService } from "@/lib/analyzer/service";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { EPISODE_GENERATION_STALE_AFTER_MS } from "@/lib/config/episodes";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { getEpisodeService } from "@/lib/episodes/service";
import { logger } from "@/lib/logger";
import { getMediaRetention } from "@/lib/media/config";
import { createMediaRetentionStore, getMediaRepository } from "@/lib/media/repository";
import { runMediaRetention, type MediaRetentionRun } from "@/lib/media/retention";
import { getMediaService } from "@/lib/media/service";
import { createSupabaseMediaStorage } from "@/lib/media/storage";
import { drainMediaTombstones, type TombstoneDrain } from "@/lib/media/tombstones";
import { pruneRateLimits } from "@/lib/rate-limit";
import { getStoryService } from "@/lib/stories/service";
import { createAdminClient } from "@/lib/supabase/admin";
import { getVisualBibleService } from "@/lib/visual-bible/service";

/**
 * The global maintenance sweep (app/api/cron/maintenance, run by Vercel Cron).
 *
 * Interrupted AI runs (processing past the stale threshold) and refunds that
 * didn't go through (failed, not refunded) otherwise settle only when the same
 * user comes back to that tool. The sweep finds those users across all paid
 * tools — the text tools (the analyzer, stories, episodes and the visual
 * bible) and media jobs (ops_unsettled_users, service-role) — and calls each
 * tool's own settleUnfinished(userId): the
 * exact code a page visit runs, so a run is failed and refunded once,
 * idempotently, through the credit service. Nothing here touches runs, jobs
 * or the ledger directly.
 *
 * Media jobs follow their own rules, inside ops_unsettled_users and the media
 * service (decision record D-3): only claims older than 10 minutes and
 * failed or cancelled jobs with a refund pending are listed, and the media
 * settleUnfinished is database-only — it never calls a provider, never
 * submits and never touches a job a worker has (lib/media/worker.ts runs
 * those). The text tools' stale threshold below doesn't apply to media.
 *
 * It also prunes expired rate-limit windows, applies media retention — OFF
 * unless the Product Owner set days (MEDIA_RETENTION_*_DAYS; runMediaRetention,
 * lib/media/retention.ts: one bounded database call that marks old files
 * deleted, never a job or the ledger; "skipped" when no rule is set) — and
 * deletes the Storage files of deleted media assets (drainMediaTombstones, one
 * batch per run, right after retention: Storage and the tombstone table only,
 * never a provider). The media worker drains them too, but it doesn't run
 * while media is switched off, and deleted files — a deleted account's
 * included — must not wait for the kill switch.
 * Bounded per run: up to
 * `scanLimit` users are read (keyset-paged), and up to `maxUsers` of them are
 * settled, a few at a time, within a time budget below the route's
 * maxDuration; what's left is picked up by the next run. The users to settle
 * are taken in an order that changes every run (a hash of the user id salted
 * with the run's start time), not oldest first: users whose runs can't be
 * settled (e.g. a refund that keeps failing) keep their place at the head of
 * the oldest-first list, and would otherwise use up every run's cap or time
 * budget and keep the users behind them unsettled.
 *
 * After settling, the users are counted again: the attempted users that have
 * fewer runs left made progress. When users were attempted and none made
 * progress although some had waited past the stale threshold (so no refund
 * could still be legitimately deferred), settling itself is failing — e.g.
 * every refund is rejected — and the run fails (ops.settle_stalled, HTTP 500),
 * even though settleUnfinished swallows and logs its own failures.
 *
 * The summary holds counts only (no user ids).
 */

export const MAINTENANCE_LIMITS = {
  /** Users read per ops_unsettled_users call (the function returns at most 500). */
  batchSize: 500,
  /** Users read per run at most: the pool a run picks from, and how far the recount looks. */
  scanLimit: 2_000,
  /** Users settled per run at most (the next run continues). */
  maxUsers: 200,
  /** Users settled at the same time (each settles its tools one after another). */
  concurrency: 4,
  /** No new user is started after this long (the route's maxDuration is 60 s). */
  timeBudgetMs: 40_000,
} as const;

export type MaintenanceLimits = {
  batchSize: number;
  /** Defaults to MAINTENANCE_LIMITS.scanLimit; never below maxUsers. */
  scanLimit?: number;
  maxUsers: number;
  concurrency: number;
  timeBudgetMs: number;
};

/**
 * A run is treated as interrupted once it is stale for every text tool (all
 * four thresholds are 6 minutes today). Each service applies its own
 * threshold again, so the sweep never settles a run its tool considers still
 * running. Media jobs have their own criteria (ops_unsettled_users), not this.
 */
export const SWEEP_STALE_AFTER_MS = Math.max(
  ANALYSIS_STALE_AFTER_MS,
  STORY_GENERATION_STALE_AFTER_MS,
  EPISODE_GENERATION_STALE_AFTER_MS,
  VISUAL_BIBLE_STALE_AFTER_MS,
);

export type Tool = "analyzer" | "stories" | "episodes" | "visual_bible" | "media";
/** Settled in this order for each user: the cheap text tools first (the visual bible after episodes), media last. */
const TOOLS: readonly Tool[] = ["analyzer", "stories", "episodes", "visual_bible", "media"];

export type UnsettledUser = {
  userId: string;
  /** Runs to settle per tool. */
  analyses: number;
  stories: number;
  episodes: number;
  /** Visual-bible runs to settle (interrupted, pending refunds). */
  visualBible: number;
  /** Media jobs to settle (stale claims, pending refunds). */
  media: number;
  /** updated_at of the user's oldest run to settle (the paging key, with userId). */
  oldestAt: string;
};

export type Cursor = { oldestAt: string; userId: string };

export type MaintenanceDeps = {
  /** Users with runs to settle, oldest first, after `cursor`; at most `limit`. */
  findUnsettledUsers(staleBefore: Date, limit: number, cursor: Cursor | null): Promise<UnsettledUser[]>;
  /** Each tool's settleUnfinished(userId). */
  settle: Record<Tool, (userId: string) => Promise<void>>;
  /** Deletes expired rate-limit windows; returns how many rows went. */
  pruneRateLimits(): Promise<number>;
  /** Media retention (off unless configured: "skipped"); one bounded batch; never throws. */
  applyMediaRetention(): Promise<MediaRetentionRun>;
  /** Removes the Storage files of deleted media assets (one batch); never throws. */
  drainMediaTombstones(): Promise<TombstoneDrain>;
  now(): Date;
};

export type MaintenanceSummary = {
  ok: boolean;
  durationMs: number;
  settlement: {
    /** Users with runs to settle that this run read (at most scanLimit). */
    usersFound: number;
    /** Users whose runs were settled (attempted) in this run. */
    users: number;
    /** Runs to settle those users had, per tool (found, not necessarily settled). */
    runsFound: { analyses: number; stories: number; episodes: number; visualBible: number; media: number };
    /** settleUnfinished calls that threw. */
    failedCalls: number;
    /** ops_unsettled_users calls made to find the users (the recount not included). */
    batches: number;
    /** Stopped at maxUsers, scanLimit or the time budget with users left over (the next run continues). */
    stoppedEarly: boolean;
    /** The user lookup failed (no users, or only some, were read). */
    lookupFailed: boolean;
    /** Users that still have runs to settle after this run (at most scanLimit), or null if unknown. */
    remainingUsers: number | null;
    /** Attempted users with fewer runs to settle afterwards, or null if unknown (recount failed or cut off). */
    progressedUsers: number | null;
    /** Users were attempted, none made progress, and some had waited past the stale threshold. */
    stalled: boolean;
  };
  rateLimits: { pruned: number | null; failed: boolean };
  /** Media retention: "skipped" without a configured rule (the default), else what this run marked deleted. */
  mediaRetention: MediaRetentionRun;
  /** Deleted media files removed from Storage this run (null if the drain threw). */
  mediaTombstones: { removed: number | null; failed: boolean };
};

const TOOL_COUNT: Record<Tool, keyof Pick<UnsettledUser, "analyses" | "stories" | "episodes" | "visualBible" | "media">> = {
  analyzer: "analyses",
  stories: "stories",
  episodes: "episodes",
  visual_bible: "visualBible",
  media: "media",
};

const runCount = (user: UnsettledUser) => user.analyses + user.stories + user.episodes + user.visualBible + user.media;

/** Runs `worker` over `items` with at most `concurrency` at a time. */
async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

type Scan = {
  users: Map<string, UnsettledUser>;
  calls: number;
  /** Every user with runs to settle was read (not cut off by the limit or the time budget). */
  complete: boolean;
  failed: boolean;
};

/**
 * Reads users with runs to settle, oldest first, in keyset-paged batches, up
 * to `scanLimit` users. A user can show up again on a later page (a page
 * visit settling it concurrently moves its oldest run); the first sighting
 * counts.
 */
async function scanUnsettled(
  deps: MaintenanceDeps,
  staleBefore: Date,
  limits: { batchSize: number; scanLimit: number },
  hasTime: () => boolean,
): Promise<Scan> {
  const users = new Map<string, UnsettledUser>();
  let cursor: Cursor | null = null;
  let calls = 0;
  for (;;) {
    const room = limits.scanLimit - users.size;
    if (room <= 0 || !hasTime()) return { users, calls, complete: false, failed: false };
    const limit = Math.min(limits.batchSize, room);
    let page: UnsettledUser[];
    try {
      page = await deps.findUnsettledUsers(staleBefore, limit, cursor);
    } catch (error) {
      logger.error("ops.unsettled_lookup_failed", { error });
      return { users, calls, complete: false, failed: true };
    }
    calls += 1;
    const before = users.size;
    for (const user of page) if (!users.has(user.userId)) users.set(user.userId, user);
    if (page.length < limit) return { users, calls, complete: true, failed: false };
    // Defensive: a full page with nobody new would page forever.
    if (users.size === before) return { users, calls, complete: false, failed: false };
    const last = page[page.length - 1];
    cursor = { oldestAt: last.oldestAt, userId: last.userId };
  }
}

/** A stable pseudo-random order for one run: sha256(salt + user id). */
function rotate(users: Iterable<UnsettledUser>, salt: string): UnsettledUser[] {
  const keyed = Array.from(users, (user) => ({
    user,
    key: createHash("sha256").update(`${salt}:${user.userId}`).digest("hex"),
  }));
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.map(({ user }) => user);
}

export async function runMaintenance(
  deps: MaintenanceDeps,
  limits: MaintenanceLimits = MAINTENANCE_LIMITS,
): Promise<MaintenanceSummary> {
  const startedAt = deps.now();
  const started = startedAt.getTime();
  const elapsed = () => deps.now().getTime() - started;
  const hasTime = () => elapsed() < limits.timeBudgetMs;
  const scanLimits = {
    batchSize: Math.max(1, limits.batchSize),
    scanLimit: Math.max(limits.scanLimit ?? MAINTENANCE_LIMITS.scanLimit, limits.maxUsers),
  };

  // Rate-limit pruning first: it's one cheap call and must not be starved by a long settlement.
  const rateLimits: MaintenanceSummary["rateLimits"] = { pruned: null, failed: false };
  try {
    rateLimits.pruned = await deps.pruneRateLimits();
  } catch (error) {
    rateLimits.failed = true;
    logger.error("ops.rate_limit_prune_failed", { error });
  }

  // Then media retention (off unless configured): one database call at most, before the drain, so the files it
  // marks deleted are removed from Storage in the same run (one drain batch allowing).
  let mediaRetention: MediaRetentionRun;
  try {
    mediaRetention = await deps.applyMediaRetention();
  } catch (error) {
    // runMediaRetention never throws; this is a backstop.
    mediaRetention = { status: "failed", unapprovedDays: null, approvedDays: null, unapproved: null, approved: null, more: false };
    logger.error("ops.media_retention_failed", { error });
  }

  // Then deleted media files: one Storage call at most, before the long settlement too.
  const mediaTombstones: MaintenanceSummary["mediaTombstones"] = { removed: null, failed: false };
  try {
    const drained = await deps.drainMediaTombstones();
    mediaTombstones.removed = drained.removed;
    mediaTombstones.failed = drained.failed;
  } catch (error) {
    mediaTombstones.failed = true;
    logger.error("ops.media_tombstones_failed", { error });
  }

  const staleBefore = new Date(started - SWEEP_STALE_AFTER_MS);
  const found = await scanUnsettled(deps, staleBefore, scanLimits, hasTime);
  const settlement: MaintenanceSummary["settlement"] = {
    usersFound: found.users.size,
    users: 0,
    runsFound: { analyses: 0, stories: 0, episodes: 0, visualBible: 0, media: 0 },
    failedCalls: 0,
    batches: found.calls,
    stoppedEarly: !found.complete && !found.failed,
    lookupFailed: found.failed,
    remainingUsers: null,
    progressedUsers: null,
    stalled: false,
  };

  // A fresh order every run (salted with the start time), so no user keeps its place at the head.
  const candidates = rotate(found.users.values(), startedAt.toISOString());
  if (candidates.length > limits.maxUsers) settlement.stoppedEarly = true;
  const attempted: UnsettledUser[] = [];

  async function settleUser(user: UnsettledUser): Promise<void> {
    if (!hasTime()) {
      settlement.stoppedEarly = true;
      return;
    }
    attempted.push(user);
    for (const tool of TOOLS) {
      const count = user[TOOL_COUNT[tool]];
      if (count <= 0) continue;
      settlement.runsFound[TOOL_COUNT[tool]] += count;
      try {
        await deps.settle[tool](user.userId);
      } catch (error) {
        // settleUnfinished logs and swallows its own failures; this is a backstop.
        settlement.failedCalls += 1;
        logger.error("ops.settle_failed", { tool, userId: user.userId, error });
      }
    }
  }

  await runPool(candidates.slice(0, Math.max(0, limits.maxUsers)), limits.concurrency, settleUser);
  settlement.users = attempted.length;

  // Count again: how many users still need settling (the alert signal), and
  // whether the attempted ones made progress (settleUnfinished doesn't say).
  if (!found.failed) {
    const after = await scanUnsettled(deps, staleBefore, scanLimits, () => true);
    if (!after.failed) {
      settlement.remainingUsers = after.users.size;
      let progressed = 0;
      let unknown = 0;
      let stuckOverdue = 0;
      for (const user of attempted) {
        const left = after.users.get(user.userId);
        if (!left) {
          // Gone: settled — unless the recount was cut off before reaching them.
          if (after.complete) progressed += 1;
          else unknown += 1;
        } else if (runCount(left) < runCount(user)) {
          progressed += 1;
        } else if (Date.parse(user.oldestAt) < staleBefore.getTime()) {
          // No progress although nothing of theirs could still be legitimately deferred.
          stuckOverdue += 1;
        }
      }
      if (unknown === 0) settlement.progressedUsers = progressed;
      settlement.stalled = attempted.length > 0 && progressed === 0 && unknown === 0 && stuckOverdue > 0;
      if (settlement.stalled) logger.error("ops.settle_stalled", { users: attempted.length, overdue: stuckOverdue });
    }
  }

  const summary: MaintenanceSummary = {
    ok:
      !rateLimits.failed &&
      mediaRetention.status !== "failed" &&
      !mediaTombstones.failed &&
      !settlement.lookupFailed &&
      settlement.failedCalls === 0 &&
      !settlement.stalled,
    durationMs: elapsed(),
    settlement,
    rateLimits,
    mediaRetention,
    mediaTombstones,
  };

  if (!summary.ok) logger.error("ops.maintenance", summary);
  else if (settlement.stoppedEarly || (settlement.remainingUsers ?? 0) > 0) logger.warn("ops.maintenance", summary);
  else logger.info("ops.maintenance", summary);
  return summary;
}

/**
 * The production dependencies: service-role reads of ops_unsettled_users and
 * the paid tools' services. Throws when the service role isn't configured.
 */
export function createMaintenanceDeps(): MaintenanceDeps {
  const admin = createAdminClient();
  return {
    async findUnsettledUsers(staleBefore, limit, cursor) {
      const { data, error } = await admin.rpc("ops_unsettled_users", {
        p_stale_before: staleBefore.toISOString(),
        p_limit: limit,
        p_after_oldest: cursor?.oldestAt,
        p_after_user: cursor?.userId,
      });
      if (error) throw error;
      return (data ?? []).map((row) => ({
        userId: row.user_id,
        analyses: row.analyses,
        stories: row.stories,
        episodes: row.episodes,
        visualBible: row.visual_bible,
        media: row.media,
        oldestAt: row.oldest_at,
      }));
    },
    settle: {
      analyzer: (userId) => getAnalyzerService().settleUnfinished(userId),
      stories: (userId) => getStoryService().settleUnfinished(userId),
      episodes: (userId) => getEpisodeService().settleUnfinished(userId),
      visual_bible: (userId) => getVisualBibleService().settleUnfinished(userId),
      // Database-only: refund retries and stale claims; never a provider call.
      media: (userId) => getMediaService().settleUnfinished(userId),
    },
    pruneRateLimits,
    // Database only (service role), off unless MEDIA_RETENTION_*_DAYS is set; read on every run.
    applyMediaRetention: () =>
      runMediaRetention({ store: createMediaRetentionStore(admin), retention: getMediaRetention(), now: () => new Date() }),
    // Storage and the tombstone table only (service role); never a provider, whatever the media configuration.
    drainMediaTombstones: () => drainMediaTombstones({ repo: getMediaRepository(), storage: createSupabaseMediaStorage() }),
    now: () => new Date(),
  };
}
