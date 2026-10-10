/**
 * Where a user can get more credits right now, so "not enough credits"
 * messages never point at a plan that can't be bought. Pure (client- and
 * server-safe); the server loads the inputs in lib/billing/credit-path.server.ts
 * and passes the result down as a prop — the browser never decides it.
 */

import { isCanceling } from "@/lib/billing/display";
import {
  BLOCKING_STATUSES,
  CHANGEABLE_STATUSES,
  PAYMENT_PROBLEM_STATUSES,
  type SubscriptionSummary,
} from "@/lib/billing/types";
import { planRank, type PaidPlanId } from "@/lib/config/plans";

export type CreditTopUpPath =
  /** A paid plan (or a higher one) can be bought or switched to on the Billing page. */
  | { kind: "upgrade" }
  /** The subscription needs attention on the Billing page first (payment problem, paused, canceling, unknown plan). */
  | { kind: "manage" }
  /** Already on the highest plan that can be bought: the next allowance comes at renewal. */
  | { kind: "renewal"; planId: PaidPlanId; on: string | null }
  /** No paid plan can be bought in this environment right now. */
  | { kind: "unavailable" };

export type CreditTopUpInput = {
  /** isBillingConfigured(): Stripe is fully configured (key, portal, webhook secret). */
  configured: boolean;
  /** purchasablePlanKeys(): paid plans with a configured price. */
  purchasable: readonly PaidPlanId[];
  /** The user's billing state (lib/db/billing.ts getBillingState). */
  billing: { available: boolean; subscription: SubscriptionSummary | null };
};

/** Mirrors the plan actions on the Billing page (app/dashboard/billing/page.tsx). */
export function resolveCreditTopUpPath({ configured, purchasable, billing }: CreditTopUpInput): CreditTopUpPath {
  if (!configured || purchasable.length === 0) return { kind: "unavailable" };
  // The Billing page explains a subscription it couldn't load.
  if (!billing.available) return { kind: "upgrade" };

  const subscription = billing.subscription;
  if (!subscription || !BLOCKING_STATUSES.includes(subscription.status)) return { kind: "upgrade" };

  if (
    subscription.planKey === null ||
    PAYMENT_PROBLEM_STATUSES.includes(subscription.status) ||
    !CHANGEABLE_STATUSES.includes(subscription.status) ||
    isCanceling(subscription)
  ) {
    return { kind: "manage" };
  }

  const current = planRank(subscription.planKey);
  if (purchasable.some((plan) => planRank(plan) > current)) return { kind: "upgrade" };
  return { kind: "renewal", planId: subscription.planKey, on: subscription.currentPeriodEnd };
}
