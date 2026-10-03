import { describe, expect, it } from "vitest";

import {
  decideInvoiceCredits,
  monthlyCreditsReference,
  upgradeCreditsReference,
} from "@/lib/billing/credit-policy";
import { UnknownPriceError } from "@/lib/billing/errors";
import type { InvoiceLineSnapshot, InvoiceSnapshot } from "@/lib/billing/gateway";
import type { ResolvedPlan } from "@/lib/billing/plans";

const PLANS: Record<string, ResolvedPlan> = {
  price_creator: { key: "creator", name: "Creator", monthlyPriceUsd: 19, monthlyCredits: 1000, priceId: "price_creator" },
  price_pro: { key: "pro", name: "Pro", monthlyPriceUsd: 49, monthlyCredits: 3000, priceId: "price_pro" },
  price_studio: { key: "studio", name: "Studio", monthlyPriceUsd: 99, monthlyCredits: 7500, priceId: "price_studio" },
};
const resolve = (priceId: string | null | undefined) => (priceId ? PLANS[priceId] ?? null : null);

function invoice(overrides: Partial<InvoiceSnapshot> & { lines?: InvoiceLineSnapshot[] } = {}): InvoiceSnapshot {
  return {
    id: "in_1",
    status: "paid",
    billingReason: "subscription_create",
    customerId: "cus_1",
    subscriptionId: "sub_1",
    periodStart: new Date("2026-10-01T00:00:00Z"),
    periodEnd: new Date("2026-11-01T00:00:00Z"),
    lines: [{ priceId: "price_creator", proration: false, amount: 1900 }],
    livemode: false,
    ...overrides,
  };
}

describe("monthly allowance", () => {
  it("grants the plan's monthly credits for the first invoice", () => {
    const decision = decideInvoiceCredits(invoice(), resolve);
    expect(decision).toMatchObject({ kind: "monthly", amount: 1000, referenceId: "stripe:invoice:in_1:credits" });
  });

  it("grants for each renewal invoice, keyed by that invoice", () => {
    const decision = decideInvoiceCredits(
      invoice({ id: "in_2", billingReason: "subscription_cycle", lines: [{ priceId: "price_pro", proration: false, amount: 4900 }] }),
      resolve,
    );
    expect(decision).toMatchObject({ kind: "monthly", amount: 3000, referenceId: monthlyCreditsReference("in_2") });
  });

  it("uses the same reference every time for the same invoice (retries can't double-grant)", () => {
    const a = decideInvoiceCredits(invoice(), resolve);
    const b = decideInvoiceCredits(invoice(), resolve);
    expect(a.kind === "monthly" && b.kind === "monthly" && a.referenceId === b.referenceId).toBe(true);
  });

  it("falls back to the subscription's price when the invoice has no plan line", () => {
    const decision = decideInvoiceCredits(invoice({ lines: [] }), resolve, "price_studio");
    expect(decision).toMatchObject({ kind: "monthly", amount: 7500 });
  });

  it.each([
    [{ status: "open" }, "invoice status open"],
    [{ status: "void" }, "invoice status void"],
    [{ subscriptionId: null }, "not a subscription invoice"],
    [{ billingReason: "manual" }, "no credits for billing reason manual"],
    [{ billingReason: "subscription_threshold" }, "no credits for billing reason subscription_threshold"],
  ])("grants nothing for %j", (overrides, reason) => {
    expect(decideInvoiceCredits(invoice(overrides), resolve)).toEqual({ kind: "none", reason });
  });

  it("never grants for an unrecognized price — it throws for investigation", () => {
    expect(() =>
      decideInvoiceCredits(invoice({ lines: [{ priceId: "price_attacker", proration: false, amount: 1 }] }), resolve),
    ).toThrow(UnknownPriceError);
    expect(() => decideInvoiceCredits(invoice({ lines: [] }), resolve, null)).toThrow(UnknownPriceError);
  });

  it("refuses an invoice that mixes plans", () => {
    expect(() =>
      decideInvoiceCredits(
        invoice({
          lines: [
            { priceId: "price_creator", proration: false, amount: 1900 },
            { priceId: "price_studio", proration: false, amount: 9900 },
          ],
        }),
        resolve,
      ),
    ).toThrow(UnknownPriceError);
  });
});

describe("plan changes", () => {
  /** A subscription_update invoice as Stripe prorates it: `fraction` of the period is left. */
  const upgrade = (from: string, to: string, fraction = 0.5) =>
    invoice({
      id: "in_up",
      billingReason: "subscription_update",
      lines: [
        { priceId: from, proration: true, amount: -Math.round((PLANS[from]?.monthlyPriceUsd ?? 19) * 100 * fraction) },
        { priceId: to, proration: true, amount: Math.round((PLANS[to]?.monthlyPriceUsd ?? 49) * 100 * fraction) },
      ],
    });

  it("grants the extra allowance for the rest of the period (Creator → Pro, half left)", () => {
    const decision = decideInvoiceCredits(upgrade("price_creator", "price_pro"), resolve);
    expect(decision).toMatchObject({
      kind: "upgrade",
      amount: (3000 - 1000) / 2,
      referenceId: upgradeCreditsReference("in_up"),
    });
  });

  it("grants the full difference when the whole period is left (Creator → Studio)", () => {
    expect(decideInvoiceCredits(upgrade("price_creator", "price_studio", 1), resolve)).toMatchObject({ amount: 6500 });
  });

  it("prorates exactly like the charge, so a last-minute upgrade grants almost nothing", () => {
    // One day of thirty left: Stripe charges 330¢ of Studio's 9900¢.
    const decision = decideInvoiceCredits(upgrade("price_creator", "price_studio", 1 / 30), resolve);
    expect(decision).toMatchObject({ kind: "upgrade", amount: Math.floor(6500 * (330 / 9900)) });
    expect(decision.kind === "upgrade" && decision.amount).toBeLessThan(250);
  });

  it("grants nothing when there is no time left to prorate", () => {
    const decision = decideInvoiceCredits(
      invoice({
        id: "in_up",
        billingReason: "subscription_update",
        lines: [
          { priceId: "price_creator", proration: true, amount: -1 },
          { priceId: "price_studio", proration: true, amount: 1 },
        ],
      }),
      resolve,
    );
    expect(decision).toEqual({ kind: "none", reason: "creator → studio: no time left to prorate" });
  });

  it("never grants more than the full difference, whatever the charge", () => {
    const decision = decideInvoiceCredits(
      invoice({
        id: "in_up",
        billingReason: "subscription_update",
        lines: [
          { priceId: "price_creator", proration: true, amount: -1900 },
          { priceId: "price_pro", proration: true, amount: 999_999 },
        ],
      }),
      resolve,
    );
    expect(decision).toMatchObject({ amount: 2000 });
  });

  it("grants nothing on a downgrade (Pro → Creator)", () => {
    const decision = decideInvoiceCredits(upgrade("price_pro", "price_creator"), resolve);
    expect(decision).toEqual({ kind: "none", reason: "pro → creator is not an upgrade" });
  });

  it("grants nothing for an update invoice without a plan change", () => {
    const decision = decideInvoiceCredits(
      invoice({ billingReason: "subscription_update", lines: [{ priceId: "price_pro", proration: false, amount: 0 }] }),
      resolve,
    );
    expect(decision).toEqual({ kind: "none", reason: "no plan change on invoice" });
  });

  it("never grants an upgrade involving an unrecognized price", () => {
    expect(() => decideInvoiceCredits(upgrade("price_creator", "price_unknown"), resolve)).toThrow(UnknownPriceError);
    expect(() => decideInvoiceCredits(upgrade("price_unknown", "price_pro"), resolve)).toThrow(UnknownPriceError);
  });
});
