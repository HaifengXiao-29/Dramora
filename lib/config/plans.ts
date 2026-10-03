/**
 * Plan catalogue for display (pricing section and billing page).
 *
 * Prices follow PROJECT_SPEC.md §28. Credit allowances are deliberately not
 * listed: they are defined with the credit system (Milestone 3) and Stripe
 * (Milestone 4), which will extend this configuration with Stripe price ids.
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
    features: ["Project workspace", "Starter monthly credits"],
  },
  {
    id: "creator",
    name: "Creator",
    monthlyPriceUsd: 19,
    description: "For individual creators publishing regularly.",
    features: ["All features", "More monthly credits"],
    highlighted: true,
  },
  {
    id: "pro",
    name: "Pro",
    monthlyPriceUsd: 49,
    description: "For serious creators running several series.",
    features: ["All features", "Larger monthly credit allowance"],
  },
  {
    id: "studio",
    name: "Studio",
    monthlyPriceUsd: 99,
    description: "For small studios and content teams.",
    features: ["All features", "Largest monthly credit allowance"],
  },
];

export const CURRENT_PLAN_ID: PlanId = "free";

export function formatPlanPrice(plan: Plan): string {
  return plan.monthlyPriceUsd === 0 ? "$0" : `$${plan.monthlyPriceUsd}`;
}
