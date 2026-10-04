import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getPublicAppUrl, isPublicHttpsUrl } from "@/lib/env";

const BASE_ENV = {
  STRIPE_SECRET_KEY: "sk_test_abc123",
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_abc123",
  STRIPE_WEBHOOK_SECRET: "whsec_abc123",
  STRIPE_PRO_PRICE_ID: "price_pro123",
  STRIPE_CREATOR_PRICE_ID: "",
  STRIPE_STUDIO_PRICE_ID: "",
  STRIPE_EXPECTED_MODE: "",
  EXPECT_BILLING_LIVE: "",
  NEXT_PUBLIC_APP_URL: "",
  NODE_ENV: "test",
  VERCEL_ENV: "",
  REQUIRE_PUBLIC_APP_URL: "",
};

/** Fresh modules per test: problems are logged once per process. */
async function load() {
  vi.resetModules();
  const config = await import("@/lib/billing/config");
  const { logger } = await import("@/lib/logger");
  const { getPublicPricing } = await import("@/lib/billing/public-pricing");
  return { ...config, logger: vi.mocked(logger), getPublicPricing };
}

beforeEach(() => {
  for (const [name, value] of Object.entries(BASE_ENV)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("billing configuration: webhook secret", () => {
  it("is configured with key, portal configuration and webhook secret", async () => {
    const { getStripeSettings, isBillingConfigured } = await load();
    expect(getStripeSettings()).toEqual({ secretKey: "sk_test_abc123", mode: "test", portalConfigurationId: "bpc_abc123" });
    expect(isBillingConfigured()).toBe(true);
  });

  it.each(["", "whsec_", "not-a-secret", "whsec_bad value"])(
    "is not configured without a valid STRIPE_WEBHOOK_SECRET (%j) — Checkout would take unsynced payments",
    async (secret) => {
      vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
      const { getStripeSettings, isBillingConfigured, getStripeKey, logger } = await load();
      expect(getStripeSettings()).toBeNull();
      expect(isBillingConfigured()).toBe(false);
      getStripeSettings();
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith("billing.not_configured", { missing: "STRIPE_WEBHOOK_SECRET" });
      // The key itself stays usable (webhook route reports the missing secret itself).
      expect(getStripeKey()?.mode).toBe("test");
    },
  );

  it("keeps the public pricing closed and fails the EXPECT_BILLING_LIVE=true guard without it", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const pricing = await load();
    expect(pricing.getPublicPricing().billingLive).toBe(false);
    expect(pricing.getPublicPricing().plans.some((plan) => plan.purchasable)).toBe(false);

    vi.stubEnv("EXPECT_BILLING_LIVE", "true");
    expect(() => pricing.getPublicPricing()).toThrow(/EXPECT_BILLING_LIVE=true but paid plans are not open/);
  });
});

describe("billing configuration: STRIPE_EXPECTED_MODE", () => {
  it("accepts a key of the expected mode", async () => {
    vi.stubEnv("STRIPE_EXPECTED_MODE", "test");
    const { getStripeKey, getStripeModeProblem, isBillingConfigured } = await load();
    expect(getStripeKey()).toEqual({ secretKey: "sk_test_abc123", mode: "test" });
    expect(getStripeModeProblem()).toBeNull();
    expect(isBillingConfigured()).toBe(true);
  });

  it.each([
    ["live", "sk_test_abc123", "test"],
    ["live", "rk_test_abc123", "test"],
    ["test", "sk_live_abc123", "live"],
    ["test", "rk_live_abc123", "live"],
  ])("with STRIPE_EXPECTED_MODE=%s, rejects %s (billing and webhooks unavailable)", async (expected, key, keyMode) => {
    vi.stubEnv("STRIPE_EXPECTED_MODE", expected);
    vi.stubEnv("STRIPE_SECRET_KEY", key);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    const { getStripeKey, getStripeSettings, isBillingConfigured, getStripeKeyMode, getStripeModeProblem, logger } =
      await load();

    expect(getStripeKey()).toBeNull();
    expect(getStripeSettings()).toBeNull();
    expect(isBillingConfigured()).toBe(false);
    expect(getStripeKeyMode()).toBe(keyMode);
    expect(getStripeModeProblem()).toBe(`STRIPE_EXPECTED_MODE=${expected} but STRIPE_SECRET_KEY is a ${keyMode}-mode key`);
    expect(getStripeModeProblem()).not.toContain(key);

    // Logged once per process, with modes only (never the key).
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith("billing.mode_mismatch", { expectedMode: expected, keyMode });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(key);
  });

  it.each(["production", "LIVE", "true"])("fails closed on an invalid value (%j)", async (value) => {
    vi.stubEnv("STRIPE_EXPECTED_MODE", value);
    const { getStripeKey, getStripeModeProblem, getExpectedStripeMode, logger } = await load();
    expect(getExpectedStripeMode()).toBe("invalid");
    expect(getStripeKey()).toBeNull();
    expect(getStripeModeProblem()).toBe("STRIPE_EXPECTED_MODE must be live or test");
    expect(logger.error).toHaveBeenCalledWith("billing.mode_mismatch", { expectedMode: "invalid", keyMode: "test" });
  });

  it("has no mode problem when unset, or when no key is configured", async () => {
    let config = await load();
    expect(config.getExpectedStripeMode()).toBeNull();
    expect(config.getStripeModeProblem()).toBeNull();

    vi.stubEnv("STRIPE_EXPECTED_MODE", "live");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    config = await load();
    expect(config.getStripeModeProblem()).toBeNull();
    expect(config.getStripeKey()).toBeNull();
  });

  it.each(["true", "false"])(
    "fails the build guard (EXPECT_BILLING_LIVE=%s) on a key of the wrong mode, even while plans are closed",
    async (expectLive) => {
      vi.stubEnv("STRIPE_EXPECTED_MODE", "live");
      vi.stubEnv("EXPECT_BILLING_LIVE", expectLive);
      const { getPublicPricing } = await load();
      expect(() => getPublicPricing()).toThrow(
        `EXPECT_BILLING_LIVE=${expectLive}: STRIPE_EXPECTED_MODE=live but STRIPE_SECRET_KEY is a test-mode key.`,
      );
    },
  );

  it("does not throw on a mode problem without the build guard (billing just stays closed)", async () => {
    vi.stubEnv("STRIPE_EXPECTED_MODE", "live");
    const { getPublicPricing } = await load();
    expect(getPublicPricing().billingLive).toBe(false);
  });
});

describe("billing configuration: Stripe return URLs", () => {
  it("allows the localhost fallback in development and tests with a test key", async () => {
    const { getStripeSettings } = await load();
    expect(getStripeSettings()).not.toBeNull();
  });

  it.each([
    ["NODE_ENV", "production"],
    ["VERCEL_ENV", "production"],
    ["REQUIRE_PUBLIC_APP_URL", "1"],
  ])("with %s=%s, refuses billing while NEXT_PUBLIC_APP_URL is not a public https URL", async (name, value) => {
    vi.stubEnv(name, value);
    for (const url of ["", "http://localhost:3000", "https://localhost", "http://dramora.app", "not a url"]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
      const { getStripeSettings, isBillingConfigured, getStripeKey, logger } = await load();
      expect(getStripeSettings()).toBeNull();
      expect(isBillingConfigured()).toBe(false);
      expect(logger.error).toHaveBeenCalledWith(
        "billing.app_url_invalid",
        expect.objectContaining({ appUrl: expect.any(String), mode: "test" }),
      );
      // Webhooks only need the key: they keep syncing and granting.
      expect(getStripeKey()).not.toBeNull();
    }

    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app/");
    const { getStripeSettings } = await load();
    expect(getStripeSettings()?.portalConfigurationId).toBe("bpc_abc123");
  });

  it("always requires a public https URL with a live key", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_abc123");
    let config = await load();
    expect(config.requiresPublicAppUrl("live")).toBe(true);
    expect(config.requiresPublicAppUrl("test")).toBe(false);
    expect(config.getStripeSettings()).toBeNull();

    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.dramora.app");
    config = await load();
    expect(config.getStripeSettings()?.mode).toBe("live");
  });

  it("fails the EXPECT_BILLING_LIVE=true build guard for a production build pointing at localhost", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EXPECT_BILLING_LIVE", "true");
    const { getPublicPricing } = await load();
    expect(() => getPublicPricing()).toThrow(/paid plans are not open/);
  });
});

describe("isPublicHttpsUrl / getPublicAppUrl", () => {
  it.each(["https://dramora.app", "https://www.dramora.app", "https://dramora.app:8443", "https://app.example.com"])(
    "accepts %s",
    (url) => expect(isPublicHttpsUrl(url)).toBe(true),
  );

  it.each([
    "http://dramora.app",
    "https://localhost",
    "https://localhost:3000",
    "https://app.localhost",
    "https://127.0.0.1",
    "https://10.0.0.5",
    "https://[::1]",
    "https://intranet",
    "https://dramora.test",
    "https://dramora.local",
    "https://dramora.app/path",
    "https://dramora.app/?x=1",
    "https://dramora.app/#top",
    "https://user:pass@dramora.app",
    "ftp://dramora.app",
    "",
    "dramora.app",
  ])("rejects %j", (url) => expect(isPublicHttpsUrl(url)).toBe(false));

  it("reads NEXT_PUBLIC_APP_URL (trailing slashes stripped) and is null for the localhost fallback", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app//");
    expect(getPublicAppUrl()).toBe("https://dramora.app");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(getPublicAppUrl()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    expect(getPublicAppUrl()).toBeNull();
  });
});

describe("isCurrentStripeMode", () => {
  it("matches stored rows to the key's mode; unknown-mode rows count as current", async () => {
    let config = await load();
    expect(config.isCurrentStripeMode(false)).toBe(true);
    expect(config.isCurrentStripeMode(true)).toBe(false);
    expect(config.isCurrentStripeMode(null)).toBe(true);

    vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_abc123");
    config = await load();
    expect(config.isCurrentStripeMode(true)).toBe(true);
    expect(config.isCurrentStripeMode(false)).toBe(false);
  });

  it("treats every row as current while no usable key is configured", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    const config = await load();
    expect(config.isCurrentStripeMode(true)).toBe(true);
    expect(config.isCurrentStripeMode(false)).toBe(true);
  });
});
