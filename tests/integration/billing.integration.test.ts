/**
 * Billing integration tests: the REAL billing service, webhook processor,
 * repository, credit service and database (local Supabase stack), with Stripe
 * replaced by an in-memory simulator (tests/support/fake-stripe.ts). No
 * network calls to Stripe and no Stripe credentials are needed.
 *
 * Run with: npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BillingError } from "@/lib/billing/errors";
import { createBillingRepository, type BillingRepository } from "@/lib/billing/repository";
import { createBillingService, type BillingDeps, type BillingService } from "@/lib/billing/service";
import { processStripeEvent } from "@/lib/billing/webhooks";
import { FREE_SIGNUP_CREDITS, PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import { getBalance, grantCredits, initializeCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import type { Database } from "@/types/database";

import { FakeStripe, billingEvent, stripeId } from "../support/fake-stripe";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const isLocal = (() => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
})();
const runnable = Boolean(url && anonKey && serviceKey) && (isLocal || process.env.ALLOW_REMOTE_INTEGRATION === "1");

const PRICES = { creator: stripeId("price"), pro: stripeId("price"), studio: stripeId("price") };
const CREDITS = {
  creator: PLAN_CREDIT_ALLOWANCES.creator.credits,
  pro: PLAN_CREDIT_ALLOWANCES.pro.credits,
  studio: PLAN_CREDIT_ALLOWANCES.studio.credits,
};

type TestUser = { id: string; email: string; password: string };

describe.skipIf(!runnable)("billing integration (local Supabase + simulated Stripe)", () => {
  let admin: SupabaseClient<Database>;
  let repo: BillingRepository;
  let stripe: FakeStripe;
  let service: BillingService;
  let configured = true;
  const users: TestUser[] = [];
  const eventIds = new Set<string>();

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    repo = createBillingRepository(admin);
  });

  beforeEach(() => {
    vi.stubEnv("STRIPE_CREATOR_PRICE_ID", PRICES.creator);
    vi.stubEnv("STRIPE_PRO_PRICE_ID", PRICES.pro);
    vi.stubEnv("STRIPE_STUDIO_PRICE_ID", PRICES.studio);
    stripe = new FakeStripe();
    stripe.addPrice(PRICES.creator, 1900);
    stripe.addPrice(PRICES.pro, 4900);
    stripe.addPrice(PRICES.studio, 9900);
    configured = true;
    // Cooldowns off by default; the rate-limit tests use rateLimitedService().
    service = makeService({ checkout: 0, checkout_sync: 0, portal: 0, subscription: 0, refresh: 0 });
  });

  function makeService(rateLimits?: BillingDeps["rateLimits"]) {
    return createBillingService({
      gateway: stripe,
      repo,
      grantCredits,
      settings: () =>
        configured ? { secretKey: "sk_test_simulated", mode: "test", portalConfigurationId: "bpc_simulated" } : null,
      appUrl: () => "http://localhost:3000",
      now: () => new Date(),
      rateLimits,
    });
  }

  /** The production cooldowns. */
  const rateLimitedService = () => makeService();

  afterAll(async () => {
    vi.unstubAllEnvs();
    for (const user of users) await admin.auth.admin.deleteUser(user.id);
    // Event rows aren't tied to a user, so remove the ones these tests created.
    if (eventIds.size > 0) await admin.from("stripe_webhook_events").delete().in("stripe_event_id", [...eventIds]);
  });

  async function createUser(): Promise<TestUser> {
    const email = `billing-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error;
    const user = { id: data.user.id, email, password };
    users.push(user);
    await initializeCredits(user.id);
    return user;
  }

  const process = (event: Parameters<typeof processStripeEvent>[0]) => {
    eventIds.add(event.id);
    return processStripeEvent(event, { repo, service, mode: () => "test" });
  };

  async function subscriptionGrants(userId: string) {
    const { data } = await admin
      .from("credit_transactions")
      .select("amount, reference_id")
      .eq("user_id", userId)
      .eq("type", "subscription_grant")
      .order("seq");
    return data ?? [];
  }

  async function localSubscription(subscriptionId: string) {
    const { data } = await admin
      .from("subscriptions")
      .select("*")
      .eq("stripe_subscription_id", subscriptionId)
      .maybeSingle();
    return data;
  }

  async function eventRow(eventId: string) {
    const { data } = await admin.from("stripe_webhook_events").select("*").eq("stripe_event_id", eventId).maybeSingle();
    return data;
  }

  /** User checks out a plan and pays; returns Stripe ids. Delivers no webhooks. */
  async function subscribe(user: TestUser, plan: "creator" | "pro" | "studio") {
    await service.createCheckoutSession(user, plan);
    const session = [...stripe.sessions.values()].find((s) => s.clientReferenceId === user.id && s.status === "open")!;
    const { subscriptionId, invoiceId } = stripe.completeCheckout(session.id);
    return { sessionId: session.id, subscriptionId, invoiceId, customerId: session.customerId! };
  }

  /** Delivers the webhooks Stripe sends after a successful checkout. */
  async function deliverCheckoutEvents(ids: Awaited<ReturnType<typeof subscribe>>) {
    await process(
      billingEvent("checkout.session.completed", ids.sessionId, {
        checkout: { mode: "subscription", customerId: ids.customerId, subscriptionId: ids.subscriptionId, clientReferenceId: null },
      }),
    );
    await process(billingEvent("customer.subscription.created", ids.subscriptionId));
    await process(billingEvent("invoice.paid", ids.invoiceId));
  }

  // ----------------------------------------------------------------- checkout

  describe("checkout", () => {
    it("creates a session with the server-side price for the user's own customer", async () => {
      const user = await createUser();
      const checkoutUrl = await service.createCheckoutSession(user, "pro");

      expect(checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.test\//);
      const call = stripe.checkoutCalls.at(-1)!;
      expect(call).toMatchObject({ priceId: PRICES.pro, userId: user.id, planKey: "pro" });
      expect(call.customerId).toBe(await repo.findCustomerIdForUser(user.id, false));
    });

    it.each(["enterprise", "free", "", PRICES.studio, "PRO", null])(
      "rejects an invalid or forged plan %j (a price id is never accepted from the browser)",
      async (plan) => {
        const user = await createUser();
        await expect(service.createCheckoutSession(user, plan)).rejects.toMatchObject({ code: "INVALID_PLAN" });
        expect(stripe.checkoutCalls).toHaveLength(0);
      },
    );

    it("refuses plans whose price is unconfigured or doesn't match the plan in Stripe", async () => {
      const user = await createUser();
      vi.stubEnv("STRIPE_STUDIO_PRICE_ID", "");
      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });

      const wrongAmount = stripeId("price");
      stripe.addPrice(wrongAmount, 100);
      vi.stubEnv("STRIPE_STUDIO_PRICE_ID", wrongAmount);
      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });

      const yearly = stripeId("price");
      stripe.addPrice(yearly, 9900, { recurringInterval: "year" });
      vi.stubEnv("STRIPE_STUDIO_PRICE_ID", yearly);
      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });

      const live = stripeId("price");
      stripe.addPrice(live, 9900, { livemode: true });
      vi.stubEnv("STRIPE_STUDIO_PRICE_ID", live);
      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });

      for (const overrides of [
        { active: false },
        { type: "one_time" },
        { recurringIntervalCount: 3 },
        { currency: "eur" },
      ]) {
        const bad = stripeId("price");
        stripe.addPrice(bad, 9900, overrides);
        vi.stubEnv("STRIPE_STUDIO_PRICE_ID", bad);
        await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });
      }

      vi.stubEnv("STRIPE_STUDIO_PRICE_ID", stripeId("price")); // not in Stripe at all
      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });
      expect(stripe.checkoutCalls).toHaveLength(0);
    });

    it("reports billing as unavailable when Stripe is not configured", async () => {
      const user = await createUser();
      configured = false;
      await expect(service.createCheckoutSession(user, "pro")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
    });

    it("reuses the existing customer and keeps only one payable session", async () => {
      const user = await createUser();
      await service.createCheckoutSession(user, "creator");
      await service.createCheckoutSession(user, "pro");

      expect(stripe.createCustomerCalls).toBe(1);
      const sessions = [...stripe.sessions.values()].filter((s) => s.clientReferenceId === user.id);
      expect(sessions.map((s) => s.status)).toEqual(["expired", "open"]);
    });

    it("serializes overlapping checkouts: one payable session, the rest are asked to wait", async () => {
      const user = await createUser();
      const limited = rateLimitedService();
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => limited.createCheckoutSession(user, "pro")));

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results.filter((r) => r.status === "rejected")) {
        expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "RATE_LIMITED" });
      }
      const open = [...stripe.sessions.values()].filter((s) => s.clientReferenceId === user.id && s.status === "open");
      expect(open).toHaveLength(1);
    });

    it("refuses to create a new session if an older one can't be expired", async () => {
      const user = await createUser();
      await service.createCheckoutSession(user, "creator");
      stripe.failExpire = true;

      await expect(service.createCheckoutSession(user, "pro")).rejects.toThrow();
      const sessions = [...stripe.sessions.values()].filter((s) => s.clientReferenceId === user.id);
      expect(sessions).toHaveLength(1);
    });

    it("blocks a second subscription — locally known or only known to Stripe", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");

      // Webhooks not delivered yet: local state is stale, Stripe is asked.
      await expect(service.createCheckoutSession(user, "pro")).rejects.toMatchObject({ code: "ALREADY_SUBSCRIBED" });
      expect((await localSubscription(ids.subscriptionId))?.status).toBe("active");

      await expect(service.createCheckoutSession(user, "studio")).rejects.toMatchObject({ code: "ALREADY_SUBSCRIBED" });
    });
  });

  describe("customer creation", () => {
    it("converges on one customer under concurrent requests (repeated to catch races)", async () => {
      for (let round = 0; round < 10; round++) {
        const user = await createUser();
        const ids = await Promise.all(Array.from({ length: 20 }, () => service.getOrCreateStripeCustomer(user)));
        expect(new Set(ids).size).toBe(1);
        expect(await repo.findCustomerIdForUser(user.id, false)).toBe(ids[0]);
      }
    });

    it("discards duplicate Stripe customers if a race creates them anyway", async () => {
      const user = await createUser();
      stripe.honorIdempotency = false; // e.g. idempotency key expired
      const ids = await Promise.all(Array.from({ length: 4 }, () => service.getOrCreateStripeCustomer(user)));

      const canonical = await repo.findCustomerIdForUser(user.id, false);
      expect(new Set(ids)).toEqual(new Set([canonical]));
      const created = [...stripe.customers.values()].filter((c) => c.userId === user.id);
      expect(created.filter((c) => !c.deleted).map((c) => c.id)).toEqual([canonical]);
    });
  });

  // ------------------------------------------------------- lifecycle & credits

  describe("subscription lifecycle and monthly credits", () => {
    it("grants exactly one monthly allowance for a new subscription", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);

      const row = await localSubscription(ids.subscriptionId);
      expect(row).toMatchObject({ user_id: user.id, plan_key: "creator", status: "active", stripe_price_id: PRICES.creator });
      expect(row?.current_period_end).not.toBeNull();
      expect(await subscriptionGrants(user.id)).toEqual([
        { amount: CREDITS.creator, reference_id: `stripe:invoice:${ids.invoiceId}:credits` },
      ]);
      expect((await getBalance(user.id))?.balance).toBe(FREE_SIGNUP_CREDITS + CREDITS.creator);
    });

    it("reaches the same state whatever order the webhooks arrive in", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await process(billingEvent("invoice.paid", ids.invoiceId));
      await process(billingEvent("customer.subscription.created", ids.subscriptionId));
      await process(
        billingEvent("checkout.session.completed", ids.sessionId, {
          checkout: { mode: "subscription", customerId: ids.customerId, subscriptionId: ids.subscriptionId, clientReferenceId: null },
        }),
      );
      expect((await localSubscription(ids.subscriptionId))?.plan_key).toBe("pro");
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
    });

    it("processes the same event once, even when redelivered", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      const event = billingEvent("invoice.paid", ids.invoiceId);

      expect((await process(event)).httpStatus).toBe(200);
      expect(await process(event)).toEqual({ httpStatus: 200, body: { received: true, result: "duplicate" } });
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      expect((await eventRow(event.id))?.status).toBe("processed");
    });

    it("applies one business effect for concurrent duplicate deliveries", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "studio");
      const event = billingEvent("invoice.paid", ids.invoiceId);

      const results = await Promise.all(Array.from({ length: 6 }, () => process(event)));

      expect(results.filter((r) => r.body.result === "processed")).toHaveLength(1);
      expect(results.every((r) => r.httpStatus === 200 || r.httpStatus === 409)).toBe(true);
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      expect((await eventRow(event.id))?.status).toBe("processed");
    });

    it("never grants twice for the same invoice, even via different events", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await process(billingEvent("invoice.paid", ids.invoiceId));
      await process(billingEvent("invoice.paid", ids.invoiceId)); // distinct event id, same invoice
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
    });

    it("grants once per renewal invoice", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);

      const renewal = stripe.renew(ids.subscriptionId);
      await process(billingEvent("invoice.paid", renewal));
      await process(billingEvent("invoice.paid", renewal));

      const grants = await subscriptionGrants(user.id);
      expect(grants.map((g) => g.reference_id)).toEqual([
        `stripe:invoice:${ids.invoiceId}:credits`,
        `stripe:invoice:${renewal}:credits`,
      ]);
    });

    /** Checkout's subscription events, without invoice.paid (the test delivers that itself). */
    async function deliverSubscriptionEvents(ids: Awaited<ReturnType<typeof subscribe>>) {
      await process(
        billingEvent("checkout.session.completed", ids.sessionId, {
          checkout: { mode: "subscription", customerId: ids.customerId, subscriptionId: ids.subscriptionId, clientReferenceId: null },
        }),
      );
      await process(billingEvent("customer.subscription.created", ids.subscriptionId));
    }

    const processed = { httpStatus: 200, body: { received: true, result: "processed" } };

    it("grants once when recording the event fails after invoice.paid's effects; the redelivery re-runs them idempotently", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverSubscriptionEvents(ids);
      const event = billingEvent("invoice.paid", ids.invoiceId);
      eventIds.add(event.id);

      // The grant is written, then marking the event processed fails.
      const flaky: BillingRepository = {
        ...repo,
        completeEvent: vi.fn(async () => {
          throw new Error("database timeout");
        }),
      };
      expect((await processStripeEvent(event, { repo: flaky, service, mode: () => "test" })).httpStatus).toBe(500);
      expect(flaky.completeEvent).toHaveBeenCalledTimes(1);
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      const failed = await eventRow(event.id);
      expect(failed).toMatchObject({ status: "failed", attempts: 1 });
      expect(failed?.error_message).toContain("database timeout");

      // Stripe redelivers the same event: the effects run again, the ledger reference dedupes them.
      expect(await process(event)).toEqual(processed);
      expect(await subscriptionGrants(user.id)).toEqual([
        { amount: CREDITS.creator, reference_id: `stripe:invoice:${ids.invoiceId}:credits` },
      ]);
      expect((await getBalance(user.id))?.balance).toBe(FREE_SIGNUP_CREDITS + CREDITS.creator);
      // The processing note (stored in error_message) records that the grant already existed.
      expect(await eventRow(event.id)).toMatchObject({
        status: "processed",
        attempts: 2,
        error_message: `monthly credits already granted: ${CREDITS.creator}`,
      });

      expect(await process(event)).toEqual({ httpStatus: 200, body: { received: true, result: "duplicate" } });
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
    });

    it("grants once when the database fails while recording the outcome: the lease expires and the redelivery dedupes", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverSubscriptionEvents(ids);
      const event = billingEvent("invoice.paid", ids.invoiceId);
      eventIds.add(event.id);

      // Neither "processed" nor "failed" can be recorded: the claim stays leased.
      const down: BillingRepository = {
        ...repo,
        completeEvent: vi.fn(async () => {
          throw new Error("connection reset");
        }),
        failEvent: vi.fn(async () => {
          throw new Error("connection reset");
        }),
      };
      expect((await processStripeEvent(event, { repo: down, service, mode: () => "test" })).httpStatus).toBe(500);
      expect(down.failEvent).toHaveBeenCalledTimes(1);
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      expect(await eventRow(event.id)).toMatchObject({ status: "processing", attempts: 1 });

      // A retry while the lease is held runs nothing (Stripe retries later).
      expect(await process(event)).toEqual({ httpStatus: 409, body: { received: false, result: "in_progress" } });
      expect(await subscriptionGrants(user.id)).toHaveLength(1);

      // Stripe's retries back off past the lease; simulate its expiry.
      const expired = await admin
        .from("stripe_webhook_events")
        .update({ locked_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() })
        .eq("stripe_event_id", event.id);
      expect(expired.error).toBeNull();

      expect(await process(event)).toEqual(processed);
      expect(await subscriptionGrants(user.id)).toEqual([
        { amount: CREDITS.pro, reference_id: `stripe:invoice:${ids.invoiceId}:credits` },
      ]);
      expect((await getBalance(user.id))?.balance).toBe(FREE_SIGNUP_CREDITS + CREDITS.pro);
      expect(await eventRow(event.id)).toMatchObject({
        status: "processed",
        attempts: 2,
        error_message: `monthly credits already granted: ${CREDITS.pro}`,
      });
    });

    it("never grants for an unrecognized price; the event fails for investigation", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      const rogue = stripeId("price");
      stripe.addPrice(rogue, 1900);
      stripe.subscriptions.get(ids.subscriptionId)!.priceId = rogue;
      stripe.invoices.get(ids.invoiceId)!.lines = [{ priceId: rogue, proration: false, amount: 1900 }];

      const event = billingEvent("invoice.paid", ids.invoiceId);
      expect((await process(event)).httpStatus).toBe(500);
      expect(await subscriptionGrants(user.id)).toHaveLength(0);
      const row = await eventRow(event.id);
      expect(row?.status).toBe("failed");
      expect(row?.error_message).toContain("UnknownPriceError");

      // Once configuration is fixed, Stripe's retry succeeds — exactly once.
      vi.stubEnv("STRIPE_CREATOR_PRICE_ID", rogue);
      expect((await process(event)).httpStatus).toBe(200);
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      expect((await eventRow(event.id))?.attempts).toBe(2);
    });
  });

  // --------------------------------------------------------------- plan changes

  describe("upgrades, downgrades and cancellation", () => {
    /** Delivers invoice.paid for the subscription's latest invoice (twice, plus a distinct event). */
    async function payLatestInvoice(subscriptionId: string) {
      const invoiceId = stripe.subscriptions.get(subscriptionId)!.latestInvoiceId!;
      const event = billingEvent("invoice.paid", invoiceId);
      await process(event);
      await process(event);
      await process(billingEvent("invoice.paid", invoiceId));
      return invoiceId;
    }

    it("upgrade Creator → Pro applies now; extra credits are prorated and granted once", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);

      await expect(service.changePlan(user, "pro")).resolves.toMatchObject({ kind: "upgraded" });
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ plan_key: "pro", stripe_price_id: PRICES.pro });
      const upgradeInvoice = await payLatestInvoice(ids.subscriptionId);

      const grants = await subscriptionGrants(user.id);
      expect(grants.map((g) => g.amount)).toEqual([CREDITS.creator, Math.floor((CREDITS.pro - CREDITS.creator) * 0.5)]);
      expect(grants[1].reference_id).toBe(`stripe:invoice:${upgradeInvoice}:upgrade-credits`);
    });

    it("an upgrade just before renewal costs and grants almost nothing (no end-of-period farming)", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      stripe.upgradeFraction = 1 / 30; // one day left

      // Repeat the "upgrade on the last day, then downgrade at renewal" loop.
      for (let period = 0; period < 3; period++) {
        await service.changePlan(user, "studio");
        await payLatestInvoice(ids.subscriptionId);
        await expect(service.changePlan(user, "creator")).resolves.toMatchObject({ kind: "scheduled" });
        const renewal = stripe.renew(ids.subscriptionId);
        await process(billingEvent("invoice.paid", renewal));
      }

      const charge = Math.round(9900 / 30);
      const perUpgrade = Math.floor((CREDITS.studio - CREDITS.creator) * (charge / 9900));
      expect(perUpgrade).toBeLessThan(250);
      const grants = (await subscriptionGrants(user.id)).map((g) => g.amount);
      expect(grants).toEqual([CREDITS.creator, ...Array(3).fill([perUpgrade, CREDITS.creator]).flat()]);
    });

    it("an upgrade whose payment fails stays pending and grants nothing until it's paid", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      stripe.failNextUpgradePayment = true;

      const result = await service.changePlan(user, "pro");
      expect(result).toMatchObject({ kind: "payment_required", invoiceUrl: expect.stringMatching(/^https:/) });
      expect((await localSubscription(ids.subscriptionId))?.plan_key).toBe("creator");
      await payLatestInvoice(ids.subscriptionId); // stray invoice.paid while still open
      expect(await subscriptionGrants(user.id)).toHaveLength(1);

      const paid = stripe.payPendingUpgrade(ids.subscriptionId);
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));
      await process(billingEvent("invoice.paid", paid));
      expect((await localSubscription(ids.subscriptionId))?.plan_key).toBe("pro");
      expect((await subscriptionGrants(user.id)).map((g) => g.amount)).toEqual([
        CREDITS.creator,
        Math.floor((CREDITS.pro - CREDITS.creator) * 0.5),
      ]);
    });

    it("downgrade Pro → Creator is scheduled for period end; nothing is removed or refunded", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);
      const balanceBefore = (await getBalance(user.id))!.balance;
      const invoicesBefore = stripe.invoices.size;

      await expect(service.changePlan(user, "creator")).resolves.toMatchObject({ kind: "scheduled" });
      const scheduled = await localSubscription(ids.subscriptionId);
      expect(scheduled).toMatchObject({ plan_key: "pro", scheduled_plan_key: "creator", status: "active" });
      expect(scheduled?.scheduled_change_at).toBe(scheduled?.current_period_end);
      expect((await getBalance(user.id))!.balance).toBe(balanceBefore);
      expect(stripe.invoices.size).toBe(invoicesBefore); // no proration invoice, no refund

      // Period ends: the new period bills Creator and grants Creator's allowance.
      const renewal = stripe.renew(ids.subscriptionId);
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));
      await process(billingEvent("invoice.paid", renewal));
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ plan_key: "creator", scheduled_plan_key: null });
      expect((await subscriptionGrants(user.id)).map((g) => g.amount)).toEqual([CREDITS.pro, CREDITS.creator]);
    });

    it("'Keep plan' drops a scheduled downgrade; upgrading replaces it", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);

      await service.changePlan(user, "creator");
      await service.cancelScheduledChange(user);
      expect(stripe.subscriptions.get(ids.subscriptionId)?.scheduleId).toBeNull();
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ plan_key: "pro", scheduled_plan_key: null });

      await service.changePlan(user, "creator");
      await expect(service.changePlan(user, "studio")).resolves.toMatchObject({ kind: "upgraded" });
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ plan_key: "studio", scheduled_plan_key: null });
    });

    it("refuses plan changes that aren't allowed", async () => {
      const user = await createUser();
      await expect(service.changePlan(user, "pro")).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });

      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);
      await expect(service.changePlan(user, "pro")).rejects.toMatchObject({ code: "INVALID_PLAN" });
      await expect(service.changePlan(user, PRICES.studio)).rejects.toMatchObject({ code: "INVALID_PLAN" });

      await stripe.cancelAtPeriodEnd(ids.subscriptionId); // e.g. canceled in the Billing Portal
      await expect(service.changePlan(user, "studio")).rejects.toMatchObject({ code: "SUBSCRIPTION_NOT_CHANGEABLE" });

      const other = await createUser();
      const otherIds = await subscribe(other, "creator");
      await deliverCheckoutEvents(otherIds);
      stripe.failRenewal(otherIds.subscriptionId);
      await expect(service.changePlan(other, "pro")).rejects.toMatchObject({ code: "SUBSCRIPTION_NOT_CHANGEABLE" });
      expect(stripe.calls.changeSubscriptionPriceNow ?? 0).toBe(0);
    });

    it("cancel at period end, then cancellation completes; history and credits are kept", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      const balance = (await getBalance(user.id))!.balance;

      await service.cancelSubscription(user);
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));
      const canceling = await localSubscription(ids.subscriptionId);
      expect(canceling).toMatchObject({ status: "active", cancel_at_period_end: true });
      expect(canceling?.cancel_at).not.toBeNull();

      stripe.endSubscription(ids.subscriptionId);
      await process(billingEvent("customer.subscription.deleted", ids.subscriptionId));
      const ended = await localSubscription(ids.subscriptionId);
      expect(ended).toMatchObject({ status: "canceled", plan_key: "creator" });
      expect(ended?.ended_at).not.toBeNull();
      expect((await getBalance(user.id))!.balance).toBe(balance);

      // A late, out-of-order event can't resurrect it: sync always re-reads Stripe.
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));
      expect((await localSubscription(ids.subscriptionId))?.status).toBe("canceled");

      // After cancellation the user may subscribe again.
      await expect(service.createCheckoutSession(user, "pro")).resolves.toMatch(/^https:/);
    });

    it("cancel in the app: kept until period end, a scheduled downgrade is removed, and it can be undone", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);
      await service.changePlan(user, "creator");

      const { endsAt } = await service.cancelSubscription(user);
      expect(endsAt).toEqual(stripe.subscriptions.get(ids.subscriptionId)!.currentPeriodEnd);
      expect(stripe.subscriptions.get(ids.subscriptionId)?.scheduleId).toBeNull();
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({
        plan_key: "pro",
        status: "active",
        cancel_at_period_end: true,
        scheduled_plan_key: null,
      });
      await expect(service.changePlan(user, "studio")).rejects.toMatchObject({ code: "SUBSCRIPTION_NOT_CHANGEABLE" });

      await service.resumeSubscription(user);
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ cancel_at_period_end: false, cancel_at: null });
    });

    it("resumes a cancellation made in the Billing Portal with cancel_at (flexible billing mode)", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      const subscription = stripe.subscriptions.get(ids.subscriptionId)!;
      subscription.cancelAt = subscription.currentPeriodEnd;
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));

      await service.resumeSubscription(user);
      expect(stripe.calls.resumeSubscription).toBe(1);
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ cancel_at: null, cancel_at_period_end: false });
    });

    it("an unpaid pending upgrade is voided before the next change is decided", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      stripe.failNextUpgradePayment = true;
      await service.changePlan(user, "studio"); // needs 3-D Secure; left unpaid
      const pendingInvoice = stripe.subscriptions.get(ids.subscriptionId)!.latestInvoiceId!;

      await expect(service.changePlan(user, "pro")).resolves.toMatchObject({ kind: "upgraded" });
      expect(stripe.invoices.get(pendingInvoice)?.status).toBe("void");
      await process(billingEvent("invoice.paid", pendingInvoice)); // a stray event for the voided invoice
      await payLatestInvoice(ids.subscriptionId);
      expect((await subscriptionGrants(user.id)).map((g) => g.amount)).toEqual([
        CREDITS.creator,
        Math.floor((CREDITS.pro - CREDITS.creator) * 0.5),
      ]);
    });

    it("a pending upgrade paid at the last moment is seen: the next change becomes a scheduled downgrade, never a refund", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      stripe.failNextUpgradePayment = true;
      await service.changePlan(user, "studio");
      stripe.payPendingBeforeVoid = true; // the customer pays exactly while the next change starts
      const invoicesBefore = stripe.invoices.size;

      await expect(service.changePlan(user, "pro")).resolves.toMatchObject({ kind: "scheduled" });
      const subscription = stripe.subscriptions.get(ids.subscriptionId)!;
      expect(subscription.priceId).toBe(PRICES.studio);
      expect(subscription.scheduledChange?.priceId).toBe(PRICES.pro);
      expect(stripe.invoices.size).toBe(invoicesBefore); // no immediate, refunded downgrade invoice
    });

    it("changes to one subscription never overlap (lease lock), and the lock is released after errors", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);
      stripe.latencyMs = 30;

      const results = await Promise.allSettled([service.changePlan(user, "studio"), service.cancelSubscription(user)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({
        code: "RATE_LIMITED",
      });

      // A rejected change inside the lock still releases it.
      stripe.latencyMs = 0;
      const local = (await localSubscription(ids.subscriptionId))!;
      const target = local.plan_key === "studio" ? "creator" : "studio";
      if (local.cancel_at_period_end) {
        await expect(service.changePlan(user, target)).rejects.toMatchObject({ code: "SUBSCRIPTION_NOT_CHANGEABLE" });
        await expect(service.resumeSubscription(user)).resolves.toBeUndefined();
      } else {
        await expect(service.cancelSubscription(user)).resolves.toBeDefined();
      }
    });

    it("schedule webhooks keep a scheduled change in sync when it changes outside the app", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);
      await service.changePlan(user, "creator");
      const scheduleId = stripe.subscriptions.get(ids.subscriptionId)!.scheduleId!;

      await stripe.releaseSchedule(scheduleId); // e.g. staff release it in the Stripe Dashboard
      const event = billingEvent("subscription_schedule.released", scheduleId, { scheduleSubscriptionId: ids.subscriptionId });
      expect((await process(event)).httpStatus).toBe(200);
      expect(await localSubscription(ids.subscriptionId)).toMatchObject({ plan_key: "pro", scheduled_plan_key: null });
    });

    it("payment failure: status syncs to past_due, no credits granted, none removed", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      const balance = (await getBalance(user.id))!.balance;

      const failed = stripe.failRenewal(ids.subscriptionId);
      expect((await process(billingEvent("invoice.payment_failed", failed))).httpStatus).toBe(200);
      // A stray invoice.paid for the unpaid invoice must not grant either.
      await process(billingEvent("invoice.paid", failed));

      expect((await localSubscription(ids.subscriptionId))?.status).toBe("past_due");
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
      expect((await getBalance(user.id))!.balance).toBe(balance);
    });
  });

  // ------------------------------------------------------------ portal & sync

  describe("billing portal, checkout return and recovery", () => {
    it("opens the portal only for the user's own customer, with the app's configuration", async () => {
      const user = await createUser();
      await expect(service.createBillingPortalSession(user)).rejects.toMatchObject({ code: "NO_BILLING_ACCOUNT" });

      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);

      await service.createBillingPortalSession(user);
      expect(stripe.portalCalls.at(-1)).toEqual({ customerId: ids.customerId, configurationId: "bpc_simulated" });
    });

    it("accepts a portal configuration without cancellation (cancellation happens in the app)", async () => {
      const user = await createUser();
      await service.getOrCreateStripeCustomer(user);
      stripe.portalConfiguration.subscriptionCancelEnabled = false;
      await expect(service.createBillingPortalSession(user)).resolves.toMatch(/^https:/);
    });

    it.each([
      [{ subscriptionUpdateEnabled: true }],
      [{ subscriptionCancelMode: "immediately" }],
      [{ active: false }],
      [{ livemode: true }],
    ])("refuses a portal configuration that breaks the billing policy: %j", async (override) => {
      const user = await createUser();
      await service.getOrCreateStripeCustomer(user);
      Object.assign(stripe.portalConfiguration, override);
      await expect(service.createBillingPortalSession(user)).rejects.toMatchObject({
        code: "BILLING_NOT_CONFIGURED",
      });
      expect(stripe.portalCalls).toHaveLength(0);
    });

    it("syncs a returning checkout session only if it belongs to the user — never grants credits", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const ids = await subscribe(owner, "pro");
      await service.getOrCreateStripeCustomer(other);

      expect(await service.syncCheckoutSession(other, ids.sessionId)).toBeNull();
      expect(await localSubscription(ids.subscriptionId)).toBeNull();

      expect(await service.syncCheckoutSession(owner, ids.sessionId)).toBe("complete");
      expect((await localSubscription(ids.subscriptionId))?.plan_key).toBe("pro");
      expect(await subscriptionGrants(owner.id)).toHaveLength(0);

      // Once synchronized, the page's polls no longer call Stripe.
      const before = stripe.calls.retrieveCheckoutSession;
      expect(await service.syncCheckoutSession(owner, ids.sessionId)).toBeNull();
      expect(stripe.calls.retrieveCheckoutSession).toBe(before);
    });

    it("reports an unfinished checkout without syncing anything", async () => {
      const user = await createUser();
      await service.createCheckoutSession(user, "creator");
      const session = [...stripe.sessions.values()].find((s) => s.clientReferenceId === user.id)!;
      expect(await service.syncCheckoutSession(user, session.id)).toBe("open");
    });

    it("recovers missed webhooks from Stripe without ever double-granting", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator"); // no webhooks delivered at all
      const limited = rateLimitedService();

      expect(await limited.refreshFromStripe(user)).toBe("refreshed");
      expect((await localSubscription(ids.subscriptionId))?.status).toBe("active");
      expect(await subscriptionGrants(user.id)).toHaveLength(1);

      expect(await limited.refreshFromStripe(user)).toBe("too_soon");
      await process(billingEvent("invoice.paid", ids.invoiceId)); // the late webhook arrives
      expect(await subscriptionGrants(user.id)).toHaveLength(1);
    });

    it("rate-limits Stripe calls per user even without subscription rows and under concurrency", async () => {
      const limited = rateLimitedService();

      const noRows = await createUser();
      await service.getOrCreateStripeCustomer(noRows); // e.g. an abandoned checkout
      const sequential = [];
      for (let i = 0; i < 5; i++) sequential.push(await limited.refreshFromStripe(noRows));
      expect(sequential).toEqual(["refreshed", "too_soon", "too_soon", "too_soon", "too_soon"]);

      const subscribed = await createUser();
      await subscribe(subscribed, "creator");
      const parallel = await Promise.all(Array.from({ length: 8 }, () => limited.refreshFromStripe(subscribed)));
      expect(parallel.filter((r) => r === "refreshed")).toHaveLength(1);
      expect(stripe.calls.listSubscriptions).toBe(3); // 1 + 1, plus 1 from subscribe()'s checkout

      const portalUser = await createUser();
      await service.getOrCreateStripeCustomer(portalUser);
      await limited.createBillingPortalSession(portalUser);
      await expect(limited.createBillingPortalSession(portalUser)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    });

    it("rate-limits the checkout return page's Stripe lookups", async () => {
      const user = await createUser();
      await service.createCheckoutSession(user, "creator");
      const session = [...stripe.sessions.values()].find((s) => s.clientReferenceId === user.id)!;
      const limited = rateLimitedService();
      const before = stripe.calls.retrieveCheckoutSession ?? 0;

      for (let i = 0; i < 5; i++) await limited.syncCheckoutSession(user, session.id);
      expect(stripe.calls.retrieveCheckoutSession).toBe(before + 1);
    });
  });

  // ------------------------------------------------------------- Stripe mode

  describe("Stripe test/live mode of stored state", () => {
    /** The same database, now used by a deployment with live keys (its own Stripe "world"). */
    function liveDeployment() {
      const live = new FakeStripe({ livemode: true });
      live.addPrice(PRICES.creator, 1900);
      live.addPrice(PRICES.pro, 4900);
      live.addPrice(PRICES.studio, 9900);
      const liveService = createBillingService({
        gateway: live,
        repo,
        grantCredits,
        settings: () => ({ secretKey: "sk_live_simulated", mode: "live", portalConfigurationId: "bpc_simulated" }),
        appUrl: () => "https://dramora.app",
        now: () => new Date(),
        rateLimits: { checkout: 0, checkout_sync: 0, portal: 0, subscription: 0, refresh: 0 },
      });
      const deliver = (event: Parameters<typeof processStripeEvent>[0]) => {
        eventIds.add(event.id);
        return processStripeEvent(event, { repo, service: liveService, mode: () => "live" });
      };
      return { live, liveService, deliver };
    }

    async function storedCustomer(userId: string) {
      const { data } = await admin.from("stripe_customers").select("stripe_customer_id, livemode").eq("user_id", userId).maybeSingle();
      return data;
    }

    it("records the mode of the customer and every synchronized subscription", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "pro");
      await deliverCheckoutEvents(ids);

      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: ids.customerId, livemode: false });
      expect((await localSubscription(ids.subscriptionId))?.livemode).toBe(false);
    });

    it("after a switch to live keys, test-mode state neither blocks nor serves the user, and live billing works", async () => {
      const user = await createUser();
      const testIds = await subscribe(user, "creator");
      await deliverCheckoutEvents(testIds);
      const testGrants = await subscriptionGrants(user.id);
      expect(testGrants).toHaveLength(1);

      const { live, liveService, deliver } = liveDeployment();

      // The test customer and its still-"active" test subscription are ignored.
      expect(await repo.findBlockingSubscription(user.id, true)).toBeNull();
      expect(await repo.findCustomerIdForUser(user.id, true)).toBeNull();
      await expect(liveService.createBillingPortalSession(user)).rejects.toMatchObject({ code: "NO_BILLING_ACCOUNT" });
      await expect(liveService.cancelSubscription(user)).rejects.toMatchObject({ code: "NO_SUBSCRIPTION" });

      // While it is still running, the test customer is not replaced (see the
      // next test). Once it has ended in test mode...
      stripe.endSubscription(testIds.subscriptionId);
      await process(billingEvent("customer.subscription.deleted", testIds.subscriptionId));
      expect((await localSubscription(testIds.subscriptionId))?.status).toBe("canceled");

      // ...checkout creates a live customer that replaces the test mapping.
      await liveService.createCheckoutSession(user, "pro");
      const liveCustomerId = live.checkoutCalls[0].customerId;
      expect(liveCustomerId).not.toBe(testIds.customerId);
      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: liveCustomerId, livemode: true });
      expect((await localSubscription(testIds.subscriptionId))?.livemode).toBe(false);

      // Paying it works end to end with live events.
      const session = [...live.sessions.values()].find((s) => s.status === "open")!;
      const liveIds = live.completeCheckout(session.id);
      await deliver(billingEvent("customer.subscription.created", liveIds.subscriptionId, { livemode: true }));
      expect(await deliver(billingEvent("invoice.paid", liveIds.invoiceId, { livemode: true }))).toMatchObject({ httpStatus: 200 });

      expect((await localSubscription(liveIds.subscriptionId))?.livemode).toBe(true);
      expect((await repo.findBlockingSubscription(user.id, true))?.stripeSubscriptionId).toBe(liveIds.subscriptionId);
      expect(await subscriptionGrants(user.id)).toEqual([
        ...testGrants,
        { amount: CREDITS.pro, reference_id: `stripe:invoice:${liveIds.invoiceId}:credits` },
      ]);
      // The live subscription is managed in the app; the old one never reappears.
      await expect(liveService.cancelSubscription(user)).resolves.toMatchObject({ endsAt: expect.any(Date) });
      expect(live.calls.cancelAtPeriodEnd).toBe(1);
    });

    it("a live key doesn't take over a test customer whose subscription is still running", async () => {
      const user = await createUser();
      const testIds = await subscribe(user, "creator");
      await deliverCheckoutEvents(testIds);
      const { live, liveService } = liveDeployment();

      await expect(liveService.createCheckoutSession(user, "pro")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
      expect(live.createCustomerCalls).toBe(0);
      expect(live.checkoutCalls).toHaveLength(0);
      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: testIds.customerId, livemode: false });
      expect(await repo.findCustomerModeConflict(user.id, true)).toEqual({
        customerId: testIds.customerId,
        livemode: false,
        reason: "blocking_subscription",
      });

      // The test subscription keeps working for its own deployment.
      const renewal = stripe.renew(testIds.subscriptionId);
      await process(billingEvent("invoice.paid", renewal));
      expect(await subscriptionGrants(user.id)).toHaveLength(2);
    });

    it("a test-key deployment sharing the database never takes over a paying live subscriber", async () => {
      const user = await createUser();
      const { live, liveService, deliver } = liveDeployment();

      // The user subscribes in production (live).
      await liveService.createCheckoutSession(user, "pro");
      const session = [...live.sessions.values()].find((s) => s.status === "open")!;
      const liveIds = live.completeCheckout(session.id);
      await deliver(billingEvent("customer.subscription.created", liveIds.subscriptionId, { livemode: true }));
      await deliver(billingEvent("invoice.paid", liveIds.invoiceId, { livemode: true }));
      const liveCustomerId = session.customerId!;
      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: liveCustomerId, livemode: true });

      // A Preview with test keys on the same database: checkout is refused
      // before anything is created in (test) Stripe; the live mapping stays.
      const error = vi.spyOn(logger, "error");
      try {
        await expect(service.createCheckoutSession(user, "creator")).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
        expect(error).toHaveBeenCalledWith("billing.customer_mode_conflict", {
          userId: user.id,
          mode: "test",
          mappedCustomerId: liveCustomerId,
          reason: "live_customer",
        });
      } finally {
        error.mockRestore();
      }
      expect(stripe.createCustomerCalls).toBe(0);
      expect(stripe.checkoutCalls).toHaveLength(0);
      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: liveCustomerId, livemode: true });

      // The database refuses it as well, even when called directly.
      expect(await repo.saveCustomer(user.id, stripeId("cus"), false)).toEqual({
        outcome: "conflict",
        previousCustomerId: liveCustomerId,
      });
      expect(await storedCustomer(user.id)).toEqual({ stripe_customer_id: liveCustomerId, livemode: true });

      // Production keeps working: renewals are credited, the portal and cancel work.
      const renewal = live.renew(liveIds.subscriptionId);
      expect(await deliver(billingEvent("invoice.paid", renewal, { livemode: true }))).toMatchObject({ httpStatus: 200 });
      expect(await subscriptionGrants(user.id)).toEqual([
        { amount: CREDITS.pro, reference_id: `stripe:invoice:${liveIds.invoiceId}:credits` },
        { amount: CREDITS.pro, reference_id: `stripe:invoice:${renewal}:credits` },
      ]);
      await expect(liveService.createBillingPortalSession(user)).resolves.toMatch(/^https:/);
      await expect(liveService.cancelSubscription(user)).resolves.toMatchObject({ endsAt: expect.any(Date) });
    });

    it("keeps syncing and crediting a known subscription whose customer is no longer mapped", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "creator");
      await deliverCheckoutEvents(ids);
      // State left behind by the earlier replacement bug: the subscriber's
      // customer mapping is gone (test setup only; the app never deletes it).
      await admin.from("stripe_customers").delete().eq("user_id", user.id).throwOnError();

      const renewal = stripe.renew(ids.subscriptionId);
      await process(billingEvent("customer.subscription.updated", ids.subscriptionId));
      expect(await process(billingEvent("invoice.paid", renewal))).toMatchObject({ httpStatus: 200 });
      expect(await subscriptionGrants(user.id)).toEqual([
        { amount: CREDITS.creator, reference_id: `stripe:invoice:${ids.invoiceId}:credits` },
        { amount: CREDITS.creator, reference_id: `stripe:invoice:${renewal}:credits` },
      ]);
      expect((await localSubscription(ids.subscriptionId))?.user_id).toBe(user.id);

      // A subscription the app never stored stays ignored.
      expect(await repo.findUserIdForSubscription(ids.subscriptionId, "cus_SomeoneElse")).toBeNull();
      expect(await repo.findUserIdForSubscription(stripeId("sub"), ids.customerId)).toBeNull();
    });

    it("never processes or grants for an event of the other mode, and doesn't record it", async () => {
      const user = await createUser();
      const ids = await subscribe(user, "studio");
      const { deliver } = liveDeployment();

      const event = billingEvent("invoice.paid", ids.invoiceId, { livemode: false });
      expect(await deliver(event)).toEqual({ httpStatus: 200, body: { received: true, result: "ignored" } });
      expect(await subscriptionGrants(user.id)).toEqual([]);
      expect(await localSubscription(ids.subscriptionId)).toBeNull();
      expect(await eventRow(event.id)).toBeNull();
    });

    it("warns when a user ends up with two active subscriptions in one mode", async () => {
      const warn = vi.spyOn(logger, "warn");
      try {
        const user = await createUser();
        const first = await subscribe(user, "creator");
        await deliverCheckoutEvents(first);
        expect(warn).not.toHaveBeenCalledWith("billing.multiple_active_subscriptions", expect.anything());

        // A second subscription for the same customer (e.g. created in the Dashboard).
        const session = await stripe.createCheckoutSession({
          customerId: first.customerId,
          priceId: PRICES.pro,
          userId: user.id,
          planKey: "pro",
          successUrl: "http://localhost:3000/billing/success",
          cancelUrl: "http://localhost:3000/billing/cancel",
        });
        const second = stripe.completeCheckout(session.id);
        await process(billingEvent("customer.subscription.created", second.subscriptionId));

        expect(warn).toHaveBeenCalledWith("billing.multiple_active_subscriptions", {
          userId: user.id,
          subscriptionIds: expect.arrayContaining([first.subscriptionId, second.subscriptionId]),
        });
      } finally {
        warn.mockRestore();
      }
    });
  });

  // ------------------------------------------------------------------ security

  describe("security (signed-in user via the Data API)", () => {
    it("users read only their own subscription and cannot change billing records", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const ownIds = await subscribe(owner, "creator");
      await deliverCheckoutEvents(ownIds);
      const otherIds = await subscribe(other, "studio");
      await deliverCheckoutEvents(otherIds);

      const client = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
      await client.auth.signInWithPassword({ email: owner.email, password: owner.password });

      const own = await client.from("subscriptions").select("plan_key, status");
      expect(own.data).toEqual([{ plan_key: "creator", status: "active" }]);
      // The mode is readable so the user's own read can skip the other mode's rows.
      const mode = await client.from("subscriptions").select("livemode");
      expect(mode.data).toEqual([{ livemode: false }]);

      const ids = await client.from("subscriptions").select("stripe_subscription_id");
      expect(ids.error?.code).toBe("42501");

      const update = await client.from("subscriptions").update({ plan_key: "studio" }).eq("user_id", owner.id);
      expect(update.error?.code).toBe("42501");

      const fake = await client.from("subscriptions").insert({
        user_id: owner.id,
        stripe_customer_id: "cus_fake",
        stripe_subscription_id: "sub_fake",
        status: "active",
        stripe_synced_at: new Date().toISOString(),
      });
      expect(fake.error?.code).toBe("42501");

      const event = await client.from("stripe_webhook_events").insert({ stripe_event_id: "evt_fake", event_type: "invoice.paid" });
      expect(event.error?.code).toBe("42501");

      const customer = await client.from("stripe_customers").select("stripe_customer_id");
      expect(customer.error?.code).toBe("42501");

      const claim = await client.rpc("claim_stripe_event", { p_event_id: "evt_fake2", p_event_type: "invoice.paid" });
      expect(claim.error?.code).toBe("42501");

      const limits = await client.from("billing_rate_limits").select("action");
      expect(limits.error?.code).toBe("42501");
      const reset = await client.rpc("begin_billing_operation", { p_user_id: owner.id, p_action: "refresh", p_cooldown_seconds: 0 });
      expect(reset.error?.code).toBe("42501");
      const unlock = await client.rpc("end_billing_operation", { p_user_id: owner.id, p_action: "subscription" });
      expect(unlock.error?.code).toBe("42501");

      const grant = await client.rpc("grant_credits", {
        p_user_id: owner.id,
        p_amount: 7500,
        p_type: "subscription_grant",
        p_reference_id: "stripe:invoice:in_fake:credits",
      });
      expect(grant.error?.code).toBe("42501");

      // Webhook bookkeeping and the subscription upsert are service-role only.
      const processedEvent = await client.rpc("complete_stripe_event", { p_event_id: "evt_fake2", p_note: "processed" });
      expect(processedEvent.error?.code).toBe("42501");
      const failedEvent = await client.rpc("fail_stripe_event", { p_event_id: "evt_fake2", p_error: "forged" });
      expect(failedEvent.error?.code).toBe("42501");
      const upsert = await client.rpc("upsert_subscription", {
        p_user_id: owner.id,
        p_stripe_customer_id: ownIds.customerId,
        p_stripe_subscription_id: ownIds.subscriptionId,
        p_status: "active",
        p_plan_key: "studio",
        p_cancel_at_period_end: false,
        p_stripe_synced_at: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(upsert.error?.code).toBe("42501");
      expect(await localSubscription(ownIds.subscriptionId)).toMatchObject({ plan_key: "creator", status: "active" });

      // Internal Stripe columns stay hidden, also through select("*").
      for (const column of ["stripe_price_id", "stripe_subscription_item_id", "stripe_synced_at"] as const) {
        const hidden = await client.from("subscriptions").select(column);
        expect(hidden.error?.code, column).toBe("42501");
        expect(hidden.data, column).toBeNull();
      }
      const everything = await client.from("subscriptions").select("*");
      expect(everything.error?.code).toBe("42501");
    });

    it("errors are BillingErrors with friendly messages", async () => {
      const user = await createUser();
      const error = await service.createCheckoutSession(user, "nope").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BillingError);
      expect((error as BillingError).message).toBe("That plan isn't available.");
    });
  });
});
