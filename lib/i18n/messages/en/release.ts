/**
 * English copy: the `release` namespace (lib/config/release.ts; review item
 * R-14) — the pipeline stages' names, tools and descriptions, their status
 * labels and how their credit costs read. Ids, numbers, statuses and credit
 * costs live in lib/config/release.ts and lib/config/credits.ts, never here.
 */
export const release = {
  /** Keyed by StageStatus. */
  statusLabels: {
    live: "Live",
    in_development: "In development",
    planned: "Planned",
  },
  /**
   * Keyed by StageId. `costUnit` follows a credit count (cost.credits / cost.short);
   * `costLabel` stands in for a cost when the stage has no separate one.
   */
  stages: {
    idea: {
      name: "Idea",
      tool: "Projects",
      title: "Open a project",
      bring: "A title, a description and a genre.",
      get: "A project for the series, with its genre and status.",
    },
    analyze: {
      name: "Analyze",
      tool: "Drama Analyzer",
      costUnit: "per analysis",
      title: "Study a drama that works",
      bring: "A script, transcript or synopsis, pasted as text.",
      get: "Notes on its hook, structure, characters, pacing and likely retention mechanisms.",
    },
    story: {
      name: "Story",
      tool: "Story Generator",
      costUnit: "per story",
      title: "Shape your own idea",
      bring: "Your premise, genre, tone, audience and episode count — optionally inspired by an analysis.",
      get: "A story bible: logline, premise, characters and relationships, world and a season arc.",
    },
    episodes: {
      name: "Episodes",
      tool: "Story Generator",
      /** {episodes}: EPISODES_PER_OUTLINE_CHARGE (lib/config/credits.ts). */
      costUnit: "per {episodes}-episode outline",
      title: "Outline the season",
      bring: "The story bible.",
      get: "An outline where every episode has a hook, a conflict, major events and a cliffhanger.",
    },
    scenes: {
      name: "Scenes",
      tool: "Episode Generator",
      costUnit: "per episode script",
      title: "Write it in scenes",
      bring: "One episode from your story's outline, plus an optional direction.",
      get: "A script of short scenes — action, dialogue with delivery notes, visual and audio direction — ending on a cliffhanger.",
    },
    production: {
      name: "Production",
      tool: "Episode Generator",
      costLabel: "Included with the episode script",
      title: "Hand off the breakdown",
      bring: "Your episode script.",
      get: "A per-scene breakdown — location, time, characters, visual and audio direction — exportable with the script as .txt or .json.",
    },
  },
  /** A stage's cost (formatStageCost). {count}: credits; {unit}: the stage's costUnit. */
  cost: {
    free: "Free",
    notSet: "Cost not set",
    /** e.g. "10 credits per analysis". */
    credits: "{count} credits {unit}",
    /** A further cost in the same sentence, e.g. "20 per 10-episode outline". */
    short: "{count} {unit}",
    /** A stage that hasn't shipped: its cost may change. {cost}: cost.credits. */
    expected: "Expected: {cost}",
  },
  /** The FAQ's summary of credit costs (describeCreditCosts). {costs}: a joined list of costs. */
  creditCosts: {
    /** One sentence per live tool. */
    tool: "The {tool} costs {costs}.",
    /** One unshipped tool's costs. */
    expectedOne: "Expected cost: {costs} — it may change before the {tool} launches.",
    /** Several unshipped costs. */
    expectedMany: "Expected costs: {costs} — they may change before each tool launches.",
  },
};

/**
 * English grammar for sentences built around a stage's status (statusVerb in
 * lib/config/release.ts): "The Drama Analyzer can break it into…". Not a
 * message of the dictionary: Chinese copy writes a whole sentence per status
 * instead (docs/i18n-glossary.md), so there is no Chinese counterpart.
 */
export const releaseEnglishGrammar = {
  statusVerbs: {
    live: "can",
    in_development: "is being built to",
    planned: "is planned to",
  },
} as const;
