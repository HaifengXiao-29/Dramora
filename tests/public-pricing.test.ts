import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isBillingConfigured: vi.fn<() => boolean>(),
  getStripeModeProblem: vi.fn<() => string | null>(() => null),
  getStripeKeyMode: vi.fn<() => "test" | "live" | null>(() => null),
  purchasablePlanKeys: vi.fn<() => PaidPlanId[]>(),
}));

// The real EXPECT_BILLING_LIVE parse (getExpectBillingLive); the Stripe state is mocked.
vi.mock("@/lib/billing/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/config")>()),
  isBillingConfigured: mocks.isBillingConfigured,
  getStripeModeProblem: mocks.getStripeModeProblem,
  getStripeKeyMode: mocks.getStripeKeyMode,
}));
vi.mock("@/lib/billing/plans", () => ({ purchasablePlanKeys: mocks.purchasablePlanKeys }));

import { getPublicPricing } from "@/lib/billing/public-pricing";
import { formatPlanAllowance } from "@/lib/config/credits";
import { PAID_PLAN_IDS, PLANS, formatPlanPrice, type PaidPlanId } from "@/lib/config/plans";

const SECRETS = {
  STRIPE_SECRET_KEY: "sk_test_secret123",
  STRIPE_WEBHOOK_SECRET: "whsec_secret123",
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_portal123",
  STRIPE_CREATOR_PRICE_ID: "price_creator123",
  STRIPE_PRO_PRICE_ID: "price_pro123",
  STRIPE_STUDIO_PRICE_ID: "price_studio123",
};

function billing(configured: boolean, keys: PaidPlanId[]) {
  mocks.isBillingConfigured.mockReturnValue(configured);
  mocks.purchasablePlanKeys.mockReturnValue(keys);
}

const purchasableIds = () =>
  getPublicPricing()
    .plans.filter((plan) => plan.purchasable)
    .map((plan) => plan.id);

beforeEach(() => {
  vi.stubEnv("EXPECT_BILLING_LIVE", "");
  for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  mocks.getStripeModeProblem.mockReturnValue(null);
  mocks.getStripeKeyMode.mockReturnValue(null);
});

describe("getPublicPricing", () => {
  it("is not live when Stripe isn't configured, whatever prices exist", () => {
    billing(false, [...PAID_PLAN_IDS]);
    expect(getPublicPricing().billingLive).toBe(false);
    expect(purchasableIds()).toEqual([]);
  });

  it("is not live when Stripe is configured but no paid plan has a price", () => {
    billing(true, []);
    expect(getPublicPricing().billingLive).toBe(false);
    expect(purchasableIds()).toEqual([]);
  });

  it("opens only the paid plans that have a price", () => {
    billing(true, ["creator", "studio"]);
    expect(getPublicPricing().billingLive).toBe(true);
    expect(purchasableIds()).toEqual(["creator", "studio"]);
  });

  it("never marks the Free plan purchasable", () => {
    billing(true, [...PAID_PLAN_IDS]);
    expect(getPublicPricing().plans.find((plan) => plan.id === "free")?.purchasable).toBe(false);
  });

  it.each([
    [false, [] as PaidPlanId[]],
    [true, [...PAID_PLAN_IDS]],
  ])("takes every label from config (billing configured: %s)", (configured, keys) => {
    billing(configured, keys);
    expect(getPublicPricing().plans.map(({ id, name, description, priceLabel, allowanceLabel }) => ({
      id,
      name,
      description,
      priceLabel,
      allowanceLabel,
    }))).toEqual(
      PLANS.map((plan) => ({
        id: plan.id,
        name: plan.name,
        description: plan.description,
        priceLabel: formatPlanPrice(plan),
        allowanceLabel: formatPlanAllowance(plan.id),
      })),
    );
  });

  it.each([
    [false, [] as PaidPlanId[]],
    [true, [...PAID_PLAN_IDS]],
  ])("never exposes price IDs or environment values (billing configured: %s)", (configured, keys) => {
    billing(configured, keys);
    const pricing = getPublicPricing();
    const json = JSON.stringify(pricing);

    for (const [name, value] of Object.entries(SECRETS)) {
      expect(json).not.toContain(value);
      expect(json).not.toContain(name);
    }
    expect(json).not.toMatch(/price_|sk_|whsec_|bpc_|STRIPE_/);
    expect(Object.keys(pricing).sort()).toEqual(["billingLive", "plans"]);
    for (const plan of pricing.plans) {
      expect(Object.keys(plan).sort()).toEqual(
        ["allowanceLabel", "description", "id", "name", "priceLabel", "purchasable"].sort(),
      );
    }
  });
});

describe("EXPECT_BILLING_LIVE build guard", () => {
  it("throws when billing is expected live but isn't", () => {
    billing(false, []);
    vi.stubEnv("EXPECT_BILLING_LIVE", "true");
    expect(() => getPublicPricing()).toThrow(/EXPECT_BILLING_LIVE=true/);
  });

  it("throws when billing is expected off but is live", () => {
    billing(true, ["pro"]);
    vi.stubEnv("EXPECT_BILLING_LIVE", "false");
    expect(() => getPublicPricing()).toThrow(/EXPECT_BILLING_LIVE=false/);
  });

  it.each([
    ["true", true, ["pro"] as PaidPlanId[]],
    ["false", false, [] as PaidPlanId[]],
  ])("passes when EXPECT_BILLING_LIVE=%s matches (with a live key)", (expected, configured, keys) => {
    billing(configured, keys);
    mocks.getStripeKeyMode.mockReturnValue("live");
    vi.stubEnv("EXPECT_BILLING_LIVE", expected);
    expect(getPublicPricing().billingLive).toBe(expected === "true");
  });

  it.each(["test", null] as const)("throws when billing is expected live and open, but the key is %j (not live)", (mode) => {
    billing(true, ["pro"]);
    mocks.getStripeKeyMode.mockReturnValue(mode);
    vi.stubEnv("EXPECT_BILLING_LIVE", "true");
    expect(() => getPublicPricing()).toThrow(
      "EXPECT_BILLING_LIVE=true but STRIPE_SECRET_KEY is not a live-mode key: paid plans would take test payments.",
    );
  });

  it("passes with EXPECT_BILLING_LIVE=false while plans are closed, whatever the key's mode", () => {
    billing(false, []);
    vi.stubEnv("EXPECT_BILLING_LIVE", "false");
    for (const mode of ["test", "live", null] as const) {
      mocks.getStripeKeyMode.mockReturnValue(mode);
      expect(getPublicPricing().billingLive).toBe(false);
    }
  });

  it.each(["", "  "])("ignores an unset EXPECT_BILLING_LIVE (%j)", (value) => {
    billing(false, []);
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    expect(() => getPublicPricing()).not.toThrow();
  });

  it.each([" TRUE ", "True"])("reads EXPECT_BILLING_LIVE=%j as true (trimmed, case-insensitive)", (value) => {
    billing(false, []);
    vi.stubEnv("EXPECT_BILLING_LIVE", value);
    expect(() => getPublicPricing()).toThrow("EXPECT_BILLING_LIVE=true but paid plans are not open.");
  });

  it.each(["yes", "1", "0", "no", "ture"])("fails the build on an unrecognised EXPECT_BILLING_LIVE=%j", (value) => {
    for (const configured of [false, true]) {
      billing(configured, configured ? ["pro"] : []);
      vi.stubEnv("EXPECT_BILLING_LIVE", value);
      expect(() => getPublicPricing()).toThrow("EXPECT_BILLING_LIVE must be true or false (or unset).");
    }
  });

  it.each(["true", "false"])(
    "throws on a Stripe key of the wrong mode (STRIPE_EXPECTED_MODE) with EXPECT_BILLING_LIVE=%s",
    (expected) => {
      billing(expected === "true", expected === "true" ? ["pro"] : []);
      mocks.getStripeModeProblem.mockReturnValue("STRIPE_EXPECTED_MODE=live but STRIPE_SECRET_KEY is a test-mode key");
      vi.stubEnv("EXPECT_BILLING_LIVE", expected);
      expect(() => getPublicPricing()).toThrow(
        `EXPECT_BILLING_LIVE=${expected}: STRIPE_EXPECTED_MODE=live but STRIPE_SECRET_KEY is a test-mode key.`,
      );
    },
  );

  it("ignores a mode problem without the build guard (billing simply stays closed)", () => {
    billing(false, []);
    mocks.getStripeModeProblem.mockReturnValue("STRIPE_EXPECTED_MODE must be live or test");
    expect(getPublicPricing().billingLive).toBe(false);
  });
});
