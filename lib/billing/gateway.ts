/**
 * The boundary between billing logic and Stripe. Business logic depends only
 * on this interface and these normalized snapshots, never on the Stripe SDK,
 * so it can be tested with a fake gateway (no network calls).
 *
 * The real implementation is lib/billing/stripe.ts.
 */

import type { PaidPlanId } from "@/lib/config/plans";

export type PriceSnapshot = {
  id: string;
  active: boolean;
  type: "recurring" | "one_time" | string;
  currency: string;
  unitAmount: number | null;
  recurringInterval: string | null;
  recurringIntervalCount: number | null;
  livemode: boolean;
};

export type SubscriptionSnapshot = {
  id: string;
  customerId: string;
  status: string;
  /** The single subscription item (our plans have exactly one). */
  itemId: string | null;
  priceId: string | null;
  itemCount: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: Date | null;
  canceledAt: Date | null;
  endedAt: Date | null;
  latestInvoiceId: string | null;
  /** A future plan change scheduled by a subscription schedule (e.g. downgrade). */
  scheduledChange: { priceId: string | null; at: Date } | null;
  /** The attached subscription schedule, if any (it must be released before other changes). */
  scheduleId: string | null;
  /** A price change waiting for its invoice to be paid (Stripe pending update). */
  pendingUpdate: boolean;
  livemode: boolean;
};

export type InvoiceLineSnapshot = {
  priceId: string | null;
  proration: boolean;
  /** Amount in the smallest currency unit; negative for credits (unused time). */
  amount: number;
};

export type InvoiceSnapshot = {
  id: string;
  status: string | null;
  billingReason: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  lines: InvoiceLineSnapshot[];
  livemode: boolean;
};

export type CheckoutSessionSnapshot = {
  id: string;
  mode: string;
  status: string | null;
  customerId: string | null;
  subscriptionId: string | null;
  clientReferenceId: string | null;
};

/** A verified webhook event, reduced to what the processor needs. */
export type BillingEvent = {
  id: string;
  type: string;
  livemode: boolean;
  /** Id of event.data.object (subscription, invoice or checkout session). */
  objectId: string | null;
  /** For checkout.session.completed only. */
  checkout: Omit<CheckoutSessionSnapshot, "id" | "status"> | null;
  /** For subscription_schedule.* events: the subscription the schedule is (or was) attached to. */
  scheduleSubscriptionId: string | null;
};

/** The parts of a Billing Portal configuration the app depends on. */
export type PortalConfigurationSnapshot = {
  id: string;
  active: boolean;
  livemode: boolean;
  subscriptionUpdateEnabled: boolean;
  subscriptionCancelEnabled: boolean;
  /** "at_period_end" or "immediately". */
  subscriptionCancelMode: string;
};

/** Result of an immediate (upgrade) price change. */
export type PriceChangeResult =
  | { status: "applied" }
  /** Payment failed or needs authentication: the change waits for the invoice to be paid. */
  | { status: "payment_required"; invoiceUrl: string | null };

export interface BillingGateway {
  /** Verifies the Stripe signature over the raw body. Throws if invalid. */
  constructEvent(rawBody: string, signature: string): BillingEvent;

  createCustomer(input: { userId: string; email: string | null; idempotencyKey: string }): Promise<{ id: string }>;
  deleteCustomer(customerId: string): Promise<void>;

  retrievePrice(priceId: string): Promise<PriceSnapshot>;
  retrieveSubscription(subscriptionId: string): Promise<SubscriptionSnapshot>;
  listSubscriptions(customerId: string): Promise<SubscriptionSnapshot[]>;
  retrieveInvoice(invoiceId: string): Promise<InvoiceSnapshot>;
  retrieveCheckoutSession(sessionId: string): Promise<CheckoutSessionSnapshot>;

  /** Expires the customer's still-open Checkout Sessions; returns how many. */
  expireOpenCheckoutSessions(customerId: string): Promise<number>;
  createCheckoutSession(input: {
    customerId: string;
    priceId: string;
    userId: string;
    planKey: PaidPlanId;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  retrievePortalConfiguration(configurationId: string): Promise<PortalConfigurationSnapshot>;
  /**
   * A Billing Portal session for payment methods, billing details and invoices.
   * Plan changes and cancellation happen in the app (lib/billing/service.ts).
   */
  createPortalSession(input: { customerId: string; returnUrl: string; configurationId: string }): Promise<{ url: string }>;

  /**
   * Upgrade: switch the subscription's item to a new price now, invoicing the
   * prorated difference immediately. The change applies only once that
   * invoice is paid (Stripe pending updates).
   */
  changeSubscriptionPriceNow(input: { subscriptionId: string; itemId: string; priceId: string }): Promise<PriceChangeResult>;
  /**
   * Downgrade: attach a subscription schedule that keeps the current price
   * until the period ends, then switches to the new price (no proration).
   */
  schedulePriceChangeAtPeriodEnd(input: { subscriptionId: string; priceId: string }): Promise<void>;
  /** Detaches a schedule; the subscription stays as it is now. */
  releaseSchedule(scheduleId: string): Promise<void>;
  /** Voids an open invoice; for a pending update's invoice this cancels the pending update. */
  voidInvoice(invoiceId: string): Promise<void>;
  /** Cancels at the end of the current period (no proration). */
  cancelAtPeriodEnd(subscriptionId: string): Promise<void>;
  /** Undoes a scheduled cancellation (classic `cancel_at_period_end` or flexible `cancel_at`). */
  resumeSubscription(subscriptionId: string, scheduledVia: "cancel_at_period_end" | "cancel_at"): Promise<void>;
}
