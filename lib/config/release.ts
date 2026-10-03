import { CREDIT_COSTS } from "@/lib/config/credits";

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
 * Client-safe: no server imports.
 */

export type StageId = "idea" | "analyze" | "story" | "episodes" | "scenes" | "production";
export type StageStatus = "live" | "in_development" | "planned";

export const STAGE_STATUS_LABEL: Record<StageStatus, string> = {
  live: "Live",
  in_development: "In development",
  planned: "Planned",
};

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

export const STAGES = {
  idea: {
    number: "01",
    name: "Idea",
    tool: "Projects",
    status: "live",
    creditCost: 0,
    costUnit: null,
    title: "Open a project",
    bring: "A title, a description and a genre.",
    get: "A project for the series, with its genre and status.",
  },
  analyze: {
    number: "02",
    name: "Analyze",
    tool: "Drama Analyzer",
    status: "live",
    creditCost: CREDIT_COSTS.ANALYZE_DRAMA,
    costUnit: "per analysis",
    title: "Study a drama that works",
    bring: "A script, transcript or synopsis, pasted as text.",
    get: "Notes on its hook, structure, characters, pacing and likely retention mechanisms.",
  },
  story: {
    number: "03",
    name: "Story",
    tool: "Story Generator",
    status: "live",
    creditCost: CREDIT_COSTS.GENERATE_STORY,
    costUnit: "per story",
    title: "Shape your own idea",
    bring: "Your premise, genre, tone, audience and episode count — optionally inspired by an analysis.",
    get: "A story bible: logline, premise, characters and relationships, world and a season arc.",
  },
  episodes: {
    number: "04",
    name: "Episodes",
    tool: "Story Generator",
    status: "live",
    /** Per started block of 10 episodes (lib/config/credits.ts episodeOutlineCost). */
    creditCost: CREDIT_COSTS.GENERATE_EPISODE_OUTLINE,
    costUnit: "per 10-episode outline",
    title: "Outline the season",
    bring: "The story bible.",
    get: "An outline where every episode has a hook, a conflict, major events and a cliffhanger.",
  },
  scenes: {
    number: "05",
    name: "Scenes",
    tool: "Episode Generator",
    status: "live",
    creditCost: CREDIT_COSTS.GENERATE_EPISODE_SCRIPT,
    costUnit: "per episode script",
    title: "Write it in scenes",
    bring: "One episode from your story's outline, plus an optional direction.",
    get: "A script of short scenes — action, dialogue with delivery notes, visual and audio direction — ending on a cliffhanger.",
  },
  production: {
    number: "06",
    name: "Production",
    tool: "Episode Generator",
    status: "live",
    creditCost: null,
    costUnit: null,
    costLabel: "Included with the episode script",
    title: "Hand off the breakdown",
    bring: "Your episode script.",
    get: "A per-scene breakdown — location, time, characters, visual and audio direction — exportable with the script as .txt or .json.",
  },
} as const satisfies Record<StageId, Stage>;

export const PIPELINE_ORDER: readonly StageId[] = ["idea", "analyze", "story", "episodes", "scenes", "production"];

/** Whether a stage's tool has shipped. */
export function isLive(id: StageId): boolean {
  return (STAGES[id] as Stage).status === "live";
}

/** Wording for what a tool does, matching its status. */
export function statusVerb(status: StageStatus): "can" | "is being built to" | "is planned to" {
  if (status === "live") return "can";
  return status === "in_development" ? "is being built to" : "is planned to";
}

/**
 * e.g. "Free", "10 credits per analysis" (live), "Expected: 10 credits per
 * episode script" (not live yet — the cost may change), or the stage's costLabel.
 */
export function formatStageCost(id: StageId): string {
  const stage: Stage = STAGES[id];
  if (stage.creditCost === 0) return "Free";
  if (stage.creditCost === null || stage.costUnit === null) return stage.costLabel ?? "Cost not set";
  const cost = `${stage.creditCost} credits ${stage.costUnit}`;
  return stage.status === "live" ? cost : `Expected: ${cost}`;
}

/** "A", "A and B", "A, B and C". */
export function joinWithAnd(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * How credit costs stand, for the FAQ: live tools' costs as facts (one
 * sentence per tool), unshipped ones as expectations. e.g. "The Drama Analyzer
 * costs 10 credits per analysis. The Story Generator costs 15 credits per
 * story and 20 per 10-episode outline. Expected cost: 10 per episode script —
 * it may change before the Episode Generator launches."
 */
export function describeCreditCosts(): string {
  const paid = PIPELINE_ORDER.map((id) => STAGES[id] as Stage).filter(
    (stage) => (stage.creditCost ?? 0) > 0 && stage.costUnit,
  );
  const live = paid.filter((stage) => stage.status === "live");
  const expected = paid.filter((stage) => stage.status !== "live");

  const liveTools = [...new Set(live.map((stage) => stage.tool))];
  const sentences = liveTools.map((tool) => {
    const [first, ...rest] = live.filter((stage) => stage.tool === tool);
    const costs = [`${first.creditCost} credits ${first.costUnit}`, ...rest.map((stage) => `${stage.creditCost} ${stage.costUnit}`)];
    return `The ${tool} costs ${joinWithAnd(costs)}.`;
  });

  if (expected.length > 0) {
    const costs = joinWithAnd(expected.map((stage) => `${stage.creditCost} ${stage.costUnit}`));
    const tools = [...new Set(expected.map((stage) => stage.tool))];
    sentences.push(
      expected.length === 1 && tools.length === 1
        ? `Expected cost: ${costs} — it may change before the ${tools[0]} launches.`
        : `Expected costs: ${costs} — they may change before each tool launches.`,
    );
  }
  return sentences.join(" ");
}

/** Whether any live tool spends credits yet. */
export function isAnyCreditToolLive(): boolean {
  return PIPELINE_ORDER.some((id) => {
    const stage: Stage = STAGES[id];
    return stage.status === "live" && (stage.creditCost ?? 0) > 0;
  });
}

/** Unique tool names with this status, in pipeline order. */
export function toolsByStatus(status: StageStatus): string[] {
  const tools = PIPELINE_ORDER.map((id) => STAGES[id] as Stage)
    .filter((stage) => stage.status === status)
    .map((stage) => stage.tool);
  return [...new Set(tools)];
}

/** Example season: 1 story + 1 ten-episode outline + 10 episode scripts. */
export const SEASON_EXAMPLE_CREDITS =
  CREDIT_COSTS.GENERATE_STORY + CREDIT_COSTS.GENERATE_EPISODE_OUTLINE + 10 * CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
