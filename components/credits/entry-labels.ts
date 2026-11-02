import { PLANS } from "@/lib/config/plans";
import type { CreditTransaction, CreditTransactionType } from "@/lib/credits/types";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * What a credit-history row says under its type (PO decision 4, review item
 * R-14). Client-safe.
 *
 * - English shows the description stored with the ledger entry, exactly as
 *   before.
 * - Other languages show a translated label for the entries the app writes
 *   (welcome credits, plan grants, each tool's charge, refunds), recognized
 *   from the entry's type and the fixed description its service stores —
 *   the ledger's `metadata` and `reference_id` are server-side only
 *   (scripts/db/privileges-test.sql). Anything else (an operator's grant or
 *   adjustment note, a description written before this list) shows as
 *   stored. Stored text is never changed.
 */

type Entry = keyof AppI18n["m"]["credits"]["history"]["entries"];

/**
 * The descriptions the services store (data, never shown translated in
 * English), with the type they are written with: lib/analyzer/service.ts,
 * lib/stories/service.ts, lib/episodes/service.ts, lib/visual-bible/service.ts,
 * lib/media/service.ts and lib/media/settlement.ts, the welcome grant in
 * supabase/migrations/20261003120000_credits.sql. Keep in step with them
 * (tests/i18n-ledger-labels.test.ts checks each one is still written there).
 */
export const STORED_DESCRIPTIONS: Readonly<Record<string, readonly [CreditTransactionType, Entry]>> = {
  "Welcome credits": ["initial_grant", "welcome"],
  "Drama analysis": ["generation", "analysis"],
  "Story generation": ["generation", "story"],
  "Episode outline": ["generation", "outline"],
  "Character regeneration": ["generation", "character"],
  "Outline entry regeneration": ["generation", "outlineEntry"],
  "Episode script": ["generation", "episodeScript"],
  "Scene regeneration": ["generation", "scene"],
  "Dialogue regeneration": ["generation", "dialogue"],
  "Character reference image": ["generation", "characterReference"],
  "Location reference image": ["generation", "locationReference"],
  "Shot keyframe image": ["generation", "keyframe"],
  "Video clip": ["generation", "videoClip"],
  "Cast looks draft": ["generation", "castLooks"],
  "Character look redraft": ["generation", "characterLook"],
  "Location extraction": ["generation", "locations"],
  "Refund: drama analysis did not complete": ["refund", "analysisRefund"],
  "Refund: story generation did not complete": ["refund", "storyRefund"],
  "Refund: episode script did not complete": ["refund", "episodeRefund"],
  "Refund: media generation failed": ["refund", "mediaRefund"],
  // Every visual-bible run's refund (looks and locations alike).
  "Refund: visual bible draft did not complete": ["refund", "lookRefund"],
};

/** Plan grants (lib/billing/credit-policy.ts), with the plan's English name (lib/config/plans.ts). */
const PLAN_GRANTS: readonly (readonly [RegExp, Entry])[] = [
  [/^(.+) plan — monthly credits$/, "monthly"],
  [/^Upgrade to (.+) — extra credits for this period$/, "upgrade"],
];

/** The row's detail line, or null for none (the caller hides it when it equals the type's label). */
export function creditEntryDetail(
  transaction: Pick<CreditTransaction, "type" | "description">,
  i18n: AppI18n = EN_APP,
): string | null {
  const { type, description } = transaction;
  if (i18n.locale === "en" || !description) return description;
  const entries = i18n.m.credits.history.entries;

  const stored = Object.hasOwn(STORED_DESCRIPTIONS, description) ? STORED_DESCRIPTIONS[description] : undefined;
  if (stored && stored[0] === type) return entries[stored[1]];

  if (type === "subscription_grant") {
    for (const [pattern, entry] of PLAN_GRANTS) {
      const name = pattern.exec(description)?.[1];
      const plan = name ? PLANS.find((candidate) => candidate.name === name) : undefined;
      if (plan) return t(entries[entry], { plan: i18n.m.plans.plan[plan.id].name });
    }
  }
  return description;
}
