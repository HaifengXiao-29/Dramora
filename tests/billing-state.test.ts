/**
 * getBillingState (lib/db/billing.ts): the user's subscription as the billing,
 * dashboard and credits pages show it. Rows of the other Stripe mode are
 * skipped, like the billing service skips them — otherwise a test-mode
 * subscription left in a database now used with live keys would show as the
 * current plan, offer plan changes that fail and hide Checkout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getAuthContext: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getBillingState } from "@/lib/db/billing";

const USER = { id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", email: "a@b.co" };

type Row = {
  id: string;
  plan_key: string | null;
  status: string;
  livemode: boolean | null;
};

function row(id: string, overrides: Partial<Row> & Pick<Row, "livemode">): Row & Record<string, unknown> {
  return {
    id,
    plan_key: "pro",
    status: "active",
    current_period_start: "2026-10-01T00:00:00Z",
    current_period_end: "2026-11-01T00:00:00Z",
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    scheduled_plan_key: null,
    scheduled_change_at: null,
    created_at: "2026-10-01T00:00:00Z",
    ...overrides,
  };
}

/** Fake RLS client returning `rows` for the subscriptions read; records the selected columns. */
function signedIn(rows: Row[]) {
  const selected: string[] = [];
  const builder = {
    select: (columns: string) => {
      selected.push(columns);
      return builder;
    },
    eq: () => builder,
    order: () => builder,
    limit: async () => ({ data: rows, error: null }),
  };
  mocks.getAuthContext.mockResolvedValue({ user: USER, supabase: { from: () => builder } });
  return { selected };
}

beforeEach(() => {
  mocks.getAuthContext.mockReset();
  vi.stubEnv("STRIPE_EXPECTED_MODE", "");
  // Off Vercel: an ambient VERCEL_ENV would set a default mode (lib/billing/config.ts).
  vi.stubEnv("VERCEL_ENV", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("getBillingState and the Stripe mode", () => {
  it("reads each subscription's mode", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_simulated");
    const { selected } = signedIn([]);
    await getBillingState();
    expect(selected[0].split(",").map((column) => column.trim())).toContain("livemode");
  });

  it("with live keys, a still-active test-mode subscription is not the user's plan: Checkout stays available", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_simulated");
    signedIn([row("test-sub", { livemode: false, plan_key: "studio" })]);

    await expect(getBillingState()).resolves.toEqual({
      subscription: null,
      effectivePlanId: "free",
      subscribedPlanId: null,
      unknownPlan: false,
      available: true,
    });
  });

  it("shows the subscription of the current mode, ignoring one of the other mode", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_simulated");
    signedIn([
      row("test-sub", { livemode: false, plan_key: "studio" }),
      row("live-sub", { livemode: true, plan_key: "creator", status: "past_due" }),
    ]);
    const state = await getBillingState();
    expect(state.subscription?.id).toBe("live-sub");
    expect(state.subscribedPlanId).toBe("creator");

    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_simulated");
    signedIn([
      row("live-sub", { livemode: true, plan_key: "studio" }),
      row("test-sub", { livemode: false, plan_key: "creator" }),
    ]);
    expect((await getBillingState()).subscription?.id).toBe("test-sub");
  });

  it("keeps rows of unknown mode (recorded before modes were tracked) as current", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_simulated");
    signedIn([row("legacy-sub", { livemode: null, plan_key: "pro" })]);
    const state = await getBillingState();
    expect(state.subscription?.id).toBe("legacy-sub");
    expect(state.effectivePlanId).toBe("pro");
  });

  it("shows every row while no usable Stripe key is configured", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    signedIn([row("test-sub", { livemode: false, plan_key: "creator" })]);
    expect((await getBillingState()).subscription?.id).toBe("test-sub");
  });
});
