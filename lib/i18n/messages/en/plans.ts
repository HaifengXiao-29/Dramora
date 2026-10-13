import type { PlanId } from "@/lib/config/plans";

/**
 * English copy: the `plans` namespace (review item R-14) — how plans are
 * presented, keyed by plan id. The names and descriptions equal
 * lib/config/plans.ts (tests/public-pricing.test.ts checks the public
 * pricing against it); prices and credit amounts are placeholders filled
 * from configuration.
 */
export const plans = {
  plan: {
    free: { name: "Free", description: "Explore the workspace and organize your ideas." },
    creator: { name: "Creator", description: "For individual creators publishing regularly." },
    pro: { name: "Pro", description: "For serious creators running several series." },
    studio: { name: "Studio", description: "For small studios and content teams." },
  } satisfies Record<PlanId, { name: string; description: string }>,
  /** A plan's monthly price in whole US dollars (formatPlanPrice). */
  price: "${amount}",
  /** Shown under the price. */
  perMonth: "/ month",
  /** A plan's credits (formatPlanAllowance). */
  allowance: {
    month: "{count} credits / month",
    signup: "{count} credits on signup",
  },
  /** How plan changes and cancellations work (equals BILLING_POLICY_COPY, lib/billing/display.ts). */
  policy:
    "Upgrades start right away: you pay the prorated difference and get the extra credits for the rest of the period. Downgrades and cancellations take effect at the end of the billing period, and credits you already have are never removed.",
};
