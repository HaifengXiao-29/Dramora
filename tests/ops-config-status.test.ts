import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { register } from "@/instrumentation";
import { logger } from "@/lib/logger";
import { FORBIDDEN_ANTHROPIC_ENV, getConfigStatus, logConfigStatus } from "@/lib/ops/config-status";

const SECRETS = {
  NEXT_PUBLIC_SUPABASE_URL: "https://prodref123.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key-value-123",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-value-456",
  STRIPE_SECRET_KEY: "sk_live_secretvalue789",
  STRIPE_WEBHOOK_SECRET: "whsec_webhookvalue000",
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_portalvalue111",
  STRIPE_CREATOR_PRICE_ID: "price_creatorvalue222",
  STRIPE_PRO_PRICE_ID: "price_provalue333",
  ANTHROPIC_API_KEY: "sk-ant-apikeyvalue444",
  NEXT_PUBLIC_APP_URL: "https://www.dramora-prod.com",
  CRON_SECRET: "cron-secret-value-0123456789",
  RATE_LIMIT_SALT: "rate-limit-salt-value-555",
};

/** Media settings: not secret, but their amounts are never logged either. */
const MEDIA_CAPS = {
  MEDIA_SPEND_USER_DAILY_USD: "8.25",
  MEDIA_SPEND_USER_MONTHLY_USD: "40.75",
  MEDIA_SPEND_GLOBAL_DAILY_USD: "21.5",
  MEDIA_SPEND_GLOBAL_MONTHLY_USD: "201.25",
};
const KLING_NAMES = ["KLING_API_KEY", "KLING_RESULT_HOSTS", "KLING_WEBHOOK_SECRET", "KLING_CONCURRENCY", "KLING_COMMERCIAL_TERMS_CONFIRMED"];
const RETENTION_NAMES = ["MEDIA_RETENTION_UNAPPROVED_DAYS", "MEDIA_RETENTION_APPROVED_DAYS"];
const MEDIA_NAMES = ["MEDIA_ENABLED", ...Object.keys(MEDIA_CAPS), "GEMINI_API_KEY", "MEDIA_DEV_SIMULATED", ...KLING_NAMES, ...RETENTION_NAMES];
/** Media retention as config.status reports it by default: off (nothing is ever deleted). */
const RETENTION_OFF = { enabled: false, unapprovedDays: null, approvedDays: null };
/** A dummy Gemini key (never a real one): config.status must never log it. */
const GEMINI_KEY = "test-gemini-key-value-777-0123456789";
/** Dummy Kling settings (never real ones): config.status must never log them. */
const KLING = {
  KLING_API_KEY: "test-kling-key-value-888-0123456789",
  KLING_RESULT_HOSTS: "results.kling-cdn-example.com",
  KLING_WEBHOOK_SECRET: "whsec_dGVzdHNlY3JldHRlc3RzZWNyZXR0ZXN0c2VjcmV0MTI=",
  KLING_CONCURRENCY: "5",
};

const ALL_NAMES = [
  ...Object.keys(SECRETS),
  "STRIPE_STUDIO_PRICE_ID",
  "STRIPE_EXPECTED_MODE",
  "EXPECT_BILLING_LIVE",
  "REQUIRE_PUBLIC_APP_URL",
  "AI_PROVIDER",
  "AI_MODEL",
  "VERCEL_ENV",
  ...FORBIDDEN_ANTHROPIC_ENV,
  ...MEDIA_NAMES,
];

function clearEnv() {
  for (const name of ALL_NAMES) vi.stubEnv(name, "");
}

function stubAll(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

beforeEach(() => {
  vi.clearAllMocks();
  clearEnv();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getConfigStatus", () => {
  it("reports a fully configured production deployment as booleans and modes", () => {
    stubAll({ ...SECRETS, STRIPE_EXPECTED_MODE: "live", EXPECT_BILLING_LIVE: "true", VERCEL_ENV: "production" });

    expect(getConfigStatus()).toEqual({
      nodeEnv: "test",
      vercelEnv: "production",
      supabasePublicConfig: true,
      serviceRoleKey: true,
      billingConfigured: true,
      stripeKeyMode: "live",
      stripeExpectedMode: "live",
      stripeExpectedModeSource: "set",
      stripeModeOk: true,
      webhookSecret: true,
      purchasablePlans: 2,
      expectBillingLive: "true",
      aiConfigured: true,
      aiModel: "claude-sonnet-5-5",
      appUrlPublicHttps: true,
      requirePublicAppUrl: false,
      cronSecret: true,
      rateLimitSalt: true,
      anthropicEnvOverrides: [],
      media: {
        enabled: false,
        reason: "disabled",
        spendCapsConfigured: false,
        providers: "none",
        imageProvider: "none",
        videoProvider: "none",
        klingTermsConfirmed: false,
        retention: RETENTION_OFF,
      },
    });
  });

  it("reports an empty environment as not configured", () => {
    expect(getConfigStatus()).toMatchObject({
      vercelEnv: "unset",
      supabasePublicConfig: false,
      serviceRoleKey: false,
      billingConfigured: false,
      stripeKeyMode: "none",
      stripeExpectedMode: "unset",
      stripeExpectedModeSource: "none",
      stripeModeOk: true,
      webhookSecret: false,
      purchasablePlans: 0,
      expectBillingLive: "unset",
      aiConfigured: false,
      aiModel: null,
      appUrlPublicHttps: false,
      cronSecret: false,
      rateLimitSalt: false,
      media: {
        enabled: false,
        reason: "disabled",
        spendCapsConfigured: false,
        providers: "none",
        imageProvider: "none",
        videoProvider: "none",
        klingTermsConfirmed: false,
        retention: RETENTION_OFF,
      },
    });
  });

  it("reports media as unavailable without a provider adapter, with the cap state as a boolean", () => {
    const none = { providers: "none", imageProvider: "none", videoProvider: "none", klingTermsConfirmed: false, retention: RETENTION_OFF };
    stubAll({ MEDIA_ENABLED: "true", ...MEDIA_CAPS });
    expect(getConfigStatus().media).toEqual({ enabled: false, reason: "no_provider", spendCapsConfigured: true, ...none });

    stubAll({ MEDIA_ENABLED: "true", ...MEDIA_CAPS, MEDIA_SPEND_GLOBAL_DAILY_USD: "" });
    expect(getConfigStatus().media).toEqual({ enabled: false, reason: "no_spend_caps", spendCapsConfigured: false, ...none });

    stubAll({ MEDIA_ENABLED: "true", ...MEDIA_CAPS, MEDIA_SPEND_USER_DAILY_USD: "-1" });
    expect(getConfigStatus().media).toEqual({ enabled: false, reason: "invalid_spend_caps", spendCapsConfigured: false, ...none });

    stubAll({ MEDIA_ENABLED: "false", ...MEDIA_CAPS });
    expect(getConfigStatus().media).toEqual({ enabled: false, reason: "disabled", spendCapsConfigured: true, ...none });
  });

  it("reports which video provider is wired in (Kling only with its result hosts) and whether Kling's terms are confirmed", () => {
    stubAll({ MEDIA_ENABLED: "true", ...MEDIA_CAPS, ...KLING });
    expect(getConfigStatus().media).toEqual({
      enabled: true,
      reason: null,
      spendCapsConfigured: true,
      providers: "configured",
      imageProvider: "none",
      videoProvider: "kling",
      klingTermsConfirmed: false,
      retention: RETENTION_OFF,
    });
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "true");
    expect(getConfigStatus().media).toMatchObject({ videoProvider: "kling", klingTermsConfirmed: true });
    vi.stubEnv("KLING_COMMERCIAL_TERMS_CONFIRMED", "TRUE");
    expect(getConfigStatus().media).toMatchObject({ videoProvider: "kling", klingTermsConfirmed: false });
    vi.stubEnv("KLING_RESULT_HOSTS", "");
    expect(getConfigStatus().media).toMatchObject({ enabled: false, reason: "no_provider", providers: "none", videoProvider: "none" });

    // Local development: the simulators win over both keys.
    stubAll({ GEMINI_API_KEY: GEMINI_KEY, ...KLING, MEDIA_DEV_SIMULATED: "true", NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" });
    expect(getConfigStatus().media).toMatchObject({ enabled: true, imageProvider: "simulated", videoProvider: "simulated" });
  });

  it("reports which image provider is wired in: Gemini with a key, the simulator only in local development (it wins)", () => {
    stubAll({ MEDIA_ENABLED: "true", ...MEDIA_CAPS, GEMINI_API_KEY: GEMINI_KEY });
    expect(getConfigStatus().media).toEqual({
      enabled: true,
      reason: null,
      spendCapsConfigured: true,
      providers: "configured",
      imageProvider: "gemini",
      videoProvider: "none",
      klingTermsConfirmed: false,
      retention: RETENTION_OFF,
    });

    // The simulator flag outside local development (NODE_ENV=test here) turns the image provider off (fail closed:
    // asking for the simulator never falls through to paid Gemini calls).
    vi.stubEnv("MEDIA_DEV_SIMULATED", "true");
    expect(getConfigStatus().media).toMatchObject({ enabled: false, reason: "no_provider", providers: "none", imageProvider: "none" });

    stubAll({ NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" });
    expect(getConfigStatus()).toMatchObject({
      nodeEnv: "development",
      media: { enabled: true, reason: null, spendCapsConfigured: true, providers: "configured", imageProvider: "simulated" },
    });

    vi.stubEnv("VERCEL_ENV", "preview");
    expect(getConfigStatus().media).toMatchObject({ enabled: false, reason: "no_provider", providers: "none", imageProvider: "none" });
    vi.stubEnv("MEDIA_DEV_SIMULATED", "");
    expect(getConfigStatus().media.imageProvider).toBe("gemini");
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(getConfigStatus().media).toMatchObject({ enabled: false, reason: "no_provider", providers: "none", imageProvider: "none" });
  });

  it("reports media retention as on/off and the days only (off by default; an invalid value is off)", () => {
    expect(getConfigStatus().media.retention).toEqual(RETENTION_OFF);
    stubAll({ MEDIA_RETENTION_UNAPPROVED_DAYS: "30" });
    expect(getConfigStatus().media.retention).toEqual({ enabled: true, unapprovedDays: 30, approvedDays: null });
    stubAll({ MEDIA_RETENTION_APPROVED_DAYS: "90" });
    expect(getConfigStatus().media.retention).toEqual({ enabled: true, unapprovedDays: 30, approvedDays: 90 });
    stubAll({ MEDIA_RETENTION_UNAPPROVED_DAYS: "6", MEDIA_RETENTION_APPROVED_DAYS: "ninety" });
    expect(getConfigStatus().media.retention).toEqual(RETENTION_OFF);
    // Independent of generation: media stays off here, retention is reported as configured.
    stubAll({ MEDIA_RETENTION_UNAPPROVED_DAYS: "45" });
    expect(getConfigStatus().media).toMatchObject({ enabled: false, reason: "disabled", retention: { enabled: true, unapprovedDays: 45 } });
  });

  it("flags mismatched Stripe modes, malformed values and a non-public app URL", () => {
    stubAll({
      ...SECRETS,
      STRIPE_SECRET_KEY: "sk_test_secretvalue789",
      STRIPE_EXPECTED_MODE: "live",
      STRIPE_WEBHOOK_SECRET: "not-a-whsec",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      CRON_SECRET: "short",
      AI_MODEL: "claude sonnet",
      EXPECT_BILLING_LIVE: "yes",
      REQUIRE_PUBLIC_APP_URL: "1",
    });

    expect(getConfigStatus()).toMatchObject({
      billingConfigured: false,
      stripeKeyMode: "test",
      stripeExpectedMode: "live",
      stripeModeOk: false,
      webhookSecret: false,
      appUrlPublicHttps: false,
      requirePublicAppUrl: true,
      cronSecret: false,
      aiConfigured: false,
      aiModel: null,
      // A typo is not "unset": the build guard fails on it.
      expectBillingLive: "invalid",
    });

    vi.stubEnv("STRIPE_EXPECTED_MODE", "production");
    expect(getConfigStatus()).toMatchObject({ stripeExpectedMode: "invalid", stripeModeOk: false });
  });

  it.each([
    ["production", "sk_test_secretvalue789", "live", "test"],
    ["preview", "rk_live_secretvalue789", "test", "live"],
  ])(
    "reports the VERCEL_ENV=%s default for an unset STRIPE_EXPECTED_MODE (key %s refused)",
    (vercelEnv, key, expectedMode, keyMode) => {
      stubAll({ ...SECRETS, STRIPE_SECRET_KEY: key, VERCEL_ENV: vercelEnv });
      expect(getConfigStatus()).toMatchObject({
        vercelEnv,
        stripeKeyMode: keyMode,
        stripeExpectedMode: expectedMode,
        stripeExpectedModeSource: "vercel_env",
        stripeModeOk: false,
        billingConfigured: false,
      });

      vi.stubEnv("STRIPE_SECRET_KEY", key.replace(keyMode, expectedMode));
      expect(getConfigStatus()).toMatchObject({ stripeModeOk: true, billingConfigured: true });
    },
  );

  it.each([
    ["true", "true"],
    [" TRUE ", "true"],
    ["False", "false"],
    ["", "unset"],
    ["1", "invalid"],
    ["yes", "invalid"],
  ])("reports EXPECT_BILLING_LIVE=%j as %s", (value, reported) => {
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    expect(getConfigStatus().expectBillingLive).toBe(reported);
  });

  it.each([
    ["1", true],
    ["true", true],
    [" TRUE ", true],
    ["ture", true],
    ["0", false],
    ["false", false],
    ["", false],
  ])("reports REQUIRE_PUBLIC_APP_URL=%j as %s (unrecognised values fail closed)", (value, reported) => {
    vi.stubEnv("REQUIRE_PUBLIC_APP_URL", value);
    expect(getConfigStatus().requirePublicAppUrl).toBe(reported);
  });

  it("reports a non-canonical app URL as not public", () => {
    for (const url of ["https://www.dramora-prod.com?", "https://www.dramora-prod.com#", "https://localhost."]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
      expect(getConfigStatus().appUrlPublicHttps).toBe(false);
    }
  });

  it("names the Anthropic SDK variables that are set, never their values", () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://evil.example");
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    expect(getConfigStatus().anthropicEnvOverrides).toEqual(["ANTHROPIC_BASE_URL", "ANTHROPIC_LOG"]);
  });
});

describe("logConfigStatus", () => {
  it("logs one config.status line that contains no configured value", () => {
    stubAll({ ...SECRETS, STRIPE_EXPECTED_MODE: "live", MEDIA_ENABLED: "true", ...MEDIA_CAPS, GEMINI_API_KEY: GEMINI_KEY, ...KLING });

    logConfigStatus();

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("config.status", expect.objectContaining({ billingConfigured: true }));
    expect(logger.warn).not.toHaveBeenCalled();
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    for (const value of Object.values(SECRETS)) expect(logged).not.toContain(value);
    for (const value of Object.values(MEDIA_CAPS)) expect(logged).not.toContain(value);
    expect(logged).not.toContain(GEMINI_KEY);
    for (const name of ["KLING_API_KEY", "KLING_RESULT_HOSTS", "KLING_WEBHOOK_SECRET"] as const) expect(logged).not.toContain(KLING[name]);
    expect(logged).not.toContain("dGVzdHNlY3JldH");
    expect(logger.info).toHaveBeenCalledWith(
      "config.status",
      expect.objectContaining({ media: expect.objectContaining({ enabled: true, imageProvider: "gemini", videoProvider: "kling", klingTermsConfirmed: false }) }),
    );
    expect(logged).not.toContain("prodref123");
    expect(logged).not.toContain("dramora-prod.com");
  });

  it("surfaces an explicit STRIPE_EXPECTED_MODE that overrides the VERCEL_ENV default at startup (modes only)", () => {
    stubAll({ ...SECRETS, STRIPE_SECRET_KEY: "sk_test_secretvalue789", STRIPE_EXPECTED_MODE: "test", VERCEL_ENV: "production" });

    logConfigStatus();

    expect(logger.info).toHaveBeenCalledWith(
      "config.status",
      expect.objectContaining({ billingConfigured: true, stripeExpectedMode: "test", stripeExpectedModeSource: "set" }),
    );
    expect(logger.warn).toHaveBeenCalledWith("billing.expected_mode_override", {
      expectedMode: "test",
      defaultMode: "live",
      vercelEnv: "production",
    });
    const logged = JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls]);
    expect(logged).not.toContain("sk_test_secretvalue789");
    for (const value of Object.values(SECRETS)) expect(logged).not.toContain(value);
  });

  it("warns when Anthropic SDK overrides are set", () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "token-value-666");
    logConfigStatus();
    expect(logger.warn).toHaveBeenCalledWith("config.anthropic_env_overrides", { names: ["ANTHROPIC_AUTH_TOKEN"] });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("token-value-666");
  });

  it("never throws", () => {
    vi.mocked(logger.info).mockImplementationOnce(() => {
      throw new Error("log drain down");
    });
    expect(() => logConfigStatus()).not.toThrow();
  });
});

describe("instrumentation register()", () => {
  it("logs the config status once in the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("config.status", expect.any(Object));
  });

  it("does nothing in other runtimes", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    vi.stubEnv("NEXT_RUNTIME", "");
    await register();
    expect(logger.info).not.toHaveBeenCalled();
  });
});
