import "server-only";

import { getExpectBillingLive, getStripeKeyMode, getStripeModeProblem, isBillingConfigured } from "@/lib/billing/config";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import { PLANS, isPaidPlanId, type PlanId } from "@/lib/config/plans";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

/**
 * Plans as the public site presents them. Never contains Stripe Price IDs or
 * other environment values — only display data and whether checkout is open.
 *
 * "/" is statically prerendered, so this is evaluated at build time: Stripe
 * environment changes require a redeploy to show up on the marketing page.
 */

export type PublicPlan = {
  id: PlanId;
  name: string;
  description: string;
  priceLabel: string;
  allowanceLabel: string;
  /** A paid plan users can subscribe to from Billing right now. */
  purchasable: boolean;
};

export type PublicPricing = {
  /** Billing is configured and at least one paid plan can be bought. */
  billingLive: boolean;
  plans: PublicPlan[];
};

/**
 * `locale`: the language of the display labels (plan names, descriptions,
 * prices, allowances; the `plans` dictionaries). English equals
 * lib/config/plans.ts, formatPlanPrice and formatPlanAllowance. Ids, prices
 * and credit amounts come from configuration in every language.
 */
export function getPublicPricing(locale: Locale = DEFAULT_LOCALE): PublicPricing {
  const purchasable = new Set<string>(isBillingConfigured() ? purchasablePlanKeys() : []);
  const billingLive = purchasable.size > 0;

  // Optional deploy guard (EXPECT_BILLING_LIVE, see getExpectBillingLive):
  // fail the build if billing isn't in the expected state, if the Stripe key
  // is of the wrong mode for this deployment (getExpectedStripeMode) — even
  // while paid plans are meant to stay closed — or if paid plans are open
  // without a live key. An unrecognised value fails too: a typo must not
  // switch the guard off.
  const expected = getExpectBillingLive();
  if (expected === "invalid") throw new Error("EXPECT_BILLING_LIVE must be true or false (or unset).");
  if (expected !== null) {
    const modeProblem = getStripeModeProblem();
    if (modeProblem) throw new Error(`EXPECT_BILLING_LIVE=${expected}: ${modeProblem}.`);
    if (expected !== billingLive) {
      if (billingLive) throw new Error(`EXPECT_BILLING_LIVE=${expected} but paid plans are open.`);
      throw new Error(`EXPECT_BILLING_LIVE=${expected} but paid plans are not open.`);
    }
    if (expected && getStripeKeyMode() !== "live") {
      throw new Error("EXPECT_BILLING_LIVE=true but STRIPE_SECRET_KEY is not a live-mode key: paid plans would take test payments.");
    }
  }

  const m = getMessages(locale).plans;
  return {
    billingLive,
    plans: PLANS.map((plan) => {
      const allowance = PLAN_CREDIT_ALLOWANCES[plan.id];
      return {
        id: plan.id,
        name: m.plan[plan.id].name,
        description: m.plan[plan.id].description,
        priceLabel: t(m.price, { amount: formatNumber(plan.monthlyPriceUsd, locale) }),
        allowanceLabel: t(m.allowance[allowance.period], { count: formatNumber(allowance.credits, locale) }),
        purchasable: billingLive && isPaidPlanId(plan.id) && purchasable.has(plan.id),
      };
    }),
  };
}
