import "server-only";

import { cache } from "react";

import { getAuthContext } from "@/lib/auth/session";
import { isCurrentStripeMode } from "@/lib/billing/config";
import {
  BLOCKING_STATUSES,
  ENTITLED_STATUSES,
  isSubscriptionStatus,
  type SubscriptionStatus,
  type SubscriptionSummary,
} from "@/lib/billing/types";
import { DEFAULT_PLAN_ID, isPaidPlanId, type PaidPlanId, type PlanId } from "@/lib/config/plans";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * The signed-in user's subscription, read from the local synchronized copy
 * through their RLS client — no Stripe call on page loads. Subscriptions of
 * the other Stripe mode (e.g. test-mode rows in a database now used with live
 * keys) are skipped, like the billing service does: they would show a plan
 * the user can't manage and hide Checkout.
 */

/** Order of preference when a user has several subscription rows. */
const STATUS_PRIORITY: SubscriptionStatus[] = [
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "paused",
  "incomplete",
  "canceled",
  "incomplete_expired",
];

const COLUMNS =
  "id, plan_key, status, current_period_start, current_period_end, cancel_at_period_end, cancel_at, canceled_at, ended_at, scheduled_plan_key, scheduled_change_at, created_at, livemode" as const;

function toPlanKey(value: string | null): PaidPlanId | null {
  return value && isPaidPlanId(value) ? value : null;
}

export type BillingState = {
  subscription: SubscriptionSummary | null;
  /** The plan whose benefits apply right now. */
  effectivePlanId: PlanId;
  /** The plan of a subscription that is still running (even if a payment failed or it's paused). */
  subscribedPlanId: PaidPlanId | null;
  /** A running subscription whose price matches no current plan. */
  unknownPlan: boolean;
  /** False if the subscription could not be read (show a neutral state). */
  available: boolean;
};

const NO_SUBSCRIPTION = { subscription: null, effectivePlanId: DEFAULT_PLAN_ID, subscribedPlanId: null, unknownPlan: false };

export const getBillingState = cache(async (): Promise<BillingState> => {
  const context = await getAuthContext();
  if (!context) throw new AppError("UNAUTHORIZED");

  const { data, error } = await context.supabase
    .from("subscriptions")
    .select(COLUMNS)
    .eq("user_id", context.user.id)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    logger.error("billing.read_subscription_failed", { userId: context.user.id, error });
    return { ...NO_SUBSCRIPTION, available: false };
  }

  const rows = data.filter((row) => isSubscriptionStatus(row.status) && isCurrentStripeMode(row.livemode));
  rows.sort(
    (a, b) =>
      STATUS_PRIORITY.indexOf(a.status as SubscriptionStatus) -
      STATUS_PRIORITY.indexOf(b.status as SubscriptionStatus),
  );
  const row = rows[0];
  if (!row) return { ...NO_SUBSCRIPTION, available: true };

  const subscription: SubscriptionSummary = {
    id: row.id,
    planKey: toPlanKey(row.plan_key),
    status: row.status as SubscriptionStatus,
    currentPeriodStart: row.current_period_start,
    currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    cancelAt: row.cancel_at,
    canceledAt: row.canceled_at,
    endedAt: row.ended_at,
    scheduledPlanKey: toPlanKey(row.scheduled_plan_key),
    scheduledChangeAt: row.scheduled_change_at,
  };

  const entitled = ENTITLED_STATUSES.includes(subscription.status) && subscription.planKey;
  const running = BLOCKING_STATUSES.includes(subscription.status);
  return {
    subscription,
    effectivePlanId: entitled ? (subscription.planKey as PaidPlanId) : DEFAULT_PLAN_ID,
    subscribedPlanId: running ? subscription.planKey : null,
    unknownPlan: running && subscription.planKey === null,
    available: true,
  };
});
