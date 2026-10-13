import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE } from "@/lib/config/credits";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { joinList, t } from "@/lib/i18n/format";
import { release as enRelease, releaseEnglishGrammar } from "@/lib/i18n/messages/en/release";
import { release as zhRelease } from "@/lib/i18n/messages/zh-CN/release";

/**
 * Release status of each stage of the production pipeline — the single place
 * that says what is live, in development or planned. The marketing page (hero
 * strip, pipeline, showcases, FAQ, pricing note), the social image and the
 * structured data all read from here, so shipping a tool means changing one
 * `status`.
 *
 * Shipping a stage: set its status to "live". The marketing ConceptFrame only
 * accepts unshipped statuses, so typecheck then fails until that showcase is
 * redrawn from the real UI (LiveFrame). Keep DASHBOARD_NAV's `comingSoon`
 * flags in sync (tests/release.test.ts checks it).
 *
 * The stages' words (names, tools, titles, what you bring and get, cost
 * units) are in the `release` dictionaries (lib/i18n/messages/<locale>/release.ts,
 * review item R-14), imported directly rather than through
 * lib/i18n/messages so this module stays client-safe: no server imports.
 */

export type StageId = "idea" | "analyze" | "story" | "episodes" | "scenes" | "production";
export type StageStatus = "live" | "in_development" | "planned";

/** The `release` copy of each interface language. */
const COPY: Readonly<Record<Locale, typeof enRelease>> = { en: enRelease, "zh-CN": zhRelease };

/** The English status labels (the social image's; getStageStatusLabels for a language). */
export const STAGE_STATUS_LABEL: Record<StageStatus, string> = { ...enRelease.statusLabels };

export type Stage = {
  number: string;
  name: string;
  /** The product tool that delivers this stage. */
  tool: string;
  status: StageStatus;
  /** Credits per use; 0 = free, null = no separate cost. */
  creditCost: number | null;
  costUnit: string | null;
  /** Shown instead of a cost when the stage has no separate one. */
  costLabel?: string;
  /** Short action title, e.g. "Open a project". */
  title: string;
  bring: string;
  get: string;
};

/** What is the same in every language: the stage's number, release status and credit cost. */
type StageFacts = Pick<Stage, "number" | "status" | "creditCost">;

const STAGE_FACTS = {
  idea: { number: "01", status: "live", creditCost: 0 },
  analyze: { number: "02", status: "live", creditCost: CREDIT_COSTS.ANALYZE_DRAMA },
  story: { number: "03", status: "live", creditCost: CREDIT_COSTS.GENERATE_STORY },
  /** Per started block of 10 episodes (lib/config/credits.ts episodeOutlineCost). */
  episodes: { number: "04", status: "live", creditCost: CREDIT_COSTS.GENERATE_EPISODE_OUTLINE },
  scenes: { number: "05", status: "live", creditCost: CREDIT_COSTS.GENERATE_EPISODE_SCRIPT },
  /** No separate cost: the dictionary's costLabel says it comes with the episode script. */
  production: { number: "06", status: "live", creditCost: null },
} as const satisfies Record<StageId, StageFacts>;

/** Each stage with its facts' literal types (statuses stay literal for ConceptFrame and the showcases). */
export type Stages = { readonly [K in StageId]: (typeof STAGE_FACTS)[K] & Omit<Stage, keyof StageFacts> };

/** A stage's words in a language, from the `release` dictionary. */
type StageCopy = {
  name: string;
  tool: string;
  costUnit?: string;
  costLabel?: string;
  title: string;
  bring: string;
  get: string;
};

function buildStage<F extends StageFacts>(facts: F, copy: StageCopy): F & Omit<Stage, keyof StageFacts> {
  return {
    number: facts.number,
    name: copy.name,
    tool: copy.tool,
    status: facts.status,
    creditCost: facts.creditCost,
    costUnit: copy.costUnit === undefined ? null : t(copy.costUnit, { episodes: EPISODES_PER_OUTLINE_CHARGE }),
    ...(copy.costLabel === undefined ? {} : { costLabel: copy.costLabel }),
    title: copy.title,
    bring: copy.bring,
    get: copy.get,
  } as F & Omit<Stage, keyof StageFacts>;
}

function buildStages(locale: Locale, facts: { readonly [K in StageId]: (typeof STAGE_FACTS)[K] }): Stages {
  const copy: Readonly<Record<StageId, StageCopy>> = COPY[locale].stages;
  return {
    idea: buildStage(facts.idea, copy.idea),
    analyze: buildStage(facts.analyze, copy.analyze),
    story: buildStage(facts.story, copy.story),
    episodes: buildStage(facts.episodes, copy.episodes),
    scenes: buildStage(facts.scenes, copy.scenes),
    production: buildStage(facts.production, copy.production),
  };
}

/**
 * The stages in English: the source of every stage's number, status and
 * credit cost at run time (getStages reads them from here in every language).
 */
export const STAGES: Stages = buildStages(DEFAULT_LOCALE, STAGE_FACTS);

export const PIPELINE_ORDER: readonly StageId[] = ["idea", "analyze", "story", "episodes", "scenes", "production"];

/** Whether a stage's tool has shipped. */
export function isLive(id: StageId): boolean {
  return (STAGES[id] as Stage).status === "live";
}

/** Wording for what a tool does, matching its status (English sentences only). */
export function statusVerb(status: StageStatus): "can" | "is being built to" | "is planned to" {
  return releaseEnglishGrammar.statusVerbs[status];
}

/** "10 credits per analysis" (the first cost of a sentence) or, `short`, "20 per 10-episode outline". */
function stageCredits(stage: Stage, locale: Locale, form: "credits" | "short" = "credits"): string {
  return t(COPY[locale].cost[form], { count: stage.creditCost ?? 0, unit: stage.costUnit ?? "" });
}

/**
 * e.g. "Free", "10 credits per analysis" (live), "Expected: 10 credits per
 * episode script" (not live yet — the cost may change), or the stage's costLabel.
 */
export function formatStageCost(id: StageId, locale: Locale = DEFAULT_LOCALE): string {
  const stage: Stage = getStages(locale)[id];
  const cost = COPY[locale].cost;
  if (stage.creditCost === 0) return cost.free;
  if (stage.creditCost === null || stage.costUnit === null) return stage.costLabel ?? cost.notSet;
  const credits = stageCredits(stage, locale);
  return stage.status === "live" ? credits : t(cost.expected, { cost: credits });
}

/** "A", "A and B", "A, B and C". */
export function joinWithAnd(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A paragraph's sentences: English puts a space between them; Chinese sentences end in 。 and run on. */
function joinSentences(sentences: string[], locale: Locale): string {
  return sentences.join(locale === "zh-CN" ? "" : " ");
}

/**
 * How credit costs stand, for the FAQ: live tools' costs as facts (one
 * sentence per tool), unshipped ones as expectations. e.g. "The Drama Analyzer
 * costs 10 credits per analysis. The Story Generator costs 15 credits per
 * story and 20 per 10-episode outline. Expected cost: 10 per episode script —
 * it may change before the Episode Generator launches."
 */
export function describeCreditCosts(locale: Locale = DEFAULT_LOCALE): string {
  const stages = getStages(locale);
  const copy = COPY[locale].creditCosts;
  const paid = PIPELINE_ORDER.map((id) => stages[id] as Stage).filter(
    (stage) => (stage.creditCost ?? 0) > 0 && stage.costUnit,
  );
  const live = paid.filter((stage) => stage.status === "live");
  const expected = paid.filter((stage) => stage.status !== "live");

  const liveTools = [...new Set(live.map((stage) => stage.tool))];
  const sentences = liveTools.map((tool) => {
    const [first, ...rest] = live.filter((stage) => stage.tool === tool);
    const costs = [stageCredits(first, locale), ...rest.map((stage) => stageCredits(stage, locale, "short"))];
    return t(copy.tool, { tool, costs: joinList(costs, "and", locale) });
  });

  if (expected.length > 0) {
    const costs = joinList(
      expected.map((stage) => stageCredits(stage, locale, "short")),
      "and",
      locale,
    );
    const tools = [...new Set(expected.map((stage) => stage.tool))];
    sentences.push(
      expected.length === 1 && tools.length === 1
        ? t(copy.expectedOne, { costs, tool: tools[0] })
        : t(copy.expectedMany, { costs }),
    );
  }
  return joinSentences(sentences, locale);
}

/** Whether any live tool spends credits yet. */
export function isAnyCreditToolLive(): boolean {
  return PIPELINE_ORDER.some((id) => {
    const stage: Stage = STAGES[id];
    return stage.status === "live" && (stage.creditCost ?? 0) > 0;
  });
}

/** Unique tool names with this status, in pipeline order. */
export function toolsByStatus(status: StageStatus, locale: Locale = DEFAULT_LOCALE): string[] {
  const stages = getStages(locale);
  const tools = PIPELINE_ORDER.map((id) => stages[id] as Stage)
    .filter((stage) => stage.status === status)
    .map((stage) => stage.tool);
  return [...new Set(tools)];
}

/** Example season: 1 story + 1 ten-episode outline + 10 episode scripts. */
export const SEASON_EXAMPLE_CREDITS =
  CREDIT_COSTS.GENERATE_STORY + CREDIT_COSTS.GENERATE_EPISODE_OUTLINE + 10 * CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;

// ------------------------------------------------------------ per language (R-14)

/**
 * The stages' copy in an interface language: names, tool names, titles,
 * what to bring and get, cost units. Ids, numbers, statuses and credit costs
 * are the same in every language: English returns STAGES itself, and other
 * languages read each stage's number, status and cost from STAGES on every
 * call, so a status change there shows in every language.
 */
export function getStages(locale: Locale = DEFAULT_LOCALE): Stages {
  if (locale === DEFAULT_LOCALE) return STAGES;
  return buildStages(locale, STAGES);
}

const STATUS_LABELS: Readonly<Record<Locale, Readonly<Record<StageStatus, string>>>> = {
  en: STAGE_STATUS_LABEL,
  "zh-CN": zhRelease.statusLabels,
};

/** The status labels ("Live", "In development", "Planned") in an interface language. */
export function getStageStatusLabels(locale: Locale = DEFAULT_LOCALE): Readonly<Record<StageStatus, string>> {
  return STATUS_LABELS[locale];
}
