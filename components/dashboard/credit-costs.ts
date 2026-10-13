import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE } from "@/lib/config/credits";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";

/** What each AI tool costs, from the credit config (never hard-coded in pages). */
export function creditCostsSentence(i18n: AppI18n = EN_APP): string {
  const n = (amount: number) => formatNumber(amount, i18n.locale);
  return t(i18n.m.dashboard.costs.sentence, {
    analysisCredits: creditsLabel(CREDIT_COSTS.ANALYZE_DRAMA, i18n),
    story: n(CREDIT_COSTS.GENERATE_STORY),
    outline: n(CREDIT_COSTS.GENERATE_EPISODE_OUTLINE),
    episodes: EPISODES_PER_OUTLINE_CHARGE,
    script: n(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT),
  });
}

/** An analysis's cost, e.g. "10 credits per analysis". */
export function analysisCostLabel(i18n: AppI18n = EN_APP): string {
  return t(i18n.m.dashboard.costs.analysis, { credits: creditsLabel(CREDIT_COSTS.ANALYZE_DRAMA, i18n) });
}

/** A story's and an outline's cost, e.g. "15 credits per story, 20 per 10-episode outline". */
export function storyCostLabel(i18n: AppI18n = EN_APP): string {
  return t(i18n.m.dashboard.costs.story, {
    storyCredits: creditsLabel(CREDIT_COSTS.GENERATE_STORY, i18n),
    outlineCost: formatNumber(CREDIT_COSTS.GENERATE_EPISODE_OUTLINE, i18n.locale),
    episodes: EPISODES_PER_OUTLINE_CHARGE,
  });
}

/** An episode script's and a one-scene regeneration's cost, e.g. "10 credits per episode script, 3 to regenerate one scene". */
export function episodeCostLabel(i18n: AppI18n = EN_APP): string {
  return t(i18n.m.dashboard.costs.episode, {
    scriptCredits: creditsLabel(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT, i18n),
    sceneCost: formatNumber(CREDIT_COSTS.REGENERATE_EPISODE_SCENE, i18n.locale),
  });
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
