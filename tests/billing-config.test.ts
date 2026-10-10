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

describe("billing configuration: STRIPE_EXPECTED_MODE defaults per VERCEL_ENV", () => {
  it.each([
    ["production", "sk_test_abc123", "live", "test"],
    ["production", "rk_test_abc123", "live", "test"],
    ["preview", "rk_live_abc123", "test", "live"],
    ["preview", "sk_live_abc123", "test", "live"],
    ["development", "sk_live_abc123", "test", "live"],
  ])(
    "with STRIPE_EXPECTED_MODE unset and VERCEL_ENV=%s, refuses %s (expects %s; billing and webhooks unavailable)",
    async (vercelEnv, key, expected, keyMode) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
      const config = await load();

      expect(config.getExpectedStripeMode()).toBe(expected);
      expect(config.getExpectedStripeModeSource()).toBe("vercel_env");
      expect(config.getStripeKey()).toBeNull();
      expect(config.getStripeSettings()).toBeNull();
      expect(config.isBillingConfigured()).toBe(false);
      expect(config.isCurrentStripeMode(true)).toBe(true); // no usable key: nothing is filtered
      const problem = config.getStripeModeProblem();
      expect(problem).toContain("STRIPE_EXPECTED_MODE is unset");
      expect(problem).toContain(`expects a ${expected}-mode key, but STRIPE_SECRET_KEY is a ${keyMode}-mode key`);
      expect(problem).not.toContain(key);

      // Logged once, with modes and the source only (never the key).
      expect(config.logger.error).toHaveBeenCalledTimes(1);
      expect(config.logger.error).toHaveBeenCalledWith("billing.mode_mismatch", {
        expectedMode: expected,
        keyMode,
        expectedModeFrom: "VERCEL_ENV",
      });
      expect(JSON.stringify(config.logger.error.mock.calls)).not.toContain(key);

      // The deploy guard fails the build whichever state it expects.
      for (const expectLive of ["true", "false"]) {
        vi.stubEnv("EXPECT_BILLING_LIVE", expectLive);
        expect(() => config.getPublicPricing()).toThrow(`EXPECT_BILLING_LIVE=${expectLive}: ${problem}.`);
      }
      vi.stubEnv("EXPECT_BILLING_LIVE", "");
      expect(config.getPublicPricing().billingLive).toBe(false);
    },
  );

  it.each([
    ["production", "sk_live_abc123", "live"],
    ["production", "rk_live_abc123", "live"],
    ["preview", "sk_test_abc123", "test"],
    ["development", "rk_test_abc123", "test"],
  ])("with STRIPE_EXPECTED_MODE unset and VERCEL_ENV=%s, accepts %s", async (vercelEnv, key, mode) => {
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    vi.stubEnv("STRIPE_SECRET_KEY", key);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    const config = await load();
    expect(config.getStripeModeProblem()).toBeNull();
    expect(config.getStripeSettings()).toEqual({ secretKey: key, mode, portalConfigurationId: "bpc_abc123" });
    expect(config.logger.error).not.toHaveBeenCalled();
  });

  it("lets an explicit STRIPE_EXPECTED_MODE win over the VERCEL_ENV default", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("STRIPE_EXPECTED_MODE", "test");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    let config = await load();
    expect(config.getExpectedStripeMode()).toBe("test");
    expect(config.getExpectedStripeModeSource()).toBe("set");
    expect(config.getStripeKey()?.mode).toBe("test");

    vi.stubEnv("STRIPE_EXPECTED_MODE", "LIVE"); // still fails closed on Vercel
    config = await load();
    expect(config.getExpectedStripeMode()).toBe("invalid");
    expect(config.getStripeKey()).toBeNull();
  });

  it.each([
    ["production", "test", "sk_test_abc123", "live", "production"],
    ["production", "test", "rk_test_abc123", "live", "production"],
    ["preview", "live", "sk_live_abc123", "test", "preview"],
    ["development", "live", "rk_live_abc123", "test", "development"],
    ["some-custom-env", "live", "sk_live_abc123", "test", "other"],
  ])(
    "warns once when VERCEL_ENV=%s runs with an explicit STRIPE_EXPECTED_MODE=%s (%s) instead of its default (%s), modes only",
    async (vercelEnv, explicit, key, defaultMode, loggedEnv) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      vi.stubEnv("STRIPE_EXPECTED_MODE", explicit);
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
      const config = await load();

      // The explicit value still wins: billing runs in that mode...
      expect(config.getStripeKey()?.mode).toBe(explicit);
      expect(config.getStripeSettings()).not.toBeNull();
      config.getStripeKey();
      // ...but never silently (once per process, no key, no raw VERCEL_ENV value).
      expect(config.logger.warn).toHaveBeenCalledTimes(1);
      expect(config.logger.warn).toHaveBeenCalledWith("billing.expected_mode_override", {
        expectedMode: explicit,
        defaultMode,
        vercelEnv: loggedEnv,
      });
      expect(config.logger.error).not.toHaveBeenCalled();
      expect(JSON.stringify(config.logger.warn.mock.calls)).not.toContain(key);
      expect(JSON.stringify(config.logger.warn.mock.calls)).not.toContain("some-custom-env");
    },
  );

  it.each([
    ["production", "live", "sk_live_abc123"],
    ["preview", "test", "sk_test_abc123"],
    ["development", "test", "rk_test_abc123"],
    ["", "live", "sk_live_abc123"], // off Vercel there is no default to override
    ["", "test", "sk_test_abc123"],
  ])("does not warn when VERCEL_ENV=%j and STRIPE_EXPECTED_MODE=%s agree (%s)", async (vercelEnv, explicit, key) => {
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    vi.stubEnv("STRIPE_EXPECTED_MODE", explicit);
    vi.stubEnv("STRIPE_SECRET_KEY", key);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    const config = await load();
    expect(config.getStripeSettings()).not.toBeNull();
    expect(config.logger.warn).not.toHaveBeenCalled();
    expect(config.logger.error).not.toHaveBeenCalled();
  });

  it("reports only the mismatch (billing off) when the overriding mode doesn't match the key either", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("STRIPE_EXPECTED_MODE", "test");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_abc123");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    const config = await load();
    expect(config.getStripeKey()).toBeNull();
    expect(config.logger.error).toHaveBeenCalledWith("billing.mode_mismatch", { expectedMode: "test", keyMode: "live" });
    expect(config.logger.warn).not.toHaveBeenCalled();
  });

  it("keeps local development unchanged: without VERCEL_ENV an unset STRIPE_EXPECTED_MODE checks nothing", async () => {
    for (const key of ["sk_test_abc123", "rk_live_abc123"]) {
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      vi.stubEnv("VERCEL_ENV", "");
      const config = await load();
      expect(config.getExpectedStripeMode()).toBeNull();
      expect(config.getExpectedStripeModeSource()).toBe("none");
      expect(config.getStripeModeProblem()).toBeNull();
      expect(config.getStripeKey()?.secretKey).toBe(key);
    }
  });
});

describe("billing configuration: EXPECT_BILLING_LIVE", () => {
  it.each([
    ["true", true],
    [" TRUE ", true],
    ["True", true],
    ["false", false],
    ["FALSE", false],
    ["", null],
    ["   ", null],
    ["yes", "invalid"],
    ["1", "invalid"],
    ["0", "invalid"],
    ["on", "invalid"],
    ["ture", "invalid"],
  ])("parses %j as %j", async (value, parsed) => {
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    const { getExpectBillingLive } = await load();
    expect(getExpectBillingLive()).toBe(parsed);
  });

  it.each(["yes", "1", "on", "ture", "live"])("fails the build on an unrecognised value (%j) instead of ignoring it", async (value) => {
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    const { getPublicPricing } = await load();
    expect(() => getPublicPricing()).toThrow("EXPECT_BILLING_LIVE must be true or false (or unset).");
  });

  it.each([" true", "TRUE", "true "])("applies the guard to %j like true", async (value) => {
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", ""); // paid plans closed
    const { getPublicPricing } = await load();
    expect(() => getPublicPricing()).toThrow("EXPECT_BILLING_LIVE=true but paid plans are not open.");
  });

  it("with true, requires a live key even when paid plans are open (a test key would take test payments)", async () => {
    vi.stubEnv("EXPECT_BILLING_LIVE", "true");
    let config = await load();
    expect(config.isBillingConfigured()).toBe(true); // test key, local: plans open
    expect(() => config.getPublicPricing()).toThrow(
      "EXPECT_BILLING_LIVE=true but STRIPE_SECRET_KEY is not a live-mode key: paid plans would take test payments.",
    );

    vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_abc123");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.app");
    config = await load();
    expect(config.getPublicPricing().billingLive).toBe(true);

    // Vercel Production with STRIPE_EXPECTED_MODE unset: the live default holds.
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "production");
    config = await load();
    expect(config.getPublicPricing().billingLive).toBe(true);
  });

  it("with false, accepts closed plans with a test key or no key", async () => {
    vi.stubEnv("EXPECT_BILLING_LIVE", "false");
    vi.stubEnv("STRIPE_PRO_PRICE_ID", "");
    let config = await load();
    expect(config.getPublicPricing().billingLive).toBe(false);
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    config = await load();
    expect(config.getPublicPricing().billingLive).toBe(false);
  });
});

describe("billing configuration: Stripe return URLs", () => {
  it("allows the localhost fallback in development and tests with a test key", async () => {
    const { getStripeSettings } = await load();
    expect(getStripeSettings()).not.toBeNull();
  });

  it.each<[string, string, Record<string, string>]>([
    ["NODE_ENV", "production", {}],
    // VERCEL_ENV=production expects a live key unless STRIPE_EXPECTED_MODE says otherwise.
    ["VERCEL_ENV", "production", { STRIPE_EXPECTED_MODE: "test" }],
    ["REQUIRE_PUBLIC_APP_URL", "1", {}],
    ["REQUIRE_PUBLIC_APP_URL", "true", {}],
    ["REQUIRE_PUBLIC_APP_URL", " TRUE ", {}],
    // An unrecognised value turns the guard on (fails closed).
    ["REQUIRE_PUBLIC_APP_URL", "yes", {}],
    ["REQUIRE_PUBLIC_APP_URL", "ture", {}],
  ])("with %s=%j, refuses billing while NEXT_PUBLIC_APP_URL is not a public https URL", async (name, value, extra) => {
    vi.stubEnv(name, value);
    for (const [extraName, extraValue] of Object.entries(extra)) vi.stubEnv(extraName, extraValue);
    for (const url of [
      "",
      "http://localhost:3000",
      "https://localhost",
      "http://dramora.app",
      "not a url",
      // Non-canonical: Stripe return URLs built from the raw value would break.
      "https://dramora.app?",
      "https://dramora.app#",
      "https://localhost.",
      "https://foo.localhost.",
    ]) {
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

  it.each(["0", "false", " FALSE ", ""])("allows the localhost fallback with REQUIRE_PUBLIC_APP_URL=%j (off)", async (value) => {
    vi.stubEnv("REQUIRE_PUBLIC_APP_URL", value);
    const { getStripeSettings, requiresPublicAppUrl } = await load();
    expect(requiresPublicAppUrl("test")).toBe(false);
    expect(getStripeSettings()).not.toBeNull();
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
  it.each([
    "https://dramora.app",
    "https://www.dramora.app",
    "https://dramora.app:8443",
    "https://app.example.com",
    "https://onion.arpa-tools.app", // reserved names only as the last labels
  ])(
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
    // Other special-use names: never this app's public site.
    "https://localhost.localdomain",
    "https://foo.home.arpa",
    "https://1.0.0.127.in-addr.arpa",
    "https://dramora.onion",
    "https://dramora.alt",
    "https://dramora.app/path",
    "https://dramora.app/?x=1",
    "https://dramora.app/#top",
    "https://user:pass@dramora.app",
    "ftp://dramora.app",
    "",
    "dramora.app",
    // Non-canonical forms that parse to a different origin than the raw value.
    "https://dramora.app?",
    "https://dramora.app#",
    "https://dramora.app/?",
    "https://dramora.app/#",
    "https://dramora.app:443",
    "https://Dramora.app",
    "https://bücher.de",
    // Empty labels (trailing dot) would slip past the localhost / reserved-suffix checks.
    "https://localhost.",
    "https://foo.localhost.",
    "https://dramora.test.",
    "https://dramora.app.",
    "https://dramora..app",
    "https://.dramora.app",
  ])("rejects %j", (url) => expect(isPublicHttpsUrl(url)).toBe(false));

  it.each([
    "https://dramora.app?",
    "https://dramora.app#",
    "https://localhost.",
    "https://foo.localhost.",
    "https://localhost.localdomain",
    "https://dramora.home.arpa",
  ])(
    "never builds Stripe return URLs from NEXT_PUBLIC_APP_URL=%j in production",
    async (url) => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
      vi.stubEnv("NODE_ENV", "production");
      expect(getPublicAppUrl()).toBeNull();
      const { getStripeSettings } = await load();
      expect(getStripeSettings()).toBeNull();
    },
  );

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
