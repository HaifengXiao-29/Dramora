/**
 * Human wording for a subscription's state. Pure (client- and server-safe).
 */

import { PAYMENT_PROBLEM_STATUSES, type SubscriptionSummary } from "@/lib/billing/types";
import { getPlan } from "@/lib/config/plans";
import { formatDate } from "@/lib/format";

/** How plan changes and cancellations work — shown on Billing and the public pricing. */
export const BILLING_POLICY_COPY =
  "Upgrades start right away: you pay the prorated difference and get the extra credits for the rest of the period. Downgrades and cancellations take effect at the end of the billing period, and credits you already have are never removed.";

/** One line describing what happens next, e.g. "Renews on Oct 31, 2026". */
export function describeSubscription(subscription: SubscriptionSummary): string {
  const { status } = subscription;

  if (status === "canceled" || status === "incomplete_expired") {
    const ended = subscription.endedAt ?? subscription.canceledAt;
    return ended ? `Ended on ${formatDate(ended)}` : "Ended";
  }
  if (PAYMENT_PROBLEM_STATUSES.includes(status)) {
    return status === "incomplete"
      ? "The first payment hasn't completed yet."
      : "A payment failed. Update your payment method to keep your plan.";
  }
  if (status === "paused") return "Paused — add a payment method to resume.";

  const cancelDate = subscription.cancelAt ?? (subscription.cancelAtPeriodEnd ? subscription.currentPeriodEnd : null);
  if (cancelDate) return `Your subscription will cancel on ${formatDate(cancelDate)}.`;

  if (subscription.scheduledPlanKey && subscription.scheduledChangeAt) {
    return `Changes to ${getPlan(subscription.scheduledPlanKey).name} on ${formatDate(subscription.scheduledChangeAt)}`;
  }
  return subscription.currentPeriodEnd ? `Renews on ${formatDate(subscription.currentPeriodEnd)}` : "Active";
}

/** Whether the subscription is scheduled to end (cancel at period end / cancel_at). */
export function isCanceling(subscription: SubscriptionSummary): boolean {
  return (
    (subscription.status === "active" || subscription.status === "trialing") &&
    (subscription.cancelAtPeriodEnd || subscription.cancelAt !== null)
  );
}
