import { RATE_LIMITS } from "@/lib/config/rate-limits";

/**
 * User-facing messages for the per-user AI limits (lib/ai/paid-operation.ts →
 * createAIQuota), shared by the analyzer, story and episode error modules.
 * Client-safe. A refused run was never claimed or charged.
 *
 * The failure budget and the edit limit use a daily window that resets at
 * midnight UTC; the attempt limit an hourly one.
 */
export const AI_QUOTA_MESSAGES = {
  RUNNING_LIMIT: `You already have ${RATE_LIMITS.aiInFlight.limit} AI generations running. Wait for one to finish, then try again. You haven't been charged.`,
  FAILURE_LIMIT:
    "Several of your AI generations failed today, so new ones are paused until tomorrow (midnight UTC). You weren't charged for the failed ones.",
  ATTEMPT_LIMIT:
    "You've started a lot of AI generations in the last hour. Please try again later. You haven't been charged.",
} as const;
