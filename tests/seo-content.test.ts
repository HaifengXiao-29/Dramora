import { afterEach, describe, expect, it, vi } from "vitest";

import { STORY_SYSTEM_PROMPT, inspirationDigest } from "@/lib/ai/prompts/story";
import { CREDIT_COSTS, FREE_SIGNUP_CREDITS, episodeOutlineCost, formatCredits } from "@/lib/config/credits";
import { EPISODE_LIMITS, EPISODE_VERSION_HISTORY_LIMIT, episodeOperationCost } from "@/lib/config/episodes";
import { DASHBOARD_NAV, MARKETING_MENU, MARKETING_NAV, MARKETING_TOOLS_NAV, isNavItemActive } from "@/lib/config/navigation";
import { PIPELINE_ORDER, SEASON_EXAMPLE_CREDITS, STAGES, type Stage } from "@/lib/config/release";
import { STORY_LIMITS, STORY_OPERATIONS, STORY_VERSION_HISTORY_LIMIT, storyOperationCost } from "@/lib/config/stories";
import {
  PUBLISHED_TOOLS,
  TOOLS,
  TOOLS_INDEX,
  TOOLS_INDEX_PATH,
  TOOL_SLUGS,
  getTool,
  isToolLive,
  toolPath,
  type ToolContent,
} from "@/lib/content/tools";
import { EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { sampleAnalysis } from "@/tests/support/fake-ai";

/** Every string a tool page shows, for wording checks. */
function copyOf(tool: ToolContent): string[] {
  return [
    tool.seoTitle,
    tool.seoDescription,
    tool.headline,
    tool.lead,
    tool.summary,
    tool.costNote,
    ...tool.bring,
    ...tool.get,
    ...tool.limits,
    ...tool.costs.map((cost) => cost.operation),
    ...tool.steps.flatMap((step) => [step.title, step.detail]),
    ...tool.faqs.flatMap((faq) => [faq.question, faq.answer]),
  ];
}

const tool = (slug: string) => {
  const found = getTool(slug);
  if (!found) throw new Error(`No published tool ${slug}`);
  return found;
};

const faq = (entry: ToolContent, question: string) => {
  const found = entry.faqs.find((item) => item.question === question);
  if (!found) throw new Error(`${entry.slug} has no FAQ "${question}"`);
  return found;
};

const step = (entry: ToolContent, title: string) => {
  const found = entry.steps.find((item) => item.title === title);
  if (!found) throw new Error(`${entry.slug} has no step "${title}"`);
  return found;
};

describe("tool content config", () => {
  it("has one entry per slug, in pipeline order, with unique slugs", () => {
    expect(TOOLS.map((entry) => entry.slug)).toEqual([...TOOL_SLUGS]);
    expect(new Set(TOOLS.map((entry) => entry.slug)).size).toBe(TOOLS.length);
    for (const entry of TOOLS) expect(entry.slug).toMatch(/^[a-z]+(-[a-z]+)*$/);

    const stageOrder = TOOLS.flatMap((entry) => entry.stages.map((stage) => PIPELINE_ORDER.indexOf(stage)));
    expect(stageOrder).toEqual([...stageOrder].sort((a, b) => a - b));
  });

  it("covers every AI stage of the pipeline exactly once, named after the stage's tool", () => {
    const covered = TOOLS.flatMap((entry) => entry.stages);
    const aiStages = PIPELINE_ORDER.filter((id) => STAGES[id].tool !== STAGES.idea.tool);
    expect([...covered].sort()).toEqual([...aiStages].sort());
    for (const entry of TOOLS) {
      for (const stage of entry.stages) expect(STAGES[stage].tool).toBe(entry.name);
    }
  });

  it("publishes a page only for tools whose stages are all live — today, all three", () => {
    for (const entry of TOOLS) expect(isToolLive(entry)).toBe(entry.stages.every((id) => (STAGES[id] as Stage).status === "live"));
    expect(PUBLISHED_TOOLS.map((entry) => entry.slug)).toEqual([...TOOL_SLUGS]);
    expect(getTool("not-a-tool")).toBeUndefined();
  });

  it("hides a tool's page while one of its stages isn't live", () => {
    const stage = STAGES.scenes as Stage;
    const saved = stage.status;
    try {
      stage.status = "in_development";
      expect(isToolLive(tool("episode-generator"))).toBe(false);
      expect(isToolLive(tool("story-generator"))).toBe(true);
    } finally {
      stage.status = saved;
    }
  });

  it("links every tool to live, published tools other than itself", () => {
    for (const entry of PUBLISHED_TOOLS) {
      expect(entry.related.length).toBeGreaterThan(0);
      expect(new Set(entry.related).size).toBe(entry.related.length);
      for (const slug of entry.related) {
        expect(slug).not.toBe(entry.slug);
        expect(getTool(slug), slug).toBeDefined();
      }
    }
  });

  it("opens each tool from a released dashboard section", () => {
    for (const entry of TOOLS) {
      const section = DASHBOARD_NAV.find((item) => isNavItemActive(entry.appHref, item) && !item.exact);
      expect(section, entry.appHref).toBeDefined();
      expect(section?.comingSoon).toBeFalsy();
    }
  });

  it("has complete, distinct copy: 3–5 FAQs, steps, inputs, outputs and limits", () => {
    const titles = TOOLS.map((entry) => entry.seoTitle);
    const descriptions = TOOLS.map((entry) => entry.seoDescription);
    expect(new Set(titles).size).toBe(TOOLS.length);
    expect(new Set(descriptions).size).toBe(TOOLS.length);

    for (const entry of TOOLS) {
      expect(entry.seoTitle).toContain(entry.name);
      expect(entry.seoDescription.length).toBeGreaterThanOrEqual(70);
      expect(entry.seoDescription.length).toBeLessThanOrEqual(170);
      expect(entry.faqs.length).toBeGreaterThanOrEqual(3);
      expect(entry.faqs.length).toBeLessThanOrEqual(5);
      expect(new Set(entry.faqs.map((faq) => faq.question)).size).toBe(entry.faqs.length);
      for (const faq of entry.faqs) expect(faq.question.endsWith("?")).toBe(true);
      expect(entry.steps.length).toBeGreaterThanOrEqual(3);
      for (const list of [entry.bring, entry.get, entry.limits, entry.costs]) expect(list.length).toBeGreaterThan(0);
      for (const text of copyOf(entry)) {
        expect(text.trim()).toBe(text);
        expect(text).not.toMatch(/undefined|null|NaN|\$\{/);
      }
    }
  });
});

describe("tool costs", () => {
  it("prices the Drama Analyzer from CREDIT_COSTS", () => {
    expect(tool("drama-analyzer").costs).toEqual([{ operation: "Analyze a drama", credits: CREDIT_COSTS.ANALYZE_DRAMA }]);
  });

  it("prices every Story Generator operation the way the server charges it", () => {
    const credits = tool("story-generator").costs.map((cost) => cost.credits);
    expect(credits).toEqual([
      storyOperationCost("story", STORY_LIMITS.episodesMin),
      episodeOutlineCost(10),
      episodeOutlineCost(STORY_LIMITS.episodesMax),
      storyOperationCost("character", STORY_LIMITS.episodesMin),
      storyOperationCost("episode", STORY_LIMITS.episodesMin),
      0,
    ]);
    // Each outline band costs what the server charges for its smallest and largest outline.
    for (const cost of tool("story-generator").costs.filter((row) => row.operation.startsWith("Outline "))) {
      const [, from, to] = /^Outline (\d+)–(\d+) episodes$/.exec(cost.operation)!.map(Number);
      expect(storyOperationCost("outline", from)).toBe(cost.credits);
      expect(storyOperationCost("outline", to)).toBe(cost.credits);
    }
  });

  it("prices every Episode Generator operation the way the server charges it; edits and exports are free", () => {
    expect(tool("episode-generator").costs.map((cost) => cost.credits)).toEqual([
      episodeOperationCost("episode"),
      episodeOperationCost("scene"),
      episodeOperationCost("dialogue"),
      0,
      0,
    ]);
  });

  it("quotes only configured amounts in the copy", () => {
    const allowed = new Set<number>([
      ...Object.values(CREDIT_COSTS),
      ...Array.from({ length: STORY_LIMITS.episodesMax }, (_, index) => episodeOutlineCost(index + 1)),
      FREE_SIGNUP_CREDITS,
      CREDIT_COSTS.GENERATE_STORY + episodeOutlineCost(10),
      CREDIT_COSTS.GENERATE_STORY + episodeOutlineCost(STORY_LIMITS.episodesMax),
      10 * CREDIT_COSTS.GENERATE_EPISODE_SCRIPT,
      SEASON_EXAMPLE_CREDITS,
    ]);
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) {
        for (const match of text.matchAll(/([\d,]+) credits/g)) {
          expect(allowed, `${entry.slug}: "${match[0]}" in "${text}"`).toContain(Number(match[1].replace(/,/g, "")));
        }
      }
    }
  });
});

describe("tool costs follow lib/config/credits.ts", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/config/credits");
    vi.resetModules();
  });

  it("updates every page when a cost changes (nothing is hard-coded)", async () => {
    vi.resetModules();
    vi.doMock("@/lib/config/credits", async (importOriginal) => {
      const original = await importOriginal<typeof import("@/lib/config/credits")>();
      const COSTS = { ...original.CREDIT_COSTS, ANALYZE_DRAMA: 37, GENERATE_STORY: 41, GENERATE_EPISODE_OUTLINE: 23, GENERATE_EPISODE_SCRIPT: 43 };
      return {
        ...original,
        CREDIT_COSTS: COSTS,
        episodeOutlineCost: (count: number) =>
          COSTS.GENERATE_EPISODE_OUTLINE * Math.max(1, Math.ceil(count / original.EPISODES_PER_OUTLINE_CHARGE)),
      };
    });
    const content = await import("@/lib/content/tools");
    const byslug = (slug: string) => content.TOOLS.find((entry) => entry.slug === slug)!;

    expect(byslug("drama-analyzer").seoDescription).toContain("37 credits per analysis");
    expect(byslug("drama-analyzer").costs[0].credits).toBe(37);
    expect(byslug("story-generator").seoDescription).toContain("41 credits per story");
    expect(byslug("story-generator").costs.map((cost) => cost.credits).slice(0, 3)).toEqual([41, 23, 46]);
    expect(byslug("episode-generator").seoDescription).toContain("43 credits per episode");
    expect(content.toolHeadlineCost(byslug("episode-generator"))).toBe("43 credits per episode script");
    // Bible + ten-episode outline + ten scripts: 41 + 23 + 10 × 43.
    const seasonCost = byslug("story-generator").faqs.find((item) => item.question.endsWith("cost?"))!.answer;
    expect(seasonCost).toContain("adds 43 credits per episode — 494 credits for a ten-episode season");
    expect(byslug("story-generator").costNote).toContain("brings the season to 494 credits");
    for (const entry of content.TOOLS) {
      for (const text of copyOf(entry)) {
        expect(text).not.toMatch(/\b(10|15|20) credits\b/);
      }
    }
  });
});

describe("version limits follow lib/config", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/config/stories");
    vi.doUnmock("@/lib/config/episodes");
    vi.resetModules();
  });

  it("quotes the version history and version cap from config (nothing is hard-coded)", async () => {
    vi.resetModules();
    vi.doMock("@/lib/config/stories", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/config/stories")>()),
      STORY_VERSION_HISTORY_LIMIT: 17,
    }));
    vi.doMock("@/lib/config/episodes", async (importOriginal) => {
      const original = await importOriginal<typeof import("@/lib/config/episodes")>();
      return { ...original, EPISODE_VERSION_HISTORY_LIMIT: 19, EPISODE_LIMITS: { ...original.EPISODE_LIMITS, versionsMax: 77 } };
    });
    const content = await import("@/lib/content/tools");
    const copy = (slug: string) => copyOf(content.TOOLS.find((entry) => entry.slug === slug)!).join("\n");

    expect(copy("story-generator")).toContain("latest 17 generations");
    expect(copy("episode-generator")).toContain("latest 19 changes");
    expect(copy("episode-generator")).toContain("Up to 77 versions per episode");
    expect(copy("episode-generator")).toContain("up to 77 versions");
    for (const slug of ["story-generator", "episode-generator"]) expect(copy(slug)).not.toMatch(/latest 30\b|\b100 versions/);
  });
});

describe("true claims", () => {
  it("describes what an analysis lends a story the way the Story Generator passes it on", () => {
    const analysis = sampleAnalysis();
    const digest = JSON.stringify(inspirationDigest(analysis));

    // "not its title, premise, summary, character list or structure breakdown"
    const withheld = [
      analysis.overview.title,
      analysis.overview.premise,
      analysis.overview.summary,
      ...Object.values(analysis.structure).filter((value): value is string => Boolean(value)),
      ...analysis.characters.flatMap((character) => [character.name, character.role, character.goal, character.arc]),
    ];
    for (const value of withheld) expect(digest).not.toContain(value);

    // Its free-text pattern fields (how it opens, pacing, patterns, weaknesses) do reach the prompt and may
    // cite the analyzed drama, so no copy may promise its plot or characters never reach the generator.
    for (const value of [analysis.retention.openingMechanism, analysis.pacing.summary, ...analysis.reusablePatterns, ...analysis.weaknesses]) {
      expect(digest).toContain(value);
    }
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) expect(text, `${entry.slug}: ${text}`).not.toMatch(/\bnever\b[^.;]*\b(plot|characters?)\b/i);
    }

    // "the generator is instructed not to reuse its characters, plot or dialogue"
    expect(STORY_SYSTEM_PROMPT).toMatch(/^- <inspiration>.*Never reuse its characters, names, settings, plot or dialogue/m);
    const answer = faq(tool("drama-analyzer"), "Can I use an analysis when I write my own story?").answer;
    expect(answer).toContain("not its title, premise, summary, character list or structure breakdown");
    expect(answer).toContain("instructed not to reuse its characters, plot or dialogue");
    expect(step(tool("drama-analyzer"), "Build on it").detail).toContain("told not to reuse its characters, plot or dialogue");
    expect(tool("story-generator").limits.join(" ")).toContain("told not to reuse its characters, plot or dialogue");
  });

  it("prices the story bible and outline apart from the episode scripts", () => {
    const story = tool("story-generator");
    const { answer } = faq(story, "How much do a story bible and season outline cost?");
    const bibleAndOutline = CREDIT_COSTS.GENERATE_STORY + episodeOutlineCost(10);
    expect(answer).toContain(`the bible and outline of a ten-episode story cost ${formatCredits(bibleAndOutline)} credits`);
    expect(answer).toContain(`adds ${formatCredits(episodeOperationCost("episode"))} credits per episode`);
    expect(answer).toContain(`${formatCredits(SEASON_EXAMPLE_CREDITS)} credits for a ten-episode season with every episode scripted`);
    expect(story.costNote).toContain(`A story bible and a ten-episode outline cost ${formatCredits(bibleAndOutline)} credits`);
    expect(story.costNote).toContain(`brings the season to ${formatCredits(SEASON_EXAMPLE_CREDITS)} credits`);

    // The home page's example season (pricing) is the same sum: bible, ten-episode outline and ten scripts.
    expect(SEASON_EXAMPLE_CREDITS).toBe(bibleAndOutline + 10 * episodeOperationCost("episode"));
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) expect(text).not.toMatch(/full season/i);
    }
  });

  it("promises restores only from the listed history, and counts every change toward the episode cap", () => {
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) {
        expect(text, `${entry.slug}: ${text}`).not.toMatch(
          /restore any (earlier|older|previous)|keeps up to|you can restore\.|restore any of your/i,
        );
      }
    }

    const story = tool("story-generator");
    expect(faq(story, "What happens to earlier versions?").answer).toContain(
      `The version history lists the latest ${STORY_VERSION_HISTORY_LIMIT} generations, failed attempts included; restore any completed version listed there`,
    );

    const episode = tool("episode-generator");
    expect(step(episode, "Revise and hand off").detail).toContain(
      `Restore any recent completed version — the history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes`,
    );
    // Failed attempts are listed but can't be restored: the copy promises completed versions only.
    expect(faq(episode, "Can I edit the script myself?").answer).toContain("restore any recent completed version");
    expect(story.steps.map((s) => s.detail).join(" ")).toContain(
      `restore any completed one from the latest ${STORY_VERSION_HISTORY_LIMIT} listed in the history`,
    );
    expect(episode.limits).toContain(`The version history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes, failed attempts included.`);
    expect(episode.limits.join(" ")).toContain(
      `Up to ${EPISODE_LIMITS.versionsMax} versions per episode — every generation and edit counts, failed attempts don't — after which the episode takes no new changes`,
    );
    const { answer } = faq(episode, "Can I edit the script myself?");
    expect(answer).toContain(`the history lists the latest ${EPISODE_VERSION_HISTORY_LIMIT} changes, failed attempts included`);
    expect(answer).toContain(`up to ${EPISODE_LIMITS.versionsMax} versions, counting every edit and generation (failed attempts don't count)`);
    // Failed attempts don't count toward the cap (episode_versions_start_processing): no copy may say they do.
    expect(`${episode.limits.join(" ")} ${answer}`).not.toMatch(/and failed attempts?\b/);
    // What a user sees at the cap says the same.
    expect(EPISODE_ERROR_MESSAGES.VERSION_LIMIT).toContain(`limit of ${EPISODE_LIMITS.versionsMax} versions`);
  });

  it("the tools index copy names as many tools as are published (rewrite it if that changes)", () => {
    const words = ["no", "one", "two", "three", "four", "five", "six"];
    const count = words[PUBLISHED_TOOLS.length];
    expect(TOOLS_INDEX.headline).toContain(`${count} tools`);
    expect(TOOLS_INDEX.seoDescription.toLowerCase()).toContain(`${count} ai tools`);
  });

  it("never claims the pasted text can't reach the story prompt (analysis notes can quote it)", () => {
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) {
        expect(text, `${entry.slug}: ${text}`).not.toMatch(/never (the|any) text you pasted|no text from (the|your) (analysis|script)/i);
      }
    }
    expect(faq(tool("drama-analyzer"), "Can I use an analysis when I write my own story?").answer).toContain(
      "though the analysis's notes can quote lines from it",
    );
  });

  it("names the four Story Generator operations, and that a new story bible starts a new outline", () => {
    expect(STORY_OPERATIONS).toEqual(["story", "outline", "character", "episode"]);
    const story = tool("story-generator");
    const operations = "the whole story bible, the outline, one character or one outline episode";
    expect(story.lead).toContain(`Regenerate ${operations}`);
    expect(step(story, "Refine it").detail).toContain(`Regenerate ${operations}`);
    expect(step(story, "Refine it").detail).toContain("A new story bible starts a new outline; the previous outline stays with the earlier version.");
    expect(story.limits.join(" ")).toContain("a new story bible starts a new outline");
    for (const text of copyOf(story)) expect(text).not.toMatch(/any part|one part/i);
  });
});

describe("honest copy", () => {
  it("makes no promises of results and no social proof", () => {
    for (const entry of TOOLS) {
      for (const text of copyOf(entry)) {
        expect(text).not.toMatch(/guaranteed|\b\d+x\b|trusted by|loved by|#1|best-in-class|testimonial|\brated\b|\bstars?\b/i);
      }
    }
  });

  it("mentions video, voice, image or music generation only to say it isn't there", () => {
    for (const entry of TOOLS) {
      const sentences = copyOf(entry).flatMap((text) => text.split(/(?<=[.?!])\s+/));
      for (const sentence of sentences.filter((s) => /\b(videos?|voices?|images?|music|tts)\b/i.test(s))) {
        if (sentence.endsWith("?")) continue; // a question, answered below it
        expect(sentence, `${entry.slug}: ${sentence}`).toMatch(/\b(no|not|never|only)\b|n't/i);
      }
    }
  });
});

describe("marketing navigation", () => {
  it("links the tools index from the header, the mobile menu and the footer", () => {
    expect(MARKETING_NAV.map((link) => link.href)).toContain(TOOLS_INDEX_PATH);
    expect(MARKETING_MENU.map((link) => link.href)).toContain(TOOLS_INDEX_PATH);
    expect(MARKETING_TOOLS_NAV[0].href).toBe(TOOLS_INDEX_PATH);
  });

  it("lists exactly the published tool pages in the footer, by name, in order", () => {
    expect(MARKETING_TOOLS_NAV.slice(1)).toEqual(
      PUBLISHED_TOOLS.map((entry) => ({ href: toolPath(entry.slug), label: entry.name })),
    );
  });

  it("uses unique hrefs in each menu", () => {
    for (const links of [MARKETING_NAV, MARKETING_MENU, MARKETING_TOOLS_NAV]) {
      expect(new Set(links.map((link) => link.href)).size).toBe(links.length);
    }
  });
});
