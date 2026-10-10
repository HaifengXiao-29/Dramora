import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));

import type { StripeMode } from "@/lib/billing/config";
import type { BillingEvent } from "@/lib/billing/gateway";
import type { BillingRepository, ClaimResult } from "@/lib/billing/repository";
import type { BillingService } from "@/lib/billing/service";
import { createStripeGateway } from "@/lib/billing/stripe";
import { describeError, handleStripeWebhook, processStripeEvent } from "@/lib/billing/webhooks";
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

/** The configured key's mode (test, like the events below). */
const mode = (): StripeMode | null => "test";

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
    const result = await processStripeEvent(event(type), { repo, service, mode });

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
    await processStripeEvent(event(type, { objectId: "sub_sched_1", scheduleSubscriptionId: "sub_9" }), { repo, service, mode });
    expect(service.syncSubscription).toHaveBeenCalledWith("sub_9");

    service.syncSubscription.mockClear();
    await processStripeEvent(event(type, { id: "evt_2", objectId: "sub_sched_2" }), { repo, service, mode });
    expect(service.syncSubscription).not.toHaveBeenCalled();
  });

  it("syncs the subscription from a completed subscription checkout (no credits)", async () => {
    const service = fakeService();
    await processStripeEvent(
      event("checkout.session.completed", {
        checkout: { mode: "subscription", customerId: "cus_1", subscriptionId: "sub_1", clientReferenceId: "u" },
      }),
      { repo: fakeRepo(), service, mode },
    );
    expect(service.syncSubscription).toHaveBeenCalledWith("sub_1");
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("acknowledges duplicates of a processed event without re-running effects", async () => {
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid"), { repo: fakeRepo("already_processed"), service, mode });
    expect(result).toEqual({ httpStatus: 200, body: { received: true, result: "duplicate" } });
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("asks Stripe to retry while another delivery holds the claim (409, not 200)", async () => {
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid"), { repo: fakeRepo("in_progress"), service, mode });
    expect(result.httpStatus).toBe(409);
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("records failures and returns a retryable 500 without marking the event processed", async () => {
    const repo = fakeRepo();
    const service = fakeService();
    service.handleInvoicePaid.mockRejectedValueOnce(new Error("database timeout"));

    const result = await processStripeEvent(event("invoice.paid"), { repo, service, mode });

    expect(result).toEqual({ httpStatus: 500, body: { received: false } });
    expect(repo.failEvent).toHaveBeenCalledWith("evt_1", expect.stringContaining("database timeout"));
    expect(repo.completeEvent).not.toHaveBeenCalled();
  });

  it("marks unhandled event types processed with a note", async () => {
    const repo = fakeRepo();
    await processStripeEvent(event("customer.created"), { repo, service: fakeService(), mode });
    expect(repo.completeEvent).toHaveBeenCalledWith("evt_1", "ignored: unhandled event type customer.created");
  });

  it("returns 500 if the event cannot be claimed (database down)", async () => {
    const repo = fakeRepo();
    repo.claimEvent.mockRejectedValueOnce(new Error("connection refused"));
    expect((await processStripeEvent(event("invoice.paid"), { repo, service: fakeService(), mode })).httpStatus).toBe(500);
  });
});

describe("Stripe mode (event.livemode vs the configured key)", () => {
  it.each([
    [true, "test"],
    [false, "live"],
  ] as const)(
    "acknowledges an event with livemode=%s under a %s key without claiming or processing it",
    async (livemode, keyMode) => {
      const repo = fakeRepo();
      const service = fakeService();
      for (const type of ["invoice.paid", "customer.subscription.updated", "checkout.session.completed"]) {
        const result = await processStripeEvent(
          event(type, {
            livemode,
            checkout: { mode: "subscription", customerId: "cus_1", subscriptionId: "sub_1", clientReferenceId: "u" },
          }),
          { repo, service, mode: () => keyMode },
        );
        // 200 so Stripe stops retrying an event this deployment must never apply.
        expect(result).toEqual({ httpStatus: 200, body: { received: true, result: "ignored" } });
      }
      expect(repo.claimEvent).not.toHaveBeenCalled();
      expect(repo.completeEvent).not.toHaveBeenCalled();
      expect(service.handleInvoicePaid).not.toHaveBeenCalled();
      expect(service.syncSubscription).not.toHaveBeenCalled();
      expect(mocks.track).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith("billing.webhook_mode_mismatch", {
        eventId: "evt_1",
        type: "invoice.paid",
        eventMode: livemode ? "live" : "test",
        keyMode,
      });
    },
  );

  it("processes events of the key's mode (live)", async () => {
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid", { livemode: true }), {
      repo: fakeRepo(),
      service,
      mode: () => "live",
    });
    expect(result.httpStatus).toBe(200);
    expect(service.handleInvoicePaid).toHaveBeenCalledWith("obj_1");
  });

  it("returns a retryable 503 without a usable key (missing, or wrong STRIPE_EXPECTED_MODE)", async () => {
    const repo = fakeRepo();
    const service = fakeService();
    const result = await processStripeEvent(event("invoice.paid"), { repo, service, mode: () => null });
    expect(result).toEqual({ httpStatus: 503, body: { received: false } });
    expect(repo.claimEvent).not.toHaveBeenCalled();
    expect(service.handleInvoicePaid).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith("billing.webhook_not_configured", {
      missing: "STRIPE_SECRET_KEY",
      eventId: "evt_1",
    });
  });
});

describe("webhook log levels", () => {
  it.each([
    ["invoice.paid", "no credits: invoice status open"],
    ["invoice.paid", "ignored: unmapped customer cus_9"],
    ["customer.subscription.updated", "ignored: unmapped customer cus_9"],
  ])("warns about a processed %s that needs attention (%s)", async (type, note) => {
    const service = fakeService();
    service.handleInvoicePaid.mockResolvedValueOnce(note);
    service.syncSubscription.mockResolvedValueOnce({ outcome: "ignored", reason: "unmapped customer cus_9" } as never);
    const result = await processStripeEvent(event(type), { repo: fakeRepo(), service, mode });
    expect(result.httpStatus).toBe(200);
    expect(logger.warn).toHaveBeenCalledWith("billing.webhook_ignored", { eventId: "evt_1", type, note });
  });

  it("warns about event types the endpoint shouldn't be subscribed to", async () => {
    await processStripeEvent(event("customer.created"), { repo: fakeRepo(), service: fakeService(), mode });
    expect(logger.warn).toHaveBeenCalledWith("billing.webhook_ignored", {
      eventId: "evt_1",
      type: "customer.created",
      note: "ignored: unhandled event type customer.created",
    });
  });

  it("keeps routine outcomes at info level", async () => {
    await processStripeEvent(event("invoice.paid"), { repo: fakeRepo(), service: fakeService(), mode });
    await processStripeEvent(event("customer.subscription.updated"), { repo: fakeRepo(), service: fakeService(), mode });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("billing.webhook_processed", expect.objectContaining({ type: "invoice.paid" }));
  });
});

describe("describeError", () => {
  it("keeps Stripe's type, code, HTTP status and request id (for Stripe → Developers → Logs)", () => {
    const error = Object.assign(new Error("No such customer: 'cus_x'"), {
      name: "StripeInvalidRequestError",
      type: "invalid_request_error",
      code: "resource_missing",
      statusCode: 404,
      requestId: "req_123",
      raw: { headers: { authorization: "Bearer sk_test_secret" } },
    });
    const described = describeError(error);
    expect(described).toBe(
      "StripeInvalidRequestError/invalid_request_error/resource_missing: No such customer: 'cus_x' (status 404, request req_123)",
    );
    expect(described).not.toContain("sk_test_secret");
    expect(describeError(new Error("plain"))).toBe("Error: plain");
  });

  /** The real SDK error, as the Stripe client throws it for a 400 response. */
  function stripeApiError() {
    return new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      message: "Invalid value for customer_email: Payer Name payer@example.com",
      statusCode: 400,
      requestId: "req_1abc",
      code: "email_invalid",
      param: "customer_email",
      headers: { "request-id": "req_1abc", "stripe-account": "acct_secret" },
    } as unknown as ConstructorParameters<typeof Stripe.errors.StripeInvalidRequestError>[0]);
  }

  it("never includes the message of a Stripe API error (it can quote submitted parameters), like the logger", () => {
    const described = describeError(stripeApiError());
    expect(described).toBe("Error/StripeInvalidRequestError/email_invalid (status 400, request req_1abc)");
    for (const leaked of ["payer@example.com", "Payer Name", "customer_email", "acct_secret", "Invalid value"]) {
      expect(described).not.toContain(leaked);
    }
  });

  it("detects a Stripe API error by shape or by its SDK base class (minified names), not by its name", () => {
    const byShape = Object.assign(new Error("Invalid email: payer@example.com"), {
      statusCode: 402,
      raw: {},
      rawType: "card_error",
    });
    expect(describeError(byShape)).toBe("Error (status 402)");

    class StripeError extends Error {}
    class Minified extends StripeError {}
    const byClass = Object.assign(new Minified("No such price: 'price_x' for payer@example.com"), { statusCode: 404 });
    expect(describeError(byClass)).toBe("Error (status 404)");

    // Connection errors carry no HTTP response: their SDK-written message stays.
    const connection = Object.assign(new Error("An error occurred with our connection to Stripe."), {
      type: "StripeConnectionError",
    });
    expect(describeError(connection)).toBe("Error/StripeConnectionError: An error occurred with our connection to Stripe.");
  });

  it("redacts emails and key-like secrets from what it stores, and bounds the length", () => {
    const described = describeError(new Error(`row for payer@example.com with key sk_live_abc123XYZ ${"x".repeat(1000)}`));
    expect(described).not.toContain("payer@example.com");
    expect(described).not.toContain("sk_live_abc123XYZ");
    expect(described).toContain("[email]");
    expect(described.length).toBeLessThanOrEqual(500);
    expect(describeError("plain string with payer@example.com")).toBe("plain string with [email]");
  });

  it("stores and logs a failed delivery's Stripe error without its message", async () => {
    const repo = fakeRepo();
    const service = fakeService();
    service.handleInvoicePaid.mockRejectedValueOnce(stripeApiError());

    expect((await processStripeEvent(event("invoice.paid"), { repo, service, mode })).httpStatus).toBe(500);

    const stored = "Error/StripeInvalidRequestError/email_invalid (status 400, request req_1abc)";
    expect(repo.failEvent).toHaveBeenCalledTimes(1);
    expect(repo.failEvent).toHaveBeenCalledWith("evt_1", stored);
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(logged).toContain("billing.webhook_failed");
    for (const leaked of ["payer@example.com", "Payer Name", "Invalid value"]) {
      expect(stored).not.toContain(leaked);
      expect(logged).not.toContain(leaked);
    }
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
    await processStripeEvent(checkoutEvent(), { repo, service: fakeService(), mode });

    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("checkout_completed", {
      userId: "u",
      properties: { plan: "pro", status: "active" },
    });
    expect(repo.completeEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.track.mock.invocationCallOrder[0]);
  });

  it("doesn't count duplicate, concurrent or failed deliveries; a successful retry counts once", async () => {
    const service = fakeService();
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo("already_processed"), service, mode });
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo("in_progress"), service, mode });

    const failing = fakeRepo();
    failing.completeEvent.mockRejectedValueOnce(new Error("database timeout"));
    expect((await processStripeEvent(checkoutEvent(), { repo: failing, service, mode })).httpStatus).toBe(500);
    expect(mocks.track).not.toHaveBeenCalled();

    expect((await processStripeEvent(checkoutEvent(), { repo: failing, service, mode })).httpStatus).toBe(200);
    expect(mocks.track).toHaveBeenCalledTimes(1);
  });

  it("doesn't count other checkouts, unmapped customers or other events", async () => {
    const service = fakeService();
    await processStripeEvent(checkoutEvent("evt_2", "payment"), { repo: fakeRepo(), service, mode });
    service.syncSubscription.mockResolvedValueOnce({ outcome: "ignored", reason: "unmapped customer cus_1" } as never);
    await processStripeEvent(checkoutEvent("evt_3"), { repo: fakeRepo(), service, mode });
    await processStripeEvent(event("customer.subscription.created"), { repo: fakeRepo(), service, mode });
    await processStripeEvent(event("invoice.paid"), { repo: fakeRepo(), service, mode });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("omits a plan or status it doesn't recognize", async () => {
    const service = fakeService();
    service.syncSubscription.mockResolvedValueOnce({ outcome: "synced", userId: "u", planKey: null, status: "weird" } as never);
    await processStripeEvent(checkoutEvent(), { repo: fakeRepo(), service, mode });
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
    return { gateway: createStripeGateway(), repo: fakeRepo(), service: fakeService(), mode };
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

  it("logs a request without a signature header", async () => {
    await handleStripeWebhook(payload, null, deps());
    expect(logger.warn).toHaveBeenCalledWith("billing.webhook_missing_signature", {});
  });

  it("acknowledges a correctly signed event of the other mode without processing it", async () => {
    const d = deps();
    const live = JSON.stringify({ ...JSON.parse(payload), id: "evt_live", livemode: true });
    const header = Stripe.webhooks.generateTestHeaderString({ payload: live, secret });
    const result = await handleStripeWebhook(live, header, d);
    expect(result).toEqual({ httpStatus: 200, body: { received: true, result: "ignored" } });
    expect(d.repo.claimEvent).not.toHaveBeenCalled();
    expect(d.service.handleInvoicePaid).not.toHaveBeenCalled();
  });

  it("returns 503 for a signed event when the Stripe key is unusable", async () => {
    const d = { ...deps(), mode: () => null };
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect((await handleStripeWebhook(payload, header, d)).httpStatus).toBe(503);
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
