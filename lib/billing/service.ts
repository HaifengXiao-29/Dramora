import "server-only";

import { track } from "@/lib/analytics";
import { getStripeSettings, type StripeSettings } from "@/lib/billing/config";
import { decideInvoiceCredits } from "@/lib/billing/credit-policy";
import { BillingError, UnknownPriceError } from "@/lib/billing/errors";
import type { BillingGateway, SubscriptionSnapshot } from "@/lib/billing/gateway";
import {
  parsePaidPlanKey,
  resolvePaidPlan,
  resolvePlanByPriceId,
  type ResolvedPlan,
} from "@/lib/billing/plans";
import {
  createBillingRepository,
  type BillingOperation,
  type BillingRepository,
} from "@/lib/billing/repository";
import { createStripeGateway } from "@/lib/billing/stripe";
import {
  BLOCKING_STATUSES,
  CHANGEABLE_STATUSES,
  isSubscriptionStatus,
  type SubscriptionStatus,
} from "@/lib/billing/types";
import { BILLING_CURRENCY, planRank, type PaidPlanId } from "@/lib/config/plans";
import { isCreditError } from "@/lib/credits/errors";
import { grantCredits } from "@/lib/credits/service";
import { getAppUrl } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Billing service — orchestrates Stripe ↔ local subscription state ↔ credits.
 *
 *   Stripe ─▶ webhook / server action ─▶ billing service ─▶ subscriptions table
 *                                                       └─▶ credit service ─▶ ledger
 *
 * Stripe is authoritative for subscription state: every sync re-fetches the
 * subscription from Stripe instead of trusting an event payload, so delivery
 * order does not matter. Credits are granted only from paid invoices, through
 * the existing credit service, with deterministic references
 * (lib/billing/credit-policy.ts) — this service never touches balances.
 *
 * Plan changes happen here, never in the Billing Portal (whose plan switching
 * is disabled): the portal can only schedule downgrades between prices of the
 * same product, and our plans are separate products, so portal downgrades
 * would be immediate and refunded to the customer's balance.
 *   upgrade   → price changes now; the prorated difference is invoiced and the
 *               change applies only once that invoice is paid
 *   downgrade → a subscription schedule switches the price at period end
 *               (no proration, no refund, current plan and credits kept)
 *
 * Cancellation is also done here (at period end, after the user confirms in
 * the app), so a scheduled downgrade is never dropped behind the user's back.
 *
 * Every user-triggered operation that calls Stripe first starts a per-user
 * operation in the database: a cooldown (Stripe's rate limit is account-wide)
 * and, for operations that change Stripe state, a lease lock held until they
 * finish — so two of them can never interleave and act on stale state.
 *
 * Stripe mode: stored customers and subscriptions of the other mode (e.g. test
 * data in a database now used with live keys) are ignored — they don't block
 * a checkout or serve the user. A customer mapping of the other mode is
 * replaced only when that is safe, and fails closed otherwise
 * (billing.customer_mode_conflict, nothing created in Stripe): a test key
 * never takes over a live customer (a Preview sharing the production
 * database must not cut off paying users), and a live key never takes over a
 * test customer that still has a running subscription.
 */

export type BillingUser = { id: string; email: string | null };

export type BillingDeps = {
  gateway: BillingGateway;
  repo: BillingRepository;
  grantCredits: typeof grantCredits;
  settings: () => StripeSettings | null;
  appUrl: () => string;
  now: () => Date;
  /** Cooldown overrides in seconds (tests); defaults to OPERATION_LIMITS. */
  rateLimits?: Partial<Record<BillingOperation, number>>;
};

export type SyncResult =
  | { outcome: "synced"; userId: string; planKey: string | null; status: string }
  | { outcome: "ignored"; reason: string };

export type PlanChangeResult = (
  | { kind: "upgraded"; plan: ResolvedPlan }
  | { kind: "payment_required"; plan: ResolvedPlan; invoiceUrl: string | null }
  | { kind: "scheduled"; plan: ResolvedPlan; effectiveAt: Date | null }
) & {
  /** A previously scheduled downgrade that this change replaced. */
  replacedScheduledPlan: PaidPlanId | null;
};

/**
 * Per user and operation: minimum seconds between operations, and how long an
 * operation that changes Stripe state may hold its lock (0 = no lock).
 * "subscription" covers every change to an existing subscription (plan
 * changes, keeping the current plan, cancel, resume): they exclude each other.
 */
export const OPERATION_LIMITS: Record<BillingOperation, { cooldownSeconds: number; leaseSeconds: number }> = {
  checkout: { cooldownSeconds: 5, leaseSeconds: 180 },
  subscription: { cooldownSeconds: 3, leaseSeconds: 180 },
  checkout_sync: { cooldownSeconds: 10, leaseSeconds: 0 },
  portal: { cooldownSeconds: 5, leaseSeconds: 0 },
  refresh: { cooldownSeconds: 30, leaseSeconds: 0 },
};

/**
 * A locked operation must issue its first Stripe write within this time, so
 * that write (≤ 3 attempts × 15 s) finishes well inside the 180 s lease.
 */
const WRITE_DEADLINE_MS = 60 * 1000;

/** How long a validated price / portal configuration is trusted before re-checking. */
const STRIPE_CONFIG_CHECK_TTL_MS = 10 * 60 * 1000;

export function createBillingService(deps: BillingDeps) {
  const { gateway, repo } = deps;
  const validatedPrices = new Map<string, number>();
  const validatedPortals = new Map<string, number>();

  function begin(userId: string, operation: BillingOperation): Promise<boolean> {
    const limits = OPERATION_LIMITS[operation];
    const cooldown = deps.rateLimits?.[operation] ?? limits.cooldownSeconds;
    return repo.beginOperation(userId, operation, cooldown, limits.leaseSeconds);
  }

  /**
   * Runs `fn` as the user's only operation of this kind. `beforeWrite` must be
   * called right before the first Stripe write: it aborts if the lock might
   * expire before that write completes.
   */
  async function runExclusive<T>(
    userId: string,
    operation: "checkout" | "subscription",
    fn: (beforeWrite: () => void) => Promise<T>,
  ): Promise<T> {
    if (!(await begin(userId, operation))) throw new BillingError("RATE_LIMITED");
    const startedAt = deps.now().getTime();
    const beforeWrite = () => {
      if (deps.now().getTime() - startedAt > WRITE_DEADLINE_MS) {
        logger.warn("billing.operation_deadline_exceeded", { userId, operation });
        throw new BillingError("BILLING_OPERATION_FAILED");
      }
    };
    try {
      return await fn(beforeWrite);
    } finally {
      await repo.endOperation(userId, operation).catch((error: unknown) => {
        logger.error("billing.operation_release_failed", { userId, operation, error });
      });
    }
  }

  function requireSettings(): StripeSettings {
    const settings = deps.settings();
    if (!settings) throw new BillingError("BILLING_NOT_CONFIGURED");
    return settings;
  }

  /** Checks the configured price is the plan's monthly USD price in this Stripe mode. */
  async function assertPriceMatchesPlan(plan: ResolvedPlan, settings: StripeSettings) {
    const cachedUntil = validatedPrices.get(plan.priceId);
    if (cachedUntil && cachedUntil > deps.now().getTime()) return;

    let price;
    try {
      price = await gateway.retrievePrice(plan.priceId);
    } catch (error) {
      logger.error("billing.price_lookup_failed", { plan: plan.key, priceId: plan.priceId, error });
      throw new BillingError("PLAN_UNAVAILABLE", { cause: error });
    }

    const problems = [
      !price.active && "inactive",
      price.type !== "recurring" && `type ${price.type}`,
      price.recurringInterval !== "month" && `interval ${price.recurringInterval}`,
      price.recurringIntervalCount !== 1 && `interval_count ${price.recurringIntervalCount}`,
      price.currency !== BILLING_CURRENCY && `currency ${price.currency}`,
      price.unitAmount !== plan.monthlyPriceUsd * 100 && `amount ${price.unitAmount}`,
      price.livemode !== (settings.mode === "live") && `livemode ${price.livemode}`,
    ].filter(Boolean);

    if (problems.length > 0) {
      logger.error("billing.price_misconfigured", { plan: plan.key, priceId: plan.priceId, problems });
      throw new BillingError("PLAN_UNAVAILABLE");
    }
    validatedPrices.set(plan.priceId, deps.now().getTime() + STRIPE_CONFIG_CHECK_TTL_MS);
  }

  /**
   * The portal must not offer what the credit policy forbids: plan switching
   * (immediate, refunded downgrades) or immediate cancellation with refunds.
   */
  async function assertPortalConfiguration(settings: StripeSettings) {
    const id = settings.portalConfigurationId;
    const cachedUntil = validatedPortals.get(id);
    if (cachedUntil && cachedUntil > deps.now().getTime()) return;

    let configuration;
    try {
      configuration = await gateway.retrievePortalConfiguration(id);
    } catch (error) {
      logger.error("billing.portal_config_lookup_failed", { configurationId: id, error });
      throw new BillingError("BILLING_NOT_CONFIGURED", { cause: error });
    }

    const problems = [
      !configuration.active && "inactive",
      configuration.livemode !== (settings.mode === "live") && `livemode ${configuration.livemode}`,
      configuration.subscriptionUpdateEnabled && "plan switching enabled",
      configuration.subscriptionCancelEnabled &&
        configuration.subscriptionCancelMode !== "at_period_end" &&
        `cancel mode ${configuration.subscriptionCancelMode}`,
    ].filter(Boolean);

    if (problems.length > 0) {
      logger.error("billing.portal_misconfigured", { configurationId: id, problems });
      throw new BillingError("BILLING_NOT_CONFIGURED");
    }
    validatedPortals.set(id, deps.now().getTime() + STRIPE_CONFIG_CHECK_TTL_MS);
  }

  /** Refuses to replace the user's customer mapping of the other Stripe mode. */
  function customerModeConflict(
    user: BillingUser,
    settings: StripeSettings,
    conflict: { customerId: string | null; reason: string },
  ): BillingError {
    logger.error("billing.customer_mode_conflict", {
      userId: user.id,
      mode: settings.mode,
      mappedCustomerId: conflict.customerId,
      reason: conflict.reason,
    });
    return new BillingError("BILLING_NOT_CONFIGURED");
  }

  /**
   * The user's canonical Stripe customer in the current mode, creating it if
   * needed. Race-safe: concurrent calls share a Stripe idempotency key (same
   * customer) and the unique user_id mapping decides the winner; any stray
   * duplicate is deleted. A stored customer of the other Stripe mode is
   * replaced only where the database allows it (a test-mode customer with
   * nothing running, replaced by a live one); otherwise this fails closed
   * before anything is created in Stripe.
   */
  async function getOrCreateStripeCustomer(
    user: BillingUser,
    settings: StripeSettings = requireSettings(),
  ): Promise<string> {
    const livemode = settings.mode === "live";
    const existing = await repo.findCustomerIdForUser(user.id, livemode);
    if (existing) return existing;

    // Only a mapping of the other mode (or none) is left: check it may be
    // replaced before creating a customer that could never be used.
    const conflict = await repo.findCustomerModeConflict(user.id, livemode);
    if (conflict) throw customerModeConflict(user, settings, conflict);

    // The customer is created with the current key, so it is in this mode.
    const created = await gateway.createCustomer({
      userId: user.id,
      email: user.email,
      idempotencyKey: `customer-create:${user.id}`,
    });
    const saved = await repo.saveCustomer(user.id, created.id, livemode);
    if (saved.outcome === "conflict") {
      // The other deployment changed the mapping meanwhile; the database
      // refused. The new customer stays unused in Stripe (not deleted: a retry
      // with the same idempotency key would get the deleted customer back).
      throw customerModeConflict(user, settings, { customerId: saved.previousCustomerId, reason: "save_refused" });
    }
    if (saved.outcome === "replaced") {
      logger.warn("billing.customer_mode_replaced", {
        userId: user.id,
        previousCustomerId: saved.previousCustomerId,
        mode: settings.mode,
      });
    }

    const canonical = await repo.findCustomerIdForUser(user.id, livemode);
    if (!canonical) throw new Error("customer mapping missing after insert");

    if (canonical !== created.id) {
      logger.warn("billing.duplicate_customer_discarded", { userId: user.id, discarded: created.id });
      await gateway.deleteCustomer(created.id).catch((error: unknown) => {
        logger.error("billing.duplicate_customer_delete_failed", { customerId: created.id, error });
      });
    }
    return canonical;
  }

  /**
   * The user a subscription belongs to: the owner of its customer mapping or,
   * when the customer is no longer mapped (its mapping was replaced), the
   * stored owner of this already known subscription — so a paying
   * subscriber's events are never dropped as "unmapped". Null for a
   * subscription of a customer this app never knew.
   */
  async function findSubscriptionOwner(snapshot: SubscriptionSnapshot): Promise<string | null> {
    const mapped = await repo.findUserIdForCustomer(snapshot.customerId);
    if (mapped) return mapped;
    const owner = await repo.findUserIdForSubscription(snapshot.id, snapshot.customerId);
    if (owner) {
      logger.warn("billing.unmapped_customer_subscription", {
        userId: owner,
        subscriptionId: snapshot.id,
        customerId: snapshot.customerId,
      });
    }
    return owner;
  }

  /** Writes Stripe's current state for one subscription into the database. */
  async function writeSnapshot(snapshot: SubscriptionSnapshot, fetchedAt: Date): Promise<SyncResult> {
    const userId = await findSubscriptionOwner(snapshot);
    if (!userId) return { outcome: "ignored", reason: `unmapped customer ${snapshot.customerId}` };

    if (!isSubscriptionStatus(snapshot.status)) {
      throw new Error(`unsupported subscription status ${snapshot.status}`);
    }

    const plan = resolvePlanByPriceId(snapshot.priceId);
    const scheduledPlan = snapshot.scheduledChange ? resolvePlanByPriceId(snapshot.scheduledChange.priceId) : null;

    const result = await repo.upsertSubscription({
      userId,
      stripeCustomerId: snapshot.customerId,
      stripeSubscriptionId: snapshot.id,
      stripeSubscriptionItemId: snapshot.itemId,
      stripePriceId: snapshot.priceId,
      planKey: plan?.key ?? null,
      status: snapshot.status,
      currentPeriodStart: snapshot.currentPeriodStart,
      currentPeriodEnd: snapshot.currentPeriodEnd,
      cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
      cancelAt: snapshot.cancelAt,
      canceledAt: snapshot.canceledAt,
      endedAt: snapshot.endedAt,
      scheduledPlanKey: scheduledPlan && scheduledPlan.key !== plan?.key ? scheduledPlan.key : null,
      scheduledChangeAt: scheduledPlan && scheduledPlan.key !== plan?.key ? snapshot.scheduledChange!.at : null,
      syncedAt: fetchedAt,
      livemode: snapshot.livemode,
    });

    logger.info("billing.subscription_synced", {
      userId,
      subscriptionId: snapshot.id,
      status: snapshot.status,
      plan: plan?.key ?? null,
      written: result.written,
    });

    // Checkout guards prevent a second subscription, but not one created in
    // the Stripe Dashboard or a payment racing an expiring session. Both would
    // be billed and credited: support must cancel/refund one.
    if (result.blockingSubscriptionIds && result.blockingSubscriptionIds.length > 1) {
      logger.warn("billing.multiple_active_subscriptions", {
        userId,
        subscriptionIds: result.blockingSubscriptionIds,
      });
    }

    // State is saved either way; an unknown price is a configuration problem
    // that must be investigated (the webhook is retried, no credits granted).
    if (!plan && snapshot.priceId) throw new UnknownPriceError(snapshot.priceId, `subscription ${snapshot.id}`);
    if (snapshot.itemCount !== 1) {
      logger.warn("billing.unexpected_item_count", { subscriptionId: snapshot.id, items: snapshot.itemCount });
    }

    return { outcome: "synced", userId, planKey: plan?.key ?? null, status: snapshot.status };
  }

  /** Re-fetches a subscription from Stripe and stores it (Stripe is authoritative). */
  async function syncSubscription(subscriptionId: string): Promise<SyncResult> {
    const fetchedAt = deps.now();
    const snapshot = await gateway.retrieveSubscription(subscriptionId);
    return writeSnapshot(snapshot, fetchedAt);
  }

  /** invoice.paid: sync the subscription, then grant credits per the policy. */
  async function handleInvoicePaid(invoiceId: string): Promise<string> {
    const invoice = await gateway.retrieveInvoice(invoiceId);
    if (!invoice.subscriptionId) return "ignored: not a subscription invoice";

    const fetchedAt = deps.now();
    const subscription = await gateway.retrieveSubscription(invoice.subscriptionId);
    const sync = await writeSnapshot(subscription, fetchedAt).catch((error: unknown) => {
      // Credits are decided from the invoice's own prices below; a subscription
      // that now has an unknown price must not block a valid invoice grant.
      if (error instanceof UnknownPriceError) return null;
      throw error;
    });
    if (sync?.outcome === "ignored") return `ignored: ${sync.reason}`;

    const userId = sync?.userId ?? (await findSubscriptionOwner(subscription));
    if (!userId) return `ignored: unmapped customer ${subscription.customerId}`;

    const decision = decideInvoiceCredits(invoice, resolvePlanByPriceId, subscription.priceId);
    if (decision.kind === "none") return `no credits: ${decision.reason}`;

    try {
      const result = await deps.grantCredits({
        userId,
        amount: decision.amount,
        type: "subscription_grant",
        referenceId: decision.referenceId,
        description: decision.description,
        metadata: {
          source: "stripe",
          stripe_invoice_id: invoice.id,
          stripe_subscription_id: invoice.subscriptionId,
          billing_reason: invoice.billingReason,
          plan: decision.kind === "monthly" ? decision.plan.key : decision.to.key,
          ...(decision.kind === "upgrade" ? { previous_plan: decision.from.key } : {}),
        },
      });
      // Funnel "paid": the subscription's first invoice is paid. Counted only
      // when this grant is applied for the first time (deterministic
      // reference), so webhook retries and refreshes never count it twice.
      if (result.applied && decision.kind === "monthly" && invoice.billingReason === "subscription_create") {
        await track("subscription_paid", { userId, properties: { plan: decision.plan.key } });
      }
      return `${decision.kind} credits ${result.applied ? "granted" : "already granted"}: ${decision.amount}`;
    } catch (error) {
      // Same reference already used with a different amount (e.g. the
      // allowance was reconfigured between retries): the invoice WAS granted.
      if (isCreditError(error) && error.code === "CREDIT_TRANSACTION_ALREADY_EXISTS") {
        logger.warn("billing.invoice_credits_conflict", { invoiceId, referenceId: decision.referenceId });
        return `${decision.kind} credits already granted (different amount)`;
      }
      throw error;
    }
  }

  /** invoice.payment_failed: sync the subscription's status. Never grants or removes credits. */
  async function handleInvoicePaymentFailed(invoiceId: string): Promise<string> {
    const invoice = await gateway.retrieveInvoice(invoiceId);
    if (!invoice.subscriptionId) return "ignored: not a subscription invoice";
    const sync = await syncSubscription(invoice.subscriptionId);
    if (sync.outcome !== "synced") return `ignored: ${sync.reason}`;
    logger.warn("billing.payment_failed", {
      userId: sync.userId,
      invoiceId,
      subscriptionId: invoice.subscriptionId,
      billingReason: invoice.billingReason,
      status: sync.status,
    });
    return `payment failed; status ${sync.status}`;
  }

  /** Server-side checkout: the browser supplies only a plan key. Returns the Checkout URL. */
  async function createCheckoutSession(user: BillingUser, planInput: unknown): Promise<string> {
    const planKey = parsePaidPlanKey(planInput);
    if (!planKey) throw new BillingError("INVALID_PLAN");

    const settings = requireSettings();
    const plan = resolvePaidPlan(planKey);
    if (!plan) {
      logger.error("billing.price_not_configured", { plan: planKey });
      throw new BillingError("PLAN_UNAVAILABLE");
    }
    await assertPriceMatchesPlan(plan, settings);

    const livemode = settings.mode === "live";
    if (await repo.findBlockingSubscription(user.id, livemode)) throw new BillingError("ALREADY_SUBSCRIBED");

    // One checkout at a time per user, so overlapping requests (two tabs,
    // double submits) can't each create a payable session.
    return runExclusive(user.id, "checkout", async (beforeWrite) => {
      beforeWrite();
      const customerId = await getOrCreateStripeCustomer(user, settings);

      // Local state may lag: ask Stripe (authoritative) before allowing a
      // second subscription, and sync whatever it reports. Timestamped before
      // the read, so this (possibly slow) list can never overwrite a newer
      // webhook sync that ran meanwhile.
      const fetchedAt = deps.now();
      const remote = await gateway.listSubscriptions(customerId);
      for (const snapshot of remote) {
        await writeSnapshot(snapshot, fetchedAt).catch((error: unknown) => {
          logger.warn("billing.checkout_presync_failed", { subscriptionId: snapshot.id, error });
        });
      }
      if (remote.some((s) => (BLOCKING_STATUSES as readonly string[]).includes(s.status))) {
        throw new BillingError("ALREADY_SUBSCRIBED");
      }

      // Only one payable Checkout Session per customer at a time (throws if an
      // old one can't be expired).
      beforeWrite();
      await gateway.expireOpenCheckoutSessions(customerId);

      const appUrl = deps.appUrl();
      const session = await gateway.createCheckoutSession({
        customerId,
        priceId: plan.priceId,
        userId: user.id,
        planKey,
        successUrl: `${appUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${appUrl}/billing/cancel`,
      });
      logger.info("billing.checkout_created", { userId: user.id, plan: planKey, sessionId: session.id });
      await track("checkout_started", { userId: user.id, properties: { plan: planKey } });
      return session.url;
    });
  }

  /**
   * The user's blocking subscription, re-read from Stripe and checked to
   * belong to the user's own customer. Stripe — not the local row — decides
   * what a plan change or cancellation may do. Call only while holding the
   * "subscription" lock.
   *
   * With `clearPendingUpdate`, an unpaid pending upgrade is canceled first by
   * voiding its invoice (or, if it was just paid, picked up by the re-read),
   * so the decision is made on a price that can no longer change underneath.
   */
  async function loadOwnSubscription(
    user: BillingUser,
    settings: StripeSettings,
    options: { clearPendingUpdate?: boolean; beforeWrite?: () => void } = {},
  ): Promise<SubscriptionSnapshot> {
    const livemode = settings.mode === "live";
    const [local, customerId] = await Promise.all([
      repo.findBlockingSubscription(user.id, livemode),
      repo.findCustomerIdForUser(user.id, livemode),
    ]);
    if (!local || !customerId) throw new BillingError("NO_SUBSCRIPTION");

    const read = async () => {
      const fetchedAt = deps.now();
      const snapshot = await gateway.retrieveSubscription(local.stripeSubscriptionId);
      if (snapshot.customerId !== customerId) {
        logger.error("billing.subscription_customer_mismatch", { userId: user.id, subscriptionId: snapshot.id });
        throw new BillingError("NO_SUBSCRIPTION");
      }
      await writeSnapshot(snapshot, fetchedAt).catch((error: unknown) => {
        if (!(error instanceof UnknownPriceError)) throw error;
      });
      return snapshot;
    };

    let subscription = await read();
    if (options.clearPendingUpdate && subscription.pendingUpdate) {
      options.beforeWrite?.();
      if (subscription.latestInvoiceId) {
        await gateway.voidInvoice(subscription.latestInvoiceId).catch((error: unknown) => {
          // Typically: it was paid a moment ago. The re-read below shows the result.
          logger.info("billing.pending_update_void_skipped", { subscriptionId: subscription.id, error });
        });
      }
      subscription = await read();
      if (subscription.pendingUpdate) throw new BillingError("SUBSCRIPTION_NOT_CHANGEABLE");
      logger.info("billing.pending_update_cleared", { userId: user.id, subscriptionId: subscription.id });
    }
    return subscription;
  }

  async function resyncAfterChange(subscriptionId: string) {
    // Webhooks sync too; this just makes the page current right away.
    await syncSubscription(subscriptionId).catch((error: unknown) => {
      logger.warn("billing.post_change_sync_failed", { subscriptionId, error });
    });
  }

  /** The plan a schedule would switch to, if a downgrade is scheduled. */
  function scheduledPlanOf(subscription: SubscriptionSnapshot): PaidPlanId | null {
    return subscription.scheduledChange ? resolvePlanByPriceId(subscription.scheduledChange.priceId)?.key ?? null : null;
  }

  /**
   * Changes the user's plan. The browser supplies only a plan key.
   * Upgrades apply now (once the prorated invoice is paid); downgrades are
   * scheduled for the end of the current period. Either replaces a
   * previously scheduled downgrade (the confirmation dialog says so).
   */
  async function changePlan(user: BillingUser, planInput: unknown): Promise<PlanChangeResult> {
    const planKey = parsePaidPlanKey(planInput);
    if (!planKey) throw new BillingError("INVALID_PLAN");
    const settings = requireSettings();
    const target = resolvePaidPlan(planKey);
    if (!target) {
      logger.error("billing.price_not_configured", { plan: planKey });
      throw new BillingError("PLAN_UNAVAILABLE");
    }
    const local = await repo.findBlockingSubscription(user.id, settings.mode === "live");
    if (!local) throw new BillingError("NO_SUBSCRIPTION");
    if (local.planKey === target.key) throw new BillingError("INVALID_PLAN");

    return runExclusive(user.id, "subscription", async (beforeWrite) => {
      const subscription = await loadOwnSubscription(user, settings, { clearPendingUpdate: true, beforeWrite });
      const current = resolvePlanByPriceId(subscription.priceId);
      const changeable =
        current !== null &&
        subscription.itemId !== null &&
        subscription.itemCount === 1 &&
        CHANGEABLE_STATUSES.includes(subscription.status as SubscriptionStatus) &&
        !subscription.cancelAtPeriodEnd &&
        subscription.cancelAt === null;
      if (!changeable || !current || !subscription.itemId) throw new BillingError("SUBSCRIPTION_NOT_CHANGEABLE");
      if (current.key === target.key) throw new BillingError("INVALID_PLAN");
      await assertPriceMatchesPlan(target, settings);

      // This change replaces any scheduled one (and an attached schedule would
      // otherwise override a direct update at its next phase).
      const replacedScheduledPlan = scheduledPlanOf(subscription);
      beforeWrite();
      if (subscription.scheduleId) await gateway.releaseSchedule(subscription.scheduleId);

      if (planRank(target.key) > planRank(current.key)) {
        const result = await gateway.changeSubscriptionPriceNow({
          subscriptionId: subscription.id,
          itemId: subscription.itemId,
          priceId: target.priceId,
        });
        await resyncAfterChange(subscription.id);
        logger.info("billing.plan_upgrade", { userId: user.id, from: current.key, to: target.key, result: result.status });
        return result.status === "applied"
          ? { kind: "upgraded", plan: target, replacedScheduledPlan }
          : { kind: "payment_required", plan: target, invoiceUrl: result.invoiceUrl, replacedScheduledPlan };
      }

      await gateway.schedulePriceChangeAtPeriodEnd({ subscriptionId: subscription.id, priceId: target.priceId });
      await resyncAfterChange(subscription.id);
      logger.info("billing.plan_downgrade_scheduled", { userId: user.id, from: current.key, to: target.key });
      return { kind: "scheduled", plan: target, effectiveAt: subscription.currentPeriodEnd, replacedScheduledPlan };
    });
  }

  /** Drops a scheduled downgrade: the user stays on their current plan. */
  async function cancelScheduledChange(user: BillingUser): Promise<void> {
    const settings = requireSettings();
    if (!(await repo.findBlockingSubscription(user.id, settings.mode === "live"))) {
      throw new BillingError("NO_SUBSCRIPTION");
    }

    await runExclusive(user.id, "subscription", async (beforeWrite) => {
      const subscription = await loadOwnSubscription(user, settings);
      if (!subscription.scheduleId) return;
      beforeWrite();
      await gateway.releaseSchedule(subscription.scheduleId);
      await resyncAfterChange(subscription.id);
      logger.info("billing.scheduled_change_canceled", { userId: user.id, subscriptionId: subscription.id });
    });
  }

  /**
   * Cancels at the end of the current period, after the user confirmed in the
   * app. Removes any scheduled plan change and any unpaid pending upgrade.
   * The user keeps their plan and credits until the period ends.
   */
  async function cancelSubscription(user: BillingUser): Promise<{ endsAt: Date | null }> {
    const settings = requireSettings();
    if (!(await repo.findBlockingSubscription(user.id, settings.mode === "live"))) {
      throw new BillingError("NO_SUBSCRIPTION");
    }

    return runExclusive(user.id, "subscription", async (beforeWrite) => {
      const subscription = await loadOwnSubscription(user, settings, { clearPendingUpdate: true, beforeWrite });
      const cancelable = ["trialing", "active", "past_due", "unpaid"].includes(subscription.status);
      if (!cancelable) throw new BillingError("SUBSCRIPTION_NOT_CHANGEABLE");
      if (subscription.cancelAtPeriodEnd || subscription.cancelAt) {
        return { endsAt: subscription.cancelAt ?? subscription.currentPeriodEnd };
      }

      beforeWrite();
      if (subscription.scheduleId) await gateway.releaseSchedule(subscription.scheduleId);
      await gateway.cancelAtPeriodEnd(subscription.id);
      await resyncAfterChange(subscription.id);
      logger.info("billing.subscription_cancel_scheduled", { userId: user.id, subscriptionId: subscription.id });
      return { endsAt: subscription.currentPeriodEnd };
    });
  }

  /** Undoes a scheduled cancellation (made here or in the Billing Portal). */
  async function resumeSubscription(user: BillingUser): Promise<void> {
    const settings = requireSettings();
    if (!(await repo.findBlockingSubscription(user.id, settings.mode === "live"))) {
      throw new BillingError("NO_SUBSCRIPTION");
    }

    await runExclusive(user.id, "subscription", async (beforeWrite) => {
      const subscription = await loadOwnSubscription(user, settings);
      if (!subscription.cancelAtPeriodEnd && !subscription.cancelAt) return;
      if (!CHANGEABLE_STATUSES.includes(subscription.status as SubscriptionStatus)) {
        throw new BillingError("SUBSCRIPTION_NOT_CHANGEABLE");
      }
      beforeWrite();
      await gateway.resumeSubscription(
        subscription.id,
        subscription.cancelAtPeriodEnd ? "cancel_at_period_end" : "cancel_at",
      );
      await resyncAfterChange(subscription.id);
      logger.info("billing.subscription_resumed", { userId: user.id, subscriptionId: subscription.id });
    });
  }

  /** Billing Portal (payment methods, billing details, invoices) for the user's own customer. */
  async function createBillingPortalSession(user: BillingUser): Promise<string> {
    const settings = requireSettings();
    const customerId = await repo.findCustomerIdForUser(user.id, settings.mode === "live");
    if (!customerId) throw new BillingError("NO_BILLING_ACCOUNT");
    if (!(await begin(user.id, "portal"))) throw new BillingError("RATE_LIMITED");
    await assertPortalConfiguration(settings);

    const session = await gateway.createPortalSession({
      customerId,
      returnUrl: `${deps.appUrl()}/dashboard/billing`,
      configurationId: settings.portalConfigurationId,
    });
    logger.info("billing.portal_created", { userId: user.id });
    return session.url;
  }

  /**
   * After Checkout redirects back: sync the session's subscription if — and
   * only if — the session belongs to this user's customer and is complete.
   * Never grants credits. Rate-limited; returns the session's status, or null
   * when nothing was checked.
   */
  async function syncCheckoutSession(user: BillingUser, sessionId: string): Promise<string | null> {
    const settings = deps.settings();
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId) || !settings) return null;
    const livemode = settings.mode === "live";
    const customerId = await repo.findCustomerIdForUser(user.id, livemode);
    if (!customerId) return null;
    // Already synchronized (webhook or an earlier visit): nothing to ask Stripe.
    if (await repo.findBlockingSubscription(user.id, livemode)) return null;
    if (!(await begin(user.id, "checkout_sync"))) return null;

    const session = await gateway.retrieveCheckoutSession(sessionId);
    if (session.customerId !== customerId) {
      logger.warn("billing.checkout_session_mismatch", { userId: user.id, sessionId });
      return null;
    }
    if (session.status === "complete" && session.subscriptionId) await syncSubscription(session.subscriptionId);
    return session.status;
  }

  /**
   * Recovery: re-sync all of the user's subscriptions from Stripe and re-apply
   * credit grants for their latest paid invoices (idempotent by reference, so
   * this can never double-grant). Rate-limited per user.
   */
  async function refreshFromStripe(user: BillingUser): Promise<"refreshed" | "too_soon" | "no_account"> {
    const settings = requireSettings();
    const customerId = await repo.findCustomerIdForUser(user.id, settings.mode === "live");
    if (!customerId) return "no_account";
    if (!(await begin(user.id, "refresh"))) return "too_soon";

    const fetchedAt = deps.now();
    const subscriptions = await gateway.listSubscriptions(customerId);
    for (const snapshot of subscriptions) {
      await writeSnapshot(snapshot, fetchedAt).catch((error: unknown) => {
        logger.error("billing.refresh_sync_failed", { subscriptionId: snapshot.id, error });
      });
      if (snapshot.latestInvoiceId) {
        await handleInvoicePaid(snapshot.latestInvoiceId).catch((error: unknown) => {
          logger.error("billing.refresh_invoice_failed", { invoiceId: snapshot.latestInvoiceId, error });
        });
      }
    }
    logger.info("billing.refreshed", { userId: user.id, subscriptions: subscriptions.length });
    return "refreshed";
  }

  return {
    getOrCreateStripeCustomer,
    syncSubscription,
    handleInvoicePaid,
    handleInvoicePaymentFailed,
    createCheckoutSession,
    createBillingPortalSession,
    changePlan,
    cancelScheduledChange,
    cancelSubscription,
    resumeSubscription,
    syncCheckoutSession,
    refreshFromStripe,
  };
}

export type BillingService = ReturnType<typeof createBillingService>;

let defaultService: BillingService | null = null;

/** The production service: real Stripe gateway, service-role DB, credit service. */
export function getBillingService(): BillingService {
  if (!defaultService) {
    defaultService = createBillingService({
      gateway: createStripeGateway(),
      repo: createBillingRepository(createAdminClient()),
      grantCredits,
      settings: getStripeSettings,
      appUrl: getAppUrl,
      now: () => new Date(),
    });
  }
  return defaultService;
}
