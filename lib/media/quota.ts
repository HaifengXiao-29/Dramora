import "server-only";

import { COUNTED_FAILURES } from "@/lib/ai/paid-operation";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import { getMediaRepository, type MediaRepository } from "@/lib/media/repository";
import { consumeRateLimitStrict, isRateLimitedStrict, userSubject } from "@/lib/rate-limit";

/**
 * The per-user media quota (decision D-6), separate from the text tools'
 * (lib/ai/paid-operation.ts createAIQuota, unchanged): media never shares
 * their in-flight, attempt or failure budgets — a long clip can't block a
 * script, nor the other way round.
 *
 *   in flight  RATE_LIMITS.mediaInFlight: the user's unfinished media jobs,
 *              counted from media_jobs (claimed … reconciling)
 *   attempts   RATE_LIMITS.mediaAttempts per day
 *   failures   RATE_LIMITS.mediaFailures per day (the shared
 *              COUNTED_FAILURES — for media REFUSED, INVALID_OUTPUT and
 *              TIMEOUT — and content-rejected saves)
 *
 * The same steps as createAIQuota: admit() before a new job is claimed
 * (replays never get here), confirm() right after the claim with the job's
 * own row counted (concurrent starts that passed admit() together: the claim
 * is undone), recordFailure() for a failed job the request may have caused.
 * Media has no free edits (no admitEdit).
 *
 * Fails CLOSED (review item R-7; the handoff: cost and quota checks fail
 * closed): an error counting the jobs in progress, or the limiter failing or
 * giving an answer that isn't one (lib/rate-limit's strict variants), refuses
 * the start as QUOTA_UNAVAILABLE — in admit() and in confirm() — so nothing
 * is claimed (or the claim is undone) and nothing is charged.
 * recordFailure() refuses nothing: its errors are only logged (the job is
 * already settled; a lost count costs at most one unit of the budget).
 * The text tools' quota and lib/rate-limit's consumeRateLimit / isRateLimited
 * stay fail-open. (The page's refresh kick, RATE_LIMITS.mediaRefreshKicks in
 * lib/media/actions.ts, stays fail-open too: it starts nothing paid, and
 * leases make extra worker runs harmless.)
 */

/** The media counters (lib/config/rate-limits.ts). */
export type MediaLimitName = "mediaAttempts" | "mediaFailures";

export type MediaQuotaCounters = {
  /** Whether the user has used up `limit` in its window (nothing counted). Throws when it can't be checked. */
  isLimited(limit: MediaLimitName, userId: string): Promise<boolean>;
  /** Counts one use if the limit allows it; false when it is used up. Throws when it can't be counted. */
  consume(limit: MediaLimitName, userId: string): Promise<boolean>;
};

/** Why the quota refused a start (each a MediaErrorCode with its own message). */
export type MediaQuotaRefusal = "RUNNING_LIMIT" | "FAILURE_LIMIT" | "ATTEMPT_LIMIT" | "QUOTA_UNAVAILABLE";

export type MediaQuota = {
  /** Before a new job is claimed: null to go ahead (one attempt counted), else the refusal. */
  admit(userId: string): Promise<MediaQuotaRefusal | null>;
  /** Right after the claim (its row counted): null to go ahead, else the refusal (the caller undoes the claim). */
  confirm(userId: string): Promise<"RUNNING_LIMIT" | "QUOTA_UNAVAILABLE" | null>;
  /** `contentRejected`: the job's validated result was refused by the database (ContentRejectedError). Never throws. */
  recordFailure(userId: string, errorCode: string, options?: { contentRejected?: boolean }): Promise<void>;
};

/** Which check couldn't be made (log field). */
type QuotaCheck = "in_flight" | "failures" | "attempts";

export function createMediaQuota(deps: {
  repo: Pick<MediaRepository, "countActiveJobs">;
  counters: MediaQuotaCounters;
  maxRunning?: number;
}): MediaQuota {
  const maxRunning = deps.maxRunning ?? RATE_LIMITS.mediaInFlight.limit;

  function refused<R extends MediaQuotaRefusal>(userId: string, reason: R): R {
    logger.warn("media_quota.refused", { userId, reason });
    return reason;
  }

  function unavailable(userId: string, check: QuotaCheck, fields: { error?: unknown; reason?: string }): null {
    logger.error("media_quota.unavailable", { userId, check, ...fields });
    return null;
  }

  /** The user's jobs in progress (counted up to maxRunning + 1), or null when they can't be counted. */
  async function running(userId: string): Promise<number | null> {
    let count: unknown;
    try {
      count = await deps.repo.countActiveJobs(userId, maxRunning + 1);
    } catch (error) {
      return unavailable(userId, "in_flight", { error });
    }
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      return unavailable(userId, "in_flight", { reason: "invalid_count" });
    }
    return count;
  }

  /** A counter's answer, or null when it can't be had (an error, or anything but a boolean). */
  async function counter(userId: string, check: QuotaCheck, ask: () => Promise<boolean>): Promise<boolean | null> {
    let answer: unknown;
    try {
      answer = await ask();
    } catch (error) {
      return unavailable(userId, check, { error });
    }
    if (typeof answer !== "boolean") return unavailable(userId, check, { reason: "invalid_answer" });
    return answer;
  }

  return {
    async admit(userId) {
      const active = await running(userId);
      if (active === null) return refused(userId, "QUOTA_UNAVAILABLE");
      if (active >= maxRunning) return refused(userId, "RUNNING_LIMIT");
      const failuresUsedUp = await counter(userId, "failures", () => deps.counters.isLimited("mediaFailures", userId));
      if (failuresUsedUp === null) return refused(userId, "QUOTA_UNAVAILABLE");
      if (failuresUsedUp) return refused(userId, "FAILURE_LIMIT");
      const counted = await counter(userId, "attempts", () => deps.counters.consume("mediaAttempts", userId));
      if (counted === null) return refused(userId, "QUOTA_UNAVAILABLE");
      if (!counted) return refused(userId, "ATTEMPT_LIMIT");
      return null;
    },

    async confirm(userId) {
      const active = await running(userId);
      if (active === null) return refused(userId, "QUOTA_UNAVAILABLE");
      if (active > maxRunning) return refused(userId, "RUNNING_LIMIT");
      return null;
    },

    async recordFailure(userId, errorCode, options = {}) {
      if (!options.contentRejected && !COUNTED_FAILURES.has(errorCode)) return;
      try {
        await deps.counters.consume("mediaFailures", userId);
      } catch (error) {
        logger.error("media_quota.record_failure_failed", { userId, error });
      }
    },
  };
}

let quota: MediaQuota | null = null;

/**
 * The production media quota: jobs counted by the media repository, counters
 * in lib/rate-limit keyed by the user id — through the strict (fail-closed)
 * variants.
 */
export function getMediaQuota(): MediaQuota {
  if (!quota) {
    quota = createMediaQuota({
      repo: getMediaRepository(),
      counters: {
        isLimited: (limit, userId) => isRateLimitedStrict(limit, userSubject(userId)),
        consume: (limit, userId) => consumeRateLimitStrict(limit, userSubject(userId)),
      },
    });
  }
  return quota;
}
