import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeRateLimit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  isRateLimited: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false),
  consumeRateLimitStrict: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  isRateLimitedStrict: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false),
  countActiveJobs: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 0),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  isRateLimited: mocks.isRateLimited,
  consumeRateLimitStrict: mocks.consumeRateLimitStrict,
  isRateLimitedStrict: mocks.isRateLimitedStrict,
  userSubject: (userId: string) => `u:${userId}`,
}));
vi.mock("@/lib/media/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/media/repository")>()),
  getMediaRepository: () => ({ countActiveJobs: mocks.countActiveJobs }),
}));

import { COUNTED_FAILURES, createAIQuota } from "@/lib/ai/paid-operation";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import { MEDIA_ERROR_MESSAGES, MEDIA_FAILURE_CODES } from "@/lib/media/errors";
import { createMediaQuota, getMediaQuota, type MediaQuotaCounters } from "@/lib/media/quota";
import { FakeMediaCounters } from "@/tests/support/media-harness";

const USER = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.consumeRateLimitStrict.mockReset().mockResolvedValue(true);
  mocks.isRateLimitedStrict.mockReset().mockResolvedValue(false);
  mocks.countActiveJobs.mockReset().mockResolvedValue(0);
});

function setup(active = 0) {
  const counters = new FakeMediaCounters();
  const repo = { countActiveJobs: vi.fn(async (_userId: string, cap: number) => Math.min(active, cap)) };
  return { counters, repo, quota: createMediaQuota({ repo, counters }) };
}

describe("the media quota", () => {
  it("allows RATE_LIMITS.mediaInFlight unfinished media jobs per user, counted from the jobs", async () => {
    expect(RATE_LIMITS.mediaInFlight.limit).toBe(2);
    await expect(setup(1).quota.admit(USER)).resolves.toBeNull();
    const busy = setup(2);
    await expect(busy.quota.admit(USER)).resolves.toBe("RUNNING_LIMIT");
    expect(busy.repo.countActiveJobs).toHaveBeenCalledWith(USER, RATE_LIMITS.mediaInFlight.limit + 1);
    // confirm() counts the new claim too: over the limit only past it.
    await expect(setup(2).quota.confirm(USER)).resolves.toBeNull();
    await expect(setup(3).quota.confirm(USER)).resolves.toBe("RUNNING_LIMIT");
  });

  it("uses the media attempt and failure budgets, never the text tools'", async () => {
    const { counters, quota } = setup();
    await quota.admit(USER);
    expect(counters.used("mediaAttempts", USER)).toBe(1);

    counters.setUsed("mediaAttempts", USER, RATE_LIMITS.mediaAttempts.limit);
    await expect(quota.admit(USER)).resolves.toBe("ATTEMPT_LIMIT");
    counters.setUsed("mediaAttempts", USER, 0).setUsed("mediaFailures", USER, RATE_LIMITS.mediaFailures.limit);
    await expect(quota.admit(USER)).resolves.toBe("FAILURE_LIMIT");
  });

  it("counts only the failures a request can cause (refusals, invalid output, timeouts, content-rejected saves)", async () => {
    const { counters, quota } = setup();
    for (const code of MEDIA_FAILURE_CODES) await quota.recordFailure(USER, code);
    expect(counters.used("mediaFailures", USER)).toBe(3);
    expect(MEDIA_FAILURE_CODES.filter((code) => COUNTED_FAILURES.has(code)).sort()).toEqual(["INVALID_OUTPUT", "REFUSED", "TIMEOUT"]);
    await quota.recordFailure(USER, "SAVE_FAILED", { contentRejected: true });
    expect(counters.used("mediaFailures", USER)).toBe(4);
  });

  it("uses only the media counters: failures checked and attempts counted by admit, failures by recordFailure (no free edits)", async () => {
    const counters = { isLimited: vi.fn(async () => false), consume: vi.fn(async () => true) };
    const quota = createMediaQuota({ repo: { countActiveJobs: async () => 0 }, counters });
    await expect(quota.admit(USER)).resolves.toBeNull();
    expect(counters.isLimited.mock.calls).toEqual([["mediaFailures", USER]]);
    await quota.recordFailure(USER, "REFUSED");
    expect(counters.consume.mock.calls).toEqual([
      ["mediaAttempts", USER],
      ["mediaFailures", USER],
    ]);
    // Media has no free screenplay edits: no edit budget to ask for.
    expect(Object.keys(quota).sort()).toEqual(["admit", "confirm", "recordFailure"]);
  });

  it("in production: lib/rate-limit's strict (fail-closed) counters keyed by the user, jobs counted by the media repository", async () => {
    const quota = getMediaQuota();
    expect(getMediaQuota()).toBe(quota);
    await expect(quota.admit(USER)).resolves.toBeNull();
    expect(mocks.countActiveJobs).toHaveBeenCalledWith(USER, RATE_LIMITS.mediaInFlight.limit + 1);
    expect(mocks.isRateLimitedStrict).toHaveBeenCalledWith("mediaFailures", `u:${USER}`);
    expect(mocks.consumeRateLimitStrict).toHaveBeenCalledWith("mediaAttempts", `u:${USER}`);
    for (const call of [...mocks.consumeRateLimitStrict.mock.calls, ...mocks.isRateLimitedStrict.mock.calls]) {
      expect(String(call[0]).startsWith("ai")).toBe(false);
    }
    await quota.recordFailure(USER, "REFUSED");
    expect(mocks.consumeRateLimitStrict).toHaveBeenLastCalledWith("mediaFailures", `u:${USER}`);
    // Never the fail-open variants.
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.isRateLimited).not.toHaveBeenCalled();
  });
});

describe("the media quota fails closed (review item R-7)", () => {
  /** A quota over recording counters; `count` answers countActiveJobs. */
  function failing(count: () => Promise<number>, counters: Partial<MediaQuotaCounters> = {}) {
    const recorded = {
      isLimited: vi.fn(counters.isLimited ?? (async () => false)),
      consume: vi.fn(counters.consume ?? (async () => true)),
    };
    const repo = { countActiveJobs: vi.fn(count) };
    return { counters: recorded, repo, quota: createMediaQuota({ repo, counters: recorded }) };
  }

  it("refuses as QUOTA_UNAVAILABLE when the jobs in progress can't be counted — in admit (nothing counted) and in confirm", async () => {
    const broken = failing(async () => {
      throw new Error("db down");
    });
    await expect(broken.quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(broken.counters.isLimited).not.toHaveBeenCalled();
    expect(broken.counters.consume).not.toHaveBeenCalled();
    await expect(broken.quota.confirm(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(logger.error).toHaveBeenCalledWith("media_quota.unavailable", { userId: USER, check: "in_flight", error: expect.any(Error) });
    expect(logger.warn).toHaveBeenCalledWith("media_quota.refused", { userId: USER, reason: "QUOTA_UNAVAILABLE" });

    // An answer that isn't a count is no answer either.
    for (const value of [Number.NaN, -1, 1.5, "1", null, undefined]) {
      const odd = failing(async () => value as unknown as number);
      await expect(odd.quota.admit(USER), String(value)).resolves.toBe("QUOTA_UNAVAILABLE");
      await expect(odd.quota.confirm(USER), String(value)).resolves.toBe("QUOTA_UNAVAILABLE");
      expect(odd.counters.consume).not.toHaveBeenCalled();
    }
  });

  it("refuses as QUOTA_UNAVAILABLE when the failure budget can't be checked (no attempt counted)", async () => {
    const broken = failing(async () => 0, {
      isLimited: async () => {
        throw new Error("limiter down");
      },
    });
    await expect(broken.quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(broken.counters.consume).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("media_quota.unavailable", { userId: USER, check: "failures", error: expect.any(Error) });
    const odd = failing(async () => 0, { isLimited: async () => "no" as unknown as boolean });
    await expect(odd.quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(odd.counters.consume).not.toHaveBeenCalled();
  });

  it("refuses as QUOTA_UNAVAILABLE when the daily attempt can't be counted", async () => {
    const broken = failing(async () => 0, {
      consume: async () => {
        throw new Error("limiter down");
      },
    });
    await expect(broken.quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(logger.error).toHaveBeenCalledWith("media_quota.unavailable", { userId: USER, check: "attempts", error: expect.any(Error) });
    const odd = failing(async () => 0, { consume: async () => undefined as unknown as boolean });
    await expect(odd.quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
  });

  it("in production: the strict limiter failing refuses the start (it never lets one through)", async () => {
    const quota = getMediaQuota();
    mocks.isRateLimitedStrict.mockRejectedValueOnce(new Error("rate limit mediaFailures unavailable"));
    await expect(quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(mocks.consumeRateLimitStrict).not.toHaveBeenCalled();
    mocks.consumeRateLimitStrict.mockRejectedValueOnce(new Error("rate limit mediaAttempts unavailable"));
    await expect(quota.admit(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    mocks.countActiveJobs.mockRejectedValueOnce(new Error("db down"));
    await expect(quota.confirm(USER)).resolves.toBe("QUOTA_UNAVAILABLE");
    expect(MEDIA_ERROR_MESSAGES.QUOTA_UNAVAILABLE).toMatch(/You haven't been charged\./);
  });

  it("only logs a failure that can't be recorded (the job is already settled; nothing to refuse)", async () => {
    const broken = failing(async () => 0, {
      consume: async () => {
        throw new Error("limiter down");
      },
    });
    await expect(broken.quota.recordFailure(USER, "REFUSED")).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith("media_quota.record_failure_failed", { userId: USER, error: expect.any(Error) });
  });

  it("leaves the text tools' quota fail-open (createAIQuota, unchanged)", async () => {
    const text = createAIQuota({
      countRunning: async () => {
        throw new Error("db down");
      },
      limiter: { isLimited: async () => false, consume: async () => true },
      maxRunning: RATE_LIMITS.aiInFlight.limit,
    });
    await expect(text.admit(USER)).resolves.toBeNull();
    await expect(text.confirm(USER)).resolves.toBeNull();
  });
});
