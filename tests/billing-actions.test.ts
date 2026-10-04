import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  service: {
    createCheckoutSession: vi.fn(),
    createBillingPortalSession: vi.fn(),
    changePlan: vi.fn(),
    cancelScheduledChange: vi.fn(),
    cancelSubscription: vi.fn(),
    resumeSubscription: vi.fn(),
    refreshFromStripe: vi.fn(),
  },
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/billing/service", () => ({ getBillingService: () => mocks.service }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  cancelScheduledChange,
  cancelSubscription,
  changePlan,
  openBillingPortal,
  refreshBillingStatus,
  resumeSubscription,
  startCheckout,
} from "@/lib/billing/actions";
import { BillingError } from "@/lib/billing/errors";
import { logger } from "@/lib/logger";

const idle = { status: "idle" as const };
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const signedIn = () =>
  mocks.getAuthContext.mockResolvedValue({ user: { id: "user-1", email: "a@example.com" }, supabase: {} });
const plan = { key: "studio", name: "Studio", monthlyPriceUsd: 99, monthlyCredits: 7500, priceId: "price_s" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue(null);
});

describe("billing server actions", () => {
  it("refuse every action without a signed-in user and never reach the billing service", async () => {
    const results = [
      await startCheckout(idle, form({ plan: "pro" })),
      await openBillingPortal(),
      await changePlan(idle, form({ plan: "pro" })),
      await cancelScheduledChange(),
      await cancelSubscription(),
      await resumeSubscription(),
      await refreshBillingStatus(),
    ];
    for (const result of results) expect(result).toEqual({ status: "error", message: "Please sign in to continue." });
    for (const fn of Object.values(mocks.service)) expect(fn).not.toHaveBeenCalled();
  });

  it("pass only the plan key and the session user — never a client price, amount or customer", async () => {
    signedIn();
    mocks.service.createCheckoutSession.mockResolvedValue("https://checkout.stripe.test/cs_1");
    await expect(
      startCheckout(idle, form({ plan: "pro", priceId: "price_cheap", amount: "1", customerId: "cus_other" })),
    ).rejects.toMatchObject({ url: "https://checkout.stripe.test/cs_1" });
    expect(mocks.service.createCheckoutSession).toHaveBeenCalledWith({ id: "user-1", email: "a@example.com" }, "pro");
  });

  it("open the portal for the session user only (no client input reaches the service)", async () => {
    signedIn();
    mocks.service.createBillingPortalSession.mockResolvedValue("https://billing.stripe.test/p");
    await expect(openBillingPortal()).rejects.toMatchObject({ url: "https://billing.stripe.test/p" });
    expect(mocks.service.createBillingPortalSession).toHaveBeenCalledWith({ id: "user-1", email: "a@example.com" });
  });

  it("confirm a cancellation with its end date, and resuming", async () => {
    signedIn();
    mocks.service.cancelSubscription.mockResolvedValue({ endsAt: new Date("2026-11-01T12:00:00Z") });
    expect(await cancelSubscription()).toEqual({
      status: "success",
      message: "Your subscription will cancel on Nov 1, 2026.",
    });
    mocks.service.resumeSubscription.mockResolvedValue(undefined);
    expect(await resumeSubscription()).toEqual({ status: "success", message: "Your subscription will continue." });
  });

  it("report plan-change outcomes, redirecting only when the upgrade needs payment", async () => {
    signedIn();
    mocks.service.changePlan.mockResolvedValueOnce({ kind: "upgraded", plan, replacedScheduledPlan: null });
    expect(await changePlan(idle, form({ plan: "studio" }))).toMatchObject({ status: "success" });

    mocks.service.changePlan.mockResolvedValueOnce({ kind: "upgraded", plan, replacedScheduledPlan: "creator" });
    expect((await changePlan(idle, form({ plan: "studio" }))).message).toContain(
      "Your scheduled change to Creator was removed.",
    );

    mocks.service.changePlan.mockResolvedValueOnce({
      kind: "scheduled",
      plan,
      effectiveAt: new Date("2026-11-01T12:00:00Z"),
      replacedScheduledPlan: null,
    });
    expect(await changePlan(idle, form({ plan: "studio" }))).toEqual({
      status: "success",
      message: "Your plan will change to Studio on Nov 1, 2026.",
    });

    mocks.service.changePlan.mockResolvedValueOnce({
      kind: "payment_required",
      plan,
      invoiceUrl: "https://invoice.stripe.test/in_1",
      replacedScheduledPlan: null,
    });
    await expect(changePlan(idle, form({ plan: "studio" }))).rejects.toMatchObject({
      url: "https://invoice.stripe.test/in_1",
    });
  });

  it("show friendly messages: BillingErrors as-is, anything else generically", async () => {
    signedIn();
    mocks.service.changePlan.mockRejectedValueOnce(new BillingError("RATE_LIMITED"));
    expect(await changePlan(idle, form({ plan: "pro" }))).toEqual({
      status: "error",
      message: "Please wait a few seconds and try again.",
    });

    mocks.service.changePlan.mockRejectedValueOnce(new Error("Invalid API Key provided: sk_test_****"));
    const result = await changePlan(idle, form({ plan: "pro" }));
    expect(result).toEqual({ status: "error", message: "Something went wrong with billing. Please try again." });
  });

  it("log unexpected failures with the session user's id, so support can find them", async () => {
    signedIn();
    const failure = new Error("Stripe API unreachable");
    for (const fn of Object.values(mocks.service)) fn.mockRejectedValue(failure);

    await startCheckout(idle, form({ plan: "pro" }));
    await openBillingPortal();
    await changePlan(idle, form({ plan: "pro" }));
    await cancelScheduledChange();
    await refreshBillingStatus();
    await cancelSubscription();
    await resumeSubscription();

    const calls = vi.mocked(logger.error).mock.calls;
    expect(calls.map(([event]) => event)).toEqual([
      "billing.checkout_action_failed",
      "billing.portal_action_failed",
      "billing.plan_change_action_failed",
      "billing.cancel_scheduled_change_failed",
      "billing.refresh_action_failed",
      "billing.cancel_action_failed",
      "billing.resume_action_failed",
    ]);
    for (const [, context] of calls) expect(context).toEqual({ userId: "user-1", error: failure });
  });

  it("don't log expected billing errors", async () => {
    signedIn();
    mocks.service.createCheckoutSession.mockRejectedValueOnce(new BillingError("ALREADY_SUBSCRIBED"));
    expect((await startCheckout(idle, form({ plan: "pro" }))).status).toBe("error");
    expect(logger.error).not.toHaveBeenCalled();
  });
});
