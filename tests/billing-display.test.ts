import { describe, expect, it } from "vitest";

import { describeSubscription, isCanceling } from "@/lib/billing/display";
import type { SubscriptionSummary } from "@/lib/billing/types";

const base: SubscriptionSummary = {
  id: "s",
  planKey: "pro",
  status: "active",
  currentPeriodStart: "2026-10-01T00:00:00Z",
  currentPeriodEnd: "2026-10-31T12:00:00Z",
  cancelAtPeriodEnd: false,
  cancelAt: null,
  canceledAt: null,
  endedAt: null,
  scheduledPlanKey: null,
  scheduledChangeAt: null,
};

describe("describeSubscription", () => {
  it.each([
    [{}, "Renews on Oct 31, 2026"],
    [{ cancelAtPeriodEnd: true }, "Your subscription will cancel on Oct 31, 2026."],
    [{ cancelAt: "2026-10-20T00:00:00Z" }, "Your subscription will cancel on Oct 20, 2026."],
    [{ scheduledPlanKey: "creator", scheduledChangeAt: "2026-10-31T12:00:00Z" }, "Changes to Creator on Oct 31, 2026"],
    [{ status: "past_due" }, "A payment failed. Update your payment method to keep your plan."],
    [{ status: "unpaid" }, "A payment failed. Update your payment method to keep your plan."],
    [{ status: "incomplete" }, "The first payment hasn't completed yet."],
    [{ status: "canceled", endedAt: "2026-11-01T00:00:00Z" }, "Ended on Nov 1, 2026"],
  ] as const)("%j → %s", (overrides, expected) => {
    expect(describeSubscription({ ...base, ...overrides })).toBe(expected);
  });

  it("detects a pending cancellation", () => {
    expect(isCanceling({ ...base, cancelAtPeriodEnd: true })).toBe(true);
    expect(isCanceling({ ...base, cancelAt: "2026-10-20T00:00:00Z" })).toBe(true);
    expect(isCanceling(base)).toBe(false);
    expect(isCanceling({ ...base, status: "canceled", cancelAtPeriodEnd: true })).toBe(false);
  });
});
