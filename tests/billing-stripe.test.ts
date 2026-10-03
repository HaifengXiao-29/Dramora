import Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createStripeGateway,
  normalizeEvent,
  normalizeInvoice,
  normalizePortalConfiguration,
  normalizeSubscription,
} from "@/lib/billing/stripe";

const NOW = Math.floor(new Date("2026-10-15T00:00:00Z").getTime() / 1000);
const t = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

function subscription(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_123",
    object: "subscription",
    customer: { id: "cus_123", object: "customer" },
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    latest_invoice: "in_123",
    livemode: false,
    schedule: null,
    items: {
      object: "list",
      data: [
        {
          id: "si_123",
          object: "subscription_item",
          price: { id: "price_pro", object: "price" },
          current_period_start: t("2026-10-01T00:00:00Z"),
          current_period_end: t("2026-11-01T00:00:00Z"),
        },
      ],
    },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

describe("normalizeSubscription (API 2026-09-30 shapes)", () => {
  it("reads periods from the subscription item and expandable ids", () => {
    expect(normalizeSubscription(subscription(), NOW)).toEqual({
      id: "sub_123",
      customerId: "cus_123",
      status: "active",
      itemId: "si_123",
      priceId: "price_pro",
      itemCount: 1,
      currentPeriodStart: new Date("2026-10-01T00:00:00Z"),
      currentPeriodEnd: new Date("2026-11-01T00:00:00Z"),
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      endedAt: null,
      latestInvoiceId: "in_123",
      scheduledChange: null,
      scheduleId: null,
      pendingUpdate: false,
      livemode: false,
    });
  });

  it("captures cancellation state", () => {
    const snapshot = normalizeSubscription(
      subscription({ cancel_at_period_end: true, cancel_at: t("2026-11-01T00:00:00Z"), canceled_at: t("2026-10-10T00:00:00Z") }),
      NOW,
    );
    expect(snapshot.cancelAtPeriodEnd).toBe(true);
    expect(snapshot.cancelAt).toEqual(new Date("2026-11-01T00:00:00Z"));
  });

  it("detects a scheduled downgrade from the schedule's next phase", () => {
    const snapshot = normalizeSubscription(
      subscription({
        schedule: {
          id: "sub_sched_1",
          object: "subscription_schedule",
          status: "active",
          phases: [
            { start_date: t("2026-10-01T00:00:00Z"), items: [{ price: "price_pro" }] },
            { start_date: t("2026-11-01T00:00:00Z"), items: [{ price: { id: "price_creator" } }] },
          ],
        },
      }),
      NOW,
    );
    expect(snapshot.scheduledChange).toEqual({ priceId: "price_creator", at: new Date("2026-11-01T00:00:00Z") });
    expect(snapshot.scheduleId).toBe("sub_sched_1");
  });

  it("ignores released or completed schedules", () => {
    const snapshot = normalizeSubscription(
      subscription({
        schedule: { id: "s", status: "released", phases: [{ start_date: NOW + 100, items: [{ price: "price_creator" }] }] },
      }),
      NOW,
    );
    expect(snapshot.scheduledChange).toBeNull();
    expect(snapshot.scheduleId).toBeNull();
  });
});

describe("normalizeEvent (subscription schedules)", () => {
  const scheduleEvent = (object: Record<string, unknown>) =>
    ({
      id: "evt_s",
      object: "event",
      type: "subscription_schedule.released",
      livemode: false,
      data: { object: { id: "sub_sched_1", object: "subscription_schedule", ...object } },
    }) as unknown as Stripe.Event;

  it("takes the attached subscription, or the released one", () => {
    expect(normalizeEvent(scheduleEvent({ subscription: "sub_1", released_subscription: null })).scheduleSubscriptionId).toBe("sub_1");
    expect(normalizeEvent(scheduleEvent({ subscription: null, released_subscription: "sub_2" })).scheduleSubscriptionId).toBe("sub_2");
  });

  it("is null for other events", () => {
    const event = { id: "evt_i", object: "event", type: "invoice.paid", livemode: false, data: { object: { id: "in_1", object: "invoice" } } };
    expect(normalizeEvent(event as unknown as Stripe.Event).scheduleSubscriptionId).toBeNull();
  });
});

describe("normalizePortalConfiguration", () => {
  it("exposes the settings the billing policy depends on", () => {
    const configuration = {
      id: "bpc_1",
      active: true,
      livemode: false,
      features: {
        subscription_update: { enabled: false },
        subscription_cancel: { enabled: true, mode: "at_period_end" },
      },
    } as unknown as Stripe.BillingPortal.Configuration;
    expect(normalizePortalConfiguration(configuration)).toEqual({
      id: "bpc_1",
      active: true,
      livemode: false,
      subscriptionUpdateEnabled: false,
      subscriptionCancelEnabled: true,
      subscriptionCancelMode: "at_period_end",
    });
  });
});

describe("normalizeInvoice", () => {
  it("finds the subscription via parent and reads line prices and proration flags", () => {
    const invoice = {
      id: "in_123",
      object: "invoice",
      status: "paid",
      billing_reason: "subscription_update",
      customer: "cus_123",
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_123", metadata: {} } },
      period_start: t("2026-10-01T00:00:00Z"),
      period_end: t("2026-10-15T00:00:00Z"),
      livemode: false,
      lines: {
        object: "list",
        has_more: false,
        data: [
          {
            amount: -900,
            pricing: { type: "price_details", price_details: { price: "price_creator", product: "prod_c" } },
            parent: { type: "subscription_item_details", subscription_item_details: { proration: true } },
          },
          {
            amount: 2300,
            pricing: { type: "price_details", price_details: { price: { id: "price_pro" }, product: "prod_p" } },
            parent: { type: "subscription_item_details", subscription_item_details: { proration: true } },
          },
        ],
      },
    } as unknown as Stripe.Invoice;

    expect(normalizeInvoice(invoice)).toEqual({
      id: "in_123",
      status: "paid",
      billingReason: "subscription_update",
      customerId: "cus_123",
      subscriptionId: "sub_123",
      periodStart: new Date("2026-10-01T00:00:00Z"),
      periodEnd: new Date("2026-10-15T00:00:00Z"),
      lines: [
        { priceId: "price_creator", proration: true, amount: -900 },
        { priceId: "price_pro", proration: true, amount: 2300 },
      ],
      livemode: false,
    });
  });
});

describe("normalizeEvent", () => {
  it("keeps only ids needed for processing from a checkout session", () => {
    const event = {
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: false,
      data: {
        object: {
          id: "cs_test_1",
          object: "checkout.session",
          mode: "subscription",
          status: "complete",
          customer: "cus_123",
          subscription: "sub_123",
          client_reference_id: "user-1",
          customer_details: { email: "private@example.com" },
        },
      },
    } as unknown as Stripe.Event;

    const normalized = normalizeEvent(event);
    expect(normalized).toEqual({
      id: "evt_1",
      type: "checkout.session.completed",
      livemode: false,
      objectId: "cs_test_1",
      checkout: { mode: "subscription", customerId: "cus_123", subscriptionId: "sub_123", clientReferenceId: "user-1" },
      scheduleSubscriptionId: null,
    });
    expect(JSON.stringify(normalized)).not.toContain("private@example.com");
  });
});

describe("webhook signature verification", () => {
  const secret = "whsec_testsecret123";
  afterEach(() => vi.unstubAllEnvs());

  const payload = JSON.stringify({
    id: "evt_sig",
    object: "event",
    type: "invoice.paid",
    livemode: false,
    data: { object: { id: "in_999", object: "invoice" } },
  });

  it("accepts a correctly signed raw body", () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    const event = createStripeGateway().constructEvent(payload, header);
    expect(event).toMatchObject({ id: "evt_sig", type: "invoice.paid", objectId: "in_999" });
  });

  it("rejects a tampered body, a wrong secret and a stale timestamp", () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
    const gateway = createStripeGateway();
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });

    expect(() => gateway.constructEvent(payload.replace("in_999", "in_666"), header)).toThrow();
    expect(() =>
      gateway.constructEvent(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_wrong123" })),
    ).toThrow();
    expect(() =>
      gateway.constructEvent(
        payload,
        Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp: Math.floor(Date.now() / 1000) - 3600 }),
      ),
    ).toThrow();
  });

  it("refuses to process events when no signing secret is configured", () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    expect(() => createStripeGateway().constructEvent(payload, "t=1,v1=abc")).toThrow(/not configured/);
  });
});
