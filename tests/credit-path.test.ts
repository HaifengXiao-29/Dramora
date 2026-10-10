import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { resolveCreditTopUpPath, type CreditTopUpInput } from "@/lib/billing/credit-path";
import type { SubscriptionStatus, SubscriptionSummary } from "@/lib/billing/types";
import type { PaidPlanId } from "@/lib/config/plans";

const mocks = vi.hoisted(() => ({
  configured: vi.fn(() => true),
  purchasable: vi.fn((): PaidPlanId[] => ["creator", "pro", "studio"]),
  billingState: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/billing/config", () => ({ isBillingConfigured: mocks.configured }));
vi.mock("@/lib/billing/plans", () => ({ purchasablePlanKeys: mocks.purchasable }));
vi.mock("@/lib/db/billing", () => ({ getBillingState: mocks.billingState }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn() } }));

const { getCreditTopUpPath } = await import("@/lib/billing/credit-path.server");

function subscription(planKey: PaidPlanId | null, status: SubscriptionStatus, extra: Partial<SubscriptionSummary> = {}) {
  return {
    id: "sub-row",
    planKey,
    status,
    currentPeriodStart: "2026-10-01T00:00:00Z",
    currentPeriodEnd: "2026-11-01T00:00:00Z",
    cancelAtPeriodEnd: false,
    cancelAt: null,
    canceledAt: null,
    endedAt: null,
    scheduledPlanKey: null,
    scheduledChangeAt: null,
    ...extra,
  } satisfies SubscriptionSummary;
}

const ALL: PaidPlanId[] = ["creator", "pro", "studio"];
const input = (over: Partial<CreditTopUpInput> = {}): CreditTopUpInput => ({
  configured: true,
  purchasable: ALL,
  billing: { available: true, subscription: null },
  ...over,
});

describe("resolveCreditTopUpPath", () => {
  it("is unavailable when billing isn't configured or no plan has a price", () => {
    expect(resolveCreditTopUpPath(input({ configured: false }))).toEqual({ kind: "unavailable" });
    expect(resolveCreditTopUpPath(input({ purchasable: [] }))).toEqual({ kind: "unavailable" });
  });

  it("sends free users and unreadable billing to the plans", () => {
    expect(resolveCreditTopUpPath(input())).toEqual({ kind: "upgrade" });
    expect(resolveCreditTopUpPath(input({ billing: { available: false, subscription: null } }))).toEqual({
      kind: "upgrade",
    });
  });

  it("offers an upgrade below the top purchasable plan", () => {
    expect(resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription("creator", "active") } }))).toEqual({
      kind: "upgrade",
    });
  });

  it("points the top plan at its next renewal", () => {
    expect(resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription("studio", "active") } }))).toEqual({
      kind: "renewal",
      planId: "studio",
      on: "2026-11-01T00:00:00Z",
    });
    // Pro is the highest plan that can be bought here.
    expect(
      resolveCreditTopUpPath(input({ purchasable: ["creator", "pro"], billing: { available: true, subscription: subscription("pro", "trialing") } })),
    ).toEqual({ kind: "renewal", planId: "pro", on: "2026-11-01T00:00:00Z" });
  });

  it.each([
    ["past_due", {}],
    ["unpaid", {}],
    ["paused", {}],
    ["active", { cancelAtPeriodEnd: true }],
    ["active", { cancelAt: "2026-11-01T00:00:00Z" }],
  ] as const)("asks to manage a %s subscription first", (status, extra) => {
    expect(
      resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription("creator", status, extra) } })),
    ).toEqual({ kind: "manage" });
  });

  it("asks to manage a running subscription with an unknown plan", () => {
    expect(resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription(null, "active") } }))).toEqual({
      kind: "manage",
    });
  });

  it("treats a subscription that isn't running (incomplete, canceled) like no subscription", () => {
    expect(resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription("pro", "incomplete") } }))).toEqual({
      kind: "upgrade",
    });
    expect(resolveCreditTopUpPath(input({ billing: { available: true, subscription: subscription("studio", "canceled") } }))).toEqual({
      kind: "upgrade",
    });
  });
});

describe("getCreditTopUpPath", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.configured.mockReturnValue(true);
    mocks.purchasable.mockReturnValue(ALL);
  });

  it("doesn't read billing when nothing can be bought", async () => {
    mocks.configured.mockReturnValue(false);
    await expect(getCreditTopUpPath()).resolves.toEqual({ kind: "unavailable" });
    expect(mocks.billingState).not.toHaveBeenCalled();
  });

  it("resolves from the user's billing state", async () => {
    mocks.billingState.mockResolvedValue({ available: true, subscription: subscription("studio", "active") });
    await expect(getCreditTopUpPath()).resolves.toMatchObject({ kind: "renewal", planId: "studio" });
  });

  it("never throws: a failed read falls back to the Billing page", async () => {
    mocks.billingState.mockRejectedValue(new Error("boom"));
    await expect(getCreditTopUpPath()).resolves.toEqual({ kind: "upgrade" });
    expect(mocks.warn).toHaveBeenCalledWith("billing.credit_path_failed", expect.anything());
  });
});

describe("CreditTopUpHint", () => {
  const html = (path: Parameters<typeof CreditTopUpHint>[0]["path"]) =>
    renderToStaticMarkup(createElement(CreditTopUpHint, { path }));

  it("links to the plans for an upgrade", () => {
    expect(html({ kind: "upgrade" })).toMatch(/Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\./);
  });

  it("sends a subscription that needs attention to Billing", () => {
    expect(html({ kind: "manage" })).toMatch(/needs attention.*href="\/dashboard\/billing"[^>]*>open Billing<\/a>/);
  });

  it("names the next allowance for the top plan", () => {
    expect(html({ kind: "renewal", planId: "studio", on: "2026-11-01T12:00:00Z" })).toContain(
      "largest plan (Studio); your next 7,500 credits arrive on Nov 1, 2026.",
    );
    expect(html({ kind: "renewal", planId: "studio", on: null })).toContain("at your next renewal.");
  });

  it("never links to plans that can't be bought", () => {
    const out = html({ kind: "unavailable" });
    expect(out).toContain("More credits can’t be added right now; your saved work stays available.".replace("’", "&#x27;"));
    expect(out).not.toContain("/dashboard/billing");
  });
});
