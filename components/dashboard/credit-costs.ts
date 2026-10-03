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
