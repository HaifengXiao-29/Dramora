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
 * Cost per AI operation (PROJECT_SPEC.md §14), charged through the credit
 * service. Release status per tool lives in lib/config/release.ts.
 */
export const CREDIT_COSTS = {
  ANALYZE_DRAMA: 10,
  /** A story bible (overview, characters, world, season arc); also a full regeneration. */
  GENERATE_STORY: 15,
  /** Per started block of EPISODES_PER_OUTLINE_CHARGE episodes. */
  GENERATE_EPISODE_OUTLINE: 20,
  /** Regenerating one character of a story. */
  REGENERATE_STORY_CHARACTER: 5,
  /** Regenerating one episode of an outline. */
  REGENERATE_OUTLINE_EPISODE: 5,
  /** An episode script with its production breakdown; also a full rewrite. */
  GENERATE_EPISODE_SCRIPT: 10,
  /** Regenerating one scene of an episode script; also rewriting only one scene's dialogue. */
  REGENERATE_EPISODE_SCENE: 3,
} as const;

/** Episodes covered by one GENERATE_EPISODE_OUTLINE charge ("per 10-episode outline"). */
export const EPISODES_PER_OUTLINE_CHARGE = 10;

/** Cost of an episode outline: 1–10 episodes = 20, 11–20 = 40, … */
export function episodeOutlineCost(episodeCount: number): number {
  return CREDIT_COSTS.GENERATE_EPISODE_OUTLINE * Math.max(1, Math.ceil(episodeCount / EPISODES_PER_OUTLINE_CHARGE));
}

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
