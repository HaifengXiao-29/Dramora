import "server-only";

import { createAIQuota, type AIQuota } from "@/lib/ai/paid-operation";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { EPISODE_GENERATION_STALE_AFTER_MS } from "@/lib/config/episodes";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { createEpisodeRepository } from "@/lib/episodes/repository";
import { consumeRateLimit, isRateLimited, userSubject } from "@/lib/rate-limit";
import { createStoryRepository } from "@/lib/stories/repository";
import { createAdminClient } from "@/lib/supabase/admin";
import { createVisualBibleRepository } from "@/lib/visual-bible/repository";

/**
 * The production per-user AI quota (lib/ai/paid-operation.ts → createAIQuota):
 * running runs are counted from the paid text tools' own rows — the
 * analyzer, stories, episodes and the visual bible (service role,
 * through their repositories; a run past its stale threshold is about to be
 * settled as interrupted and doesn't count), the attempt, failure and edit
 * budgets are lib/rate-limit counters keyed by user id.
 */

let quota: AIQuota | null = null;

export function getAIQuota(): AIQuota {
  if (quota) return quota;
  const admin = createAdminClient();
  const analyses = createAnalyzerRepository(admin);
  const stories = createStoryRepository(admin);
  const episodes = createEpisodeRepository(admin);
  const visualBible = createVisualBibleRepository(admin);
  const since = (staleAfterMs: number) => new Date(Date.now() - staleAfterMs);

  quota = createAIQuota({
    async countRunning(userId, cap) {
      const counts = await Promise.all([
        analyses.countProcessing(userId, since(ANALYSIS_STALE_AFTER_MS), cap),
        stories.countProcessing(userId, since(STORY_GENERATION_STALE_AFTER_MS), cap),
        episodes.countProcessing(userId, since(EPISODE_GENERATION_STALE_AFTER_MS), cap),
        visualBible.countProcessing(userId, since(VISUAL_BIBLE_STALE_AFTER_MS), cap),
      ]);
      return counts.reduce((sum, count) => sum + count, 0);
    },
    limiter: {
      isLimited: (limit, userId) => isRateLimited(limit, userSubject(userId)),
      consume: (limit, userId) => consumeRateLimit(limit, userSubject(userId)),
    },
    maxRunning: RATE_LIMITS.aiInFlight.limit,
  });
  return quota;
}
