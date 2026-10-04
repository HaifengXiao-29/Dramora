/**
 * In-memory Stripe simulator implementing BillingGateway, for integration
 * tests of the real billing service (no network). It models the Stripe
 * behavior the billing service depends on, including its restrictions:
 * customers (with idempotency keys), prices, Checkout, subscriptions with
 * item-level periods, invoices with proration lines, immediate upgrades with
 * pending updates (payment_behavior=pending_if_incomplete), subscription
 * schedules (a subscription can have only one; the portal can't cancel while
 * one is attached), cancellation and payment failure.
 *
 * One instance is one Stripe mode (test by default; `new FakeStripe({ livemode:
 * true })` for live): like Stripe, objects of one mode don't exist in the other.
 */
import type {
  BillingEvent,
  BillingGateway,
  CheckoutSessionSnapshot,
  InvoiceLineSnapshot,
  InvoiceSnapshot,
  PortalConfigurationSnapshot,
  PriceChangeResult,
  PriceSnapshot,
  SubscriptionSnapshot,
} from "@/lib/billing/gateway";
import type { PaidPlanId } from "@/lib/config/plans";

const DAY = 24 * 60 * 60 * 1000;

let sequence = 0;
export function stripeId(prefix: string): string {
  sequence += 1;
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${sequence}`;
}

export class FakeStripe implements BillingGateway {
  /** The Stripe mode of every object this simulator creates. */
  readonly livemode: boolean;
  honorIdempotency = true;
  customers = new Map<string, { id: string; userId: string; email: string | null; deleted: boolean }>();
  idempotency = new Map<string, string>();
  prices = new Map<string, PriceSnapshot>();
  subscriptions = new Map<string, SubscriptionSnapshot>();
  invoices = new Map<string, InvoiceSnapshot>();
  pendingUpdates = new Map<string, { priceId: string; invoiceId: string }>();
  sessions = new Map<string, CheckoutSessionSnapshot & { priceId: string }>();
  checkoutCalls: Array<{ customerId: string; priceId: string; userId: string; planKey: PaidPlanId }> = [];
  portalCalls: Array<{ customerId: string; configurationId: string }> = [];
  createCustomerCalls = 0;
  /** Calls that reached "Stripe", by method, for rate-limit assertions. */
  calls: Record<string, number> = {};
  portalConfiguration: PortalConfigurationSnapshot = {
    id: "bpc_simulated",
    active: true,
    livemode: false,
    subscriptionUpdateEnabled: false,
    subscriptionCancelEnabled: true,
    subscriptionCancelMode: "at_period_end",
  };
  /** Share of the period left when an upgrade happens (drives proration amounts). */
  upgradeFraction = 0.5;
  /** The next upgrade's payment fails / needs authentication. */
  failNextUpgradePayment = false;
  /** Expiring an open Checkout Session fails (e.g. a Stripe outage). */
  failExpire = false;
  /** Race simulation: the customer pays a pending upgrade just before it is voided. */
  payPendingBeforeVoid = false;
  /** Simulated latency (ms) of subscription reads, to let concurrent operations overlap. */
  latencyMs = 0;
  /** Runs during listSubscriptions, before it returns (e.g. a webhook sync racing the read). */
  onListSubscriptions: (() => Promise<void>) | null = null;

  constructor(options: { livemode?: boolean } = {}) {
    this.livemode = options.livemode ?? false;
    this.portalConfiguration.livemode = this.livemode;
  }

  private count(method: string) {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
  }

  // ----------------------------------------------------------- setup helpers

  addPrice(id: string, unitAmount: number, overrides: Partial<PriceSnapshot> = {}): void {
    this.prices.set(id, {
      id,
      active: true,
      type: "recurring",
      currency: "usd",
      unitAmount,
      recurringInterval: "month",
      recurringIntervalCount: 1,
      livemode: this.livemode,
      ...overrides,
    });
  }

  // ------------------------------------------------------ BillingGateway API

  constructEvent(): BillingEvent {
    throw new Error("FakeStripe does not verify signatures; build BillingEvents directly");
  }

  async createCustomer({ userId, email, idempotencyKey }: { userId: string; email: string | null; idempotencyKey: string }) {
    this.createCustomerCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5)); // let concurrent callers interleave
    if (this.honorIdempotency && this.idempotency.has(idempotencyKey)) {
      return { id: this.idempotency.get(idempotencyKey)! };
    }
    const id = stripeId("cus");
    this.customers.set(id, { id, userId, email, deleted: false });
    this.idempotency.set(idempotencyKey, id);
    return { id };
  }

  async deleteCustomer(customerId: string) {
    const customer = this.customers.get(customerId);
    if (customer) customer.deleted = true;
  }

  async retrievePrice(priceId: string) {
    const price = this.prices.get(priceId);
    if (!price) throw Object.assign(new Error(`No such price: ${priceId}`), { type: "StripeInvalidRequestError" });
    return { ...price };
  }

  async retrieveSubscription(subscriptionId: string) {
    if (this.latencyMs) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) throw new Error(`No such subscription: ${subscriptionId}`);
    return structuredClone(subscription);
  }

  async listSubscriptions(customerId: string) {
    this.count("listSubscriptions");
    if (this.onListSubscriptions) await this.onListSubscriptions();
    return [...this.subscriptions.values()].filter((s) => s.customerId === customerId).map((s) => structuredClone(s));
  }

  async retrieveInvoice(invoiceId: string) {
    const invoice = this.invoices.get(invoiceId);
    if (!invoice) throw new Error(`No such invoice: ${invoiceId}`);
    return structuredClone(invoice);
  }

  async retrieveCheckoutSession(sessionId: string) {
    this.count("retrieveCheckoutSession");
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`No such session: ${sessionId}`);
    const { id, mode, status, customerId, subscriptionId, clientReferenceId } = session;
    return { id, mode, status, customerId, subscriptionId, clientReferenceId };
  }

  async expireOpenCheckoutSessions(customerId: string) {
    let expired = 0;
    for (const session of this.sessions.values()) {
      if (session.customerId === customerId && session.status === "open") {
        if (this.failExpire) throw new Error("Stripe API error (simulated)");
        session.status = "expired";
        expired += 1;
      }
    }
    return expired;
  }

  async createCheckoutSession(input: {
    customerId: string;
    priceId: string;
    userId: string;
    planKey: PaidPlanId;
    successUrl: string;
    cancelUrl: string;
  }) {
    this.checkoutCalls.push({ customerId: input.customerId, priceId: input.priceId, userId: input.userId, planKey: input.planKey });
    const id = stripeId("cs_test");
    this.sessions.set(id, {
      id,
      mode: "subscription",
      status: "open",
      customerId: input.customerId,
      subscriptionId: null,
      clientReferenceId: input.userId,
      priceId: input.priceId,
    });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }

  async retrievePortalConfiguration(configurationId: string) {
    this.count("retrievePortalConfiguration");
    return { ...this.portalConfiguration, id: configurationId };
  }

  async createPortalSession(input: { customerId: string; returnUrl: string; configurationId: string }) {
    this.portalCalls.push({ customerId: input.customerId, configurationId: input.configurationId });
    return { url: `https://billing.stripe.test/${input.customerId}` };
  }

  async changeSubscriptionPriceNow(input: { subscriptionId: string; itemId: string; priceId: string }): Promise<PriceChangeResult> {
    this.count("changeSubscriptionPriceNow");
    const subscription = this.subscriptions.get(input.subscriptionId)!;
    if (subscription.itemId !== input.itemId) throw new Error("No such subscription item");
    // The billing service always releases a schedule first (Stripe best practice).
    if (subscription.scheduleId) throw new Error("Use the subscription schedule API (schedule attached)");
    // A new update replaces a pending one and voids its invoice.
    const previous = this.pendingUpdates.get(subscription.id);
    if (previous) {
      this.invoices.get(previous.invoiceId)!.status = "void";
      this.pendingUpdates.delete(subscription.id);
      subscription.pendingUpdate = false;
    }

    const oldPriceId = subscription.priceId;
    const oldAmount = this.prices.get(oldPriceId!)?.unitAmount ?? 0;
    const newAmount = this.prices.get(input.priceId)?.unitAmount ?? 0;
    const lines = [
      { priceId: oldPriceId, proration: true, amount: -Math.round(oldAmount * this.upgradeFraction) },
      { priceId: input.priceId, proration: true, amount: Math.round(newAmount * this.upgradeFraction) },
    ];

    if (this.failNextUpgradePayment) {
      this.failNextUpgradePayment = false;
      const invoice = this.invoice(subscription, "subscription_update", lines, "open");
      this.pendingUpdates.set(subscription.id, { priceId: input.priceId, invoiceId: invoice.id });
      subscription.pendingUpdate = true;
      return { status: "payment_required", invoiceUrl: `https://invoice.stripe.test/${invoice.id}` };
    }
    subscription.priceId = input.priceId;
    this.invoice(subscription, "subscription_update", lines);
    return { status: "applied" };
  }

  async schedulePriceChangeAtPeriodEnd(input: { subscriptionId: string; priceId: string }) {
    this.count("schedulePriceChangeAtPeriodEnd");
    const subscription = this.subscriptions.get(input.subscriptionId)!;
    // Stripe: from_subscription fails if the subscription already has a schedule.
    if (subscription.scheduleId) throw new Error("Subscription already has a schedule attached");
    subscription.scheduleId = stripeId("sub_sched");
    subscription.scheduledChange = { priceId: input.priceId, at: subscription.currentPeriodEnd! };
  }

  async voidInvoice(invoiceId: string) {
    this.count("voidInvoice");
    const invoice = this.invoices.get(invoiceId);
    if (!invoice) throw new Error(`No such invoice: ${invoiceId}`);
    const subscriptionId = invoice.subscriptionId!;
    if (this.payPendingBeforeVoid && this.pendingUpdates.get(subscriptionId)?.invoiceId === invoiceId) {
      this.payPendingBeforeVoid = false;
      this.payPendingUpgrade(subscriptionId);
    }
    if (invoice.status !== "open") throw new Error(`Invoice is ${invoice.status}; only open invoices can be voided`);
    invoice.status = "void";
    if (this.pendingUpdates.get(subscriptionId)?.invoiceId === invoiceId) {
      this.pendingUpdates.delete(subscriptionId);
      this.subscriptions.get(subscriptionId)!.pendingUpdate = false;
    }
  }

  /** Cancellation at period end (from the app, or the customer in the Billing Portal). */
  async cancelAtPeriodEnd(subscriptionId: string) {
    this.count("cancelAtPeriodEnd");
    const subscription = this.subscriptions.get(subscriptionId)!;
    // The billing service releases a schedule first; the portal refuses outright.
    if (subscription.scheduleId) throw new Error("This subscription is managed by a subscription schedule");
    subscription.cancelAtPeriodEnd = true;
    subscription.cancelAt = subscription.currentPeriodEnd;
    subscription.canceledAt = new Date();
  }

  async resumeSubscription(subscriptionId: string, scheduledVia: "cancel_at_period_end" | "cancel_at") {
    this.count("resumeSubscription");
    const subscription = this.subscriptions.get(subscriptionId)!;
    if (scheduledVia === "cancel_at_period_end" && !subscription.cancelAtPeriodEnd) throw new Error("not canceling");
    subscription.cancelAtPeriodEnd = false;
    subscription.cancelAt = null;
    subscription.canceledAt = null;
  }

  async releaseSchedule(scheduleId: string) {
    this.count("releaseSchedule");
    const subscription = [...this.subscriptions.values()].find((s) => s.scheduleId === scheduleId);
    if (!subscription) throw new Error(`No such schedule: ${scheduleId}`);
    subscription.scheduleId = null;
    subscription.scheduledChange = null;
  }

  // ------------------------------------------------------ simulation helpers

  private invoice(
    subscription: SubscriptionSnapshot,
    billingReason: string,
    lines: InvoiceLineSnapshot[],
    status = "paid",
  ): InvoiceSnapshot {
    const invoice: InvoiceSnapshot = {
      id: stripeId("in"),
      status,
      billingReason,
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
      lines,
      livemode: this.livemode,
    };
    this.invoices.set(invoice.id, invoice);
    subscription.latestInvoiceId = invoice.id;
    return invoice;
  }

  /** The customer pays in Checkout: Stripe creates the subscription and pays its first invoice. */
  completeCheckout(sessionId: string, start = new Date()): { subscriptionId: string; invoiceId: string } {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "open") throw new Error("session not open");
    const subscription: SubscriptionSnapshot = {
      id: stripeId("sub"),
      customerId: session.customerId!,
      status: "active",
      itemId: stripeId("si"),
      priceId: session.priceId,
      itemCount: 1,
      currentPeriodStart: start,
      currentPeriodEnd: new Date(start.getTime() + 30 * DAY),
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      endedAt: null,
      latestInvoiceId: null,
      scheduledChange: null,
      scheduleId: null,
      pendingUpdate: false,
      livemode: this.livemode,
    };
    this.subscriptions.set(subscription.id, subscription);
    const amount = this.prices.get(session.priceId)?.unitAmount ?? 0;
    const invoice = this.invoice(subscription, "subscription_create", [
      { priceId: session.priceId, proration: false, amount },
    ]);
    session.status = "complete";
    session.subscriptionId = subscription.id;
    return { subscriptionId: subscription.id, invoiceId: invoice.id };
  }

  /**
   * A new billing period starts and its invoice is paid. A scheduled change
   * takes effect (the schedule stays attached for its final phase); a schedule
   * already in its final phase completes and releases the subscription.
   */
  renew(subscriptionId: string): string {
    const subscription = this.subscriptions.get(subscriptionId)!;
    if (subscription.scheduledChange?.priceId) {
      subscription.priceId = subscription.scheduledChange.priceId;
      subscription.scheduledChange = null;
    } else if (subscription.scheduleId) {
      subscription.scheduleId = null;
    }
    subscription.currentPeriodStart = subscription.currentPeriodEnd;
    subscription.currentPeriodEnd = new Date(subscription.currentPeriodEnd!.getTime() + 30 * DAY);
    const amount = this.prices.get(subscription.priceId!)?.unitAmount ?? 0;
    return this.invoice(subscription, "subscription_cycle", [
      { priceId: subscription.priceId, proration: false, amount },
    ]).id;
  }

  /** The customer pays the open invoice of a pending upgrade: the change applies. */
  payPendingUpgrade(subscriptionId: string): string {
    const pending = this.pendingUpdates.get(subscriptionId);
    if (!pending) throw new Error("no pending update");
    const subscription = this.subscriptions.get(subscriptionId)!;
    subscription.priceId = pending.priceId;
    subscription.pendingUpdate = false;
    this.invoices.get(pending.invoiceId)!.status = "paid";
    this.pendingUpdates.delete(subscriptionId);
    return pending.invoiceId;
  }

  /** The period ends and the subscription is deleted. */
  endSubscription(subscriptionId: string): void {
    const subscription = this.subscriptions.get(subscriptionId)!;
    subscription.status = "canceled";
    subscription.endedAt = subscription.currentPeriodEnd;
  }

  /** A renewal payment fails: invoice stays open, subscription becomes past_due. */
  failRenewal(subscriptionId: string): string {
    const subscription = this.subscriptions.get(subscriptionId)!;
    subscription.currentPeriodStart = subscription.currentPeriodEnd;
    subscription.currentPeriodEnd = new Date(subscription.currentPeriodEnd!.getTime() + 30 * DAY);
    subscription.status = "past_due";
    const amount = this.prices.get(subscription.priceId!)?.unitAmount ?? 0;
    return this.invoice(
      subscription,
      "subscription_cycle",
      [{ priceId: subscription.priceId, proration: false, amount }],
      "open",
    ).id;
  }
}

export function billingEvent(type: string, objectId: string, extra: Partial<BillingEvent> = {}): BillingEvent {
  return { id: stripeId("evt"), type, livemode: false, objectId, checkout: null, scheduleSubscriptionId: null, ...extra };
}
