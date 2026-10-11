import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeRateLimit: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  isRateLimited: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false),
  countActiveJobs: vi.fn<(...args: unknown[]) => Promise<number>>(async () => 0),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  isRateLimited: mocks.isRateLimited,
  userSubject: (userId: string) => `u:${userId}`,
}));
vi.mock("@/lib/media/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/media/repository")>()),
  getMediaRepository: () => ({ countActiveJobs: mocks.countActiveJobs }),
}));

import { COUNTED_FAILURES } from "@/lib/ai/paid-operation";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { MEDIA_FAILURE_CODES } from "@/lib/media/errors";
import { createMediaQuota, getMediaQuota, mediaLimiter } from "@/lib/media/quota";
import { FakeMediaCounters } from "@/tests/support/media-harness";

const USER = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  mocks.consumeRateLimit.mockClear();
  mocks.isRateLimited.mockClear();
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

  it("maps the shared limit names onto the media counters (media has no free edits)", async () => {
    const counters = { isLimited: vi.fn(async () => true), consume: vi.fn(async () => true) };
    const limiter = mediaLimiter(counters);
    await expect(limiter.isLimited("aiFailures", USER)).resolves.toBe(true);
    expect(counters.isLimited).toHaveBeenCalledWith("mediaFailures", USER);
    await limiter.consume("aiAttempts", USER);
    await limiter.consume("aiFailures", USER);
    expect(counters.consume.mock.calls).toEqual([
      ["mediaAttempts", USER],
      ["mediaFailures", USER],
    ]);
    await expect(limiter.consume("episodeEdits", USER)).resolves.toBe(false);
    expect(counters.consume).toHaveBeenCalledTimes(2);
  });

  it("in production: lib/rate-limit counters keyed by the user, jobs counted by the media repository", async () => {
    const quota = getMediaQuota();
    expect(getMediaQuota()).toBe(quota);
    await expect(quota.admit(USER)).resolves.toBeNull();
    expect(mocks.countActiveJobs).toHaveBeenCalledWith(USER, RATE_LIMITS.mediaInFlight.limit + 1);
    expect(mocks.isRateLimited).toHaveBeenCalledWith("mediaFailures", `u:${USER}`);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith("mediaAttempts", `u:${USER}`);
    for (const call of [...mocks.consumeRateLimit.mock.calls, ...mocks.isRateLimited.mock.calls]) {
      expect(String(call[0]).startsWith("ai")).toBe(false);
    }
    await quota.recordFailure(USER, "REFUSED");
    expect(mocks.consumeRateLimit).toHaveBeenLastCalledWith("mediaFailures", `u:${USER}`);
  });
});
