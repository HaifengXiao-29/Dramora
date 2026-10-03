/**
 * Plan catalogue — the single source of truth for plan names, prices and
 * which environment variable holds each plan's Stripe Price ID.
 *
 * Prices follow PROJECT_SPEC.md §28. Credit allowances live in
 * lib/config/credits.ts (PLAN_CREDIT_ALLOWANCES). The browser only ever sends
 * a plan key; the server maps it to a price (lib/billing/plans.ts).
 *
 * Keep this file free of imports: scripts/stripe-setup.mts imports it directly.
 */

export type PlanId = "free" | "creator" | "pro" | "studio";
export type PaidPlanId = Exclude<PlanId, "free">;

export type Plan = {
  id: PlanId;
  name: string;
  /** Whole US dollars per month; must match the Stripe Price exactly. */
  monthlyPriceUsd: number;
  description: string;
  features: string[];
  highlighted?: boolean;
  /** Env var holding the Stripe Price ID (paid plans only). */
  stripePriceEnvKey?: string;
};

export const BILLING_CURRENCY = "usd";

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    monthlyPriceUsd: 0,
    description: "Explore the workspace and organize your ideas.",
    features: ["Project workspace", "Welcome credits to try AI features"],
  },
  {
    id: "creator",
    name: "Creator",
    monthlyPriceUsd: 19,
    description: "For individual creators publishing regularly.",
    features: ["All features", "Credits renew every month"],
    highlighted: true,
    stripePriceEnvKey: "STRIPE_CREATOR_PRICE_ID",
  },
  {
    id: "pro",
    name: "Pro",
    monthlyPriceUsd: 49,
    description: "For serious creators running several series.",
    features: ["All features", "Credits renew every month"],
    stripePriceEnvKey: "STRIPE_PRO_PRICE_ID",
  },
  {
    id: "studio",
    name: "Studio",
    monthlyPriceUsd: 99,
    description: "For small studios and content teams.",
    features: ["All features", "Credits renew every month"],
    stripePriceEnvKey: "STRIPE_STUDIO_PRICE_ID",
  },
];

export const PAID_PLAN_IDS = ["creator", "pro", "studio"] as const satisfies readonly PaidPlanId[];

/** Plan a user is on when they have no active subscription. */
export const DEFAULT_PLAN_ID: PlanId = "free";

export function getPlan(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

export function isPaidPlanId(value: string): value is PaidPlanId {
  return (PAID_PLAN_IDS as readonly string[]).includes(value);
}

/** Position in the upgrade ladder (free < creator < pro < studio). */
export function planRank(id: PlanId): number {
  return PLANS.findIndex((p) => p.id === id);
}

export function formatPlanPrice(plan: Plan): string {
  return plan.monthlyPriceUsd === 0 ? "$0" : `$${plan.monthlyPriceUsd}`;
}
