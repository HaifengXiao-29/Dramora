import "server-only";

import { createAIQuota, type AIQuota, type AIQuotaLimiter } from "@/lib/ai/paid-operation";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { getMediaRepository, type MediaRepository } from "@/lib/media/repository";
import { consumeRateLimit, isRateLimited, userSubject } from "@/lib/rate-limit";

/**
 * The per-user media quota (decision D-6): a separate instance of the shared
 * createAIQuota (lib/ai/paid-operation.ts, unchanged), so media never shares
 * the text tools' in-flight, attempt or failure budgets — a long clip can't
 * block a script, nor the other way round.
 *
 *   in flight  RATE_LIMITS.mediaInFlight: the user's unfinished media jobs,
 *              counted from media_jobs (claimed … reconciling)
 *   attempts   RATE_LIMITS.mediaAttempts per day   (the shared "aiAttempts" slot)
 *   failures   RATE_LIMITS.mediaFailures per day   (the shared "aiFailures" slot:
 *              REFUSED, INVALID_OUTPUT, TIMEOUT and content-rejected saves)
 *
 * Like the text tools' quota it fails open (lib/rate-limit); what bounds cost
 * when it does is the charge itself, one active job per subject and the
 * spending caps, which fail closed (media_reserve_spend).
 */

/** The media counters behind the shared quota's limit names. */
type MediaLimitName = "mediaAttempts" | "mediaFailures";

const MEDIA_LIMIT: Record<"aiAttempts" | "aiFailures", MediaLimitName> = {
  aiAttempts: "mediaAttempts",
  aiFailures: "mediaFailures",
};

export type MediaQuotaCounters = {
  isLimited(limit: MediaLimitName, userId: string): Promise<boolean>;
  consume(limit: MediaLimitName, userId: string): Promise<boolean>;
};

/** Maps the shared quota's limit names onto the media counters (media has no free edits). */
export function mediaLimiter(counters: MediaQuotaCounters): AIQuotaLimiter {
  return {
    isLimited: (limit, userId) => counters.isLimited(MEDIA_LIMIT[limit], userId),
    consume: (limit, userId) => (limit === "episodeEdits" ? Promise.resolve(false) : counters.consume(MEDIA_LIMIT[limit], userId)),
  };
}

export function createMediaQuota(deps: {
  repo: Pick<MediaRepository, "countActiveJobs">;
  counters: MediaQuotaCounters;
  maxRunning?: number;
}): AIQuota {
  return createAIQuota({
    countRunning: (userId, cap) => deps.repo.countActiveJobs(userId, cap),
    limiter: mediaLimiter(deps.counters),
    maxRunning: deps.maxRunning ?? RATE_LIMITS.mediaInFlight.limit,
  });
}

let quota: AIQuota | null = null;

/** The production media quota: jobs counted by the media repository, counters in lib/rate-limit keyed by user id. */
export function getMediaQuota(): AIQuota {
  if (!quota) {
    quota = createMediaQuota({
      repo: getMediaRepository(),
      counters: {
        isLimited: (limit, userId) => isRateLimited(limit, userSubject(userId)),
        consume: (limit, userId) => consumeRateLimit(limit, userSubject(userId)),
      },
    });
  }
  return quota;
}
