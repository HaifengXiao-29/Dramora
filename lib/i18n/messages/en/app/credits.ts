import type { CreditTransactionType } from "@/lib/credits/types";

/**
 * English copy: `app.credits` — the Credits page and credit components (history, amounts, top-up hint) (review item R-14, phase 2).
 */
export const credits = {
  /** app/(app)/dashboard/credits/page.tsx. */
  page: {
    title: "Credits",
    description: "Your balance and every change to it.",
    unavailableTitle: "Credits unavailable",
    balance: "Current balance",
    /** After the balance, e.g. "1,240 available". */
    available: "available",
    /** {costs}: what each tool costs (creditCostsSentence, components/dashboard/credit-costs.ts). */
    balanceFooter: "{costs} Failed runs are refunded automatically.",
    received: "Total received",
    /** {plan}: the plan's name; {allowance}: e.g. "1,000 credits / month". */
    planAllowance: "{plan} plan: {allowance}. <link>View plans</link>",
    viewPlans: "View plans",
    historyTitle: "History",
    historyDescription: "Every credit added or used, newest first.",
    historyFailed: "We couldn't load your credit history. Please refresh to try again.",
  },
  /** components/credits/credit-history.tsx. */
  history: {
    emptyTitle: "No credit activity yet",
    emptyDescription: "Credits you receive and use will appear here.",
    caption: "Credit history, newest first",
    columns: { date: "Date", activity: "Activity", amount: "Amount", balance: "Balance" },
    loading: "Loading…",
    loadMore: "Load more",
    end: "That's everything.",
    loadMoreFailed: "Couldn't load more history. Please try again.",
    /** A ledger entry's type (equals CREDIT_TRANSACTION_LABELS, lib/credits/types.ts). */
    types: {
      initial_grant: "Welcome credits",
      purchase: "Credit purchase",
      subscription_grant: "Plan credits",
      generation: "AI generation",
      refund: "Refund",
      admin_grant: "Credit grant",
      adjustment: "Adjustment",
    } satisfies Record<CreditTransactionType, string>,
    /**
     * What an entry records, recognized from its type and the description the
     * services store (components/credits/entry-labels.ts). English shows the
     * stored description itself (PO decision 4); these label it in other
     * languages. {plan}: a plan's name.
     */
    entries: {
      welcome: "Welcome credits",
      monthly: "{plan} plan — monthly credits",
      upgrade: "Upgrade to {plan} — extra credits for this period",
      analysis: "Drama analysis",
      story: "Story generation",
      outline: "Episode outline",
      character: "Character regeneration",
      outlineEntry: "Outline entry regeneration",
      episodeScript: "Episode script",
      scene: "Scene regeneration",
      dialogue: "Dialogue regeneration",
      characterReference: "Character reference image",
      locationReference: "Location reference image",
      keyframe: "Shot keyframe image",
      videoClip: "Video clip",
      castLooks: "Cast looks draft",
      characterLook: "Character look redraft",
      locations: "Location extraction",
      analysisRefund: "Refund: drama analysis did not complete",
      storyRefund: "Refund: story generation did not complete",
      episodeRefund: "Refund: episode script did not complete",
      mediaRefund: "Refund: media generation failed",
      lookRefund: "Refund: visual bible draft did not complete",
    },
  },
  /** components/credits/credit-amount.tsx: what a screen reader says for "+100" / "−20". */
  amount: {
    added: { one: "Added {count} credit", other: "Added {count} credits" },
    used: { one: "Used {count} credit", other: "Used {count} credits" },
  },
  /** components/credits/credit-top-up-hint.tsx: after a "not enough credits" sentence. */
  topUp: {
    upgrade: "Add credits with a plan to continue — <link>view plans</link>.",
    manage: "Your subscription needs attention before you can change plans — <link>open Billing</link>.",
    /** {plan}: the plan's name; {count}: its monthly credits; {date}: the renewal date. */
    renewalOn: "You're on the largest plan ({plan}); your next {count} credits arrive on {date}.",
    renewalNext: "You're on the largest plan ({plan}); your next {count} credits arrive at your next renewal.",
    unavailable: "More credits can't be added right now; your saved work stays available.",
  },
};
