/**
 * Human wording for a subscription's state and a plan's display labels. Pure
 * (client- and server-safe). Copy comes from the app's dictionaries
 * (`app.billing`, `app.plans`; review item R-14) in the language of `i18n`,
 * English by default.
 */

import { PAYMENT_PROBLEM_STATUSES, type SubscriptionSummary } from "@/lib/billing/types";
import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import type { Plan, PlanId } from "@/lib/config/plans";
import { formatDate } from "@/lib/format";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";

/**
 * How plan changes and cancellations work — shown on Billing and the public
 * pricing. The English text (the `plans` namespace's `policy`); screens show
 * `i18n.m.plans.policy` in their own language.
 */
export const BILLING_POLICY_COPY = EN_APP.m.plans.policy;

/** One line describing what happens next, e.g. "Renews on Oct 31, 2026". */
export function describeSubscription(subscription: SubscriptionSummary, i18n: AppI18n = EN_APP): string {
  const { status } = subscription;
  const m = i18n.m.billing.describe;
  const date = (iso: string) => formatDate(iso, i18n.locale);

  if (status === "canceled" || status === "incomplete_expired") {
    const ended = subscription.endedAt ?? subscription.canceledAt;
    return ended ? t(m.endedOn, { date: date(ended) }) : m.ended;
  }
  if (PAYMENT_PROBLEM_STATUSES.includes(status)) {
    return status === "incomplete" ? m.firstPaymentPending : m.paymentFailed;
  }
  if (status === "paused") return m.paused;

  const cancelDate = subscription.cancelAt ?? (subscription.cancelAtPeriodEnd ? subscription.currentPeriodEnd : null);
  if (cancelDate) return t(m.cancelsOn, { date: date(cancelDate) });

  if (subscription.scheduledPlanKey && subscription.scheduledChangeAt) {
    return t(m.changesOn, { plan: planName(subscription.scheduledPlanKey, i18n), date: date(subscription.scheduledChangeAt) });
  }
  return subscription.currentPeriodEnd ? t(m.renewsOn, { date: date(subscription.currentPeriodEnd) }) : m.active;
}

/** Whether the subscription is scheduled to end (cancel at period end / cancel_at). */
export function isCanceling(subscription: SubscriptionSummary): boolean {
  return (
    (subscription.status === "active" || subscription.status === "trialing") &&
    (subscription.cancelAtPeriodEnd || subscription.cancelAt !== null)
  );
}

// ------------------------------------------------------------- plan labels
//
// A plan's display name, price and allowance in the language of `i18n`. The
// English equals lib/config/plans.ts (`name`, formatPlanPrice) and
// formatPlanAllowance (lib/config/credits.ts), which stay as they are.

/** e.g. "Creator" / "创作者版". */
export function planName(id: PlanId, i18n: AppI18n = EN_APP): string {
  return i18n.m.plans.plan[id].name;
}

/** e.g. "For individual creators publishing regularly.". */
export function planDescription(id: PlanId, i18n: AppI18n = EN_APP): string {
  return i18n.m.plans.plan[id].description;
}

/** The monthly price, e.g. "$19" / "US$19" (formatPlanPrice). */
export function planPrice(plan: Plan, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.plans.price, { amount: formatNumber(plan.monthlyPriceUsd, i18n.locale) });
}

/** The price per month on Billing, e.g. "$49/month" / "US$49 / 月". */
export function planPricePerMonth(plan: Plan, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.billing.pricePerMonth, { price: planPrice(plan, i18n) });
}

/** e.g. "1,000 credits / month" or "100 credits on signup" (formatPlanAllowance). */
export function planAllowance(id: PlanId, i18n: AppI18n = EN_APP): string {
  const { credits, period } = PLAN_CREDIT_ALLOWANCES[id];
  return t(i18n.m.plans.allowance[period], { count: formatNumber(credits, i18n.locale) });
}
