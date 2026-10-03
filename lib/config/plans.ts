/**
 * Plan catalogue for display (pricing section and billing page).
 *
 * Prices follow PROJECT_SPEC.md §28. Credit allowances live in
 * lib/config/credits.ts (PLAN_CREDIT_ALLOWANCES). Stripe (Milestone 4) will
 * extend this configuration with price ids.
 */

export type PlanId = "free" | "creator" | "pro" | "studio";

export type Plan = {
  id: PlanId;
  name: string;
  monthlyPriceUsd: number;
  description: string;
  features: string[];
  highlighted?: boolean;
};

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
  },
  {
    id: "pro",
    name: "Pro",
    monthlyPriceUsd: 49,
    description: "For serious creators running several series.",
    features: ["All features", "Credits renew every month"],
  },
  {
    id: "studio",
    name: "Studio",
    monthlyPriceUsd: 99,
    description: "For small studios and content teams.",
    features: ["All features", "Credits renew every month"],
  },
];

export const CURRENT_PLAN_ID: PlanId = "free";

export function formatPlanPrice(plan: Plan): string {
  return plan.monthlyPriceUsd === 0 ? "$0" : `$${plan.monthlyPriceUsd}`;
}
