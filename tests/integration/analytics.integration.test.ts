/**
 * Analytics integration tests against a running Supabase stack
 * (`npx supabase start`): track() and trackPageView() write through the real
 * service-role client, the credit service records credits_used, the billing
 * service records subscription_paid once, and users or anonymous visitors
 * can't read or write any analytics data.
 *
 * Run with: npm run test:integration   (reads .env.local)
 * Creates throwaway users and deletes them afterwards (their events cascade).
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { track, trackPageView } from "@/lib/analytics";
import { createBillingRepository } from "@/lib/billing/repository";
import { createBillingService } from "@/lib/billing/service";
import { PUBLISHED_TOOLS, toolPath } from "@/lib/content/tools";
import { deductCredits, grantCredits, initializeCredits } from "@/lib/credits/service";
import type { Database } from "@/types/database";

import { FakeStripe, stripeId } from "../support/fake-stripe";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const { hostname } = new URL(value);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

const runnable = Boolean(url && anonKey && serviceKey) && (isLocalUrl(url) || process.env.ALLOW_REMOTE_INTEGRATION === "1");

describe.skipIf(!runnable)("analytics integration (local Supabase)", () => {
  let admin: SupabaseClient<Database>;
  const users: string[] = [];
  const paths: string[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  });

  afterAll(async () => {
    for (const id of users) await admin.auth.admin.deleteUser(id);
    if (paths.length > 0) await admin.from("analytics_daily_counts").delete().in("path", paths);
  });

  async function createUser() {
    const email = `analytics-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error;
    users.push(data.user.id);
    return { id: data.user.id, email, password };
  }

  async function events(userId: string) {
    const { data, error } = await admin
      .from("analytics_events")
      .select("event, properties, occurred_at")
      .eq("user_id", userId)
      .order("occurred_at");
    if (error) throw error;
    return data;
  }

  it("track() stores the event with the user id and typed properties only", async () => {
    const user = await createUser();
    await track("checkout_started", { userId: user.id, properties: { plan: "pro" } });

    const rows = await events(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: "checkout_started", properties: { plan: "pro" } });
    expect(JSON.stringify(rows)).not.toContain(user.email);
  });

  it("the credit service records credits_used once per applied deduction", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    const deduction = {
      userId: user.id,
      amount: 10,
      referenceId: `analysis:${randomUUID()}`,
      metadata: { analysis_id: randomUUID(), operation: "analyze_drama" },
    };
    await deductCredits(deduction);
    await deductCredits(deduction); // idempotent replay: no second event

    const rows = (await events(user.id)).filter((row) => row.event === "credits_used");
    expect(rows).toHaveLength(1);
    expect(rows[0].properties).toEqual({ amount: 10, type: "generation", feature: "analyzer", operation: "analyze_drama" });
  });

  it("the billing service records subscription_paid once, for the first paid invoice", async () => {
    const user = await createUser();
    await initializeCredits(user.id);
    const price = stripeId("price");
    vi.stubEnv("STRIPE_PRO_PRICE_ID", price);
    try {
      const stripe = new FakeStripe();
      stripe.addPrice(price, 4900);
      const service = createBillingService({
        gateway: stripe,
        repo: createBillingRepository(admin),
        grantCredits,
        settings: () => ({ secretKey: "sk_test_simulated", mode: "test", portalConfigurationId: "bpc_simulated" }),
        appUrl: () => "http://localhost:3000",
        now: () => new Date(),
      });
      const customerId = await service.getOrCreateStripeCustomer({ id: user.id, email: user.email });
      const session = await stripe.createCheckoutSession({
        customerId,
        priceId: price,
        userId: user.id,
        planKey: "pro",
        successUrl: "http://localhost:3000/billing/success",
        cancelUrl: "http://localhost:3000/billing/cancel",
      });
      const { subscriptionId, invoiceId } = stripe.completeCheckout(session.id);

      await service.handleInvoicePaid(invoiceId);
      await service.handleInvoicePaid(invoiceId); // webhook retry: credits already granted
      await service.handleInvoicePaid(stripe.renew(subscriptionId)); // renewal: not a first payment

      const rows = (await events(user.id)).filter((row) => row.event === "subscription_paid");
      expect(rows).toHaveLength(1);
      expect(rows[0].properties).toEqual({ plan: "pro" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("trackPageView() increments today's anonymous count for public pages that exist only", async () => {
    const path = toolPath(PUBLISHED_TOOLS[0].slug);
    const madeUp = `/tools/integration-${randomUUID().slice(0, 8)}`;
    paths.push(madeUp);
    const today = new Date().toISOString().slice(0, 10); // UTC, like the database

    const todaysCount = async (forPath: string) => {
      const { data, error } = await admin
        .from("analytics_daily_counts")
        .select("count")
        .eq("event", "page_viewed")
        .eq("path", forPath)
        .eq("day", today);
      if (error) throw error;
      return data.length === 0 ? null : data[0].count;
    };
    const before = await todaysCount(path);

    await trackPageView(path);
    await trackPageView(`${path}/`);
    // Slug-shaped but not a published page, and a private page: never stored.
    await trackPageView(madeUp);
    await trackPageView("/dashboard");

    expect(await todaysCount(path)).toBe((before ?? 0) + 2);
    for (const ignored of [madeUp, "/dashboard"]) {
      const { count } = await admin
        .from("analytics_daily_counts")
        .select("path", { count: "exact", head: true })
        .eq("path", ignored);
      expect(count).toBe(0);
    }

    // Leave the real page's count as it was.
    const restore =
      before === null
        ? admin.from("analytics_daily_counts").delete().eq("day", today).eq("event", "page_viewed").eq("path", path)
        : admin.from("analytics_daily_counts").update({ count: before }).eq("day", today).eq("event", "page_viewed").eq("path", path);
    expect((await restore).error).toBeNull();
  });

  it("the funnel view is readable by the server", async () => {
    const user = await createUser();
    await track("signup", { userId: user.id, properties: { method: "email" } });
    await track("project_created", { userId: user.id });
    await track("subscription_paid", { userId: user.id, properties: { plan: "pro" } });

    const { data, error } = await admin.from("analytics_funnel").select("*").order("day", { ascending: false }).limit(1);
    expect(error).toBeNull();
    expect(data?.[0].signups).toBeGreaterThanOrEqual(1);
    expect(data?.[0].with_project).toBeGreaterThanOrEqual(1);
    // A paid first invoice counts as paid even without a checkout_completed event.
    expect(data?.[0].with_paid_subscription).toBeGreaterThanOrEqual(1);
  });

  it("signed-in users and anonymous visitors can't read or write analytics data", async () => {
    const user = await createUser();
    await track("project_created", { userId: user.id });

    const client = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const anonymous = await client.from("analytics_events").select("*");
    expect(anonymous.error).not.toBeNull();
    const anonRpc = await client.rpc("increment_analytics_count", { p_event: "page_viewed", p_path: "/" });
    expect(anonRpc.error).not.toBeNull();

    const { error: signInError } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    expect(signInError).toBeNull();
    expect((await client.from("analytics_events").select("*")).error).not.toBeNull();
    expect((await client.from("analytics_daily_counts").select("*")).error).not.toBeNull();
    expect((await client.from("analytics_funnel").select("*")).error).not.toBeNull();
    const insert = await client
      .from("analytics_events")
      .insert({ event: "checkout_completed", user_id: user.id, properties: {} });
    expect(insert.error).not.toBeNull();
    const rpc = await client.rpc("increment_analytics_count", { p_event: "page_viewed", p_path: "/" });
    expect(rpc.error).not.toBeNull();
    await client.auth.signOut();
  });

  it("deleting the user deletes their events", async () => {
    const user = await createUser();
    await track("project_created", { userId: user.id });
    expect(await events(user.id)).toHaveLength(1);

    await admin.auth.admin.deleteUser(user.id);
    users.splice(users.indexOf(user.id), 1);
    expect(await events(user.id)).toHaveLength(0);
  });
});
