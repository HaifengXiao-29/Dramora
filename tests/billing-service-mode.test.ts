/**
 * Billing service: Stripe test/live separation of stored state, and the
 * reliability/observability fixes of Milestone 9 — with the Stripe simulator
 * and an in-memory repository that models the database semantics of
 * supabase/migrations/20261009130000_billing_mode.sql and
 * 20261009131000_billing_mode_conflict.sql (the real database is covered by
 * tests/integration/billing.integration.test.ts and
 * scripts/db/billing-mode-test.sql).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import type { StripeMode } from "@/lib/billing/config";
import type {
  BillingRepository,
  CustomerModeConflict,
  SaveCustomerResult,
  SubscriptionWrite,
  SubscriptionWriteResult,
} from "@/lib/billing/repository";
import { createBillingService } from "@/lib/billing/service";
import { BLOCKING_STATUSES } from "@/lib/billing/types";
import { logger } from "@/lib/logger";

import { FakeStripe, stripeId } from "./support/fake-stripe";

const USER = { id: "user-1", email: "a@example.com" };
const PRICE = { creator: "price_ModeCreator1", pro: "price_ModePro1", studio: "price_ModeStudio1" };

type CustomerRow = { userId: string; customerId: string; livemode: boolean | null };
/** Stored rows may be of unknown mode (null), unlike a write. */
type SubscriptionRow = Omit<SubscriptionWrite, "livemode"> & { livemode: boolean | null; createdAt: number };

const sameMode = (stored: boolean | null, livemode: boolean) => stored === null || stored === livemode;

function memoryRepo() {
  const customers = new Map<string, CustomerRow>();
  const subscriptions = new Map<string, SubscriptionRow>();
  let created = 0;

  const blockingIds = (userId: string, livemode: boolean) =>
    [...subscriptions.values()]
      .filter((s) => s.userId === userId && BLOCKING_STATUSES.includes(s.status) && sameMode(s.livemode, livemode))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => s.stripeSubscriptionId);

  const repo = {
    customers,
    subscriptions,
    upserts: [] as SubscriptionWrite[],

    /** Seeds a stored row as an earlier deployment (other mode, or before modes were tracked) left it. */
    seedSubscription(row: Partial<SubscriptionRow> & Pick<SubscriptionRow, "stripeSubscriptionId" | "livemode">) {
      subscriptions.set(row.stripeSubscriptionId, {
        userId: USER.id,
        stripeCustomerId: "cus_seeded",
        stripeSubscriptionItemId: "si_seeded",
        stripePriceId: PRICE.pro,
        planKey: "pro",
        status: "active",
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        cancelAt: null,
        canceledAt: null,
        endedAt: null,
        scheduledPlanKey: null,
        scheduledChangeAt: null,
        syncedAt: new Date(0),
        createdAt: ++created,
        ...row,
      });
    },

    async findCustomerIdForUser(userId: string, livemode: boolean) {
      const customer = customers.get(userId);
      return customer && sameMode(customer.livemode, livemode) ? customer.customerId : null;
    },
    async findUserIdForCustomer(customerId: string) {
      return [...customers.values()].find((c) => c.customerId === customerId)?.userId ?? null;
    },
    async findUserIdForSubscription(subscriptionId: string, customerId: string) {
      const row = subscriptions.get(subscriptionId);
      return row && row.stripeCustomerId === customerId ? row.userId : null;
    },
    /** stripe_customer_mode_conflict(). */
    async findCustomerModeConflict(userId: string, livemode: boolean): Promise<CustomerModeConflict | null> {
      const mapping = customers.get(userId);
      if (!mapping || mapping.livemode === null || mapping.livemode === livemode) return null;
      if (mapping.livemode) return { customerId: mapping.customerId, livemode: true, reason: "live_customer" };
      const running = [...subscriptions.values()].some(
        (s) => s.stripeCustomerId === mapping.customerId && BLOCKING_STATUSES.includes(s.status),
      );
      return running ? { customerId: mapping.customerId, livemode: false, reason: "blocking_subscription" } : null;
    },
    /** Hook to change the stored state between the conflict check and the save (a concurrent deployment). */
    beforeSave: null as (() => void) | null,
    async saveCustomer(userId: string, customerId: string, livemode: boolean): Promise<SaveCustomerResult> {
      repo.beforeSave?.();
      const existing = customers.get(userId);
      if (!existing) {
        customers.set(userId, { userId, customerId, livemode });
        return { outcome: "inserted", previousCustomerId: null };
      }
      if (existing.customerId === customerId || existing.livemode === null || existing.livemode === livemode) {
        return { outcome: "kept", previousCustomerId: null };
      }
      if (await repo.findCustomerModeConflict(userId, livemode)) {
        return { outcome: "conflict", previousCustomerId: existing.customerId };
      }
      customers.set(userId, { userId, customerId, livemode });
      for (const s of subscriptions.values()) {
        if (s.userId === userId && s.stripeCustomerId === existing.customerId && s.livemode === null) {
          s.livemode = existing.livemode;
        }
      }
      return { outcome: "replaced", previousCustomerId: existing.customerId };
    },
    async upsertSubscription(row: SubscriptionWrite): Promise<SubscriptionWriteResult> {
      repo.upserts.push(row);
      const existing = subscriptions.get(row.stripeSubscriptionId);
      let written = false;
      if (!existing || (existing.userId === row.userId && existing.syncedAt <= row.syncedAt)) {
        subscriptions.set(row.stripeSubscriptionId, {
          ...row,
          livemode: existing?.livemode ?? row.livemode,
          createdAt: existing?.createdAt ?? ++created,
        });
        written = true;
      }
      const stored = subscriptions.get(row.stripeSubscriptionId)!;
      return {
        written,
        status: stored.status,
        planKey: stored.planKey,
        blockingSubscriptionIds: BLOCKING_STATUSES.includes(stored.status) ? blockingIds(row.userId, row.livemode) : [],
      };
    },
    async findBlockingSubscription(userId: string, livemode: boolean) {
      const id = blockingIds(userId, livemode)[0];
      const row = id ? subscriptions.get(id)! : null;
      return row
        ? {
            stripeSubscriptionId: row.stripeSubscriptionId,
            stripeSubscriptionItemId: row.stripeSubscriptionItemId,
            planKey: row.planKey,
            status: row.status,
            cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          }
        : null;
    },
    beginOperation: vi.fn(async () => true),
    endOperation: vi.fn(async () => undefined),
    claimEvent: vi.fn(async () => "claimed" as const),
    completeEvent: vi.fn(async () => undefined),
    failEvent: vi.fn(async () => undefined),
  };
  return repo satisfies BillingRepository;
}

function setup(mode: StripeMode, options: { now?: () => Date } = {}) {
  const stripe = new FakeStripe({ livemode: mode === "live" });
  stripe.addPrice(PRICE.creator, 1900);
  stripe.addPrice(PRICE.pro, 4900);
  stripe.addPrice(PRICE.studio, 9900);
  const repo = memoryRepo();
  const grantCredits = vi.fn(async ({ amount }: { amount: number }) => ({
    transactionId: "tx",
    amount,
    balance: amount,
    applied: true,
  }));
  const service = createBillingService({
    gateway: stripe,
    repo,
    grantCredits: grantCredits as never,
    settings: () => ({ secretKey: `sk_${mode}_simulated`, mode, portalConfigurationId: "bpc_simulated" }),
    appUrl: () => "https://dramora.app",
    now: options.now ?? (() => new Date()),
    rateLimits: { checkout: 0, checkout_sync: 0, portal: 0, subscription: 0, refresh: 0 },
  });
  return { stripe, repo, service, grantCredits };
}

/** Pays the user's latest open Checkout Session in the simulator. */
function pay(stripe: FakeStripe) {
  const session = [...stripe.sessions.values()].filter((s) => s.status === "open").at(-1)!;
  return stripe.completeCheckout(session.id);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("STRIPE_CREATOR_PRICE_ID", PRICE.creator);
  vi.stubEnv("STRIPE_PRO_PRICE_ID", PRICE.pro);
  vi.stubEnv("STRIPE_STUDIO_PRICE_ID", PRICE.studio);
});
afterEach(() => vi.unstubAllEnvs());

describe("stored state of the other Stripe mode", () => {
  it("replaces a test-mode customer with nothing running: checkout creates a live one and replaces the mapping", async () => {
    const { stripe, repo, service } = setup("live");
    repo.customers.set(USER.id, { userId: USER.id, customerId: "cus_TestMode1", livemode: false });
    repo.seedSubscription({
      stripeSubscriptionId: "sub_TestMode1",
      stripeCustomerId: "cus_TestMode1",
      status: "incomplete_expired",
      livemode: false,
    });
    repo.seedSubscription({
      stripeSubscriptionId: "sub_TestModeOld",
      stripeCustomerId: "cus_TestMode1",
      status: "canceled",
      livemode: null,
    });

    await service.createCheckoutSession(USER, "pro");

    const [call] = stripe.checkoutCalls;
    expect(call.customerId).not.toBe("cus_TestMode1");
    expect(stripe.customers.has(call.customerId)).toBe(true);
    expect(repo.customers.get(USER.id)).toEqual({ userId: USER.id, customerId: call.customerId, livemode: true });
    // The old customer's history stays, marked with its mode.
    expect(repo.subscriptions.get("sub_TestMode1")?.livemode).toBe(false);
    expect(repo.subscriptions.get("sub_TestModeOld")?.livemode).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith("billing.customer_mode_replaced", {
      userId: USER.id,
      previousCustomerId: "cus_TestMode1",
      mode: "live",
    });
    // The test-mode customer is never touched with the live key.
    expect(stripe.calls.listSubscriptions).toBe(1);
  });

  it("doesn't let an active subscription of the other mode block checkout", async () => {
    const { stripe, repo, service } = setup("live");
    // The user's mapping is live; a stale test-mode subscription of an older
    // (no longer mapped) test customer is still "active".
    const live = await stripe.createCustomer({ userId: USER.id, email: null, idempotencyKey: "seed" });
    repo.customers.set(USER.id, { userId: USER.id, customerId: live.id, livemode: true });
    repo.seedSubscription({ stripeSubscriptionId: "sub_TestMode2", stripeCustomerId: "cus_TestMode2", livemode: false });

    await expect(service.createCheckoutSession(USER, "creator")).resolves.toMatch(/^https:\/\/checkout\.stripe\.test\//);
    expect(stripe.checkoutCalls).toHaveLength(1);
    expect(stripe.checkoutCalls[0].customerId).toBe(live.id);
  });

  it("still blocks on a subscription of this mode, or of unknown mode (recorded before modes were tracked)", async () => {
    for (const livemode of [true, null]) {
      const { stripe, repo, service } = setup("live");
      repo.seedSubscription({ stripeSubscriptionId: stripeId("sub"), livemode });
      await expect(service.createCheckoutSession(USER, "pro")).rejects.toMatchObject({ code: "ALREADY_SUBSCRIBED" });
      expect(stripe.checkoutCalls).toHaveLength(0);
    }
  });

  it("keeps a customer of unknown mode (null) instead of replacing it", async () => {
    const { stripe, repo, service } = setup("test");
    const existing = await stripe.createCustomer({ userId: USER.id, email: null, idempotencyKey: "seed" });
    repo.customers.set(USER.id, { userId: USER.id, customerId: existing.id, livemode: null });

    await service.createCheckoutSession(USER, "pro");
    expect(stripe.checkoutCalls[0].customerId).toBe(existing.id);
    expect(stripe.createCustomerCalls).toBe(1);
  });

  it("offers no portal, refresh or plan change for state of the other mode only", async () => {
    const { stripe, repo, service } = setup("live");
    repo.customers.set(USER.id, { userId: USER.id, customerId: "cus_TestMode3", livemode: false });
    repo.seedSubscription({ stripeSubscriptionId: "sub_TestMode3", stripeCustomerId: "cus_TestMode3", livemode: false });

    await expect(service.createBillingPortalSession(USER)).rejects.toMatchObject({ code: "NO_BILLING_ACCOUNT" });
    await expect(service.refreshFromStripe(USER)).resolves.toBe("no_account");
    await expect(service.changePlan(USER, "studio")).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });
    await expect(service.cancelSubscription(USER)).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });
    await expect(service.resumeSubscription(USER)).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });
    await expect(service.cancelScheduledChange(USER)).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });
    expect(await service.syncCheckoutSession(USER, "cs_test_123")).toBeNull();
    expect(stripe.portalCalls).toHaveLength(0);
    expect(stripe.calls.listSubscriptions ?? 0).toBe(0);
  });

  it("records the Stripe mode of every synchronized subscription", async () => {
    for (const mode of ["test", "live"] as const) {
      const { stripe, repo, service } = setup(mode);
      await service.createCheckoutSession(USER, "pro");
      const { subscriptionId, invoiceId } = pay(stripe);
      await service.syncSubscription(subscriptionId);
      await service.handleInvoicePaid(invoiceId);

      expect(repo.upserts.length).toBeGreaterThan(0);
      for (const write of repo.upserts) expect(write.livemode).toBe(mode === "live");
      expect(repo.customers.get(USER.id)?.livemode).toBe(mode === "live");
    }
  });
});

describe("customer mapping of the other mode fails closed", () => {
  it("never lets a test key replace a live customer mapping, with or without a running live subscription", async () => {
    for (const running of [true, false]) {
      vi.mocked(logger.error).mockClear();
      const { stripe, repo, service } = setup("test");
      repo.customers.set(USER.id, { userId: USER.id, customerId: "cus_LiveMode1", livemode: true });
      if (running) {
        repo.seedSubscription({ stripeSubscriptionId: "sub_LiveMode1", stripeCustomerId: "cus_LiveMode1", livemode: true });
      }

      await expect(service.createCheckoutSession(USER, "pro")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
      await expect(service.getOrCreateStripeCustomer(USER)).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });

      // Nothing is created in Stripe and the live mapping stays.
      expect(stripe.createCustomerCalls).toBe(0);
      expect(stripe.checkoutCalls).toHaveLength(0);
      expect(repo.customers.get(USER.id)).toEqual({ userId: USER.id, customerId: "cus_LiveMode1", livemode: true });
      expect(logger.error).toHaveBeenCalledWith("billing.customer_mode_conflict", {
        userId: USER.id,
        mode: "test",
        mappedCustomerId: "cus_LiveMode1",
        reason: "live_customer",
      });
      expect(logger.warn).not.toHaveBeenCalledWith("billing.customer_mode_replaced", expect.anything());
    }
  });

  it("doesn't let a live key replace a test customer that still has a running subscription", async () => {
    for (const status of BLOCKING_STATUSES) {
      vi.mocked(logger.error).mockClear();
      const { stripe, repo, service } = setup("live");
      repo.customers.set(USER.id, { userId: USER.id, customerId: "cus_TestRunning", livemode: false });
      repo.seedSubscription({
        stripeSubscriptionId: stripeId("sub"),
        stripeCustomerId: "cus_TestRunning",
        status,
        livemode: false,
      });

      await expect(service.createCheckoutSession(USER, "pro")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
      expect(stripe.createCustomerCalls).toBe(0);
      expect(stripe.checkoutCalls).toHaveLength(0);
      expect(repo.customers.get(USER.id)?.customerId).toBe("cus_TestRunning");
      expect(logger.error).toHaveBeenCalledWith("billing.customer_mode_conflict", {
        userId: USER.id,
        mode: "live",
        mappedCustomerId: "cus_TestRunning",
        reason: "blocking_subscription",
      });
    }
  });

  it("fails closed when the database refuses the save (the mapping changed meanwhile) and keeps the new customer unused", async () => {
    const { stripe, repo, service } = setup("test");
    // A live deployment maps the user between the check and the save.
    repo.beforeSave = () => {
      repo.customers.set(USER.id, { userId: USER.id, customerId: "cus_LiveRace", livemode: true });
    };

    await expect(service.createCheckoutSession(USER, "pro")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
    expect(stripe.createCustomerCalls).toBe(1);
    const [created] = [...stripe.customers.values()];
    // Not deleted: a retry with the same idempotency key would get it back.
    expect(created.deleted).toBe(false);
    expect(repo.customers.get(USER.id)?.customerId).toBe("cus_LiveRace");
    expect(stripe.checkoutCalls).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith("billing.customer_mode_conflict", {
      userId: USER.id,
      mode: "test",
      mappedCustomerId: "cus_LiveRace",
      reason: "save_refused",
    });
  });
});

describe("subscriptions whose customer is no longer mapped", () => {
  async function subscribed() {
    const context = setup("live");
    await context.service.createCheckoutSession(USER, "pro");
    const ids = pay(context.stripe);
    await context.service.syncSubscription(ids.subscriptionId);
    await context.service.handleInvoicePaid(ids.invoiceId);
    context.grantCredits.mockClear();
    // e.g. the mapping was replaced by another deployment before this fix.
    const customerId = context.repo.customers.get(USER.id)!.customerId;
    context.repo.customers.delete(USER.id);
    return { ...context, ...ids, customerId };
  }

  it("keeps syncing and crediting a known subscription for its stored owner", async () => {
    const { stripe, repo, service, grantCredits, subscriptionId, customerId } = await subscribed();

    const renewal = stripe.renew(subscriptionId);
    expect(await service.syncSubscription(subscriptionId)).toMatchObject({ outcome: "synced", userId: USER.id });
    expect(await service.handleInvoicePaid(renewal)).toMatch(/^monthly credits granted/);
    expect(grantCredits).toHaveBeenCalledWith(expect.objectContaining({ userId: USER.id, type: "subscription_grant" }));
    expect(repo.subscriptions.get(subscriptionId)?.userId).toBe(USER.id);
    expect(logger.warn).toHaveBeenCalledWith("billing.unmapped_customer_subscription", {
      userId: USER.id,
      subscriptionId,
      customerId,
    });
  });

  it("also credits the owner when the subscription's own price is no longer recognized", async () => {
    const { stripe, service, grantCredits, subscriptionId } = await subscribed();

    const renewal = stripe.renew(subscriptionId);
    stripe.subscriptions.get(subscriptionId)!.priceId = "price_UnknownNow1";
    expect(await service.handleInvoicePaid(renewal)).toMatch(/^monthly credits granted/);
    expect(grantCredits).toHaveBeenCalledWith(expect.objectContaining({ userId: USER.id }));
  });

  it("ignores a subscription this app never stored, or one stored for another customer", async () => {
    const { stripe, service, grantCredits, subscriptionId } = await subscribed();

    stripe.subscriptions.get(subscriptionId)!.customerId = "cus_SomeoneElse";
    const renewal = stripe.renew(subscriptionId);
    expect(await service.syncSubscription(subscriptionId)).toEqual({
      outcome: "ignored",
      reason: "unmapped customer cus_SomeoneElse",
    });
    expect(await service.handleInvoicePaid(renewal)).toBe("ignored: unmapped customer cus_SomeoneElse");

    const unknown = structuredClone(stripe.subscriptions.get(subscriptionId)!);
    unknown.id = stripeId("sub");
    stripe.subscriptions.set(unknown.id, unknown);
    expect(await service.syncSubscription(unknown.id)).toMatchObject({ outcome: "ignored" });
    expect(grantCredits).not.toHaveBeenCalled();
  });
});

describe("checkout pre-sync ordering", () => {
  it("timestamps the Stripe snapshot before the read, so a slow list can't overwrite a newer webhook sync", async () => {
    let clock = Date.parse("2026-10-15T00:00:00Z");
    const now = () => new Date(clock);
    const { stripe, repo, service } = setup("test", { now });

    // An earlier, abandoned checkout left an incomplete subscription.
    await service.createCheckoutSession(USER, "pro");
    const { subscriptionId } = pay(stripe);
    stripe.subscriptions.get(subscriptionId)!.status = "incomplete";
    await service.syncSubscription(subscriptionId);

    // While the pre-sync list is in flight, the subscription is canceled and a
    // webhook syncs that newer state; the list still returns the old snapshot.
    const listStartedAt = clock + 1000;
    stripe.onListSubscriptions = async () => {
      stripe.onListSubscriptions = null;
      const stale = structuredClone(stripe.subscriptions.get(subscriptionId)!);
      stripe.subscriptions.get(subscriptionId)!.status = "incomplete_expired";
      clock += 5000;
      await service.syncSubscription(subscriptionId);
      stripe.subscriptions.set(subscriptionId, stale);
      clock += 5000;
    };
    clock = listStartedAt;
    await service.createCheckoutSession(USER, "pro");

    const presync = repo.upserts.at(-1)!;
    expect(presync.status).toBe("incomplete");
    expect(presync.syncedAt.getTime()).toBe(listStartedAt);
    expect(repo.subscriptions.get(subscriptionId)?.status).toBe("incomplete_expired");
  });
});

describe("billing observability", () => {
  it("warns when a user ends up with more than one active subscription", async () => {
    const { stripe, repo, service } = setup("test");
    await service.createCheckoutSession(USER, "pro");
    const first = pay(stripe);
    await service.syncSubscription(first.subscriptionId);
    expect(logger.warn).not.toHaveBeenCalledWith("billing.multiple_active_subscriptions", expect.anything());

    // e.g. created in the Stripe Dashboard for the same customer.
    const customerId = repo.customers.get(USER.id)!.customerId;
    const session = await stripe.createCheckoutSession({
      customerId,
      priceId: PRICE.creator,
      userId: USER.id,
      planKey: "creator",
      successUrl: "https://dramora.app/billing/success",
      cancelUrl: "https://dramora.app/billing/cancel",
    });
    const second = stripe.completeCheckout(session.id);
    await service.syncSubscription(second.subscriptionId);

    expect(logger.warn).toHaveBeenCalledWith("billing.multiple_active_subscriptions", {
      userId: USER.id,
      subscriptionIds: expect.arrayContaining([first.subscriptionId, second.subscriptionId]),
    });
  });

  it("warns about a failed payment with the user id and never grants credits", async () => {
    const { stripe, service, grantCredits } = setup("test");
    await service.createCheckoutSession(USER, "pro");
    const { subscriptionId } = pay(stripe);
    await service.syncSubscription(subscriptionId);
    const invoiceId = stripe.failRenewal(subscriptionId);

    expect(await service.handleInvoicePaymentFailed(invoiceId)).toBe("payment failed; status past_due");
    expect(logger.warn).toHaveBeenCalledWith("billing.payment_failed", {
      userId: USER.id,
      invoiceId,
      subscriptionId,
      billingReason: "subscription_cycle",
      status: "past_due",
    });
    expect(grantCredits).not.toHaveBeenCalled();
  });
});
