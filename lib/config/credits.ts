import type { PlanId } from "@/lib/config/plans";

/**
 * Credit configuration — the single place to change credit amounts. Business
 * logic lives in lib/credits; this file only holds values and formatting.
 */

/** Credits every new account receives once, at signup. */
export const FREE_SIGNUP_CREDITS = 100;

/** Credits each plan includes. Paid plans renew monthly once billing ships. */
export const PLAN_CREDIT_ALLOWANCES: Record<
  PlanId,
  { credits: number; period: "signup" | "month" }
> = {
  free: { credits: FREE_SIGNUP_CREDITS, period: "signup" },
  creator: { credits: 1_000, period: "month" },
  pro: { credits: 3_000, period: "month" },
  studio: { credits: 7_500, period: "month" },
};

/**
 * Planned cost per AI operation (PROJECT_SPEC.md §14). Nothing is charged yet:
 * AI features arrive in later milestones and will read these values.
 */
export const CREDIT_COSTS = {
  ANALYZE_DRAMA: 10,
  GENERATE_STORY: 15,
  GENERATE_EPISODE_OUTLINE: 20,
  GENERATE_EPISODE_SCRIPT: 10,
} as const;

export const CREDIT_LIMITS = {
  /** Largest single grant/deduction the app will request (the DB allows more). */
  maxOperationAmount: 1_000_000,
  referenceIdMaxLength: 200,
  descriptionMaxLength: 500,
  /** Serialized metadata size cap (the DB enforces 8 KB). */
  metadataMaxBytes: 4_096,
} as const;

/** Transactions per page on the credit history screen. */
export const CREDIT_HISTORY_PAGE_SIZE = 20;

const creditFormatter = new Intl.NumberFormat("en-US");

/** e.g. 1000 → "1,000". */
export function formatCredits(amount: number): string {
  return creditFormatter.format(amount);
}

/** Signed amount for ledgers, e.g. +100 / −20 (uses a true minus sign). */
export function formatCreditDelta(amount: number): string {
  const magnitude = creditFormatter.format(Math.abs(amount));
  return amount < 0 ? `−${magnitude}` : `+${magnitude}`;
}

/** e.g. "1,000 credits / month" or "100 credits on signup". */
export function formatPlanAllowance(planId: PlanId): string {
  const { credits, period } = PLAN_CREDIT_ALLOWANCES[planId];
  const amount = `${formatCredits(credits)} credits`;
  return period === "month" ? `${amount} / month` : `${amount} on signup`;
}
