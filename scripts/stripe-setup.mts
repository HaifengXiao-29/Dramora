/**
 * Creates (or finds) the Stripe products, monthly prices and Billing Portal
 * configuration this app expects, from lib/config/plans.ts. Idempotent: safe
 * to re-run. Prints the env vars to add to .env.local — it writes no files.
 *
 *   npm run stripe:setup            (uses STRIPE_SECRET_KEY from .env.local)
 *
 * Refuses live keys unless --live is passed.
 *
 * Portal policy (matches lib/billing/credit-policy.ts and is verified at
 * runtime by lib/billing/service.ts before any portal session is created):
 *   - plan switching is OFF. Plan changes happen in the app: the portal can
 *     only schedule downgrades between prices of the same product, and each
 *     plan is its own product, so portal downgrades would be immediate and
 *     refunded to the customer balance.
 *   - cancellation happens at the end of the period, without proration
 *   - customers can update payment methods and billing details, and see invoices
 */
import Stripe from "stripe";

import { BILLING_CURRENCY, PLANS } from "../lib/config/plans.ts";

const API_VERSION = "2026-09-30.endive" as const;
const PORTAL_TAG = "shortdrama-billing-portal-v2";

try {
  process.loadEnvFile(".env.local");
} catch {
  // Fall back to the process environment.
}

const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
if (!secretKey) {
  console.error("STRIPE_SECRET_KEY is not set (add your Stripe *test* secret key to .env.local).");
  process.exit(1);
}
if (secretKey.startsWith("sk_live_") && !process.argv.includes("--live")) {
  console.error("Refusing to run with a live key. Use a test key, or pass --live deliberately.");
  process.exit(1);
}

const stripe = new Stripe(secretKey, { apiVersion: API_VERSION });

async function ensurePrice(plan: (typeof PLANS)[number]): Promise<Stripe.Price> {
  const lookupKey = `${plan.id}_monthly_${BILLING_CURRENCY}_${plan.monthlyPriceUsd * 100}`;
  const existing = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  if (existing.data[0]) {
    console.log(`✓ ${plan.name}: found ${existing.data[0].id}`);
    return existing.data[0];
  }

  const price = await stripe.prices.create({
    currency: BILLING_CURRENCY,
    unit_amount: plan.monthlyPriceUsd * 100,
    recurring: { interval: "month", interval_count: 1 },
    lookup_key: lookupKey,
    product_data: { name: `${plan.name} plan`, metadata: { plan_key: plan.id } },
    metadata: { plan_key: plan.id },
  });
  console.log(`+ ${plan.name}: created ${price.id}`);
  return price;
}

async function ensurePortal(): Promise<string> {
  const configurations = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const existing = configurations.data.find((c) => c.metadata?.tag === PORTAL_TAG);

  const features: Stripe.BillingPortal.ConfigurationCreateParams.Features = {
    customer_update: { enabled: true, allowed_updates: ["email", "address"] },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
    subscription_update: { enabled: false },
  };

  if (existing) {
    await stripe.billingPortal.configurations.update(existing.id, { features });
    console.log(`✓ Billing Portal: updated ${existing.id}`);
    return existing.id;
  }
  const created = await stripe.billingPortal.configurations.create({ features, metadata: { tag: PORTAL_TAG } });
  console.log(`+ Billing Portal: created ${created.id}`);
  return created.id;
}

async function main() {
  console.log(`Stripe ${secretKey!.startsWith("sk_live_") ? "LIVE" : "test"} mode\n`);
  const paidPlans = PLANS.filter((plan) => plan.stripePriceEnvKey);
  const prices: Stripe.Price[] = [];
  for (const plan of paidPlans) prices.push(await ensurePrice(plan));
  const portalId = await ensurePortal();

  console.log("\nAdd these to .env.local (and your Vercel environment):\n");
  paidPlans.forEach((plan, i) => console.log(`${plan.stripePriceEnvKey}=${prices[i].id}`));
  console.log(`STRIPE_PORTAL_CONFIGURATION_ID=${portalId}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
