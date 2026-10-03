import "server-only";

import Stripe from "stripe";

import { getStripeKey, getWebhookSecret } from "@/lib/billing/config";
import type {
  BillingEvent,
  BillingGateway,
  CheckoutSessionSnapshot,
  InvoiceLineSnapshot,
  InvoiceSnapshot,
  PortalConfigurationSnapshot,
  PriceSnapshot,
  SubscriptionSnapshot,
} from "@/lib/billing/gateway";
import { brand } from "@/lib/config/brand";

/**
 * The real BillingGateway, backed by the official Stripe SDK. This is the only
 * module that imports `stripe`. API version is pinned to the SDK's own, so
 * object shapes match the types (e.g. billing periods live on subscription
 * items, invoices reference subscriptions via `parent`).
 */

export const STRIPE_API_VERSION = "2026-09-30.endive" as const;

let client: { key: string; stripe: Stripe } | null = null;

export class StripeNotConfiguredError extends Error {
  constructor(what: string) {
    super(`${what} is not configured.`);
    this.name = "StripeNotConfiguredError";
  }
}

function stripeClient(): Stripe {
  const key = getStripeKey();
  if (!key) throw new StripeNotConfiguredError("STRIPE_SECRET_KEY");
  if (client?.key !== key.secretKey) {
    client = {
      key: key.secretKey,
      stripe: new Stripe(key.secretKey, {
        apiVersion: STRIPE_API_VERSION,
        maxNetworkRetries: 2,
        timeout: 15_000,
        appInfo: { name: brand.productName },
      }),
    };
  }
  return client.stripe;
}

// ------------------------------------------------------------- normalizers

type Expandable = string | { id: string } | null | undefined;

function idOf(value: Expandable): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function toDate(seconds: number | null | undefined): Date | null {
  return typeof seconds === "number" ? new Date(seconds * 1000) : null;
}

export function normalizePrice(price: Stripe.Price): PriceSnapshot {
  return {
    id: price.id,
    active: price.active,
    type: price.type,
    currency: price.currency,
    unitAmount: price.unit_amount,
    recurringInterval: price.recurring?.interval ?? null,
    recurringIntervalCount: price.recurring?.interval_count ?? null,
    livemode: price.livemode,
  };
}

/** The next not-yet-started phase of an active schedule, if it changes the price. */
function scheduledChange(
  schedule: Stripe.Subscription["schedule"],
  now: number,
): SubscriptionSnapshot["scheduledChange"] {
  if (!schedule || typeof schedule === "string") return null;
  if (schedule.status !== "active" && schedule.status !== "not_started") return null;

  const next = schedule.phases
    .filter((phase) => phase.start_date > now)
    .sort((a, b) => a.start_date - b.start_date)[0];
  if (!next) return null;

  return { priceId: idOf(next.items[0]?.price ?? null), at: new Date(next.start_date * 1000) };
}

/** The schedule still attached to the subscription (released/completed ones don't count). */
function attachedScheduleId(schedule: Stripe.Subscription["schedule"]): string | null {
  if (!schedule) return null;
  if (typeof schedule === "string") return schedule;
  return schedule.status === "active" || schedule.status === "not_started" ? schedule.id : null;
}

export function normalizeSubscription(
  subscription: Stripe.Subscription,
  now: number = Math.floor(Date.now() / 1000),
): SubscriptionSnapshot {
  const item = subscription.items.data[0];
  return {
    id: subscription.id,
    customerId: idOf(subscription.customer) ?? "",
    status: subscription.status,
    itemId: item?.id ?? null,
    priceId: item?.price?.id ?? null,
    itemCount: subscription.items.data.length,
    // API 2025-03-31+: periods are per item.
    currentPeriodStart: toDate(item?.current_period_start),
    currentPeriodEnd: toDate(item?.current_period_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    cancelAt: toDate(subscription.cancel_at),
    canceledAt: toDate(subscription.canceled_at),
    endedAt: toDate(subscription.ended_at),
    latestInvoiceId: idOf(subscription.latest_invoice),
    scheduledChange: scheduledChange(subscription.schedule, now),
    scheduleId: attachedScheduleId(subscription.schedule),
    pendingUpdate: subscription.pending_update !== null && subscription.pending_update !== undefined,
    livemode: subscription.livemode,
  };
}

export function normalizeInvoiceLine(line: Stripe.InvoiceLineItem): InvoiceLineSnapshot {
  return {
    priceId: idOf(line.pricing?.price_details?.price ?? null),
    proration: line.parent?.subscription_item_details?.proration ?? false,
    amount: line.amount,
  };
}

export function normalizeInvoice(
  invoice: Stripe.Invoice,
  lines: Stripe.InvoiceLineItem[] = invoice.lines.data,
): InvoiceSnapshot {
  return {
    id: invoice.id ?? "",
    status: invoice.status,
    billingReason: invoice.billing_reason,
    customerId: idOf(invoice.customer),
    // API 2025-03-31+: the subscription is referenced through `parent`.
    subscriptionId: idOf(invoice.parent?.subscription_details?.subscription ?? null),
    periodStart: toDate(invoice.period_start),
    periodEnd: toDate(invoice.period_end),
    lines: lines.map(normalizeInvoiceLine),
    livemode: invoice.livemode,
  };
}

function normalizeCheckoutSession(session: Stripe.Checkout.Session): CheckoutSessionSnapshot {
  return {
    id: session.id,
    mode: session.mode,
    status: session.status,
    customerId: idOf(session.customer),
    subscriptionId: idOf(session.subscription),
    clientReferenceId: session.client_reference_id,
  };
}

export function normalizePortalConfiguration(
  configuration: Stripe.BillingPortal.Configuration,
): PortalConfigurationSnapshot {
  return {
    id: configuration.id,
    active: configuration.active,
    livemode: configuration.livemode,
    subscriptionUpdateEnabled: configuration.features.subscription_update.enabled,
    subscriptionCancelEnabled: configuration.features.subscription_cancel.enabled,
    subscriptionCancelMode: configuration.features.subscription_cancel.mode,
  };
}

export function normalizeEvent(event: Stripe.Event): BillingEvent {
  const object = event.data.object as { id?: string; object?: string };
  const checkout =
    event.type === "checkout.session.completed"
      ? normalizeCheckoutSession(event.data.object as Stripe.Checkout.Session)
      : null;
  const schedule =
    object?.object === "subscription_schedule" ? (event.data.object as Stripe.SubscriptionSchedule) : null;

  return {
    id: event.id,
    type: event.type,
    livemode: event.livemode,
    objectId: typeof object?.id === "string" ? object.id : null,
    checkout: checkout
      ? {
          mode: checkout.mode,
          customerId: checkout.customerId,
          subscriptionId: checkout.subscriptionId,
          clientReferenceId: checkout.clientReferenceId,
        }
      : null,
    // A released schedule no longer references the subscription in `subscription`.
    scheduleSubscriptionId: schedule
      ? idOf(schedule.subscription) ?? (typeof schedule.released_subscription === "string" ? schedule.released_subscription : null)
      : null,
  };
}

// ------------------------------------------------------------- the gateway

export function createStripeGateway(): BillingGateway {
  return {
    constructEvent(rawBody, signature) {
      const secret = getWebhookSecret();
      if (!secret) throw new StripeNotConfiguredError("STRIPE_WEBHOOK_SECRET");
      // Throws StripeSignatureVerificationError on a bad signature or timestamp.
      const event = Stripe.webhooks.constructEvent(rawBody, signature, secret);
      return normalizeEvent(event);
    },

    async createCustomer({ userId, email, idempotencyKey }) {
      const customer = await stripeClient().customers.create(
        { email: email ?? undefined, metadata: { user_id: userId } },
        { idempotencyKey },
      );
      return { id: customer.id };
    },

    async deleteCustomer(customerId) {
      await stripeClient().customers.del(customerId);
    },

    async retrievePrice(priceId) {
      return normalizePrice(await stripeClient().prices.retrieve(priceId));
    },

    async retrieveSubscription(subscriptionId) {
      const subscription = await stripeClient().subscriptions.retrieve(subscriptionId, {
        expand: ["schedule"],
      });
      return normalizeSubscription(subscription);
    },

    async listSubscriptions(customerId) {
      const list = await stripeClient().subscriptions.list({
        customer: customerId,
        status: "all",
        limit: 20,
        expand: ["data.schedule"],
      });
      return list.data.map((subscription) => normalizeSubscription(subscription));
    },

    async retrieveInvoice(invoiceId) {
      const stripe = stripeClient();
      const invoice = await stripe.invoices.retrieve(invoiceId);
      let lines = invoice.lines.data;
      if (invoice.lines.has_more && invoice.id) {
        lines = [];
        for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
          lines.push(line);
        }
      }
      return normalizeInvoice(invoice, lines);
    },

    async retrieveCheckoutSession(sessionId) {
      return normalizeCheckoutSession(await stripeClient().checkout.sessions.retrieve(sessionId));
    },

    async expireOpenCheckoutSessions(customerId) {
      const stripe = stripeClient();
      const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 20 });
      let expired = 0;
      for (const session of open.data) {
        try {
          await stripe.checkout.sessions.expire(session.id);
          expired += 1;
        } catch (error) {
          // Fine only if it completed or expired concurrently; otherwise the
          // old session could still be paid, so don't create another.
          const current = await stripe.checkout.sessions.retrieve(session.id);
          if (current.status === "open") throw error;
        }
      }
      return expired;
    },

    async createCheckoutSession({ customerId, priceId, userId, planKey, successUrl, cancelUrl }) {
      const session = await stripeClient().checkout.sessions.create({
        mode: "subscription",
        customer: customerId,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
        client_reference_id: userId,
        // Informational only: plan and credits are always derived from the
        // price server-side, never from metadata.
        metadata: { user_id: userId, plan_key: planKey },
        subscription_data: { metadata: { user_id: userId, plan_key: planKey } },
      });
      if (!session.url) throw new Error("Stripe returned a Checkout Session without a URL");
      return { id: session.id, url: session.url };
    },

    async retrievePortalConfiguration(configurationId) {
      return normalizePortalConfiguration(await stripeClient().billingPortal.configurations.retrieve(configurationId));
    },

    async createPortalSession({ customerId, returnUrl, configurationId }) {
      const session = await stripeClient().billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
        configuration: configurationId,
      });
      return { url: session.url };
    },

    async changeSubscriptionPriceNow({ subscriptionId, itemId, priceId }) {
      // https://docs.stripe.com/billing/subscriptions/pending-updates
      // (stripe-node adds an idempotency key itself when it retries.)
      const subscription = await stripeClient().subscriptions.update(subscriptionId, {
        items: [{ id: itemId, price: priceId }],
        proration_behavior: "always_invoice",
        payment_behavior: "pending_if_incomplete",
        expand: ["latest_invoice"],
      });
      if (!subscription.pending_update) return { status: "applied" };
      const invoice = typeof subscription.latest_invoice === "object" ? subscription.latest_invoice : null;
      return { status: "payment_required", invoiceUrl: invoice?.hosted_invoice_url ?? null };
    },

    async schedulePriceChangeAtPeriodEnd({ subscriptionId, priceId }) {
      // https://docs.stripe.com/billing/subscriptions/subscription-schedules#changing-subscriptions
      const stripe = stripeClient();
      const schedule = await stripe.subscriptionSchedules.create({ from_subscription: subscriptionId });
      const current = schedule.phases[0];
      if (!current) throw new Error(`Schedule ${schedule.id} has no current phase`);
      await stripe.subscriptionSchedules.update(schedule.id, {
        end_behavior: "release",
        // Never prorate: even if the price changed concurrently, this must not
        // credit or charge anything now.
        proration_behavior: "none",
        phases: [
          {
            items: current.items.map((item) => ({ price: idOf(item.price)!, quantity: item.quantity ?? 1 })),
            start_date: current.start_date,
            end_date: current.end_date,
            metadata: current.metadata ?? undefined,
          },
          {
            items: [{ price: priceId, quantity: 1 }],
            duration: { interval: "month", interval_count: 1 },
            proration_behavior: "none",
          },
        ],
      });
    },

    async releaseSchedule(scheduleId) {
      await stripeClient().subscriptionSchedules.release(scheduleId);
    },

    async voidInvoice(invoiceId) {
      await stripeClient().invoices.voidInvoice(invoiceId);
    },

    async cancelAtPeriodEnd(subscriptionId) {
      await stripeClient().subscriptions.update(subscriptionId, { cancel_at_period_end: true });
    },

    async resumeSubscription(subscriptionId, scheduledVia) {
      await stripeClient().subscriptions.update(
        subscriptionId,
        scheduledVia === "cancel_at_period_end" ? { cancel_at_period_end: false } : { cancel_at: "" },
      );
    },
  };
}
