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
      stripeModeOk: true,
      webhookSecret: false,
      purchasablePlans: 0,
      expectBillingLive: "unset",
      aiConfigured: false,
      aiModel: null,
      appUrlPublicHttps: false,
      cronSecret: false,
      rateLimitSalt: false,
    });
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
      expectBillingLive: "unset",
    });

    vi.stubEnv("STRIPE_EXPECTED_MODE", "production");
    expect(getConfigStatus()).toMatchObject({ stripeExpectedMode: "invalid", stripeModeOk: false });
  });

  it("names the Anthropic SDK variables that are set, never their values", () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://evil.example");
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    expect(getConfigStatus().anthropicEnvOverrides).toEqual(["ANTHROPIC_BASE_URL", "ANTHROPIC_LOG"]);
  });
});

describe("logConfigStatus", () => {
  it("logs one config.status line that contains no configured value", () => {
    stubAll({ ...SECRETS, STRIPE_EXPECTED_MODE: "live" });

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
    expect(logged).not.toContain("prodref123");
    expect(logged).not.toContain("dramora-prod.com");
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
