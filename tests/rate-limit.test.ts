import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const {
  RateLimitUnavailableError,
  clientAddress,
  consumeRateLimit,
  consumeRateLimitStrict,
  hashSubject,
  isRateLimited,
  isRateLimitedStrict,
  userSubject,
} = await import("@/lib/rate-limit");
const { RATE_LIMITS } = await import("@/lib/config/rate-limits");
const { logger } = await import("@/lib/logger");

beforeEach(() => vi.clearAllMocks());

describe("subjects", () => {
  it("hashes client addresses and emails (never stores the raw value) and normalizes emails", () => {
    const a = hashSubject("email", "  Alice@Example.com ");
    expect(a).toBe(hashSubject("email", "alice@example.com"));
    expect(a).toMatch(/^e:[0-9a-f]{40}$/);
    expect(a).not.toContain("alice");
    const ip = hashSubject("client", "203.0.113.7");
    expect(ip).toMatch(/^c:[0-9a-f]{40}$/);
    expect(ip).not.toContain("203");
    // Different kinds never collide.
    expect(hashSubject("client", "x")).not.toBe(hashSubject("email", "x").replace(/^e:/, "c:"));
    expect(userSubject("u-1")).toBe("u:u-1");
  });

  it("takes the client address from the first x-forwarded-for entry, then x-real-ip", () => {
    expect(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientAddress(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientAddress(new Headers())).toBe("unknown");
  });
});

describe("consumeRateLimit", () => {
  it("passes the configured limit and window to the database and reports the result", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await consumeRateLimit("aiAttempts", "u:1")).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("consume_rate_limit", {
      p_bucket: "ai_attempts",
      p_subject: "u:1",
      p_limit: RATE_LIMITS.aiAttempts.limit,
      p_window_seconds: RATE_LIMITS.aiAttempts.windowSeconds,
      p_cost: 1,
    });

    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await consumeRateLimit("loginPerEmail", "e:abc")).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith("rate_limit.exceeded", { limit: "loginPerEmail" });
  });

  it("names every limit's bucket so the database's bucket check accepts it", async () => {
    // rate_limit_counters.bucket: check (bucket ~ '^[a-z][a-z0-9_]{0,63}$').
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    const buckets: Record<string, string> = {};
    for (const name of Object.keys(RATE_LIMITS) as (keyof typeof RATE_LIMITS)[]) {
      await consumeRateLimit(name, "c:abc");
      buckets[name] = (mocks.rpc.mock.lastCall?.[1] as { p_bucket: string }).p_bucket;
      expect(buckets[name]).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
    }
    expect(buckets).toMatchObject({
      callbackPerClient: "callback_per_client",
      sessionRefreshPerClient: "session_refresh_per_client",
      resetPerEmail: "reset_per_email",
      mediaRefreshKicks: "media_refresh_kicks",
    });
    // Distinct limits never share a bucket.
    expect(new Set(Object.values(buckets)).size).toBe(Object.keys(RATE_LIMITS).length);
  });

  it("fails open (and logs) when the limiter can't be reached", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST000", message: "down" } });
    expect(await consumeRateLimit("signupPerClient", "c:abc")).toBe(true);
    mocks.rpc.mockRejectedValueOnce(new Error("network"));
    expect(await consumeRateLimit("signupPerClient", "c:abc")).toBe(true);
    expect(logger.error).toHaveBeenCalledWith("rate_limit.unavailable", expect.objectContaining({ limit: "signupPerClient" }));
  });
});

describe("media refresh kicks", () => {
  it("allow the page's polling about one worker run every 15 s per user (lib/media/actions.ts refreshMediaAction)", () => {
    expect(RATE_LIMITS.mediaRefreshKicks).toEqual({ limit: 4, windowSeconds: 60 });
    expect(RATE_LIMITS.mediaRefreshKicks.windowSeconds / RATE_LIMITS.mediaRefreshKicks.limit).toBe(15);
  });
});

describe("isRateLimited", () => {
  it("is true once the window's uses reach the limit, without counting", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: RATE_LIMITS.aiFailures.limit - 1, error: null });
    expect(await isRateLimited("aiFailures", "u:1")).toBe(false);
    mocks.rpc.mockResolvedValueOnce({ data: RATE_LIMITS.aiFailures.limit, error: null });
    expect(await isRateLimited("aiFailures", "u:1")).toBe(true);
    expect(mocks.rpc).toHaveBeenLastCalledWith("rate_limit_used", {
      p_bucket: "ai_failures",
      p_subject: "u:1",
      p_window_seconds: RATE_LIMITS.aiFailures.windowSeconds,
    });
  });

  it("fails open when the limiter can't be reached", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("network"));
    expect(await isRateLimited("aiFailures", "u:1")).toBe(false);
  });
});

describe("the strict (fail-closed) variants, used only by the media quota (review item R-7)", () => {
  it("count and check exactly like the fail-open ones while the limiter answers", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await consumeRateLimitStrict("mediaAttempts", "u:1")).toBe(true);
    expect(mocks.rpc).toHaveBeenLastCalledWith("consume_rate_limit", {
      p_bucket: "media_attempts",
      p_subject: "u:1",
      p_limit: RATE_LIMITS.mediaAttempts.limit,
      p_window_seconds: RATE_LIMITS.mediaAttempts.windowSeconds,
      p_cost: 1,
    });
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await consumeRateLimitStrict("mediaAttempts", "u:1")).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith("rate_limit.exceeded", { limit: "mediaAttempts" });

    mocks.rpc.mockResolvedValueOnce({ data: RATE_LIMITS.mediaFailures.limit - 1, error: null });
    expect(await isRateLimitedStrict("mediaFailures", "u:1")).toBe(false);
    mocks.rpc.mockResolvedValueOnce({ data: RATE_LIMITS.mediaFailures.limit, error: null });
    expect(await isRateLimitedStrict("mediaFailures", "u:1")).toBe(true);
    expect(mocks.rpc).toHaveBeenLastCalledWith("rate_limit_used", {
      p_bucket: "media_failures",
      p_subject: "u:1",
      p_window_seconds: RATE_LIMITS.mediaFailures.windowSeconds,
    });
  });

  it("throw RateLimitUnavailableError (and log) when the limiter errors, can't be reached or doesn't answer", async () => {
    const answers = [
      () => mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST000", message: "down" } }),
      () => mocks.rpc.mockRejectedValueOnce(new Error("network")),
      () => mocks.rpc.mockResolvedValueOnce({ data: null, error: null }),
    ];
    for (const answer of answers) {
      answer();
      await expect(consumeRateLimitStrict("mediaAttempts", "u:1")).rejects.toBeInstanceOf(RateLimitUnavailableError);
      answer();
      await expect(isRateLimitedStrict("mediaFailures", "u:1")).rejects.toBeInstanceOf(RateLimitUnavailableError);
    }
    for (const data of ["true", 1, -1, 1.5, "3"]) {
      mocks.rpc.mockResolvedValueOnce({ data, error: null });
      mocks.rpc.mockResolvedValueOnce({ data, error: null });
      const consumed = consumeRateLimitStrict("mediaAttempts", "u:1");
      await expect(consumed, String(data)).rejects.toBeInstanceOf(RateLimitUnavailableError);
      if (typeof data === "number" && Number.isSafeInteger(data) && data >= 0) {
        await isRateLimitedStrict("mediaFailures", "u:1");
      } else {
        await expect(isRateLimitedStrict("mediaFailures", "u:1"), String(data)).rejects.toBeInstanceOf(RateLimitUnavailableError);
      }
    }
    expect(logger.error).toHaveBeenCalledWith(
      "rate_limit.unavailable",
      expect.objectContaining({ limit: "mediaAttempts", failClosed: true }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "rate_limit.unavailable",
      expect.objectContaining({ limit: "mediaFailures", failClosed: true, reason: "invalid_answer" }),
    );
  });

  it("leave the fail-open functions fail-open (every other caller)", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("network"));
    expect(await consumeRateLimit("mediaAttempts", "u:1")).toBe(true);
    mocks.rpc.mockRejectedValueOnce(new Error("network"));
    expect(await isRateLimited("mediaFailures", "u:1")).toBe(false);
  });
});
