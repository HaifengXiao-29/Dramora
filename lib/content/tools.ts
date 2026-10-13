import { ANALYZER_LIMITS, SOURCE_KINDS } from "@/lib/config/analyzer";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, FREE_SIGNUP_CREDITS, episodeOutlineCost } from "@/lib/config/credits";
import { EPISODE_LIMITS, EPISODE_VERSION_HISTORY_LIMIT } from "@/lib/config/episodes";
import { SEASON_EXAMPLE_CREDITS, formatStageCost, getStages, isLive, type Stage, type StageId } from "@/lib/config/release";
import { EPISODE_LENGTHS, STORY_LIMITS, STORY_PLATFORMS, STORY_VERSION_HISTORY_LIMIT } from "@/lib/config/stories";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, joinList, plural, t } from "@/lib/i18n/format";
import { getMessages, type Messages } from "@/lib/i18n/messages";

/**
 * Public product pages for the AI tools (/tools and /tools/<slug>, and their
 * /zh copies) — the one content config behind their copy, metadata, sitemap
 * entries, structured data and cross-links. Names, costs and limits are read
 * from lib/config/* so the pages can't drift from what the product charges
 * and allows; a tool's page exists only while every stage it delivers is live
 * (PUBLISHED_TOOLS).
 *
 * Keep it honest: what the tool takes, what it returns, what it costs and
 * where it stops. No ratings, testimonials, usage numbers or promises of
 * results, and nothing about video, voice or image generation (there is none).
 *
 * Per interface language (review item R-14): the copy lives in the `tools`
 * and `labels` dictionaries (lib/i18n/messages); each language's catalog is
 * built once, on first use. The English exports (TOOLS, PUBLISHED_TOOLS,
 * TOOLS_INDEX, getTool) are the English catalog. Server-side (it reads the
 * dictionaries); no React.
 */

export const TOOL_SLUGS = ["drama-analyzer", "story-generator", "episode-generator"] as const;
export type ToolSlug = (typeof TOOL_SLUGS)[number];

export type QuestionAndAnswer = { question: string; answer: string };

/** One priced operation; `credits: 0` is free. */
export type ToolCost = { operation: string; credits: number };

export type ToolStep = { title: string; detail: string };

export type ToolContent = {
  slug: ToolSlug;
  /** The product tool name (lib/config/release.ts). */
  name: string;
  /** Pipeline stages this tool delivers, in order. */
  stages: readonly StageId[];
  /** <title> before the brand suffix, and the meta description (≈150–160 characters). */
  seoTitle: string;
  seoDescription: string;
  /** The h1: a label line (the tool) and a display line. */
  headline: string;
  lead: string;
  /** One line for cards and related-tool links. */
  summary: string;
  /** Where a signed-in user opens the tool (signed-out visitors are sent to sign in first). */
  appHref: string;
  bring: string[];
  get: string[];
  steps: ToolStep[];
  costs: ToolCost[];
  /** How charging, failures and refunds work for this tool. */
  costNote: string;
  limits: string[];
  faqs: QuestionAndAnswer[];
  related: ToolSlug[];
};

/** The tools index page's own copy. */
export type ToolsIndexContent = { seoTitle: string; seoDescription: string; headline: string; lead: string };

// ------------------------------------------------------------ building one language's copy

/**
 * Sentence rules that differ per language. English lowercases plain-word
 * labels inside a sentence ("Other", "Short-drama app", but not "TikTok" or
 * "YouTube Shorts") and words the episode lengths "from about 1 minute to 3
 * minutes"; Chinese keeps the labels and says "约 1 分钟到 3 分钟".
 */
type Grammar = {
  inSentence: (label: string) => string;
  shortestLength: (label: string) => string;
  longestLength: (label: string) => string;
};

const GRAMMAR: Readonly<Record<Locale, Grammar>> = {
  en: {
    inSentence: (label) => (/^[A-Z][a-z-]+( [a-z-]+)*$/.test(label) ? label.toLowerCase() : label),
    shortestLength: (label) => label.replace(/^About /, "about "),
    longestLength: (label) => label.replace(/^About /, ""),
  },
  "zh-CN": {
    inSentence: (label) => label,
    shortestLength: (label) => label,
    longestLength: (label) => label.replace(/^约\s*/, ""),
  },
};

/** What every tool's copy is built from, in one language. */
type Context = {
  locale: Locale;
  m: Messages;
  stages: Readonly<Record<StageId, Stage>>;
  /** "10 credits". */
  credits: (amount: number) => string;
  /** "200–30,000". */
  range: (min: number, max: number) => string;
  /** A count with grouping ("4,000"). */
  count: (value: number) => string;
  refundRule: string;
};

function context(locale: Locale): Context {
  const m = getMessages(locale);
  const count = (value: number) => formatNumber(value, locale);
  return {
    locale,
    m,
    stages: getStages(locale),
    credits: (amount) => t(m.tools.common.creditsAmount, { amount: count(amount) }),
    range: (min, max) => t(m.tools.common.range, { min: count(min), max: count(max) }),
    count,
    refundRule: m.tools.common.refundRule,
  };
}

/** Outline prices per band of episodes, e.g. "Outline 3–10 episodes" = 20, "Outline 11–20 episodes" = 40. */
function outlineCosts(c: Context): ToolCost[] {
  const rows: ToolCost[] = [];
  for (let start = 1; start <= STORY_LIMITS.episodesMax; start += EPISODES_PER_OUTLINE_CHARGE) {
    const from = Math.max(start, STORY_LIMITS.episodesMin);
    const to = Math.min(start + EPISODES_PER_OUTLINE_CHARGE - 1, STORY_LIMITS.episodesMax);
    if (from > to) continue;
    rows.push({ operation: t(c.m.tools.common.outlineBand, { from, to }), credits: episodeOutlineCost(to) });
  }
  return rows;
}

function analyzerContent(c: Context): ToolContent {
  const copy = c.m.tools.analyzer;
  const grammar = GRAMMAR[c.locale];
  const tool = c.stages.analyze.tool;
  const storyTool = c.stages.story.tool;
  const analysisCost = CREDIT_COSTS.ANALYZE_DRAMA;
  const cost = c.credits(analysisCost);
  const sourceRange = c.range(ANALYZER_LIMITS.sourceMin, ANALYZER_LIMITS.sourceMax);
  /** "script, transcript, synopsis or other". */
  const kinds = joinList(
    SOURCE_KINDS.map((kind) => grammar.inSentence(c.m.labels.sourceKinds[kind.value])),
    "or",
    c.locale,
  );

  return {
    slug: "drama-analyzer",
    name: tool,
    stages: ["analyze"],
    seoTitle: t(copy.seoTitle, { tool }),
    seoDescription: t(copy.seoDescription, { cost }),
    headline: copy.headline,
    lead: copy.lead,
    summary: c.stages.analyze.get,
    appHref: "/dashboard/analyzer",
    bring: [
      t(copy.bring.text, { range: sourceRange }),
      t(copy.bring.titleAndKind, { titleMax: ANALYZER_LIMITS.titleMax, kinds }),
      copy.bring.optional,
    ],
    get: [
      copy.get.overview,
      copy.get.structure,
      copy.get.characters,
      copy.get.retention,
      copy.get.pacing,
      copy.get.elements,
      copy.get.patterns,
    ],
    steps: [
      { title: copy.steps.paste.title, detail: copy.steps.paste.detail },
      { title: copy.steps.cost.title, detail: t(copy.steps.cost.detail, { cost }) },
      { title: copy.steps.read.title, detail: copy.steps.read.detail },
      { title: copy.steps.build.title, detail: t(copy.steps.build.detail, { storyTool }) },
    ],
    costs: [{ operation: copy.costs.analyze, credits: analysisCost }],
    costNote: plural(copy.costNote, Math.floor(FREE_SIGNUP_CREDITS / analysisCost), c.locale, {
      refundRule: c.refundRule,
      signupCredits: c.credits(FREE_SIGNUP_CREDITS),
    }),
    limits: [
      t(copy.limits.source, { range: sourceRange }),
      copy.limits.textOnly,
      copy.limits.interpretation,
      copy.limits.fixed,
      copy.limits.private,
    ],
    faqs: [
      { question: t(copy.faqs.input.question, { tool }), answer: t(copy.faqs.input.answer, { range: sourceRange }) },
      { question: copy.faqs.viral.question, answer: copy.faqs.viral.answer },
      { question: copy.faqs.credits.question, answer: t(copy.faqs.credits.answer, { cost, refundRule: c.refundRule }) },
      { question: copy.faqs.inspiration.question, answer: t(copy.faqs.inspiration.answer, { storyTool }) },
    ],
    related: ["story-generator", "episode-generator"],
  };
}

function storyContent(c: Context): ToolContent {
  const copy = c.m.tools.story;
  const grammar = GRAMMAR[c.locale];
  const tool = c.stages.story.tool;
  const episodeTool = c.stages.scenes.tool;
  const storyCost = CREDIT_COSTS.GENERATE_STORY;
  const outlineCost = CREDIT_COSTS.GENERATE_EPISODE_OUTLINE;
  const characterCost = CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
  const outlineEpisodeCost = CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;
  const episodeRange = c.range(STORY_LIMITS.episodesMin, STORY_LIMITS.episodesMax);
  const premiseRange = c.range(STORY_LIMITS.premiseMin, STORY_LIMITS.premiseMax);
  const bibleAndTenEpisodes = c.credits(storyCost + episodeOutlineCost(10));
  const season = c.credits(SEASON_EXAMPLE_CREDITS);
  /** "TikTok, YouTube Shorts, Instagram Reels, short-drama app or other". */
  const platforms = joinList(
    STORY_PLATFORMS.map((platform) => grammar.inSentence(c.m.labels.storyPlatforms[platform.value])),
    "or",
    c.locale,
  );
  const lengths = c.m.labels.episodeLengths;

  return {
    slug: "story-generator",
    name: tool,
    stages: ["story", "episodes"],
    seoTitle: t(copy.seoTitle, { tool }),
    seoDescription: t(copy.seoDescription, { cost: c.credits(storyCost) }),
    headline: copy.headline,
    lead: t(copy.lead, { episodes: episodeRange }),
    summary: t(copy.summary, { storyGet: c.stages.story.get.replace(/[.。]$/, "") }),
    appHref: "/dashboard/stories",
    bring: [
      t(copy.bring.premise, { range: premiseRange }),
      t(copy.bring.format, {
        episodes: episodeRange,
        shortest: grammar.shortestLength(lengths[EPISODE_LENGTHS[0].value]),
        longest: grammar.longestLength(lengths[EPISODE_LENGTHS[EPISODE_LENGTHS.length - 1].value]),
      }),
      t(copy.bring.optional, { platforms }),
    ],
    get: [copy.get.overview, copy.get.characters, copy.get.world, copy.get.arc, copy.get.outline],
    steps: [
      { title: copy.steps.brief.title, detail: copy.steps.brief.detail },
      { title: copy.steps.bible.title, detail: t(copy.steps.bible.detail, { cost: c.credits(storyCost) }) },
      {
        title: copy.steps.outline.title,
        detail: t(copy.steps.outline.detail, { cost: c.credits(outlineCost), block: EPISODES_PER_OUTLINE_CHARGE }),
      },
      {
        title: copy.steps.refine.title,
        detail: t(copy.steps.refine.detail, {
          directionMax: c.count(STORY_LIMITS.directionMax),
          historyLimit: STORY_VERSION_HISTORY_LIMIT,
        }),
      },
    ],
    costs: [
      { operation: copy.costs.bible, credits: storyCost },
      ...outlineCosts(c),
      { operation: copy.costs.character, credits: characterCost },
      { operation: copy.costs.episode, credits: outlineEpisodeCost },
      { operation: copy.costs.brief, credits: 0 },
    ],
    costNote: t(copy.costNote, { refundRule: c.refundRule, bibleAndOutline: bibleAndTenEpisodes, episodeTool, season }),
    limits: [
      t(copy.limits.size, {
        episodes: episodeRange,
        premiseMax: c.count(STORY_LIMITS.premiseMax),
        directionMax: c.count(STORY_LIMITS.directionMax),
      }),
      copy.limits.order,
      copy.limits.copy,
      copy.limits.inspiration,
      copy.limits.private,
    ],
    faqs: [
      {
        question: t(copy.faqs.start.question, { tool }),
        answer: t(copy.faqs.start.answer, { premise: premiseRange, episodes: episodeRange }),
      },
      {
        question: copy.faqs.cost.question,
        answer: t(copy.faqs.cost.answer, {
          bible: c.credits(storyCost),
          outline: c.credits(outlineCost),
          block: EPISODES_PER_OUTLINE_CHARGE,
          tenEpisodes: bibleAndTenEpisodes,
          maxEpisodes: STORY_LIMITS.episodesMax,
          maxEpisodesCost: c.credits(storyCost + episodeOutlineCost(STORY_LIMITS.episodesMax)),
          episodeTool,
          script: c.credits(CREDIT_COSTS.GENERATE_EPISODE_SCRIPT),
          season,
        }),
      },
      {
        question: copy.faqs.character.question,
        answer:
          characterCost === outlineEpisodeCost
            ? t(copy.faqs.character.answerSameCost, { cost: c.credits(characterCost) })
            : t(copy.faqs.character.answerDifferentCost, {
                cost: c.credits(characterCost),
                episodeCost: c.credits(outlineEpisodeCost),
              }),
      },
      {
        question: copy.faqs.versions.question,
        answer: t(copy.faqs.versions.answer, { historyLimit: STORY_VERSION_HISTORY_LIMIT }),
      },
      { question: t(copy.faqs.scripts.question, { tool }), answer: t(copy.faqs.scripts.answer, { episodeTool }) },
    ],
    related: ["episode-generator", "drama-analyzer"],
  };
}

function episodeContent(c: Context): ToolContent {
  const copy = c.m.tools.episode;
  const tool = c.stages.scenes.tool;
  const storyTool = c.stages.story.tool;
  const scriptCost = CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
  const sceneCost = CREDIT_COSTS.REGENERATE_EPISODE_SCENE;
  const scenes = c.range(EPISODE_LIMITS.scenesMin, EPISODE_LIMITS.scenesMax);
  const directionMax = c.count(EPISODE_LIMITS.directionMax);
  const versionsMax = c.count(EPISODE_LIMITS.versionsMax);

  return {
    slug: "episode-generator",
    name: tool,
    stages: ["scenes", "production"],
    seoTitle: t(copy.seoTitle, { tool }),
    seoDescription: t(copy.seoDescription, { scenes, cost: c.credits(scriptCost) }),
    headline: copy.headline,
    lead: copy.lead,
    summary: c.stages.scenes.get,
    appHref: "/dashboard/stories",
    bring: [t(copy.bring.story, { storyTool }), t(copy.bring.direction, { directionMax })],
    get: [copy.get.frame, t(copy.get.scenes, { scenes }), copy.get.direction, copy.get.formats, copy.get.export],
    steps: [
      { title: copy.steps.pick.title, detail: copy.steps.pick.detail },
      { title: copy.steps.direction.title, detail: t(copy.steps.direction.detail, { directionMax }) },
      { title: copy.steps.generate.title, detail: t(copy.steps.generate.detail, { cost: c.credits(scriptCost) }) },
      {
        title: copy.steps.revise.title,
        detail: t(copy.steps.revise.detail, {
          sceneCost: c.credits(sceneCost),
          historyLimit: EPISODE_VERSION_HISTORY_LIMIT,
        }),
      },
    ],
    costs: [
      { operation: copy.costs.script, credits: scriptCost },
      { operation: copy.costs.scene, credits: sceneCost },
      { operation: copy.costs.dialogue, credits: sceneCost },
      { operation: copy.costs.edit, credits: 0 },
      { operation: copy.costs.export, credits: 0 },
    ],
    costNote: t(copy.costNote, { refundRule: c.refundRule, tenScripts: c.credits(10 * scriptCost) }),
    limits: [
      t(copy.limits.scenes, { scenes, linesMax: EPISODE_LIMITS.linesPerSceneMax }),
      t(copy.limits.text, { scriptMax: c.count(EPISODE_LIMITS.scriptTextMax), directionMax }),
      t(copy.limits.versions, { versionsMax }),
      t(copy.limits.history, { historyLimit: EPISODE_VERSION_HISTORY_LIMIT }),
      copy.limits.outline,
      copy.limits.scriptsOnly,
    ],
    faqs: [
      {
        question: t(copy.faqs.needs.question, { tool }),
        answer: t(copy.faqs.needs.answer, { storyTool, directionMax }),
      },
      { question: copy.faqs.contents.question, answer: t(copy.faqs.contents.answer, { scenes }) },
      {
        question: copy.faqs.edit.question,
        answer: t(copy.faqs.edit.answer, {
          scriptCost: c.credits(scriptCost),
          sceneCost: c.credits(sceneCost),
          historyLimit: EPISODE_VERSION_HISTORY_LIMIT,
          versionsMax,
        }),
      },
      { question: copy.faqs.media.question, answer: copy.faqs.media.answer },
      { question: copy.faqs.failure.question, answer: c.refundRule },
    ],
    related: ["story-generator", "drama-analyzer"],
  };
}

/** One language's tool pages and index copy. */
type Catalog = { tools: readonly ToolContent[]; published: readonly ToolContent[]; index: ToolsIndexContent };

const CATALOGS = new Map<Locale, Catalog>();

/** A language's catalog, built on first use and kept (the copy is static). */
function catalog(locale: Locale): Catalog {
  let entry = CATALOGS.get(locale);
  if (!entry) {
    const c = context(locale);
    const tools: readonly ToolContent[] = [analyzerContent(c), storyContent(c), episodeContent(c)];
    const { seoTitle, seoDescription, headline, lead } = c.m.tools.index;
    entry = { tools, published: tools.filter(isToolLive), index: { seoTitle, seoDescription, headline, lead } };
    CATALOGS.set(locale, entry);
  }
  return entry;
}

// ------------------------------------------------------------ English exports

/** Whether every stage the tool delivers is live (only then does its page exist). */
export function isToolLive(tool: ToolContent): boolean {
  return tool.stages.every((stage) => isLive(stage));
}

/** Every tool page, in pipeline order (English). */
export const TOOLS: readonly ToolContent[] = catalog(DEFAULT_LOCALE).tools;

/** Tools with a public page: live ones only, in pipeline order (English). */
export const PUBLISHED_TOOLS: readonly ToolContent[] = catalog(DEFAULT_LOCALE).published;

export function getTool(slug: string): ToolContent | undefined {
  return PUBLISHED_TOOLS.find((tool) => tool.slug === slug);
}

export const TOOLS_INDEX_PATH = "/tools";

/** A tool page's English path; the Chinese one is localizedPath("zh-CN", toolPath(slug)). */
export function toolPath(slug: ToolSlug): string {
  return `${TOOLS_INDEX_PATH}/${slug}`;
}

/** The tools index page's own copy (English). */
export const TOOLS_INDEX: ToolsIndexContent = catalog(DEFAULT_LOCALE).index;

/** e.g. "02 · Analyze" or "03–04 · Story & Episodes". */
export function toolStageLabel(tool: ToolContent, locale: Locale = DEFAULT_LOCALE): string {
  const common = getMessages(locale).tools.common;
  const all = getStages(locale);
  const stages: Stage[] = tool.stages.map((id) => all[id]);
  const first = stages[0];
  const last = stages[stages.length - 1];
  const numbers = stages.length === 1 ? first.number : t(common.range, { min: first.number, max: last.number });
  const names = stages.map((stage) => stage.name).reduce((joined, name) => t(common.stagePair, { first: joined, second: name }));
  return t(common.stageLabel, { numbers, names });
}

/** e.g. "10 credits per analysis" — the tool's headline cost (its first stage's), from lib/config/release.ts. */
export function toolHeadlineCost(tool: ToolContent, locale: Locale = DEFAULT_LOCALE): string {
  return formatStageCost(tool.stages[0], locale);
}

// ------------------------------------------------------------ per language (R-14)

/** Published tools in an interface language (same slugs and order in every language). */
export function getPublishedTools(locale: Locale = DEFAULT_LOCALE): readonly ToolContent[] {
  return catalog(locale).published;
}

/** A published tool's copy in an interface language. */
export function getToolContent(slug: string, locale: Locale = DEFAULT_LOCALE): ToolContent | undefined {
  return catalog(locale).published.find((tool) => tool.slug === slug);
}

/** The tools index page's copy in an interface language. */
export function getToolsIndex(locale: Locale = DEFAULT_LOCALE): ToolsIndexContent {
  return catalog(locale).index;
}
