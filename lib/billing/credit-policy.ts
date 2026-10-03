/**
 * Subscription credit policy — a pure function from a paid Stripe invoice to
 * the credit grant it earns. No I/O; the billing service executes the result
 * through the credit service (grantCredits) with the returned reference.
 *
 * Policy
 * ------
 * - The ONLY event that grants subscription credits is `invoice.paid`.
 *   Checkout and subscription events never grant, so the first period is
 *   granted exactly once (by the first invoice, billing_reason
 *   `subscription_create`).
 * - Monthly allowance: invoices with billing_reason `subscription_create` or
 *   `subscription_cycle` grant the plan's monthlyCredits, once per invoice:
 *     reference  stripe:invoice:{invoiceId}:credits
 * - Upgrade: the app changes the price immediately and Stripe invoices the
 *   prorated difference (proration_behavior=always_invoice). That paid
 *   `subscription_update` invoice grants the extra allowance for the rest of
 *   the period, prorated exactly like the charge:
 *     extra    = newPlan.monthlyCredits − previousPlan.monthlyCredits
 *     fraction = (new plan's proration charge) ÷ (new plan's monthly price)
 *     amount   = floor(extra × fraction)
 *   once per invoice:
 *     reference  stripe:invoice:{invoiceId}:upgrade-credits
 *   Stripe computes that charge from the time left in the period, so an
 *   upgrade the day before renewal costs — and grants — almost nothing, and
 *   credits are always paid for at the plan's own rate. Both plans come from
 *   the invoice's own proration lines, so the result depends only on Stripe's
 *   data.
 * - Downgrades grant nothing and never remove credits. They are scheduled for
 *   the end of the period (no refund), and the lower allowance starts with the
 *   next `subscription_cycle` invoice. There is no customer path to an
 *   immediate, refunded downgrade: plan switching is disabled in the Billing
 *   Portal and the app only schedules downgrades.
 * - Credit amounts always come from server configuration via the plan
 *   resolver — never from Stripe metadata. Unknown prices throw
 *   UnknownPriceError: no credits, the event is retried/investigated.
 */

import { UnknownPriceError } from "@/lib/billing/errors";
import type { InvoiceSnapshot } from "@/lib/billing/gateway";
import type { ResolvedPlan } from "@/lib/billing/plans";

export type CreditGrantDecision =
  | {
      kind: "monthly";
      plan: ResolvedPlan;
      amount: number;
      referenceId: string;
      description: string;
    }
  | {
      kind: "upgrade";
      from: ResolvedPlan;
      to: ResolvedPlan;
      amount: number;
      referenceId: string;
      description: string;
    }
  | { kind: "none"; reason: string };

type Resolver = (priceId: string | null | undefined) => ResolvedPlan | null;

const ALLOWANCE_REASONS = new Set(["subscription_create", "subscription_cycle"]);

export function monthlyCreditsReference(invoiceId: string): string {
  return `stripe:invoice:${invoiceId}:credits`;
}

export function upgradeCreditsReference(invoiceId: string): string {
  return `stripe:invoice:${invoiceId}:upgrade-credits`;
}

export function decideInvoiceCredits(
  invoice: InvoiceSnapshot,
  resolvePlan: Resolver,
  /** The subscription's current price, used if the invoice has no plan line. */
  subscriptionPriceId: string | null = null,
): CreditGrantDecision {
  if (invoice.status !== "paid") return { kind: "none", reason: `invoice status ${invoice.status}` };
  if (!invoice.subscriptionId) return { kind: "none", reason: "not a subscription invoice" };

  const reason = invoice.billingReason ?? "unknown";

  if (ALLOWANCE_REASONS.has(reason)) {
    const planPrices = [
      ...new Set(
        invoice.lines
          .filter((line) => !line.proration && line.priceId && line.amount >= 0)
          .map((line) => line.priceId as string),
      ),
    ];
    if (planPrices.length > 1) {
      throw new UnknownPriceError(planPrices.join(","), "invoice has more than one plan price");
    }
    const priceId = planPrices[0] ?? subscriptionPriceId;
    const plan = resolvePlan(priceId);
    if (!plan) throw new UnknownPriceError(priceId, `monthly credits for ${invoice.id}`);

    return {
      kind: "monthly",
      plan,
      amount: plan.monthlyCredits,
      referenceId: monthlyCreditsReference(invoice.id),
      description: `${plan.name} plan — monthly credits`,
    };
  }

  if (reason === "subscription_update") {
    const prorations = invoice.lines.filter((line) => line.proration && line.priceId);
    const charge = prorations.filter((l) => l.amount > 0).sort((a, b) => b.amount - a.amount)[0];
    const credit = prorations.filter((l) => l.amount < 0).sort((a, b) => a.amount - b.amount)[0];
    if (!charge || !credit) return { kind: "none", reason: "no plan change on invoice" };

    const to = resolvePlan(charge.priceId);
    if (!to) throw new UnknownPriceError(charge.priceId, `upgrade target on ${invoice.id}`);
    const from = resolvePlan(credit.priceId);
    if (!from) throw new UnknownPriceError(credit.priceId, `upgrade source on ${invoice.id}`);

    const extra = to.monthlyCredits - from.monthlyCredits;
    if (extra <= 0) return { kind: "none", reason: `${from.key} → ${to.key} is not an upgrade` };

    const fraction = Math.min(1, Math.max(0, charge.amount / (to.monthlyPriceUsd * 100)));
    const amount = Math.floor(extra * fraction);
    if (amount <= 0) return { kind: "none", reason: `${from.key} → ${to.key}: no time left to prorate` };

    return {
      kind: "upgrade",
      from,
      to,
      amount,
      referenceId: upgradeCreditsReference(invoice.id),
      description: `Upgrade to ${to.name} — extra credits for this period`,
    };
  }

  return { kind: "none", reason: `no credits for billing reason ${reason}` };
}
