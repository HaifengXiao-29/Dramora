import { readFileSync } from "node:fs";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoryContent } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost, type StoryOperation } from "@/lib/config/stories";
import type { EpisodeSummary } from "@/lib/db/episodes";
import type { CharacterMedia } from "@/lib/db/media";
import type { StoryDetail, StoryVersionDetail, StoryVersionSummary } from "@/lib/db/stories";
import type { StoryLocations } from "@/lib/visual-bible/types";
import { sampleEpisodeOutline, sampleStoryBible } from "@/tests/support/fake-ai";

/*
 * The Story Generator pages as the server renders them: the outline is where
 * episode scripts start (visible without expanding a row, with the script
 * cost from config), outline-entry regeneration says what it rewrites,
 * scripts the outline can't reach are listed, a failed generation offers
 * "Try again", and "not enough credits" follows the server's top-up path.
 */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const STORY_ID = "00000000-0000-4000-8000-0000000000a1";
const V1 = "00000000-0000-4000-8000-0000000000b1";
const V2 = "00000000-0000-4000-8000-0000000000b2";
const FAILED = "00000000-0000-4000-8000-0000000000f1";

const mocks = vi.hoisted(() => ({
  readStory: vi.fn(),
  getStory: vi.fn(),
  listStories: vi.fn(),
  listStoryVersions: vi.fn(),
  readStoryVersion: vi.fn(),
  listStoryEpisodes: vi.fn(),
  getAnalysis: vi.fn(),
  listAnalyses: vi.fn(),
  getProjects: vi.fn(),
  getCreditSummary: vi.fn(),
  getCreditTopUpPath: vi.fn(),
  settleUnfinished: vi.fn(),
  isAIConfigured: vi.fn(() => true),
  failedGenerationProps: [] as Record<string, unknown>[],
  getAvailability: vi.fn(),
  settleMedia: vi.fn(),
  settleLooks: vi.fn(),
  carryLocations: vi.fn(),
  getStoryLookDrafts: vi.fn(),
  getStoryLocations: vi.fn(),
  getMediaService: vi.fn(),
  listStoryCharacterMedia: vi.fn(),
  listStoryLocationMedia: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: USER_ID, email: "writer@example.com" } })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  unstable_rethrow: vi.fn(),
}));
vi.mock("@/lib/stories/actions", () => ({
  createStoryAction: vi.fn(),
  generateStoryAction: vi.fn(),
  updateStoryBriefAction: vi.fn(),
  restoreStoryVersionAction: vi.fn(),
  loadMoreStories: vi.fn(),
}));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ settleUnfinished: mocks.settleUnfinished }) }));
vi.mock("@/lib/media/service", () => ({ getMediaService: mocks.getMediaService }));
vi.mock("@/lib/visual-bible/service", () => ({
  getVisualBibleService: () => ({ settleUnfinished: mocks.settleLooks, carryLocationScenes: mocks.carryLocations }),
}));
// R-15: the cast's drafted looks and (phase 2) the story's locations, read with the references.
vi.mock("@/lib/db/visual-bible", () => ({ getStoryLookDrafts: mocks.getStoryLookDrafts, getStoryLocations: mocks.getStoryLocations }));
vi.mock("@/lib/visual-bible/actions", () => ({
  draftCastLooksAction: vi.fn(),
  redraftCharacterLookAction: vi.fn(),
  extractLocationsAction: vi.fn(),
  createLocationAction: vi.fn(),
  updateLocationAction: vi.fn(),
  moveSceneAction: vi.fn(),
  mergeLocationsAction: vi.fn(),
  removeLocationAction: vi.fn(),
}));
vi.mock("@/lib/db/media", () => ({
  listStoryCharacterMedia: mocks.listStoryCharacterMedia,
  listStoryLocationMedia: mocks.listStoryLocationMedia,
}));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
}));
vi.mock("@/lib/ai/config", () => ({ isAIConfigured: mocks.isAIConfigured }));
vi.mock("@/lib/db/stories", () => ({
  readStory: mocks.readStory,
  getStory: mocks.getStory,
  listStories: mocks.listStories,
  listStoryVersions: mocks.listStoryVersions,
  readStoryVersion: mocks.readStoryVersion,
}));
vi.mock("@/lib/db/episodes", () => ({ listStoryEpisodes: mocks.listStoryEpisodes }));
vi.mock("@/lib/db/analyses", () => ({ getAnalysis: mocks.getAnalysis, listAnalyses: mocks.listAnalyses }));
vi.mock("@/lib/db/projects", () => ({ getProjects: mocks.getProjects }));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: mocks.getCreditSummary }));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: mocks.getCreditTopUpPath }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
// Polls with the router while a generation runs; not part of what these tests render.
vi.mock("@/components/stories/generation-processing", () => ({ GenerationProcessing: () => null }));
// The real alert, with its props recorded: what the page tells "Try again" about the current version.
vi.mock("@/components/stories/failed-generation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/stories/failed-generation")>();
  return {
    FailedGeneration: (props: Parameters<typeof actual.FailedGeneration>[0]) => {
      mocks.failedGenerationProps.push(props);
      return actual.FailedGeneration(props);
    },
  };
});

const { default: StoryPage } = await import("@/app/(app)/dashboard/stories/[id]/page");
const { default: NewStoryPage } = await import("@/app/(app)/dashboard/stories/new/page");
const { default: StoriesPage } = await import("@/app/(app)/dashboard/stories/page");

const SCRIPT_COST = `${formatCredits(episodeOperationCost("episode"))} credits`;

const NO_LOCATIONS: StoryLocations = {
  locations: [],
  noLocation: [],
  notMapped: [],
  summary: { scenes: 0, mapped: 0, carried: 0, noLocation: 0, outdated: 0, notMapped: 0, unmapped: 0 },
  processing: null,
  lastFailure: null,
};
const ENTRY_COST = `${formatCredits(storyOperationCost("episode", 10))} credits`;

const UPDATED = "2026-10-05T10:00:00.000Z";

function story(extra: Partial<StoryDetail> = {}): StoryDetail {
  return {
    id: STORY_ID,
    title: "The Lighthouse Ledger",
    premisePreview: "Mara returns home",
    genre: "mystery",
    platform: "tiktok",
    episodeCount: 10,
    projectId: null,
    hasVersion: true,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: UPDATED,
    premise: "Mara returns home to find the lighthouse her mother kept sold under a forged deed.",
    tone: null,
    targetAudience: null,
    episodeLengthSeconds: 90,
    sourceAnalysisId: null,
    currentVersionId: V1,
    ...extra,
  };
}

function version(id: string, extra: Partial<StoryVersionSummary> = {}): StoryVersionSummary {
  return {
    id,
    kind: "story",
    target: null,
    versionNumber: 1,
    baseVersionId: null,
    status: "completed",
    errorCode: null,
    direction: null,
    creditsCharged: CREDIT_COSTS.GENERATE_STORY,
    creditsRefunded: false,
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
    completedAt: "2026-10-02T10:00:00.000Z",
    ...extra,
  };
}

const withOutline = (count = 10): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });
const bibleOnly = (): StoryContent => ({ bible: sampleStoryBible(), outline: null });

function episode(episodeNumber: number, extra: Partial<EpisodeSummary> = {}): EpisodeSummary {
  return {
    id: `00000000-0000-4000-8000-0000000001${String(episodeNumber).padStart(2, "0")}`,
    storyId: STORY_ID,
    episodeNumber,
    currentVersionId: `00000000-0000-4000-8000-0000000002${String(episodeNumber).padStart(2, "0")}`,
    processing: false,
    updatedAt: "2026-10-04T10:00:00.000Z",
    ...extra,
  };
}

/** Sets up the story's versions (newest first) and their content. */
function seed({
  detail = story(),
  versions = [version(V1)],
  contents = { [V1]: withOutline() } as Record<string, StoryContent | null>,
  episodes = [] as EpisodeSummary[],
} = {}) {
  mocks.readStory.mockResolvedValue(detail);
  mocks.getStory.mockResolvedValue(detail);
  mocks.listStoryVersions.mockResolvedValue(versions);
  mocks.readStoryVersion.mockImplementation(async (_storyId: string, id: string): Promise<StoryVersionDetail | null> => {
    const row = versions.find((v) => v.id === id);
    return row ? { ...row, content: row.status === "completed" ? (contents[id] ?? null) : null } : null;
  });
  mocks.listStoryEpisodes.mockResolvedValue(episodes);
}

/** Decodes the entities React escapes in text. */
function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

async function renderStory(searchParams: Record<string, string> = {}): Promise<string> {
  const page = await StoryPage({
    params: Promise.resolve({ id: STORY_ID }),
    searchParams: Promise.resolve(searchParams),
  } as Parameters<typeof StoryPage>[0]);
  return decode(renderToStaticMarkup(page as ReactElement));
}

/** The markup of one outline row (its <li>), by episode number. */
function outlineRow(html: string, number: number): string {
  const start = html.indexOf(`<span class="sr-only">Episode ${number}: </span>`);
  expect(start, `episode ${number} row`).toBeGreaterThan(-1);
  const from = html.lastIndexOf("<li", start);
  return html.slice(from, html.indexOf("</li>", html.indexOf("</details>", start)) + 5);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.failedGenerationProps = [];
  mocks.isAIConfigured.mockReturnValue(true);
  mocks.getAnalysis.mockResolvedValue(null);
  mocks.listAnalyses.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getProjects.mockResolvedValue([]);
  mocks.listStories.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 100, lifetimeCredits: 100 });
  mocks.getCreditTopUpPath.mockResolvedValue({ kind: "upgrade" } satisfies CreditTopUpPath);
  mocks.settleUnfinished.mockResolvedValue(undefined);
  // Media is invite-only: unavailable unless a test says otherwise.
  mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
  mocks.settleMedia.mockResolvedValue(undefined);
  mocks.getMediaService.mockImplementation(() => ({ getAvailability: mocks.getAvailability, settleUnfinished: mocks.settleMedia }));
  mocks.settleLooks.mockResolvedValue(undefined);
  mocks.carryLocations.mockResolvedValue(0);
  mocks.getStoryLookDrafts.mockResolvedValue({ drafts: {}, skipped: {}, processing: null, lastFailure: null });
  mocks.getStoryLocations.mockResolvedValue(NO_LOCATIONS);
  mocks.listStoryCharacterMedia.mockResolvedValue([]);
  mocks.listStoryLocationMedia.mockResolvedValue(new Map());
  seed();
});

describe("story page: the outline is where episode scripts start", () => {
  it("says so in the outline's description, with the script cost from config", async () => {
    const html = await renderStory();
    expect(html).toContain(`10 episodes. Write each episode's script from here (${SCRIPT_COST} each); open an episode to see its beats.`);
  });

  it("shows each episode's script action without expanding the row (outside its <summary>)", async () => {
    const html = await renderStory();
    for (const number of [1, 3, 10]) {
      const row = outlineRow(html, number);
      const summary = row.slice(row.indexOf("<summary"), row.indexOf("</summary>"));
      const afterDetails = row.slice(row.indexOf("</details>"));
      expect(summary).not.toContain("<a ");
      expect(summary).not.toContain("<button");
      expect(afterDetails).toContain(`href="/dashboard/stories/${STORY_ID}/episodes/${number}"`);
      expect(afterDetails).toContain(`Write script<span class="sr-only"> for episode ${number}</span>`);
    }
    // One script link per episode, each with its own accessible name.
    expect(html.match(/Write script<span class="sr-only"> for episode \d+<\/span>/g)).toHaveLength(10);
  });

  it("keeps the Script / Writing script badges and opens an existing script", async () => {
    seed({ episodes: [episode(2), episode(4, { currentVersionId: null, processing: true })] });
    const html = await renderStory();

    const scripted = outlineRow(html, 2);
    expect(scripted.slice(0, scripted.indexOf("</summary>"))).toContain("Script</span>");
    expect(scripted).toContain(`Open script<span class="sr-only"> for episode 2</span>`);

    const writing = outlineRow(html, 4);
    expect(writing.slice(0, writing.indexOf("</summary>"))).toContain("Writing script</span>");
    expect(writing).toContain(`Writing…<span class="sr-only"> for episode 4</span>`);
  });

  it("labels regenerating an outline row as the outline entry, not the script, inside the expanded beats", async () => {
    const html = await renderStory();
    const row = outlineRow(html, 3);
    const expanded = row.slice(row.indexOf("</summary>"), row.indexOf("</details>"));
    expect(expanded).toContain(`aria-label="Regenerate outline entry for episode 3 · ${ENTRY_COST}"`);
    expect(expanded).toContain("Regenerate outline entry");
    expect(expanded).toContain("Rewrites this outline entry only — the episode's script isn't changed.");
    expect(html).not.toMatch(/aria-label="Regenerate episode \d+/);
  });

  it("offers no script actions on an earlier version shown read-only", async () => {
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { kind: "outline", versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: withOutline() },
    });
    const html = await renderStory({ version: V1 });
    expect(html).toContain("You're viewing version 1");
    expect(html).not.toContain("Write script");
    expect(html).toContain("10 episodes. Open an episode to see its beats.");
  });
});

describe("story page: episode scripts the outline doesn't reach", () => {
  it("lists every script when the current version has no outline (e.g. after regenerating the story)", async () => {
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1, { kind: "outline" })],
      contents: { [V1]: withOutline(), [V2]: bibleOnly() },
      episodes: [episode(3), episode(1), episode(5, { currentVersionId: null, processing: true })],
    });
    const html = await renderStory();

    expect(html).toContain('<h2 id="story-episode-scripts-heading" class="text-base font-semibold">Episode scripts</h2>');
    expect(html).toContain("This version of the story has no episode outline, so these scripts aren't listed in one.");
    expect(html).toContain("Your 3 episode scripts are kept — they're listed under Episode scripts below.");
    const list = html.slice(html.indexOf('aria-label="Episode scripts"'));
    const links = [...list.matchAll(/href="\/dashboard\/stories\/[^/]+\/episodes\/(\d+)"/g)].map((match) => Number(match[1]));
    expect(links).toEqual([1, 3, 5]);
    expect(list).toContain("Episode 1</span>");
    expect(list).toMatch(/Episode 5<\/span>[\s\S]*Writing script/);
  });

  it("lists only scripts of episodes the current outline no longer has, titled when known", async () => {
    seed({ contents: { [V1]: withOutline(10) }, episodes: [episode(2), episode(12)] });
    const html = await renderStory();

    const list = html.slice(html.indexOf('aria-label="Episode scripts"'));
    expect(html).toContain("These episodes aren't in the current outline, so they aren't listed there.");
    expect([...list.matchAll(/episodes\/(\d+)"/g)].map((match) => Number(match[1]))).toEqual([12]);
    expect(list).toContain("Episode 12</span>");
  });

  it("titles a script from the outline shown when it's an earlier version (read-only)", async () => {
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1, { kind: "outline" })],
      contents: { [V1]: withOutline(), [V2]: bibleOnly() },
      episodes: [episode(3)],
    });
    const html = await renderStory({ version: V1 });

    expect(html).toContain("they're listed here while you view an earlier version");
    expect(html).toContain(`Episode 3: ${sampleEpisodeOutline(10).episodes[2].title}</span>`);
  });

  it("isn't shown when the outline links to every script, or for an episode without a script", async () => {
    seed({ episodes: [episode(2), episode(7, { currentVersionId: null, processing: false })] });
    const html = await renderStory();
    expect(html).not.toContain("story-episode-scripts-heading");
  });
});

describe("story page: trying a failed generation again", () => {
  function failedOn(kind: StoryOperation, target: number | null, extra: Partial<StoryVersionSummary> = {}) {
    seed({
      versions: [
        version(FAILED, {
          kind,
          target,
          versionNumber: null,
          baseVersionId: V1,
          status: "failed",
          errorCode: "TIMEOUT",
          direction: "Faster pacing.",
          creditsCharged: storyOperationCost(kind, 10),
          creditsRefunded: true,
          completedAt: null,
          // After the story's last change: still unresolved.
          updatedAt: "2026-10-06T10:00:00.000Z",
          ...extra,
        }),
        version(V1),
      ],
      contents: { [V1]: kind === "outline" ? bibleOnly() : withOutline() },
    });
  }

  it.each<[StoryOperation, number | null]>([
    ["story", null],
    ["outline", null],
    ["character", 1],
    ["episode", 4],
  ])("offers Try again for a failed %s generation, with its cost", async (kind, target) => {
    failedOn(kind, target);
    const html = await renderStory();
    const alert = html.slice(html.indexOf("The last generation didn't complete"));
    expect(alert).toContain(`aria-label="Try again · ${formatCredits(storyOperationCost(kind, 10))} credits"`);
    expect(/<button[^>]*aria-label="Try again · [^"]*"[^>]*>/.exec(html)?.[0]).not.toContain('disabled=""');
  });

  it("tells the retry whether the current version has an outline, and the brief's episode count", async () => {
    // Regenerating the story starts a new outline: the retry's dialog must warn, like "Regenerate story".
    failedOn("story", null);
    await renderStory();
    expect(mocks.failedGenerationProps.at(-1)).toMatchObject({ hasOutline: true, episodeCount: 10 });

    failedOn("outline", null, {}); // the current version has no outline yet
    mocks.readStory.mockResolvedValue(story({ episodeCount: 12 }));
    await renderStory();
    expect(mocks.failedGenerationProps.at(-1)).toMatchObject({ hasOutline: false, episodeCount: 12 });
  });

  it("is disabled (with the usual reason) when no AI provider is configured", async () => {
    failedOn("outline", null);
    mocks.isAIConfigured.mockReturnValue(false);
    const html = await renderStory();
    const trigger = /<button[^>]*aria-label="Try again · [^"]*"[^>]*>/.exec(html)?.[0];
    expect(trigger).toContain('disabled=""');
    expect(html).toContain("Story generation isn't available here");
  });

  it("isn't offered when its target no longer exists (the server would refuse it)", async () => {
    failedOn("character", 99);
    const html = await renderStory();
    expect(html).toContain("The last generation didn't complete");
    expect(html).not.toContain("Try again ·");

    failedOn("episode", 15);
    expect(await renderStory()).not.toContain("Try again ·");
  });

  it("isn't offered while an earlier version is shown (it applies to the current one)", async () => {
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [
        version(FAILED, {
          kind: "outline",
          versionNumber: null,
          baseVersionId: V2,
          status: "failed",
          errorCode: "TIMEOUT",
          creditsRefunded: true,
          completedAt: null,
          updatedAt: "2026-10-06T10:00:00.000Z",
        }),
        version(V2, { versionNumber: 2, baseVersionId: V1 }),
        version(V1),
      ],
      contents: { [V1]: bibleOnly(), [V2]: bibleOnly() },
    });
    expect(await renderStory()).toContain("Try again ·");
    const viewing = await renderStory({ version: V1 });
    expect(viewing).toContain("The last generation didn't complete");
    expect(viewing).not.toContain("Try again ·");
  });
});

describe("not enough credits: the server's top-up path", () => {
  it("passes the path to the new-story form, keeping its lead sentence", async () => {
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
    mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" } satisfies CreditTopUpPath);
    const page = await NewStoryPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as Parameters<
      typeof NewStoryPage
    >[0]);
    const html = decode(renderToStaticMarkup(page as ReactElement));

    expect(html).toContain("Not enough credits to generate");
    expect(html).toContain(
      `Generating the story costs ${formatCredits(CREDIT_COSTS.GENERATE_STORY)} credits and you have 4 credits. You can save the brief now and generate it from the story page later. More credits can't be added right now; your saved work stays available.`,
    );
    expect(html).not.toContain("view plans");
    expect(mocks.getCreditTopUpPath).toHaveBeenCalledTimes(1);
  });

  it("points free users at the plans from the new-story form", async () => {
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
    const page = await NewStoryPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as Parameters<
      typeof NewStoryPage
    >[0]);
    const html = decode(renderToStaticMarkup(page as ReactElement));
    expect(html).toMatch(/Add credits with a plan to continue — <a[^>]*href="\/dashboard\/billing"[^>]*>view plans<\/a>\./);
  });

  it("loads the path for the story page (its dialogs show it)", async () => {
    await renderStory();
    expect(mocks.getCreditTopUpPath).toHaveBeenCalledTimes(1);
  });

  it("prices the outline from the brief the page shows, and its dialogs send that count", async () => {
    seed({ detail: story({ episodeCount: 12 }), contents: { [V1]: withOutline(12) } });
    const html = await renderStory();
    expect(html).toContain(`aria-label="Regenerate outline · ${formatCredits(storyOperationCost("outline", 12))} credits"`);
    // Dialog forms render only when open (in the browser): the page hands the count to the provider, the forms send it.
    const page = readFileSync("app/(app)/dashboard/stories/[id]/page.tsx", "utf8");
    const dialog = readFileSync("components/stories/generate-dialog.tsx", "utf8");
    expect(page).toContain("episodeCount={story.episodeCount}");
    expect(page).toContain("creditPath={creditPath}");
    expect(dialog).toContain('<input type="hidden" name="shownEpisodeCount" value={generation.episodeCount} />');
  });
});

describe("stories list: where episode scripts are written", () => {
  async function renderList(): Promise<string> {
    const page = await StoriesPage();
    return decode(renderToStaticMarkup(page as ReactElement));
  }

  it("says scripts are written from a story's outline, in the header and the empty state", async () => {
    const html = await renderList();
    expect(html).toContain(`Episode scripts are written from a story's outline — open a story and pick an episode (${SCRIPT_COST} each).`);
    expect(html).toContain(`Then outline its episodes and write each episode's script from the outline (${SCRIPT_COST} each).`);
  });
});

describe("story page: character references (invite-only media)", () => {
  const SECTION = "character-references-heading";

  function mediaEntry(name: string, extra: Partial<CharacterMedia> = {}): CharacterMedia {
    return {
      profile: {
        id: "00000000-0000-4000-8000-0000000000c1",
        storyId: STORY_ID,
        nameKey: name.toLowerCase(),
        displayName: name,
        linkedStoryVersionId: V1,
        appearance: "Salt-stiff braid, ink on her fingers",
        wardrobe: "",
        consistentTraits: "",
        approvedAssetId: null,
        profileRevision: 3,
        createdAt: UPDATED,
        updatedAt: UPDATED,
      },
      references: [],
      latestJob: null,
      generationsUsed: 0,
      ...extra,
    };
  }

  it.each(["no_access", "disabled", "no_spend_caps", "no_image_provider"])(
    "renders nothing about media when it's unavailable (%s): no section, no teaser, no reads or settling",
    async (reason) => {
      mocks.getAvailability.mockResolvedValue({ available: false, reason });
      const html = await renderStory();
      expect(html).not.toContain(SECTION);
      expect(html).not.toContain("Character references");
      expect(html).not.toContain("reference image");
      expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();
      expect(mocks.settleMedia).not.toHaveBeenCalled();
      expect(mocks.getAvailability).toHaveBeenCalledWith(USER_ID);
    },
  );

  it("renders the section for the current version's cast, after the story and before the separate scripts", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    seed({ contents: { [V1]: withOutline(10) }, episodes: [episode(12)] });
    const html = await renderStory();

    expect(mocks.settleMedia).toHaveBeenCalledWith(USER_ID);
    expect(mocks.listStoryCharacterMedia).toHaveBeenCalledWith(STORY_ID);
    const section = html.indexOf(`id="${SECTION}"`);
    expect(section).toBeGreaterThan(html.indexOf('id="generated-story-heading"'));
    expect(section).toBeLessThan(html.indexOf('id="story-episode-scripts-heading"'));
    for (const name of sampleStoryBible().characters.map((character) => character.name)) {
      expect(html).toContain(`>${name}</h3>`);
    }
    expect(html).not.toContain("Simulated images");
  });

  it("shows the simulated banner when the local simulator draws the images", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "simulated" });
    expect(await renderStory()).toContain("Simulated images — local development only; no provider is called");
  });

  it("uses the current version's characters, and lists saved profiles of characters it no longer has", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    const renamed = withOutline();
    renamed.bible.characters[0] = { ...renamed.bible.characters[0], name: "Captain Rhee" };
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: renamed },
    });
    mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
    const html = await renderStory();

    expect(html).toContain(">Captain Rhee</h3>");
    expect(html).not.toContain(">Mara Quinn</h3>");
    const departed = html.slice(html.indexOf("Not in the current story"));
    expect(departed).toContain("Mara Quinn");
    expect(departed).toContain("Salt-stiff braid, ink on her fingers");
  });

  it("isn't shown (or read) while an earlier version is viewed", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: withOutline() },
    });
    const viewing = await renderStory({ version: V1 });
    expect(viewing).toContain("You're viewing version 1");
    expect(viewing).not.toContain(SECTION);
    expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();

    // A version that can't be shown falls back to the current one: the section is back.
    const fallback = await renderStory({ version: "00000000-0000-4000-8000-0000000000ee" });
    expect(fallback).toContain("That version isn't available");
    expect(fallback).toContain(SECTION);
  });

  it("isn't shown for a draft or a current version that can't be read", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    seed({ detail: story({ currentVersionId: null, hasVersion: false }), versions: [], contents: {} });
    expect(await renderStory()).not.toContain(SECTION);

    seed({ contents: { [V1]: null } });
    const unreadable = await renderStory();
    expect(unreadable).toContain("This version can't be displayed");
    expect(unreadable).not.toContain(SECTION);
    expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();
  });

  it("treats a media service that can't be built as unavailable (the page still renders)", async () => {
    mocks.getMediaService.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    const html = await renderStory();
    expect(html).toContain('id="generated-story-heading"');
    expect(html).not.toContain(SECTION);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.detail_availability_failed", expect.objectContaining({ userId: USER_ID }));
  });

  it("still renders when settling media fails", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    mocks.settleMedia.mockRejectedValue(new Error("db down"));
    expect(await renderStory()).toContain(SECTION);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.detail_settle_failed", expect.objectContaining({ userId: USER_ID }));
  });

  it("settles interrupted look drafts (R-15) only when media is available, and still renders when that fails", async () => {
    // An interrupted draft then reads as failed and refunded, instead of vanishing from the section.
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    mocks.settleLooks.mockRejectedValue(new Error("db down"));
    expect(await renderStory()).toContain(SECTION);
    expect(mocks.settleLooks).toHaveBeenCalledWith(USER_ID);
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.detail_settle_failed", expect.objectContaining({ userId: USER_ID }));

    mocks.settleLooks.mockClear();
    mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
    expect(await renderStory()).not.toContain(SECTION);
    expect(mocks.settleLooks).not.toHaveBeenCalled();
  });

  it("says so when the profiles can't be read", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    mocks.listStoryCharacterMedia.mockRejectedValue(new Error("db down"));
    const html = await renderStory();
    expect(html).toContain("Character references couldn't be loaded");
    expect(html).not.toContain(">Mara Quinn</h3>");
  });

  it("gives the section the page's balance and the server's top-up path", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 3, lifetimeCredits: 100 });
    mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" } satisfies CreditTopUpPath);
    mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
    const html = await renderStory();
    expect(html).toContain("you have 3 credits. More credits can't be added right now; your saved work stays available.");
  });
});

describe("story page: characters & locations (R-15 phase 2)", () => {
  const SECTION = "character-references-heading";
  const NOT_MAPPED = (count: number): StoryLocations => ({
    ...NO_LOCATIONS,
    notMapped: Array.from({ length: count }, (_, index) => ({
      episodeId: "00000000-0000-4000-8000-000000000101",
      episodeNumber: 1,
      episodeVersionId: "00000000-0000-4000-8000-000000000801",
      sceneNumber: index + 1,
      location: `Pier ${index + 1}`,
      timeOfDay: "day",
      status: "not_mapped",
      locationId: null,
      earlier: null,
    })),
    summary: { scenes: count, mapped: 0, carried: 0, noLocation: 0, outdated: 0, notMapped: count, unmapped: count },
  });

  beforeEach(() => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini" });
  });

  it("renames the section and adds the Locations subsection after the characters", async () => {
    mocks.getStoryLocations.mockResolvedValue(NOT_MAPPED(2));
    const html = await renderStory();
    expect(html).toContain(`<h2 id="${SECTION}" class="text-lg font-semibold">Characters &amp; locations</h2>`.replace("&amp;", "&"));
    const characters = html.indexOf('id="character-references-cast-heading"');
    const locations = html.indexOf('id="character-references-locations-heading"');
    expect(characters).toBeGreaterThan(html.indexOf(`id="${SECTION}"`));
    expect(locations).toBeGreaterThan(characters);
    expect(html).toMatch(/id="character-references-cast-heading"[^>]*>Characters<\/h3>/);
    expect(html).toMatch(/id="character-references-locations-heading"[^>]*>Locations<\/h3>/);
    expect(html).toContain("2 scenes not mapped yet");
    expect(html).toContain(`Extract locations<span class="font-normal opacity-80"> · 10 credits</span>`);
    expect(html).not.toContain("Character references</h2>");
  });

  it("gives every element a unique id (the subsections' headings don't reuse the story content's)", async () => {
    mocks.getStoryLocations.mockResolvedValue(NOT_MAPPED(3));
    const html = await renderStory();
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("runs the free carry-over only when media is available, before the locations are read", async () => {
    await renderStory();
    expect(mocks.carryLocations).toHaveBeenCalledWith(USER_ID, STORY_ID);
    expect(mocks.getStoryLocations).toHaveBeenCalledWith(STORY_ID, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(mocks.carryLocations.mock.invocationCallOrder[0]).toBeLessThan(mocks.getStoryLocations.mock.invocationCallOrder[0]);

    mocks.carryLocations.mockClear();
    mocks.getStoryLocations.mockClear();
    for (const reason of ["no_access", "disabled", "no_spend_caps", "no_image_provider"]) {
      mocks.getAvailability.mockResolvedValue({ available: false, reason });
      const html = await renderStory();
      expect(html).not.toContain(SECTION);
      expect(html).not.toContain("character-references-locations-heading");
      expect(html).not.toContain("Characters & locations");
    }
    expect(mocks.carryLocations).not.toHaveBeenCalled();
    expect(mocks.getStoryLocations).not.toHaveBeenCalled();
  });

  it("still renders the page when the carry-over fails or throws", async () => {
    mocks.carryLocations.mockRejectedValue(new Error("db down"));
    const rejected = await renderStory();
    expect(rejected).toContain(SECTION);
    expect(rejected).toContain('id="character-references-locations-heading"');
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.carry_failed", expect.objectContaining({ userId: USER_ID, storyId: STORY_ID }));

    mocks.carryLocations.mockImplementation(() => {
      throw new Error("not configured");
    });
    expect(await renderStory()).toContain('id="character-references-locations-heading"');
  });

  it("doesn't run the carry-over for a story id that isn't one (the page 404s)", async () => {
    mocks.readStory.mockResolvedValue(null);
    const page = StoryPage({ params: Promise.resolve({ id: "not-a-story" }), searchParams: Promise.resolve({}) } as Parameters<typeof StoryPage>[0]);
    await expect(page).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.carryLocations).not.toHaveBeenCalled();
  });

  it("isn't read while an earlier version is viewed", async () => {
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: withOutline() },
    });
    const viewing = await renderStory({ version: V1 });
    expect(viewing).not.toContain("character-references-locations-heading");
    expect(mocks.getStoryLocations).not.toHaveBeenCalled();
  });

  it("reads the current version's outline (none: no episodes)", async () => {
    seed({ contents: { [V1]: bibleOnly() } });
    await renderStory();
    expect(mocks.getStoryLocations).toHaveBeenCalledWith(STORY_ID, []);
  });

  it("says so when the locations can't be read, and keeps the characters", async () => {
    mocks.getStoryLocations.mockResolvedValue(null);
    const html = await renderStory();
    expect(html).toContain("Locations couldn't be loaded.");
    expect(html).toContain(">Mara Quinn</h3>");
    expect(html).not.toContain("Extract locations");

    mocks.getStoryLocations.mockRejectedValue(new Error("db down"));
    expect(await renderStory()).toContain("Locations couldn't be loaded.");
  });

  it("disables the extraction with the page's reason: no AI provider, or a story generation running", async () => {
    mocks.getStoryLocations.mockResolvedValue(NOT_MAPPED(1));
    mocks.isAIConfigured.mockReturnValue(false);
    expect(await renderStory()).toContain("Extracting locations with AI isn't available here");

    mocks.isAIConfigured.mockReturnValue(true);
    seed({ versions: [version(FAILED, { status: "processing", kind: "character", target: 0, versionNumber: null, baseVersionId: V1, completedAt: null }), version(V1)] });
    expect(await renderStory()).toContain("A story generation is running. Wait for it to finish: locations are extracted");
  });

  it("gives the extraction the page's balance and the server's top-up path", async () => {
    mocks.getStoryLocations.mockResolvedValue(NOT_MAPPED(1));
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
    mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" } satisfies CreditTopUpPath);
    const page = readFileSync("app/(app)/dashboard/stories/[id]/page.tsx", "utf8");
    expect(page).toContain("cost: VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS");
    const html = await renderStory();
    // Dialog contents render only when open (in the browser); the trigger states the price.
    expect(html).toContain("Extract locations<span class=\"font-normal opacity-80\"> · 10 credits</span>");
  });
});
