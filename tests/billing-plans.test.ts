import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  parsePaidPlanKey,
  purchasablePlanKeys,
  resolvePaidPlan,
  resolvePlanByPriceId,
} from "@/lib/billing/plans";
import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";

beforeEach(() => {
  vi.stubEnv("STRIPE_CREATOR_PRICE_ID", "price_creator123");
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_pro123");
  vi.stubEnv("STRIPE_STUDIO_PRICE_ID", "price_studio123");
});
afterEach(() => vi.unstubAllEnvs());

describe("plan resolver", () => {
  it("maps a plan key to its configured price and credits", () => {
    expect(resolvePaidPlan("pro")).toEqual({
      key: "pro",
      name: "Pro",
      monthlyPriceUsd: 49,
      monthlyCredits: PLAN_CREDIT_ALLOWANCES.pro.credits,
      priceId: "price_pro123",
    });
  });

  it("maps a known Stripe price back to its plan", () => {
    expect(resolvePlanByPriceId("price_studio123")?.key).toBe("studio");
    expect(resolvePlanByPriceId("price_creator123")?.monthlyCredits).toBe(PLAN_CREDIT_ALLOWANCES.creator.credits);
  });

  it.each([null, undefined, "", "price_unknown999", "price_pro123 ", "price_x;drop", "prod_pro123"])(
    "returns null for an unknown or malformed price %j",
    (priceId) => {
      expect(resolvePlanByPriceId(priceId)).toBeNull();
    },
  );

  it("fails safe when one price is configured for two plans", () => {
    vi.stubEnv("STRIPE_STUDIO_PRICE_ID", "price_pro123");
    expect(resolvePlanByPriceId("price_pro123")).toBeNull();
  });

  it("reports unconfigured or malformed price env vars as unavailable", () => {
    vi.stubEnv("STRIPE_PRO_PRICE_ID", "");
    vi.stubEnv("STRIPE_STUDIO_PRICE_ID", "not-a-price");
    expect(resolvePaidPlan("pro")).toBeNull();
    expect(resolvePaidPlan("studio")).toBeNull();
    expect(purchasablePlanKeys()).toEqual(["creator"]);
  });
});

describe("parsePaidPlanKey (untrusted browser input)", () => {
  it.each(["creator", "pro", "studio"])("accepts %s", (key) => {
    expect(parsePaidPlanKey(key)).toBe(key);
  });

  it.each(["free", "enterprise", "PRO", "price_pro123", "", null, 42, { plan: "pro" }, ["pro"]])(
    "rejects %j — the browser can only name a paid plan, never a price",
    (input) => {
      expect(parsePaidPlanKey(input)).toBeNull();
    },
  );
});
