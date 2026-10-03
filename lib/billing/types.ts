/**
 * Billing domain types. Safe to import from client and server code.
 * Statuses mirror Stripe API 2026-09-30 (Subscription.Status) and the CHECK
 * constraint on public.subscriptions.status.
 */

import type { PaidPlanId } from "@/lib/config/plans";

export const SUBSCRIPTION_STATUSES = [
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "incomplete",
  "incomplete_expired",
  "paused",
] as const;

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export function isSubscriptionStatus(value: string): value is SubscriptionStatus {
  return (SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}

/**
 * Statuses in which the user keeps paid-plan access and must not start a
 * second subscription (they change plans on the billing page instead).
 */
export const BLOCKING_STATUSES: readonly SubscriptionStatus[] = [
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "paused",
];

/** Statuses that grant the plan's benefits. */
export const ENTITLED_STATUSES: readonly SubscriptionStatus[] = ["trialing", "active", "past_due"];

/** Statuses in which the plan can be changed (upgrade now / downgrade at period end). */
export const CHANGEABLE_STATUSES: readonly SubscriptionStatus[] = ["trialing", "active"];

/** Statuses that need the user's attention about payment. */
export const PAYMENT_PROBLEM_STATUSES: readonly SubscriptionStatus[] = [
  "past_due",
  "unpaid",
  "incomplete",
];

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  trialing: "Trial",
  active: "Active",
  past_due: "Past due",
  canceled: "Canceled",
  unpaid: "Unpaid",
  incomplete: "Payment incomplete",
  incomplete_expired: "Expired",
  paused: "Paused",
};

/** The signed-in user's subscription as shown in the UI (no Stripe ids). */
export type SubscriptionSummary = {
  id: string;
  planKey: PaidPlanId | null;
  status: SubscriptionStatus;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: string | null;
  canceledAt: string | null;
  endedAt: string | null;
  scheduledPlanKey: PaidPlanId | null;
  scheduledChangeAt: string | null;
};


