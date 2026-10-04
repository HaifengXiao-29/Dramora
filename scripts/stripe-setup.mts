/**
 * Creates (or finds) the Stripe products, monthly prices and Billing Portal
 * configuration this app expects, from lib/config/plans.ts. Idempotent: safe
 * to re-run. Prints the env vars to set — test mode: .env.local and Vercel
 * Preview/Development; live mode: Vercel Production ONLY (never .env.local).
 * It writes no files.
 *
 *   npm run stripe:setup            (uses STRIPE_SECRET_KEY from .env.local)
 *   npm run stripe:setup -- --live  (live mode; npm forwards --live only after --)
 *
 * Refuses live keys (sk_live_ or restricted rk_live_) unless --live is passed.
 * A key already in the shell environment wins over .env.local, so a live key
 * never has to be written to a file:
 *
 *   read -rs STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY && npm run stripe:setup -- --live; unset STRIPE_SECRET_KEY
 *
 * Also checks the account's DEFAULT portal configuration, which the app does
 * not use but which Dashboard portal links and the no-code login link do.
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
import { defaultPortalProblems, envDestination, stripeKeyMode } from "./stripe-setup-checks.mts";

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
const mode = stripeKeyMode(secretKey);
if (!mode) {
  console.error("STRIPE_SECRET_KEY is not a Stripe secret or restricted key (sk_test_…, sk_live_…, rk_test_…, rk_live_…).");
  process.exit(1);
}
const isLive = mode === "live";
if (isLive && !process.argv.includes("--live")) {
  console.error("Refusing to run with a live key. Use a test key, or pass --live deliberately: npm run stripe:setup -- --live");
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

/** Warns (and, in live mode, fails the run) when the default portal configuration is unsafe. */
async function checkDefaultPortal(): Promise<boolean> {
  const defaults = await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 });
  const configuration = defaults.data[0];
  if (!configuration) {
    console.log("✓ Default Billing Portal: none configured");
    return true;
  }
  const problems = defaultPortalProblems(configuration);
  if (problems.length === 0) {
    console.log(`✓ Default Billing Portal (${configuration.id}): no plan switching, cancels at period end, no login link`);
    return true;
  }
  console.warn(`\n! Default Billing Portal (${configuration.id}) is unsafe for this app's credit policy:`);
  for (const problem of problems) console.warn(`  - ${problem}`);
  console.warn("  Fix it in Stripe Dashboard → Settings → Billing → Customer portal (this mode).");
  return false;
}

async function main() {
  console.log(`Stripe ${isLive ? "LIVE" : "test"} mode\n`);
  const paidPlans = PLANS.filter((plan) => plan.stripePriceEnvKey);
  const prices: Stripe.Price[] = [];
  for (const plan of paidPlans) prices.push(await ensurePrice(plan));
  const portalId = await ensurePortal();
  const defaultPortalSafe = await checkDefaultPortal();

  console.log(`\n${envDestination(isLive ? "live" : "test").join("\n")}\n`);
  paidPlans.forEach((plan, i) => console.log(`${plan.stripePriceEnvKey}=${prices[i].id}`));
  console.log(`STRIPE_PORTAL_CONFIGURATION_ID=${portalId}`);
  console.log(`STRIPE_EXPECTED_MODE=${mode}`);

  if (!defaultPortalSafe && isLive) {
    console.error("\nLive mode: fix the default Billing Portal configuration before launch.");
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
