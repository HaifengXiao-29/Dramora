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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { logger } from "@/lib/logger";
import {
  DEFAULT_VIDEO_PROVIDER_SLOTS,
  GEMINI_IMAGE_CONFIG,
  KLING_CALLBACK_PATH,
  KLING_CONCURRENCY_MAX,
  MAX_SPEND_CAP_USD,
  MEDIA_TIMINGS,
  NO_MEDIA_PROVIDERS,
  getMediaConfig,
  getMediaImageProviderKind,
  MEDIA_RETENTION_MAX_DAYS,
  MEDIA_RETENTION_MIN_DAYS,
  getMediaProviders,
  getMediaRetention,
  getMediaVideoProviderKind,
  isKlingTermsConfirmed,
  parseKlingConcurrency,
  parseMediaEnabled,
  parseResultHosts,
  parseRetentionDays,
  parseUsdMicros,
} from "@/lib/media/config";
import { FakeImageProvider, FakeVideoProvider, fakeMediaProviders, jpegBytes } from "@/tests/support/fake-media";

const CAPS = {
  MEDIA_SPEND_USER_DAILY_USD: "8",
  MEDIA_SPEND_USER_MONTHLY_USD: "40",
  MEDIA_SPEND_GLOBAL_DAILY_USD: "20",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "200",
};
/** A dummy Gemini key (never a real one; no test calls the network). */
const DUMMY_KEY = "test-gemini-key-not-real-0123456789";
/** Dummy Kling settings (never real ones; no test calls the network). */
const KLING_KEY = "test-kling-key-not-real-0123456789";
const KLING_HOSTS = "results.kling.test-cdn.com, Cdn2.Kling-Results.com";
/** Kling's documented test secret (callbacks page), not a real one. */
const KLING_SECRET = "whsec_dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI=";
const KLING_NAMES = ["KLING_API_KEY", "KLING_RESULT_HOSTS", "KLING_WEBHOOK_SECRET", "KLING_CONCURRENCY", "KLING_COMMERCIAL_TERMS_CONFIRMED"];
const RETENTION_NAMES = ["MEDIA_RETENTION_UNAPPROVED_DAYS", "MEDIA_RETENTION_APPROVED_DAYS"];
const NAMES = [
  "MEDIA_ENABLED",
  ...Object.keys(CAPS),
  "GEMINI_API_KEY",
  "MEDIA_DEV_SIMULATED",
  ...KLING_NAMES,
  "NEXT_PUBLIC_APP_URL",
  ...RETENTION_NAMES,
];

function setEnv(values: Record<string, string>) {
  for (const name of NAMES) vi.stubEnv(name, values[name] ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  setEnv({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("lib/config/media.ts", () => {
  it("names the job and asset kinds, durations and audio modes the database accepts", () => {
    // location_reference: a location's reference image (review item R-15, phase 3; 20261102020757_media_location_references.sql).
    expect([...MEDIA_JOB_KINDS]).toEqual(["character_reference", "keyframe", "video_clip", "location_reference"]);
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
      maxReferenceImages: 4,
      maxImageBytes: 15 * 1024 * 1024,
      maxKeyframeInputBytes: 10 * 1024 * 1024,
      maxClipBytes: 50 * 1024 * 1024,
      regenerationsPerSubject: 5,
      inFlightPerStory: 2,
      shotsPerVersion: 60,
      durationToleranceMs: 1_000,
    });
    // The storage bucket's file_size_limit (52428800) holds the largest file.
    expect(Math.max(MEDIA_LIMITS.maxImageBytes, MEDIA_LIMITS.maxClipBytes)).toBeLessThanOrEqual(52_428_800);
  });

  it("allows the PO's 2 jobs in progress per story, the same number the database's claim trigger enforces (R-3)", () => {
    expect(MEDIA_LIMITS.inFlightPerStory).toBe(2);
    // The latest definition of media_jobs_story_in_flight() across the migrations.
    const dir = join(process.cwd(), "supabase", "migrations");
    const migrations = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((file) => readFileSync(join(dir, file), "utf8"));
    const definitions = migrations.filter((sql) =>
      /create or replace function public\.media_jobs_story_in_flight\(\)/.test(sql),
    );
    expect(definitions.length).toBeGreaterThan(0);
    // Only the function's own body: a migration may define other functions with a limit of their own.
    const file = definitions.at(-1) as string;
    const start = file.search(/create or replace function public\.media_jobs_story_in_flight\(\)/);
    const latest = file.slice(start, file.indexOf("\n$$;", start));
    const limits = [...latest.matchAll(/v_limit constant integer := (\d+);/g)].map((match) => Number(match[1]));
    expect(limits).toEqual([MEDIA_LIMITS.inFlightPerStory]);
    expect(latest).toMatch(/hint = 'media_story_in_flight'/);
    // Its trigger (created once; later migrations replace only the function, which keeps it).
    const triggers = migrations.filter((sql) =>
      /create trigger media_jobs_story_in_flight\s+before insert on public\.media_jobs\s+for each row execute function public\.media_jobs_story_in_flight\(\)/.test(
        sql,
      ),
    );
    expect(triggers).toHaveLength(1);
    expect(migrations.filter((sql) => /drop trigger[^;]*media_jobs_story_in_flight/.test(sql))).toHaveLength(0);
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

  it("has no provider without GEMINI_API_KEY or the local simulator: off with no_provider even when enabled with valid caps", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS });
    expect(getMediaImageProviderKind()).toBe("none");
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
    // The simulator flag too: outside local development (here NODE_ENV=test) it is ignored.
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, MEDIA_DEV_SIMULATED: "true" });
    for (const [name, value] of [
      ["MEDIA_PROVIDER", "fake"],
      ["MEDIA_IMAGE_PROVIDER", "fake-image"],
      ["MEDIA_VIDEO_PROVIDER", "fake-video"],
      ["MEDIA_FAKE", "true"],
    ]) {
      vi.stubEnv(name, value);
    }
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider", providers: { image: null, video: null } });
    expect(getMediaImageProviderKind()).toBe("none");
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

describe("the Gemini image provider wiring", () => {
  it("pins the adapter's server settings (provisional defaults: minimal thinking, token allowances)", () => {
    expect(GEMINI_IMAGE_CONFIG).toEqual({
      baseUrl: "https://generativelanguage.googleapis.com",
      thinkingLevel: "minimal",
      textTokensAllowance: 2_000,
      thoughtTokensAllowance: 4_000,
    });
    expect(Object.isFrozen(GEMINI_IMAGE_CONFIG)).toBe(true);
  });

  it("wires the Gemini adapter in when GEMINI_API_KEY is set, without calling anything", () => {
    const fetch = vi.fn(async () => {
      throw new Error("no network in tests");
    });
    vi.stubGlobal("fetch", fetch);
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, GEMINI_API_KEY: DUMMY_KEY });
    expect(getMediaImageProviderKind()).toBe("gemini");
    const providers = getMediaProviders();
    expect(providers.image).toMatchObject({ name: "gemini", model: "gemini-nano-banana-2.1", priceVersion: "gemini-pricing-2026-10-09" });
    expect(providers.video).toBeNull();
    expect(providers.callbackSecrets).toEqual({});
    expect(providers.resultHosts).toEqual({});
    expect(getMediaConfig()).toMatchObject({ enabled: true, providers: { image: { name: "gemini" }, video: null }, providerSlots: {} });
    // The estimate follows GEMINI_IMAGE_CONFIG's allowances (1.5·2,000 + 30·1,120 + 7.5·4,000 micro-dollars).
    expect(providers.image!.estimateUsdMicros({ size: "1K", referenceImageCount: 0 })).toBe(66_600);
    expect(fetch).not.toHaveBeenCalled();
    // A disabled deployment still reports the wired adapter (config.status), but media stays off.
    vi.stubEnv("MEDIA_ENABLED", "false");
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "disabled", providers: { image: { name: "gemini" } } });
  });

  it("calls the configured endpoint through the global fetch, late-bound (a fake here), with the key only in the header", async () => {
    const image = jpegBytes();
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response(
        JSON.stringify({
          id: "v1_wiring",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "image", mime_type: "image/jpeg", data: Buffer.from(image).toString("base64") }] }],
        }),
        { status: 200 },
      );
    });
    setEnv({ GEMINI_API_KEY: ` ${DUMMY_KEY} ` });
    const provider = getMediaProviders().image!;
    vi.stubGlobal("fetch", fetch);
    const result = await provider.generate({ prompt: "A portrait", referenceImages: [], size: "1K" }, new AbortController().signal);
    expect(result.bytes).toEqual(image);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(init?.headers).toEqual({ "x-goog-api-key": DUMMY_KEY, "Content-Type": "application/json" });
    const body = JSON.parse(init?.body as string);
    expect(body).toMatchObject({ store: false, generation_config: { thinking_level: "minimal" }, response_format: { image_size: "1K" } });
  });

  it.each([
    ["too short", "short-key-123"],
    ["19 characters", "a".repeat(19)],
    ["with a space inside", "test-gemini key-not-real-0123456789"],
    ["with a tab inside", "test-gemini\tkey-not-real-0123456789"],
    ["non-ASCII", "test-gemini-ключ-not-real-0123456789"],
  ])("ignores a key that is %s (no provider) and warns once, naming the variable only", async (_, key) => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, GEMINI_API_KEY: key });
    expect(fresh.getMediaImageProviderKind()).toBe("none");
    expect(fresh.getMediaProviders()).toBe(fresh.NO_MEDIA_PROVIDERS);
    expect(fresh.getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider" });
    expect(freshLogger.warn).toHaveBeenCalledTimes(1);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_gemini_key", variables: ["GEMINI_API_KEY"] });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(key);
  });

  it("accepts a key of exactly 20 printable characters and rebuilds when the key changes", () => {
    setEnv({ GEMINI_API_KEY: "k".repeat(20) });
    const first = getMediaProviders();
    expect(first.image?.name).toBe("gemini");
    expect(getMediaProviders()).toBe(first);
    vi.stubEnv("GEMINI_API_KEY", DUMMY_KEY);
    const second = getMediaProviders();
    expect(second).not.toBe(first);
    expect(second.image?.name).toBe("gemini");
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    expect(getMediaImageProviderKind()).toBe("none");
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

describe("the Kling video provider wiring", () => {
  const KLING = { KLING_API_KEY: KLING_KEY, KLING_RESULT_HOSTS: KLING_HOSTS };

  it("wires the Kling adapter in only with a key AND result hosts, without calling anything", () => {
    const fetch = vi.fn(async () => {
      throw new Error("no network in tests");
    });
    vi.stubGlobal("fetch", fetch);
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, ...KLING });
    expect(getMediaVideoProviderKind()).toBe("kling");
    expect(getMediaImageProviderKind()).toBe("none");
    const providers = getMediaProviders();
    expect(providers.video).toMatchObject({ name: "kling", model: "kling-3.0-omni", priceVersion: "kling-pricing-2026-10-11", supportsSameIdResubmit: false });
    expect(providers.image).toBeNull();
    // Normalized: trimmed, lower-cased, de-duplicated.
    expect(providers.resultHosts).toEqual({ kling: ["results.kling.test-cdn.com", "cdn2.kling-results.com"] });
    expect(providers.callbackSecrets).toEqual({});
    expect(Object.isFrozen(providers)).toBe(true);
    expect(Object.isFrozen(providers.resultHosts.kling)).toBe(true);
    // Its concurrency slots reach the worker's claim (default 1); video alone is enough for media to be on.
    expect(getMediaConfig()).toMatchObject({ enabled: true, providerSlots: { kling: DEFAULT_VIDEO_PROVIDER_SLOTS }, providers: { video: { name: "kling" } } });
    expect(fetch).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("wires Gemini and Kling side by side", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, GEMINI_API_KEY: DUMMY_KEY, ...KLING });
    expect([getMediaImageProviderKind(), getMediaVideoProviderKind()]).toEqual(["gemini", "kling"]);
    expect(getMediaConfig()).toMatchObject({ enabled: true, providers: { image: { name: "gemini" }, video: { name: "kling" } } });
  });

  it("fails closed without result hosts: no Kling adapter, logged once by name (no result host is documented, none is guessed)", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, KLING_API_KEY: KLING_KEY });
    expect(fresh.getMediaVideoProviderKind()).toBe("none");
    expect(fresh.getMediaProviders()).toBe(fresh.NO_MEDIA_PROVIDERS);
    expect(fresh.getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider", providerSlots: {} });
    vi.stubEnv("KLING_RESULT_HOSTS", " , ,");
    expect(fresh.getMediaVideoProviderKind()).toBe("none");
    expect(freshLogger.warn).toHaveBeenCalledTimes(1);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "kling_no_result_hosts", variables: ["KLING_RESULT_HOSTS"] });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(KLING_KEY);
  });

  it.each([
    "https://results.kling.test-cdn.com",
    "results.kling.test-cdn.com:443",
    "results.kling.test-cdn.com/path",
    "*.kling.test-cdn.com",
    "localhost",
    "singlelabelhost",
    "203.0.113.7",
    "[2001:db8::1]",
    "results..kling.com",
    "-results.kling.com",
    "results.kling.com.",
    "results.kling.com, evil host.com",
    "user@results.kling.com",
    "results.kling.123",
  ])("refuses the whole list when an entry isn't a host name: %j", async (hosts) => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, KLING_API_KEY: KLING_KEY, KLING_RESULT_HOSTS: hosts });
    expect(fresh.getMediaVideoProviderKind()).toBe("none");
    expect(fresh.getMediaProviders().video).toBeNull();
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_kling_result_hosts", variables: ["KLING_RESULT_HOSTS"] });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(hosts);
  });

  it("parses result hosts strictly but tolerates spacing, case, duplicates and empty entries", () => {
    expect(parseResultHosts("a.example.com")).toEqual({ hosts: ["a.example.com"] });
    expect(parseResultHosts(" A.Example.com ,b-1.example.co.uk,, a.example.com ")).toEqual({ hosts: ["a.example.com", "b-1.example.co.uk"] });
    expect(parseResultHosts(null)).toEqual({ hosts: null, reason: "kling_no_result_hosts" });
    expect(parseResultHosts(Array.from({ length: 33 }, (_, i) => `h${i}.example.com`).join(","))).toEqual({ hosts: null, reason: "invalid_kling_result_hosts" });
    expect(parseResultHosts(`${"a".repeat(64)}.example.com`)).toEqual({ hosts: null, reason: "invalid_kling_result_hosts" });
  });

  it.each([
    ["too long", "k".repeat(513)],
    ["with a space inside", "test-kling key-not-real"],
    ["with a tab inside", "test-kling\tkey-not-real"],
    ["non-ASCII", "test-kling-ключ"],
  ])("ignores a key that is %s (no Kling adapter) and warns once, naming the variable only", async (_, key) => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, KLING_API_KEY: key, KLING_RESULT_HOSTS: KLING_HOSTS });
    expect(fresh.getMediaVideoProviderKind()).toBe("none");
    expect(fresh.getMediaProviders()).toBe(fresh.NO_MEDIA_PROVIDERS);
    expect(freshLogger.warn).toHaveBeenCalledTimes(1);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_kling_key", variables: ["KLING_API_KEY"] });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(key);
  });

  it("does nothing with result hosts or a secret alone (no key: no adapter, no warning)", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, KLING_RESULT_HOSTS: KLING_HOSTS, KLING_WEBHOOK_SECRET: KLING_SECRET, KLING_CONCURRENCY: "5" });
    expect(getMediaVideoProviderKind()).toBe("none");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("takes KLING_CONCURRENCY (1–20) as the provider's slots; anything else → 1, logged by name", async () => {
    for (const [value, slots] of [
      ["5", 5],
      ["20", 20],
      ["1", 1],
      [" 7 ", 7],
      ["", 1],
    ] as const) {
      setEnv({ MEDIA_ENABLED: "true", ...CAPS, ...KLING, KLING_CONCURRENCY: value });
      expect(getMediaConfig().providerSlots, JSON.stringify(value)).toEqual({ kling: slots });
    }
    expect(KLING_CONCURRENCY_MAX).toBe(20);
    for (const value of ["0", "21", "-1", "2.5", "abc", "1e1", "100"]) expect(parseKlingConcurrency(value), value).toBeNull();
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, ...KLING, KLING_CONCURRENCY: "21" });
    expect(fresh.getMediaConfig().providerSlots).toEqual({ kling: 1 });
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_kling_concurrency", variables: ["KLING_CONCURRENCY"] });
    // Injected providers (the service's deps) keep their own slots.
    expect(fresh.getMediaConfig({ providers: fakeMediaProviders() }).providerSlots).toEqual({ "fake-video": DEFAULT_VIDEO_PROVIDER_SLOTS });
  });

  it("sends a callback URL only with a valid KLING_WEBHOOK_SECRET AND a public https app URL; the secret verifies callbacks", async () => {
    const submit = async () => {
      const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        void input;
        void init;
        return new Response(JSON.stringify({ code: 0, request_id: "r", data: { id: "893605946402811985", status: "submitted" } }), { status: 200 });
      });
      vi.stubGlobal("fetch", fetch);
      const video = getMediaProviders().video!;
      await video.submit(
        { jobId: "6f9619ff-8b86-4d01-b42d-00c04fc964ff", prompt: "p", firstFrameUrl: "https://ref.supabase.co/k.png", durationSeconds: 5, audio: "native" },
        new AbortController().signal,
      );
      const [url, init] = fetch.mock.calls[0];
      expect(url).toBe("https://api-singapore.klingai.com/omni-video/kling-3.0-omni");
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${KLING_KEY}` });
      return JSON.parse(init?.body as string).options as Record<string, unknown>;
    };

    setEnv({ ...KLING, KLING_WEBHOOK_SECRET: KLING_SECRET, NEXT_PUBLIC_APP_URL: "https://www.dramora-prod.com" });
    expect(getMediaProviders().callbackSecrets).toEqual({ kling: KLING_SECRET });
    expect(KLING_CALLBACK_PATH).toBe("/api/media/callback/kling");
    expect(await submit()).toMatchObject({ callback_url: "https://www.dramora-prod.com/api/media/callback/kling" });

    // No secret: Kling would send unsigned callbacks (refused by the route) — polling only.
    setEnv({ ...KLING, NEXT_PUBLIC_APP_URL: "https://www.dramora-prod.com" });
    expect(getMediaProviders().callbackSecrets).toEqual({});
    expect(await submit()).not.toHaveProperty("callback_url");

    // A secret but no public https origin (local, a preview without a domain): polling only; the secret still verifies.
    for (const appUrl of ["", "http://localhost:3000", "https://localhost:3000", "http://www.dramora-prod.com", "https://127.0.0.1", "https://app.test"]) {
      setEnv({ ...KLING, KLING_WEBHOOK_SECRET: KLING_SECRET, NEXT_PUBLIC_APP_URL: appUrl });
      expect(getMediaProviders().callbackSecrets, appUrl).toEqual({ kling: KLING_SECRET });
      expect(await submit(), appUrl).not.toHaveProperty("callback_url");
    }
  });

  it("ignores a malformed webhook secret (no callbacks at all) and logs it by name only", async () => {
    for (const secret of ["whsec_", "whsec_c2hvcnQ=", "whsec_not base64!", "dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI=", "sk_live_whatever"]) {
      vi.resetModules();
      const fresh = await import("@/lib/media/config");
      const { logger: freshLogger } = await import("@/lib/logger");
      setEnv({ ...KLING, KLING_WEBHOOK_SECRET: secret, NEXT_PUBLIC_APP_URL: "https://www.dramora-prod.com" });
      expect(fresh.getMediaVideoProviderKind(), secret).toBe("kling");
      expect(fresh.getMediaProviders().callbackSecrets, secret).toEqual({});
      expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "invalid_kling_webhook_secret", variables: ["KLING_WEBHOOK_SECRET"] });
      expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain(secret.slice(6) || "never");
    }
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ ...KLING, KLING_WEBHOOK_SECRET: KLING_SECRET, NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
    fresh.getMediaProviders();
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", { reason: "kling_callback_url_not_public", variables: ["NEXT_PUBLIC_APP_URL"] });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain("dGVzdHNlY3JldH");
  });

  it("rebuilds when any Kling setting changes (memoized per snapshot)", () => {
    setEnv({ ...KLING });
    const first = getMediaProviders();
    expect(getMediaProviders()).toBe(first);
    for (const [name, value] of [
      ["KLING_RESULT_HOSTS", "other.example.com"],
      ["KLING_WEBHOOK_SECRET", KLING_SECRET],
      ["KLING_CONCURRENCY", "3"],
      ["NEXT_PUBLIC_APP_URL", "https://www.dramora-prod.com"],
      ["KLING_API_KEY", `${KLING_KEY}-2`],
    ]) {
      const before = getMediaProviders();
      vi.stubEnv(name, value);
      expect(getMediaProviders(), name).not.toBe(before);
    }
    expect(getMediaProviders().resultHosts).toEqual({ kling: ["other.example.com"] });
    vi.stubEnv("KLING_API_KEY", "");
    expect(getMediaProviders()).toBe(NO_MEDIA_PROVIDERS);
    expect(getMediaVideoProviderKind()).toBe("none");
  });

  it("never wires Kling when the simulator flag is set but refused (fail closed: no paid fall-through)", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    // NODE_ENV is "test" here: the simulators can't run.
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, ...KLING, GEMINI_API_KEY: DUMMY_KEY, MEDIA_DEV_SIMULATED: "true" });
    expect([fresh.getMediaImageProviderKind(), fresh.getMediaVideoProviderKind()]).toEqual(["none", "none"]);
    expect(fresh.getMediaProviders()).toBe(fresh.NO_MEDIA_PROVIDERS);
    expect(freshLogger.error).toHaveBeenCalledWith("media.config_invalid", {
      reason: "simulated_outside_dev",
      variables: expect.arrayContaining(["NODE_ENV"]),
      geminiKeyIgnored: true,
      klingKeyIgnored: true,
    });
    for (const flag of ["1", "yes", "TRUE!"]) {
      setEnv({ ...KLING, MEDIA_DEV_SIMULATED: flag });
      expect(fresh.getMediaVideoProviderKind(), flag).toBe("none");
    }
    for (const flag of ["", "false"]) {
      setEnv({ ...KLING, MEDIA_DEV_SIMULATED: flag });
      expect(fresh.getMediaVideoProviderKind(), JSON.stringify(flag)).toBe("kling");
    }
  });

  it("wires the video simulator (not Kling) in local development, under the image simulator's exact gate", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    const local = { MEDIA_DEV_SIMULATED: "true", NODE_ENV: "development", VERCEL_ENV: "", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" };
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, ...KLING, KLING_WEBHOOK_SECRET: KLING_SECRET });
    for (const [name, value] of Object.entries(local)) vi.stubEnv(name, value);
    expect([fresh.getMediaImageProviderKind(), fresh.getMediaVideoProviderKind()]).toEqual(["simulated", "simulated"]);
    const providers = fresh.getMediaProviders();
    expect(providers.video).toMatchObject({ name: "simulated-video", model: "simulated", supportsSameIdResubmit: true });
    expect(typeof providers.video?.downloadResult).toBe("function");
    // Nothing of Kling's: no result hosts, no callback secret, no Kling slots.
    expect(providers.resultHosts).toEqual({});
    expect(providers.callbackSecrets).toEqual({});
    expect(fresh.getMediaConfig()).toMatchObject({ enabled: true, providerSlots: { "simulated-video": DEFAULT_VIDEO_PROVIDER_SLOTS } });
    expect(freshLogger.info).toHaveBeenCalledWith("media.simulated_video_provider", { klingKeyIgnored: true });
    expect(JSON.stringify(vi.mocked(freshLogger.info).mock.calls)).not.toContain(KLING_KEY);

    for (const [name, value] of [
      ["NODE_ENV", "production"],
      ["VERCEL_ENV", "preview"],
      ["NEXT_PUBLIC_SUPABASE_URL", "https://abcdefghijklmnop.supabase.co"],
    ]) {
      vi.stubEnv(name, value);
      expect(fresh.getMediaVideoProviderKind(), name).toBe("none");
      vi.stubEnv(name, local[name as keyof typeof local]);
    }
    expect(fresh.getMediaVideoProviderKind()).toBe("simulated");
  });

  it("creates the Kling adapter only in lib/media/config.ts", () => {
    const root = join(__dirname, "..");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return files(full);
        return /\.(ts|tsx)$/.test(name) ? [full] : [];
      });
    const callers = ["app", "lib", "components"]
      .flatMap((dir) => files(join(root, dir)))
      .filter((file) => /createKlingVideoProvider\(/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(root.length + 1));
    expect(callers.sort()).toEqual(["lib/media/config.ts", "lib/media/providers/kling.ts"]);
  });
});

describe("isKlingTermsConfirmed (KLING_COMMERCIAL_TERMS_CONFIRMED, strict)", () => {
  it("is true only for exactly \"true\"", () => {
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "true");
    expect(isKlingTermsConfirmed()).toBe(true);
    for (const value of ["", "   "]) {
      vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", value);
      expect(isKlingTermsConfirmed(), JSON.stringify(value)).toBe(false);
    }
    vi.unstubAllEnvs();
    delete process.env.KLING_COMMERCIAL_TERMS_CONFIRMED;
    expect(isKlingTermsConfirmed()).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(["TRUE", "True", " true", "true ", "yes", "1", "on", "false", "confirmed", '"true"'])(
    "treats %j as not confirmed and logs it once, by name only",
    async (value) => {
      vi.resetModules();
      const fresh = await import("@/lib/media/config");
      const { logger: freshLogger } = await import("@/lib/logger");
      vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", value);
      expect(fresh.isKlingTermsConfirmed()).toBe(false);
      expect(fresh.isKlingTermsConfirmed()).toBe(false);
      expect(freshLogger.warn).toHaveBeenCalledTimes(1);
      expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", {
        reason: "invalid_kling_terms_flag",
        variables: ["KLING_COMMERCIAL_TERMS_CONFIRMED"],
      });
    },
  );

  it("doesn't wire or unwire anything: the media service decides per user (video testers)", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, KLING_API_KEY: KLING_KEY, KLING_RESULT_HOSTS: KLING_HOSTS });
    const wired = getMediaProviders();
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "true");
    expect(getMediaProviders()).toBe(wired);
    expect(getMediaVideoProviderKind()).toBe("kling");
  });
});

describe("media retention settings (MEDIA_RETENTION_*_DAYS: off unless the Product Owner sets days)", () => {
  it("is off by default: both rules unset", () => {
    expect(getMediaRetention()).toEqual({ unapprovedDays: null, approvedDays: null });
    vi.unstubAllEnvs();
    for (const name of RETENTION_NAMES) delete process.env[name];
    expect(getMediaRetention()).toEqual({ unapprovedDays: null, approvedDays: null });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("takes whole days within 7–3650, each rule on its own", () => {
    expect([MEDIA_RETENTION_MIN_DAYS, MEDIA_RETENTION_MAX_DAYS]).toEqual([7, 3650]);
    setEnv({ MEDIA_RETENTION_UNAPPROVED_DAYS: "30" });
    expect(getMediaRetention()).toEqual({ unapprovedDays: 30, approvedDays: null });
    setEnv({ MEDIA_RETENTION_APPROVED_DAYS: " 90 " });
    expect(getMediaRetention()).toEqual({ unapprovedDays: null, approvedDays: 90 });
    setEnv({ MEDIA_RETENTION_UNAPPROVED_DAYS: "7", MEDIA_RETENTION_APPROVED_DAYS: "3650" });
    expect(getMediaRetention()).toEqual({ unapprovedDays: 7, approvedDays: 3650 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(["6", "0", "3651", "-30", "+30", "30.0", "30d", "1e2", "0x1e", "30 ", "3,0", "thirty", "00007000", "１４"])(
    "parses %j strictly", (value) => {
      const expected = value.trim() === "30" ? 30 : "invalid";
      expect(parseRetentionDays(value)).toBe(expected);
    },
  );

  it("parses unset and blank as off", () => {
    for (const value of [undefined, null, "", "   "]) expect(parseRetentionDays(value), String(value)).toBeNull();
    expect(parseRetentionDays("0007")).toBe(7);
    expect(parseRetentionDays("3650")).toBe(3650);
  });

  it("turns an invalid rule off (never deletes on a bad value) and logs it once by name, never the value", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/media/config");
    const { logger: freshLogger } = await import("@/lib/logger");
    setEnv({ MEDIA_RETENTION_UNAPPROVED_DAYS: "3 days", MEDIA_RETENTION_APPROVED_DAYS: "2" });
    expect(fresh.getMediaRetention()).toEqual({ unapprovedDays: null, approvedDays: null });
    expect(fresh.getMediaRetention()).toEqual({ unapprovedDays: null, approvedDays: null });
    expect(freshLogger.warn).toHaveBeenCalledTimes(1);
    expect(freshLogger.warn).toHaveBeenCalledWith("media.config_invalid", {
      reason: "invalid_retention_days",
      variables: ["MEDIA_RETENTION_UNAPPROVED_DAYS", "MEDIA_RETENTION_APPROVED_DAYS"],
    });
    expect(JSON.stringify(vi.mocked(freshLogger.warn).mock.calls)).not.toContain("3 days");

    // An invalid rule doesn't switch off a valid one.
    setEnv({ MEDIA_RETENTION_UNAPPROVED_DAYS: "45", MEDIA_RETENTION_APPROVED_DAYS: "5" });
    expect(fresh.getMediaRetention()).toEqual({ unapprovedDays: 45, approvedDays: null });
  });

  it("has nothing to do with generation: media's availability doesn't change with retention", () => {
    setEnv({ MEDIA_ENABLED: "true", ...CAPS, MEDIA_RETENTION_UNAPPROVED_DAYS: "30", MEDIA_RETENTION_APPROVED_DAYS: "90" });
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "no_provider" });
    setEnv({ MEDIA_RETENTION_UNAPPROVED_DAYS: "30" });
    expect(getMediaConfig()).toMatchObject({ enabled: false, reason: "disabled" });
  });
});
