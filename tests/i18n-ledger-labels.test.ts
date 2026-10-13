import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { STORED_DESCRIPTIONS, creditEntryDetail } from "@/components/credits/entry-labels";
import { PLANS } from "@/lib/config/plans";
import { EN_APP } from "@/lib/i18n/app";
import { zhCNApp } from "@/lib/i18n/messages/zh-CN/app";

/*
 * Credit history in Chinese (review item R-14, PO decision 4): the ledger
 * stores English descriptions, which English shows as stored; Chinese shows
 * a label recognized from the entry's type and the fixed description the
 * service writes. The descriptions are copied in components/credits/
 * entry-labels.ts, so a service that rewords its description would quietly
 * fall back to the English text: each one must still be written by its
 * service, and every plan grant must be recognized.
 */

const ZH = { locale: "zh-CN" as const, m: zhCNApp };
const CJK = /[㐀-鿿]/;

/** Where each description is written (the ledger's writers). */
const WRITERS = [
  "lib/analyzer/service.ts",
  "lib/stories/service.ts",
  "lib/episodes/service.ts",
  "lib/visual-bible/service.ts",
  "lib/media/service.ts",
  "lib/media/settlement.ts",
  "supabase/migrations/20261003120000_credits.sql",
];
const sources = WRITERS.map((file) => readFileSync(file, "utf8")).join("\n");

describe("credit history labels in Chinese", () => {
  it.each(Object.entries(STORED_DESCRIPTIONS))("%s is still what a service stores, and reads in Chinese", (description, [type]) => {
    expect(sources.includes(`"${description}"`) || sources.includes(`'${description}'`), `${description} is no longer written by ${WRITERS.join(", ")}`).toBe(true);
    expect(creditEntryDetail({ type, description }, ZH)).toMatch(CJK);
    // English always shows the stored text.
    expect(creditEntryDetail({ type, description }, EN_APP)).toBe(description);
  });

  it("recognize every plan's grants (lib/billing/credit-policy.ts)", () => {
    const policy = readFileSync("lib/billing/credit-policy.ts", "utf8");
    expect(policy).toContain("description: `${plan.name} plan — monthly credits`");
    expect(policy).toContain("description: `Upgrade to ${to.name} — extra credits for this period`");
    for (const plan of PLANS) {
      const monthly = creditEntryDetail({ type: "subscription_grant", description: `${plan.name} plan — monthly credits` }, ZH);
      const upgrade = creditEntryDetail({ type: "subscription_grant", description: `Upgrade to ${plan.name} — extra credits for this period` }, ZH);
      expect(monthly).toMatch(CJK);
      expect(monthly).toContain(zhCNApp.plans.plan[plan.id].name);
      expect(upgrade).toContain(zhCNApp.plans.plan[plan.id].name);
    }
  });

  it("show anything else as stored (an operator's note, a description of the wrong type)", () => {
    expect(creditEntryDetail({ type: "admin_grant", description: "Goodwill credit from support" }, ZH)).toBe("Goodwill credit from support");
    expect(creditEntryDetail({ type: "refund", description: "Drama analysis" }, ZH)).toBe("Drama analysis");
  });
});
