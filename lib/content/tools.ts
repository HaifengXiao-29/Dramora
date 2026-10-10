import { ANALYZER_LIMITS, SOURCE_KINDS } from "@/lib/config/analyzer";
import {
  CREDIT_COSTS,
  EPISODES_PER_OUTLINE_CHARGE,
  FREE_SIGNUP_CREDITS,
  episodeOutlineCost,
  formatCredits,
} from "@/lib/config/credits";
import { EPISODE_LIMITS, EPISODE_VERSION_HISTORY_LIMIT } from "@/lib/config/episodes";
import { SEASON_EXAMPLE_CREDITS, STAGES, formatStageCost, isLive, type Stage, type StageId } from "@/lib/config/release";
import {
  EPISODE_LENGTHS,
  STORY_LIMITS,
  STORY_PLATFORMS,
  STORY_VERSION_HISTORY_LIMIT,
} from "@/lib/config/stories";

/**
 * Public product pages for the AI tools (/tools and /tools/<slug>) — the one
 * content config behind their copy, metadata, sitemap entries, structured data
 * and cross-links. Names, costs and limits are read from lib/config/* so the
 * pages can't drift from what the product charges and allows; a tool's page
 * exists only while every stage it delivers is live (PUBLISHED_TOOLS).
 *
 * Keep it honest: what the tool takes, what it returns, what it costs and
 * where it stops. No ratings, testimonials, usage numbers or promises of
 * results, and nothing about video, voice or image generation (there is none).
 *
 * Client-safe data only (no server imports, no React).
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

const credits = (amount: number) => `${formatCredits(amount)} credits`;
const range = (min: number, max: number) => `${formatCredits(min)}–${formatCredits(max)}`;

/** Lowercases plain-word labels ("Other", "Short-drama app") but keeps names like "TikTok" or "YouTube Shorts". */
const inSentence = (label: string) => (/^[A-Z][a-z-]+( [a-z-]+)*$/.test(label) ? label.toLowerCase() : label);

/** "A, B or C". */
function joinWithOr(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** "script, transcript, synopsis or other". */
const SOURCE_KIND_LIST = joinWithOr(SOURCE_KINDS.map((kind) => inSentence(kind.label)));
/** "TikTok, YouTube Shorts, Instagram Reels, short-drama app or other". */
const PLATFORM_LIST = joinWithOr(STORY_PLATFORMS.map((platform) => inSentence(platform.label)));
const SHORTEST_EPISODE = EPISODE_LENGTHS[0].label.replace(/^About /, "about ");
const LONGEST_EPISODE = EPISODE_LENGTHS[EPISODE_LENGTHS.length - 1].label.replace(/^About /, "");

/** Outline prices per band of episodes, e.g. "Outline 3–10 episodes" = 20, "Outline 11–20 episodes" = 40. */
function outlineCosts(): ToolCost[] {
  const rows: ToolCost[] = [];
  for (let start = 1; start <= STORY_LIMITS.episodesMax; start += EPISODES_PER_OUTLINE_CHARGE) {
    const from = Math.max(start, STORY_LIMITS.episodesMin);
    const to = Math.min(start + EPISODES_PER_OUTLINE_CHARGE - 1, STORY_LIMITS.episodesMax);
    if (from > to) continue;
    rows.push({ operation: `Outline ${from}–${to} episodes`, credits: episodeOutlineCost(to) });
  }
  return rows;
}

const ANALYZER = STAGES.analyze;
const STORY = STAGES.story;
const EPISODES = STAGES.scenes;

const ANALYSIS_COST = CREDIT_COSTS.ANALYZE_DRAMA;
const STORY_COST = CREDIT_COSTS.GENERATE_STORY;
const OUTLINE_COST = CREDIT_COSTS.GENERATE_EPISODE_OUTLINE;
const SCRIPT_COST = CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
const SCENE_COST = CREDIT_COSTS.REGENERATE_EPISODE_SCENE;

/** Shared wording for how a failed run is settled (the paid-operation flow in every AI service). */
const REFUND_RULE =
  "If a run fails for any reason — a timeout, a provider error or output that doesn't pass validation — its credits are refunded automatically, and both the charge and the refund appear in your credit history. Without enough credits, nothing is charged. A double click or a retried request is recognized and never charged twice.";

const analyzer: ToolContent = {
  slug: "drama-analyzer",
  name: ANALYZER.tool,
  stages: ["analyze"],
  seoTitle: `AI ${ANALYZER.tool} for short-drama scripts`,
  seoDescription: `Paste a short-drama script, transcript or synopsis and get notes on its hook, structure, characters, pacing and likely retention mechanisms. ${credits(ANALYSIS_COST)} per analysis.`,
  headline: "See why a short drama holds attention.",
  lead: "Paste the script, transcript or synopsis of a short drama you're studying — or your own draft — and get a structured report on its hook, structure, characters, conflict, twists, cliffhangers, emotional beats, pacing and likely retention mechanisms. It reports interpretation, never a score or a virality prediction.",
  summary: ANALYZER.get,
  appHref: "/dashboard/analyzer",
  bring: [
    `A script, transcript or synopsis, pasted as text: ${range(ANALYZER_LIMITS.sourceMin, ANALYZER_LIMITS.sourceMax)} characters.`,
    `A title (up to ${ANALYZER_LIMITS.titleMax} characters) and the kind of text — ${SOURCE_KIND_LIST}.`,
    "Optionally a genre, and a project to keep the analysis with.",
  ],
  get: [
    "Overview — genre, premise, likely target audience and a summary.",
    "Story structure — opening hook, setup, inciting incident, central conflict and escalation, plus the midpoint, reversal, climax, ending and cliffhanger where the text reaches them.",
    "Characters — role, goal, motivation, conflict, relationships and arc for each main character.",
    "Retention — the opening mechanism, curiosity gaps, emotional peaks, reveals, reversals, cliffhangers and episode-ending hooks.",
    "Pacing — scene and information density, conflict frequency, emotional progression, and slow or weak sections.",
    "Short-drama elements and emotional beats — e.g. a status reversal or a secret, and the emotion each key moment aims for.",
    "Reusable patterns, weak spots, and the limits of the analysis itself (for example, an excerpt that ends before the climax).",
  ],
  steps: [
    {
      title: "Paste the text",
      detail: `Paste a script, transcript or synopsis, give it a title and, if you like, a genre and a project. Links, video and audio aren't accepted — only text.`,
    },
    {
      title: "Check the cost",
      detail: `The ${credits(ANALYSIS_COST)} are shown before you run it and charged when the analysis starts.`,
    },
    {
      title: "Read the report",
      detail: "The report opens when the analysis completes. It's saved to your analysis history, and to the project if you chose one.",
    },
    {
      title: "Build on it",
      detail: `Start a story in the ${STORY.tool} with the analysis as inspiration. Only its patterns are passed on, and the generator is told not to reuse its characters, plot or dialogue.`,
    },
  ],
  costs: [{ operation: "Analyze a drama", credits: ANALYSIS_COST }],
  costNote: `${REFUND_RULE} The ${formatCredits(FREE_SIGNUP_CREDITS)} credits every account gets on signup cover ${Math.floor(FREE_SIGNUP_CREDITS / ANALYSIS_COST)} analyses.`,
  limits: [
    `Source text: ${range(ANALYZER_LIMITS.sourceMin, ANALYZER_LIMITS.sourceMax)} characters per analysis.`,
    "Text only — it doesn't open links, scrape pages or watch videos, and there's no TikTok, YouTube or Instagram integration.",
    "Interpretation, not prediction — no scores, rankings or view forecasts.",
    "Each analysis is a fixed report; to analyze a revised draft, run a new analysis.",
    "Analyses are private to your account.",
  ],
  faqs: [
    {
      question: `What can I paste into the ${ANALYZER.tool}?`,
      answer: `Text: a script, transcript or synopsis of a short drama, or your own draft — of ${range(ANALYZER_LIMITS.sourceMin, ANALYZER_LIMITS.sourceMax)} characters. It won't open a link, download or watch a video, or connect to TikTok, YouTube Shorts or Instagram Reels.`,
    },
    {
      question: "Does it predict whether a drama will go viral?",
      answer:
        "No. It reports interpretation — \"a likely retention mechanism is…\" — not scores, rankings or view forecasts. No tool can promise results; the analysis helps you see the structure so you can apply it to your own ideas.",
    },
    {
      question: "What happens to my credits if an analysis fails?",
      answer: `An analysis costs ${credits(ANALYSIS_COST)}, charged when it starts. ${REFUND_RULE}`,
    },
    {
      question: "Can I use an analysis when I write my own story?",
      answer: `Yes. When you start a story in the ${STORY.tool} you can pick one of your analyses as inspiration. Only its patterns are passed on — such as its genre, how it opens, its pacing, reusable patterns and weaknesses to avoid — not its title, premise, summary, character list or structure breakdown, and not the text you pasted itself (though the analysis's notes can quote lines from it). The generator is instructed not to reuse its characters, plot or dialogue.`,
    },
  ],
  related: ["story-generator", "episode-generator"],
};

const story: ToolContent = {
  slug: "story-generator",
  name: STORY.tool,
  stages: ["story", "episodes"],
  seoTitle: `AI ${STORY.tool} for short-drama series`,
  seoDescription: `Turn a premise into a story bible — logline, characters, world and season arc — and an episode-by-episode outline with hooks and cliffhangers. ${credits(STORY_COST)} per story.`,
  headline: "Turn a premise into a season.",
  lead: `Write a short brief and get a story bible — logline, premise, characters and relationships, world and season arc — then an outline of ${range(STORY_LIMITS.episodesMin, STORY_LIMITS.episodesMax)} episodes, each with a hook, a conflict, major events and a cliffhanger. Regenerate the whole story bible, the outline, one character or one outline episode, with a direction if you like; every completed generation is kept as a version.`,
  summary: `${STORY.get.replace(/\.$/, "")}, then an episode-by-episode outline.`,
  appHref: "/dashboard/stories",
  bring: [
    `A title and a premise of ${range(STORY_LIMITS.premiseMin, STORY_LIMITS.premiseMax)} characters.`,
    `The number of episodes (${range(STORY_LIMITS.episodesMin, STORY_LIMITS.episodesMax)}) and their approximate length, from ${SHORTEST_EPISODE} to ${LONGEST_EPISODE}.`,
    `Optionally a genre, tone, target audience and platform (${PLATFORM_LIST}), a project, and one of your analyses as inspiration.`,
  ],
  get: [
    "Story overview — logline, premise, core conflict and the central dramatic question.",
    "Characters — personality, motivation, goal, fear or weakness, relationships and arc for each.",
    "World — the setting and the rules that matter to the plot.",
    "Season arc — beginning, turning points, midpoint, reversal, climax, resolution and threads left open.",
    "Episode outline — for every episode a summary, hook, conflict, major events, turning point, reveal, emotional objective and cliffhanger.",
  ],
  steps: [
    {
      title: "Write the brief",
      detail: "Describe the premise and the format. Saving a brief is free, so you can come back to it before generating anything.",
    },
    {
      title: "Generate the story bible",
      detail: `${credits(STORY_COST)}: the overview, characters, world and season arc, shown before you run it.`,
    },
    {
      title: "Outline the season",
      detail: `${credits(OUTLINE_COST)} per started block of ${EPISODES_PER_OUTLINE_CHARGE} episodes: every episode with its hook, conflict, events and cliffhanger.`,
    },
    {
      title: "Refine it",
      detail: `Regenerate the whole story bible, the outline, one character or one outline episode, with a direction of up to ${formatCredits(STORY_LIMITS.directionMax)} characters. A new story bible starts a new outline; the previous outline stays with the earlier version. Each completed generation is saved as a version; restore any completed one from the latest ${STORY_VERSION_HISTORY_LIMIT} listed in the history.`,
    },
  ],
  costs: [
    { operation: "Generate or regenerate the story bible", credits: STORY_COST },
    ...outlineCosts(),
    { operation: "Regenerate one character", credits: CREDIT_COSTS.REGENERATE_STORY_CHARACTER },
    { operation: "Regenerate one outline episode", credits: CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE },
    { operation: "Save or edit the brief", credits: 0 },
  ],
  costNote: `${REFUND_RULE} A story bible and a ten-episode outline cost ${credits(STORY_COST + episodeOutlineCost(10))}; scripting all ten episodes in the ${EPISODES.tool} brings the season to ${credits(SEASON_EXAMPLE_CREDITS)}.`,
  limits: [
    `${range(STORY_LIMITS.episodesMin, STORY_LIMITS.episodesMax)} episodes per story; premise up to ${formatCredits(STORY_LIMITS.premiseMax)} characters; directions up to ${formatCredits(STORY_LIMITS.directionMax)}.`,
    "An outline needs a story bible first, and one generation runs per story at a time.",
    "Regenerating the outline, one character or one outline episode copies everything else from the version you started from; a new story bible starts a new outline.",
    "An analysis used as inspiration lends only its patterns — not its title, premise, character list or structure breakdown — and the generator is told not to reuse its characters, plot or dialogue.",
    "Stories are private to your account.",
  ],
  faqs: [
    {
      question: `What do I need to start a story in the ${STORY.tool}?`,
      answer: `A title and a premise (${range(STORY_LIMITS.premiseMin, STORY_LIMITS.premiseMax)} characters), the number of episodes (${range(STORY_LIMITS.episodesMin, STORY_LIMITS.episodesMax)}) and their approximate length. Genre, tone, audience, platform, a project and an analysis to draw on are optional. Saving the brief is free.`,
    },
    {
      question: "How much do a story bible and season outline cost?",
      answer: `The story bible costs ${credits(STORY_COST)} and the outline ${credits(OUTLINE_COST)} per started block of ${EPISODES_PER_OUTLINE_CHARGE} episodes, so the bible and outline of a ten-episode story cost ${credits(STORY_COST + episodeOutlineCost(10))}, and of a ${STORY_LIMITS.episodesMax}-episode story ${credits(STORY_COST + episodeOutlineCost(STORY_LIMITS.episodesMax))}. Scripting the episodes in the ${EPISODES.tool} adds ${credits(SCRIPT_COST)} per episode — ${credits(SEASON_EXAMPLE_CREDITS)} for a ten-episode season with every episode scripted. Every cost is shown before you run it.`,
    },
    {
      question: "Can I change one character without regenerating everything?",
      answer: `Yes. Regenerating one character or one outline episode costs ${credits(CREDIT_COSTS.REGENERATE_STORY_CHARACTER)}${CREDIT_COSTS.REGENERATE_STORY_CHARACTER === CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE ? "" : ` (${credits(CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE)} for an episode)`}, and you can add a short direction such as "make the rival more sympathetic". Everything else is copied from the version you started from.`,
    },
    {
      question: "What happens to earlier versions?",
      answer: `Every completed generation is saved as a new version of the story, and completed versions never change. The version history lists the latest ${STORY_VERSION_HISTORY_LIMIT} generations, failed attempts included; restore any completed version listed there and it becomes the current version.`,
    },
    {
      question: `Does the ${STORY.tool} write the episode scripts?`,
      answer: `It outlines them. The ${EPISODES.tool} turns any episode of the outline into a scene-by-scene script with a production breakdown.`,
    },
  ],
  related: ["episode-generator", "drama-analyzer"],
};

const episode: ToolContent = {
  slug: "episode-generator",
  name: EPISODES.tool,
  stages: ["scenes", "production"],
  seoTitle: `AI ${EPISODES.tool}: scene-by-scene scripts`,
  seoDescription: `Script any outlined episode: ${range(EPISODE_LIMITS.scenesMin, EPISODE_LIMITS.scenesMax)} short scenes with dialogue, delivery notes, and visual and audio direction, plus a production breakdown. ${credits(SCRIPT_COST)} per episode.`,
  headline: "Every episode, broken down to the scene.",
  lead: "Pick any episode of your story's outline and get a short-drama script — an opening hook, short scenes with action, dialogue and delivery notes, visual and audio direction, and a cliffhanger ending — plus a per-scene production breakdown for your crew. It writes scripts; it doesn't generate video, voices or images.",
  summary: EPISODES.get,
  appHref: "/dashboard/stories",
  bring: [
    `A story with an episode outline from the ${STORY.tool} — pick any episode in its current outline.`,
    `Optionally a direction of up to ${formatCredits(EPISODE_LIMITS.directionMax)} characters, such as "make the confrontation colder".`,
  ],
  get: [
    "The episode's objective, opening hook and ending cliffhanger.",
    `${range(EPISODE_LIMITS.scenesMin, EPISODE_LIMITS.scenesMax)} short scenes, each with location, time of day, characters, a summary, action and dialogue lines with emotional and delivery direction.`,
    "Visual and audio direction, a transition and a scene hook for every scene.",
    "The script as a screenplay, and as a per-scene production breakdown.",
    "Copy the script, or export it with its breakdown as .txt or .json.",
  ],
  steps: [
    {
      title: "Pick an episode",
      detail: "Open a story with an outline and choose any episode in it. Opening the episode page never charges anything.",
    },
    {
      title: "Add a direction",
      detail: `Optional: up to ${formatCredits(EPISODE_LIMITS.directionMax)} characters on tone, pacing or what to emphasize.`,
    },
    {
      title: "Generate the script",
      detail: `${credits(SCRIPT_COST)}, shown before you run it: the scenes, the screenplay and the production breakdown.`,
    },
    {
      title: "Revise and hand off",
      detail: `Rewrite the episode, regenerate one scene or just its dialogue (${credits(SCENE_COST)} each), or edit the screenplay yourself for free. Restore any recent completed version — the history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes — then copy or export.`,
    },
  ],
  costs: [
    { operation: "Write the episode script, with its production breakdown (or rewrite the whole episode)", credits: SCRIPT_COST },
    { operation: "Regenerate one scene", credits: SCENE_COST },
    { operation: "Rewrite one scene's dialogue only", credits: SCENE_COST },
    { operation: "Edit the screenplay yourself", credits: 0 },
    { operation: "Copy or export .txt / .json", credits: 0 },
  ],
  costNote: `${REFUND_RULE} Ten episode scripts cost ${credits(10 * SCRIPT_COST)}.`,
  limits: [
    `${range(EPISODE_LIMITS.scenesMin, EPISODE_LIMITS.scenesMax)} scenes per script and up to ${EPISODE_LIMITS.linesPerSceneMax} action and dialogue lines per scene.`,
    `Screenplay up to ${formatCredits(EPISODE_LIMITS.scriptTextMax)} characters; directions up to ${formatCredits(EPISODE_LIMITS.directionMax)}.`,
    `Up to ${formatCredits(EPISODE_LIMITS.versionsMax)} versions per episode — every generation and edit counts, failed attempts don't — after which the episode takes no new changes (restoring still works). One change runs per episode at a time.`,
    `The version history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes, failed attempts included.`,
    "The episode must be in the story's current outline.",
    "Scripts only — no video, voice, image or music generation.",
  ],
  faqs: [
    {
      question: `What does the ${EPISODES.tool} need?`,
      answer: `A story with an episode outline from the ${STORY.tool}. Pick any episode in its current outline and, if you like, add a direction of up to ${formatCredits(EPISODE_LIMITS.directionMax)} characters.`,
    },
    {
      question: "What's in an episode script?",
      answer: `The episode's objective, opening hook and ending cliffhanger, and ${range(EPISODE_LIMITS.scenesMin, EPISODE_LIMITS.scenesMax)} short scenes — each with location, time of day, characters, action, dialogue with delivery notes, visual and audio direction, a transition and a scene hook. The production breakdown lists the same scenes for your crew.`,
    },
    {
      question: "Can I edit the script myself?",
      answer: `Yes, for free. Each edit is saved as a new version, as is every rewrite (${credits(SCRIPT_COST)}) or regenerated scene (${credits(SCENE_COST)}). You can restore any recent completed version — the history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes, failed attempts included. An episode holds up to ${formatCredits(EPISODE_LIMITS.versionsMax)} versions, counting every edit and generation (failed attempts don't count); after that it takes no new changes.`,
    },
    {
      question: "Does it generate video, voices or images?",
      answer: "No. It writes the script and the production breakdown — locations, characters, dialogue, and visual and audio direction — which you can copy or export as .txt or .json for your crew or other tools. Video, voice, image and music generation aren't part of the product.",
    },
    {
      question: "What if a generation fails?",
      answer: REFUND_RULE,
    },
  ],
  related: ["story-generator", "drama-analyzer"],
};

/** Every tool page, in pipeline order. */
export const TOOLS: readonly ToolContent[] = [analyzer, story, episode];

/** Whether every stage the tool delivers is live (only then does its page exist). */
export function isToolLive(tool: ToolContent): boolean {
  return tool.stages.every((stage) => isLive(stage));
}

/** Tools with a public page: live ones only, in pipeline order. */
export const PUBLISHED_TOOLS: readonly ToolContent[] = TOOLS.filter(isToolLive);

export function getTool(slug: string): ToolContent | undefined {
  return PUBLISHED_TOOLS.find((tool) => tool.slug === slug);
}

export const TOOLS_INDEX_PATH = "/tools";

export function toolPath(slug: ToolSlug): string {
  return `${TOOLS_INDEX_PATH}/${slug}`;
}

/** The tools index page's own copy. */
export const TOOLS_INDEX = {
  seoTitle: "AI tools for short-drama production",
  seoDescription:
    "Three AI tools for serialized short drama: analyze a drama that works, turn a premise into a story bible and outline, then script each episode scene by scene.",
  headline: "One idea, carried through three tools.",
  lead: "Each tool takes what the one before it made: an analysis can inspire a story, the story's outline drives every episode script, and each script breaks down into scenes for production. Projects that hold them together are free.",
} as const;

/** e.g. "02 · Analyze" or "03–04 · Story & Episodes". */
export function toolStageLabel(tool: ToolContent): string {
  const stages: Stage[] = tool.stages.map((id) => STAGES[id]);
  const first = stages[0];
  const last = stages[stages.length - 1];
  const numbers = first === last ? first.number : `${first.number}–${last.number}`;
  return `${numbers} · ${stages.map((stage) => stage.name).join(" & ")}`;
}

/** e.g. "10 credits per analysis" — the tool's headline cost (its first stage's), from lib/config/release.ts. */
export function toolHeadlineCost(tool: ToolContent): string {
  return formatStageCost(tool.stages[0]);
}
