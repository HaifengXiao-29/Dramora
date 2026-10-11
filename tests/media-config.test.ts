import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { CREDIT_COSTS, MEDIA_CREDIT_COSTS, mediaJobCost } from "@/lib/config/credits";
import {
  IMAGE_SIZES_9X16,
  MEDIA_ASPECT,
  MEDIA_ASSET_KINDS,
  MEDIA_JOB_KINDS,
  MEDIA_LIMITS,
  MEDIA_MIME,
  VIDEO_AUDIO_MODES,
  VIDEO_DURATIONS,
  VIDEO_RESOLUTION,
} from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import {
  DEFAULT_VIDEO_PROVIDER_SLOTS,
  MAX_SPEND_CAP_USD,
  MEDIA_TIMINGS,
  NO_MEDIA_PROVIDERS,
  getMediaConfig,
  getMediaProviders,
  parseMediaEnabled,
  parseUsdMicros,
} from "@/lib/media/config";
import { FakeImageProvider, FakeVideoProvider, fakeMediaProviders } from "@/tests/support/fake-media";

const CAPS = {
  MEDIA_SPEND_USER_DAILY_USD: "8",
  MEDIA_SPEND_USER_MONTHLY_USD: "40",
  MEDIA_SPEND_GLOBAL_DAILY_USD: "20",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "200",
};
const NAMES = ["MEDIA_ENABLED", ...Object.keys(CAPS)];

function setEnv(values: Record<string, string>) {
  for (const name of NAMES) vi.stubEnv(name, values[name] ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  setEnv({});
});
afterEach(() => vi.unstubAllEnvs());

describe("lib/config/media.ts", () => {
  it("names the job and asset kinds, durations and audio modes the database accepts", () => {
    expect([...MEDIA_JOB_KINDS]).toEqual(["character_reference", "keyframe", "video_clip"]);
    expect([...MEDIA_ASSET_KINDS]).toEqual([...MEDIA_JOB_KINDS]);
    expect([...VIDEO_DURATIONS]).toEqual([5, 8]);
    expect([...VIDEO_AUDIO_MODES]).toEqual(["native", "off"]);
    expect(MEDIA_ASPECT).toBe("9:16");
    expect(VIDEO_RESOLUTION).toBe("720p");
  });

  it("allows only portrait 9:16 image sizes (the provider's 1K and 2K)", () => {
    expect(IMAGE_SIZES_9X16.map(([w, h]) => [w, h])).toEqual([
      [768, 1376],
      [1536, 2752],
    ]);
    for (const [width, height] of IMAGE_SIZES_9X16) {
      expect(width).toBeLessThan(height);
      expect(Math.abs(width / height - 9 / 16)).toBeLessThan(0.01);
    }
  });

  it("allows only PNG, JPEG and MP4 (never SVG or HTML)", () => {
    expect(Object.values(MEDIA_MIME).sort()).toEqual(["image/jpeg", "image/png", "video/mp4"]);
  });

  it("pins the limits the tables' constraints mirror", () => {
    expect(MEDIA_LIMITS).toEqual({
      promptMaxChars: 2_000,
      appearanceMaxChars: 600,
      wardrobeMaxChars: 400,
      traitsMaxChars: 400,
      maxCharactersPerShot: 3,
      maxImageBytes: 15 * 1024 * 1024,
      maxKeyframeInputBytes: 10 * 1024 * 1024,
      maxClipBytes: 50 * 1024 * 1024,
      regenerationsPerSubject: 5,
      shotsPerVersion: 60,
      durationToleranceMs: 1_000,
    });
    // The storage bucket's file_size_limit (52428800) holds the largest file.
    expect(Math.max(MEDIA_LIMITS.maxImageBytes, MEDIA_LIMITS.maxClipBytes)).toBeLessThanOrEqual(52_428_800);
  });
});

describe("media credit costs", () => {
  it("charges per image and per second of video (provisional amounts, kept out of CREDIT_COSTS)", () => {
    expect(MEDIA_CREDIT_COSTS).toEqual({ IMAGE: 10, VIDEO_PER_SECOND_NATIVE_AUDIO: 20, VIDEO_PER_SECOND_SILENT: 15 });
    expect(Object.keys(CREDIT_COSTS).some((key) => /IMAGE|VIDEO|MEDIA/.test(key))).toBe(false);
  });

  it("prices each job kind from the server's config", () => {
    expect(mediaJobCost({ kind: "character_reference" })).toBe(10);
    expect(mediaJobCost({ kind: "keyframe" })).toBe(10);
    expect(mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "native" })).toBe(100);
    expect(mediaJobCost({ kind: "video_clip", durationSeconds: 8, audioMode: "native" })).toBe(160);
    expect(mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "off" })).toBe(75);
    expect(mediaJobCost({ kind: "video_clip", durationSeconds: 8, audioMode: "off" })).toBe(120);
  });

  it("never guesses a cost for a clip it can't price", () => {
    expect(() => mediaJobCost({ kind: "video_clip" })).toThrow(RangeError);
    expect(() => mediaJobCost({ kind: "video_clip", durationSeconds: 5 })).toThrow(RangeError);
    for (const durationSeconds of [0, 1, 6, 10, 15, 5.5, -5, Number.NaN]) {
      expect(() => mediaJobCost({ kind: "video_clip", durationSeconds, audioMode: "native" }), String(durationSeconds)).toThrow(RangeError);
    }
    expect(() => mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "loud" as "off" })).toThrow(RangeError);
    expect(() => mediaJobCost({ kind: "music" as "keyframe" })).toThrow(RangeError);
  });
});

describe("media rate limits", () => {
  it("are their own budget, separate from the text tools'", () => {
    expect(RATE_LIMITS.mediaInFlight).toEqual({ limit: 2, windowSeconds: 0 });
    expect(RATE_LIMITS.mediaAttempts).toEqual({ limit: 30, windowSeconds: 86_400 });
    expect(RATE_LIMITS.mediaFailures).toEqual({ limit: 10, windowSeconds: 86_400 });
    // Unchanged text-tool limits.
    expect(RATE_LIMITS.aiInFlight.limit).toBe(3);
    expect(RATE_LIMITS.aiAttempts.limit).toBe(60);
    expect(RATE_LIMITS.aiFailures.limit).toBe(15);
  });
});

describe("parseUsdMicros", () => {
  it.each([
    ["20", 20_000_000],
    ["7.50", 7_500_000],
    ["0.5", 500_000],
    ["0.000001", 1],
    [" 8 ", 8_000_000],
    ["100000", 100_000_000_000],
    ["100000.000000", 100_000_000_000],
    ["020", 20_000_000],
  ])("parses %j as %d micro-dollars", (value, micros) => {
    expect(parseUsdMicros(value)).toBe(micros);
  });

  it.each(["", "0", "0.0", "0.0000001", "-1", "+5", "1e3", "1E3", "0x10", "Infinity", "NaN", "abc", "1,000", "1_000", "5.", ".5", "100000.000001", "1000000", "20 USD", "$20", "1.2.3"])(
    "refuses %j",
    (value) => {
      expect(parseUsdMicros(value)).toBeNull();
    },
  );

  it("caps at MAX_SPEND_CAP_USD", () => {
    expect(MAX_SPEND_CAP_USD).toBe(100_000);
  });
});

describe("parseMediaEnabled", () => {
  it.each([
    ["true", true],
    [" TRUE ", true],
    ["True", true],
    ["false", false],
    ["FALSE", false],
    [null, null],
    ["", null],
    ["1", "invalid"],
    ["yes", "invalid"],
    ["on", "invalid"],
    ["ture", "invalid"],
  ])("reads %j as %j", (value, expected) => {
    expect(parseMediaEnabled(value)).toBe(expected);
  });
});

describe("getMediaConfig", () => {
  it("is off by default (unset)", () => {
    expect(getMediaConfig()).toEqual({ enabled: false, reason: "disabled", spendCaps: null, providerSlots: {}, providers: NO_MEDIA_PROVIDERS });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("ships no providers in P1.1: off with no_provider even when enabled with valid caps", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    expect(getMediaProviders()).toEqual({ image: null, video: null, callbackSecrets: {}, resultHosts: {} });
    expect(getMediaConfig()).toEqual({
      enabled: false,
      reason: "no_provider",
      spendCaps: { userDayMicros: 8_000_000, userMonthMicros: 40_000_000, globalDayMicros: 20_000_000, globalMonthMicros: 200_000_000 },
      providerSlots: {},
      providers: NO_MEDIA_PROVIDERS,
    });
  });

  it("is on only with injected providers (the service's deps), enabled and valid caps", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    const providers = fakeMediaProviders();
    const config = getMediaConfig({ providers });
    expect(config).toMatchObject({ enabled: true, providers, providerSlots: { "fake-video": DEFAULT_VIDEO_PROVIDER_SLOTS } });
    expect(config.reason).toBeUndefined();
    // One provider is enough to be on (the service checks the provider for each kind).
    expect(getMediaConfig({ providers: fakeMediaProviders({ video: null }) })).toMatchObject({ enabled: true, providerSlots: {} });
    expect(getMediaConfig({ providers: fakeMediaProviders({ image: null }) }).enabled).toBe(true);
  });

  it.each([
    ["unset", ""],
    ["false", "false"],
    ["a typo", "ture"],
    ["1", "1"],
  ])("stays off when MEDIA_ENABLED is %s, even with providers and caps", (_, value) => {
    setEnv({ MEDIA_ENABLED: value, ...CAPS });
    expect(getMediaConfig({ providers: fakeMediaProviders() })).toMatchObject({ enabled: false, reason: "disabled" });
  });

  it("fails closed without all four valid spending caps", () => {
    for (const name of Object.keys(CAPS)) {
      setEnv({ MEDIA_ENABLED: "true", ...CAPS, [name]: "" });
      expect(getMediaConfig({ providers: fakeMediaProviders() }), `${name} missing`).toMatchObject({
        enabled: false,
        reason: "no_spend_caps",
        spendCaps: null,
      });
      for (const invalid of ["0", "-8", "1e2", "abc", "100001"]) {
        setEnv({ MEDIA_ENABLED: "true", ...CAPS, [name]: invalid });
        expect(getMediaConfig({ providers: fakeMediaProviders() }), `${name}=${invalid}`).toMatchObject({
          enabled: false,
          reason: "invalid_spend_caps",
          spendCaps: null,
        });
      }
    }
    // An invalid cap wins over a missing one (both are off; the reason names the typo).
    setEnv({ MEDIA_ENABLED: "true", MEDIA_SPEND_USER_DAILY_USD: "x" });
    expect(getMediaConfig({ providers: fakeMediaProviders() }).reason).toBe("invalid_spend_caps");
  });

  it("reports parsed caps even while disabled (for config.status)", () => {
    setEnv({ MEDIA_ENABLED: "false", ...CAPS });
    expect(getMediaConfig().spendCaps).not.toBeNull();
  });

  it("takes a valid slot count for the video provider and falls back to the safe minimum otherwise", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    const providers = fakeMediaProviders();
    expect(getMediaConfig({ providers, providerSlots: { "fake-video": 5 } }).providerSlots).toEqual({ "fake-video": 5 });
    for (const slots of [0, -1, 2.5, 101, Number.NaN]) {
      expect(getMediaConfig({ providers, providerSlots: { "fake-video": slots } }).providerSlots, String(slots)).toEqual({
        "fake-video": DEFAULT_VIDEO_PROVIDER_SLOTS,
      });
    }
    // Slots for providers that aren't wired in are dropped.
    expect(getMediaConfig({ providers, providerSlots: { other: 9 } }).providerSlots).toEqual({ "fake-video": 1 });
    expect(getMediaConfig({ providerSlots: { "fake-video": 5 } }).providerSlots).toEqual({});
  });

  it("can't be pointed at a fake by any environment variable", () => {
    for (const [name, value] of [
      ["MEDIA_PROVIDER", "fake"],
      ["MEDIA_IMAGE_PROVIDER", "fake-image"],
      ["MEDIA_VIDEO_PROVIDER", "fake-video"],
      ["MEDIA_FAKE", "true"],
    ]) {
      vi.stubEnv(name, value);
    }
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider", providers: { image: null, video: null } });
  });

  it("warns once per rejected setting, naming variables and never their values", async () => {
    vi.resetModules();
    const { getMediaConfig: fresh } = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "yes-please", ...CAPS, MEDIA_SPEND_GLOBAL_DAILY_USD: "20 dollars" });
    fresh();
    fresh();
    expect(freshLogger.warn).toHaveBeenCalledTimes(2);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_enabled", variables: ["MEDIA_ENABLED"] });
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", {
      reason: "invalid_spend_caps",
      variables: ["MEDIA_SPEND_GLOBAL_DAILY_USD"],
    });
    const logged = JSON.stringify(vi.mocked(freshLogger.warn).mock.calls);
    expect(logged).not.toContain("yes-please");
    expect(logged).not.toContain("20 dollars");

    // Enabled without caps: one warning naming the missing ones.
    vi.resetModules();
    const again = await import("@/lib/media/config");
    const againLogger = (await import("@/lib/logger")).logger;
    vi.mocked(againLogger.warn).mockClear();
    setEnv({ MEDIA_ENABLED: "true", MEDIA_SPEND_USER_DAILY_USD: "8" });
    again.getMediaConfig();
    expect(againLogger.warn).toHaveBeenCalledWith("media.config_invalid", {
      reason: "no_spend_caps",
      variables: ["MEDIA_SPEND_USER_MONTHLY_USD", "MEDIA_SPEND_GLOBAL_DAILY_USD", "MEDIA_SPEND_GLOBAL_MONTHLY_USD"],
    });
  });

  it("returns the injected providers' callback secrets and result hosts unchanged", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    const image = new FakeImageProvider();
    const video = new FakeVideoProvider();
    const providers = fakeMediaProviders({ image, video, callbackSecret: "whsec_abc" });
    const config = getMediaConfig({ providers });
    expect(config.providers.image).toBe(image);
    expect(config.providers.video).toBe(video);
    expect(config.providers.callbackSecrets).toEqual({ "fake-video": "whsec_abc" });
    expect(config.providers.resultHosts).toEqual({ "fake-video": ["results.fake-video.test"] });
  });
});

describe("MEDIA_TIMINGS", () => {
  it("pins the decision record's defaults", () => {
    expect(MEDIA_TIMINGS).toEqual({
      leaseSeconds: 120,
      workerBudgetMs: 150_000,
      workerDeadlineMs: 280_000,
      workerMarginMs: 10_000,
      imageCallTimeoutMs: 120_000,
      providerCallTimeoutMs: 30_000,
      resultFetchTimeoutMs: 120_000,
      storageCallTimeoutMs: 30_000,
      storageUploadTimeoutMs: 60_000,
      saveRetryDelayMs: 1_000,
      saveRetryBaseMs: 5 * 60_000,
      saveRetryCapMs: 40 * 60_000,
      videoDeadlineMs: 75 * 60_000,
      reconcileHorizonMs: 24 * 3_600_000,
      chargeSettledAfterMs: 10 * 60_000,
      pollBaseMs: 20_000,
      pollCapMs: 120_000,
      submitMaxAttempts: 4,
      saveMaxAttempts: 5,
      reconcileLookupGapMs: 60_000,
      claimedStaleMs: 10 * 60_000,
      signedUrlServerSeconds: 300,
      signedUrlProviderSeconds: 3_600,
      callbackBodyReadTimeoutMs: 10_000,
      assetStorageResponseTimeoutMs: 15_000,
    });
  });

  it("keeps the invariants the job engine relies on", () => {
    const routeMaxDurationMs = 300_000; // app/api/cron/media maxDuration
    // Work started before the budget (at most one image call) still ends inside the route's time.
    expect(MEDIA_TIMINGS.workerBudgetMs + MEDIA_TIMINGS.imageCallTimeoutMs).toBeLessThan(routeMaxDurationMs);
    // "No charge yet" is final only after any request that could still be charging has ended.
    expect(MEDIA_TIMINGS.chargeSettledAfterMs).toBeGreaterThan(routeMaxDurationMs);
    expect(MEDIA_TIMINGS.claimedStaleMs).toBeGreaterThanOrEqual(MEDIA_TIMINGS.chargeSettledAfterMs);
    expect(MEDIA_TIMINGS.pollBaseMs).toBeLessThan(MEDIA_TIMINGS.pollCapMs);
    expect(MEDIA_TIMINGS.videoDeadlineMs).toBeLessThan(MEDIA_TIMINGS.reconcileHorizonMs);
    expect(2 * MEDIA_TIMINGS.reconcileLookupGapMs).toBeLessThan(MEDIA_TIMINGS.reconcileHorizonMs);
    expect(MEDIA_TIMINGS.signedUrlServerSeconds).toBeLessThanOrEqual(300);
    // A tick finishes every job it started before the route is killed, with room for the response.
    expect(MEDIA_TIMINGS.workerBudgetMs).toBeLessThan(MEDIA_TIMINGS.workerDeadlineMs);
    expect(MEDIA_TIMINGS.workerDeadlineMs).toBeLessThanOrEqual(routeMaxDurationMs - 10_000);
    // A lease outlives the calls it covers (a submit's signed URL and call; a stored result's upload).
    expect(MEDIA_TIMINGS.leaseSeconds * 1000).toBeGreaterThan(MEDIA_TIMINGS.storageCallTimeoutMs + MEDIA_TIMINGS.providerCallTimeoutMs);
    expect(MEDIA_TIMINGS.leaseSeconds * 1000).toBeGreaterThan(MEDIA_TIMINGS.storageUploadTimeoutMs + MEDIA_TIMINGS.workerMarginMs);
  });

  it("retries storing a clip result over about an hour (decision record D-2: ≤ 5 attempts over about an hour)", () => {
    // The waits between saveMaxAttempts attempts: min(cap, base·2^n), times the jitter factor 0.5–1.
    const waits = Array.from({ length: MEDIA_TIMINGS.saveMaxAttempts - 1 }, (_, n) =>
      Math.min(MEDIA_TIMINGS.saveRetryCapMs, MEDIA_TIMINGS.saveRetryBaseMs * 2 ** n),
    );
    const longest = waits.reduce((sum, wait) => sum + wait, 0);
    expect(MEDIA_TIMINGS.saveMaxAttempts).toBe(5);
    expect(longest / 2).toBeGreaterThanOrEqual(30 * 60_000);
    expect(longest).toBeLessThanOrEqual(90 * 60_000);
  });
});
