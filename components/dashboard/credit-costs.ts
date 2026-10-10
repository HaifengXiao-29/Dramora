import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, formatCredits } from "@/lib/config/credits";

/** What each AI tool costs, from the credit config (never hard-coded in pages). */
export function creditCostsSentence(): string {
  const c = (amount: number) => formatCredits(amount);
  return (
    `An analysis costs ${c(CREDIT_COSTS.ANALYZE_DRAMA)} credits, a story ${c(CREDIT_COSTS.GENERATE_STORY)}, ` +
    `an outline ${c(CREDIT_COSTS.GENERATE_EPISODE_OUTLINE)} per ${EPISODES_PER_OUTLINE_CHARGE} episodes ` +
    `and an episode script ${c(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT)}.`
  );
}

/**
 * The cheapest way to start an AI run from scratch: an analysis, a story or an
 * episode script (follow-up edits such as one-scene rewrites need a result first).
 * Below this, no new run can start.
 */
export const CHEAPEST_AI_RUN_COST = Math.min(
  CREDIT_COSTS.ANALYZE_DRAMA,
  CREDIT_COSTS.GENERATE_STORY,
  CREDIT_COSTS.GENERATE_EPISODE_SCRIPT,
);

/** True when the balance can't pay for any new AI run. */
export function cannotAffordAnyAIRun(balance: number): boolean {
  return balance < CHEAPEST_AI_RUN_COST;
}
