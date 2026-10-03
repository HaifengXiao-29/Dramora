import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));

import type { BillingEvent } from "@/lib/billing/gateway";
import type { BillingRepository, ClaimResult } from "@/lib/billing/repository";
import type { BillingService } from "@/lib/billing/service";
import { createStripeGateway } from "@/lib/billing/stripe";
import { handleStripeWebhook, processStripeEvent } from "@/lib/billing/webhooks";
import { logger } from "@/lib/logger";

function fakeRepo(claim: ClaimResult = "claimed") {
  const repo = {
    claimEvent: vi.fn(async (): Promise<ClaimResult> => claim),
    completeEvent: vi.fn(async () => undefined),
    failEvent: vi.fn(async () => undefined),
  };
  return repo as typeof repo & BillingRepository;
}

function fakeService() {
  const service = {
    syncSubscription: vi.fn(async () => ({ outcome: "synced" as const, userId: "u", planKey: "pro", status: "active" })),
    handleInvoicePaid: vi.fn(async () => "monthly credits granted: 3000"),
    handleInvoicePaymentFailed: vi.fn(async () => "payment failed; status past_due"),
  };
  return service as typeof service & BillingService;
}

const event = (type: string, overrides: Partial<BillingEvent> = {}): BillingEvent => ({
  id: "evt_1",
  type,
  livemode: false,
  objectId: "obj_1",
  checkout: null,
  scheduleSubscriptionId: null,
  ...overrides,
});

beforeEach(() => vi.clearAllMocks());

describe("processStripeEvent", () => {
  it.each([
    ["customer.subscription.created", "syncSubscription"],
    ["customer.subscription.updated", "syncSubscription"],
    ["customer.subscription.deleted", "syncSubscription"],
    ["invoice.paid", "handleInvoicePaid"],
    ["invoice.payment_failed", "handleInvoicePaymentFailed"],
  ])("routes %s to %s and marks the event processed", async (type, method) => {
    const repo = fakeRepo();
    const service = fakeService();
    const result = await processStripeEvent(event(type), { repo, service });

    expect(result.httpStatus).toBe(200);
    expect(service[method as keyof typeof service]).toHaveBeenCalledWith("obj_1");
    expect(repo.completeEvent).toHaveBeenCalledWith("evt_1", expect.any(String));
    expect(repo.failEvent).not.toHaveBeenCalled();
  });

  it.each([
    "subscription_schedule.created",
    "subscription_schedule.updated",
    "subscription_schedule.released",
    "subscription_schedule.canceled",
    "subscription_schedule.completed",
    "subscription_schedule.aborted",
  ])("syncs the schedule's subscription on %s", async (type) => {
    const service = fakeService();
    const repo = fakeRepo();
    await processStripeEvent(event(type, { objectId: "sub_sched_1", scheduleSubscriptionId: "sub_9" }), { repo, service });
    expect(service.syncSubscription).toHaveBeenCalledWith("sub_9");

    service.syncSubscription.mockClear();
    await processStripeEvent(event(type, { id: "evt_2", objectId: "sub_sched_2" }), { repo, service });
    expect(service.syncSubscription).not.toHaveBeenCalled();
  });

  it("syncs the subscription from a completed subscription checkout (no credits)", async () => {
    const service = fakeService();
    await processStripeEvent(
      event("checkout.session.completed", {
        checkout: { mode: "subscription", customerId: "cus_1", subscriptionId: "sub_1", clientReferenceId: "u" },
      }),
      { repo: fakeRepo(), service },
    );
    expect(service.syncSubscription).toHaveBeenCalledWith("sub_1");
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("acknowledges duplicates of a processed event without re-running effects", async () => {
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid"), { repo: fakeRepo("already_processed"), service });
    expect(result).toEqual({ httpStatus: 200, body: { received: true, result: "duplicate" } });
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("asks Stripe to retry while another delivery holds the claim (409, not 200)", async () => {
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid"), { repo: fakeRepo("in_progress"), service });
    expect(result.httpStatus).toBe(409);
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("records failures and returns a retryable 500 without marking the event processed", async () => {
    const repo = fakeRepo();
    const service = fakeService();
    service.handleInvoicePaid.mockRejectedValueOnce(new Error("database timeout"));

    const result = await processStripeEvent(event("invoice.paid"), { repo, service });

    expect(result).toEqual({ httpStatus: 500, body: { received: false } });
    expect(repo.failEvent).toHaveBeenCalledWith("evt_1", expect.stringContaining("database timeout"));
    expect(repo.completeEvent).not.toHaveBeenCalled();
  });

  it("marks unhandled event types processed with a note", async () => {
    const repo = fakeRepo();
    await processStripeEvent(event("customer.created"), { repo, service: fakeService() });
    expect(repo.completeEvent).toHaveBeenCalledWith("evt_1", "ignored: unhandled event type customer.created");
  });

  it("returns 500 if the event cannot be claimed (database down)", async () => {
    const repo = fakeRepo();
    repo.claimEvent.mockRejectedValueOnce(new Error("connection refused"));
    expect((await processStripeEvent(event("invoice.paid"), { repo, service: fakeService() })).httpStatus).toBe(500);
  });
});

describe("checkout_completed analytics", () => {
  const checkoutEvent = (id = "evt_1", mode = "subscription") =>
    event("checkout.session.completed", {
      id,
      checkout: { mode, customerId: "cus_1", subscriptionId: "sub_1", clientReferenceId: "u" },
    });

  it("records the completed subscription checkout once the event is marked processed", async () => {
    const repo = fakeRepo();
    await processStripeEvent(checkoutEvent(), { repo, service: fakeService() });

    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("checkout_completed", {
      userId: "u",
      properties: { plan: "pro", status: "active" },
    });
    expect(repo.completeEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.track.mock.invocationCallOrder[0]);
  });

  it("doesn't count duplicate, concurrent or failed deliveries; a successful retry counts once", async () => {
    const service = fakeService();
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo("already_processed"), service });
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo("in_progress"), service });

    const failing = fakeRepo();
    failing.completeEvent.mockRejectedValueOnce(new Error("database timeout"));
    expect((await processStripeEvent(checkoutEvent(), { repo: failing, service })).httpStatus).toBe(500);
    expect(mocks.track).not.toHaveBeenCalled();

    expect((await processStripeEvent(checkoutEvent(), { repo: failing, service })).httpStatus).toBe(200);
    expect(mocks.track).toHaveBeenCalledTimes(1);
  });

  it("doesn't count other checkouts, unmapped customers or other events", async () => {
    const service = fakeService();
    await processStripeEvent(checkoutEvent("evt_2", "payment"), { repo: fakeRepo(), service });
    service.syncSubscription.mockResolvedValueOnce({ outcome: "ignored", reason: "unmapped customer cus_1" } as never);
    await processStripeEvent(checkoutEvent("evt_3"), { repo: fakeRepo(), service });
    await processStripeEvent(event("customer.subscription.created"), { repo: fakeRepo(), service });
    await processStripeEvent(event("invoice.paid"), { repo: fakeRepo(), service });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("omits a plan or status it doesn't recognize", async () => {
    const service = fakeService();
    service.syncSubscription.mockResolvedValueOnce({ outcome: "synced", userId: "u", planKey: null, status: "weird" } as never);
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo(), service });
    expect(mocks.track).toHaveBeenCalledWith("checkout_completed", {
      userId: "u",
      properties: { plan: undefined, status: undefined },
    });
  });
});

describe("handleStripeWebhook (signature + processing)", () => {
  const secret = "whsec_routesecret123";
  const payload = JSON.stringify({
    id: "evt_route",
    object: "event",
    type: "invoice.paid",
    livemode: false,
    data: { object: { id: "in_route", object: "invoice", customer_email: "private@example.com" } },
  });

  beforeEach(() => vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret));
  afterEach(() => vi.unstubAllEnvs());

  function deps() {
    return { gateway: createStripeGateway(), repo: fakeRepo(), service: fakeService() };
  }

  it("processes a correctly signed event", async () => {
    const d = deps();
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    const result = await handleStripeWebhook(payload, header, d);
    expect(result.httpStatus).toBe(200);
    expect(d.service.handleInvoicePaid).toHaveBeenCalledWith("in_route");
  });

  it("rejects a missing or invalid signature with 400 and runs nothing", async () => {
    const d = deps();
    expect((await handleStripeWebhook(payload, null, d)).httpStatus).toBe(400);
    expect((await handleStripeWebhook(payload, "t=1,v1=deadbeef", d)).httpStatus).toBe(400);
    const forged = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_attacker123" });
    expect((await handleStripeWebhook(payload, forged, d)).httpStatus).toBe(400);
    expect(d.repo.claimEvent).not.toHaveBeenCalled();
    expect(d.service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("never logs the payload or the signing secret", async () => {
    await handleStripeWebhook(payload, "t=1,v1=deadbeef", deps());
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    expect(logged).not.toContain("private@example.com");
    expect(logged).not.toContain(secret);
  });

  it("returns 503 when the signing secret is not configured", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect((await handleStripeWebhook(payload, header, deps())).httpStatus).toBe(503);
  });
});
