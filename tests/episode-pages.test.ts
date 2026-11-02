import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { EpisodeSummary, EpisodeVersionDetail, EpisodeVersionSummary } from "@/lib/db/episodes";
import type { CharacterMedia, ShotMedia } from "@/lib/db/media";
import type { StoryDetail } from "@/lib/db/stories";
import { sampleEpisodeOutline, sampleEpisodeScript, sampleStoryBible } from "@/tests/support/fake-ai";

/*
 * The episode workspace as the server renders it, for the "Video shots"
 * section (M11 P1.3): shown only to a user who may make clips (media and
 * video available — never a teaser for anyone else), after the script, for
 * the version the page shows — or, for a text edit, the generated version it
 * came from (none in the loaded history: an explanation instead) — with the
 * pinned version's scenes, its shots, the story's character profiles, the
 * balance and the server's top-up path. Media's lazy recovery runs only when
 * it is available, and nothing about media can break the page.
 */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const STORY_ID = "00000000-0000-4000-8000-0000000000a1";
const STORY_VERSION = "00000000-0000-4000-8000-0000000000a9";
const EPISODE_ID = "00000000-0000-4000-8000-0000000000e1";
const V1 = "00000000-0000-4000-8000-0000000000b1";
const V2 = "00000000-0000-4000-8000-0000000000b2";
const V3 = "00000000-0000-4000-8000-0000000000b3";
const SECTION = 'id="video-shots-heading"';

const mocks = vi.hoisted(() => ({
  readStory: vi.fn(),
  readStoryVersion: vi.fn(),
  readEpisode: vi.fn(),
  listEpisodeVersions: vi.fn(),
  readEpisodeVersion: vi.fn(),
  getCreditSummary: vi.fn(),
  getCreditTopUpPath: vi.fn(),
  settleEpisodes: vi.fn(),
  isAIConfigured: vi.fn(() => true),
  getAvailability: vi.fn(),
  settleMedia: vi.fn(),
  getMediaService: vi.fn(),
  listVersionShots: vi.fn(),
  listStoryCharacterMedia: vi.fn(),
  videoShotsProps: [] as Record<string, unknown>[],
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
vi.mock("@/lib/episodes/actions", () => ({
  generateEpisodeAction: vi.fn(),
  saveEpisodeEditAction: vi.fn(),
  restoreEpisodeVersionAction: vi.fn(),
}));
vi.mock("@/lib/media/actions", () => ({
  createShotAction: vi.fn(),
  updateShotAction: vi.fn(),
  removeShotAction: vi.fn(),
  startKeyframeAction: vi.fn(),
  startClipAction: vi.fn(),
  approveKeyframeAction: vi.fn(),
  selectTakeAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
  refreshMediaAction: vi.fn(),
}));
vi.mock("@/lib/episodes/service", () => ({ getEpisodeService: () => ({ settleUnfinished: mocks.settleEpisodes }) }));
vi.mock("@/lib/media/service", () => ({ getMediaService: mocks.getMediaService }));
vi.mock("@/lib/db/media", () => ({
  listVersionShots: mocks.listVersionShots,
  listStoryCharacterMedia: mocks.listStoryCharacterMedia,
}));
vi.mock("@/lib/ai/config", () => ({ isAIConfigured: mocks.isAIConfigured }));
vi.mock("@/lib/db/stories", () => ({ readStory: mocks.readStory, readStoryVersion: mocks.readStoryVersion }));
vi.mock("@/lib/db/episodes", () => ({
  readEpisode: mocks.readEpisode,
  listEpisodeVersions: mocks.listEpisodeVersions,
  readEpisodeVersion: mocks.readEpisodeVersion,
}));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: mocks.getCreditSummary }));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: mocks.getCreditTopUpPath }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
// Polls with the router while a change runs; not part of what these tests render.
vi.mock("@/components/episodes/episode-processing", () => ({ EpisodeProcessing: () => null }));
// The real section, with its props recorded: what the page pins and hands it.
vi.mock("@/components/media/video-shots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/media/video-shots")>();
  return {
    VideoShots: (props: Parameters<typeof actual.VideoShots>[0]) => {
      mocks.videoShotsProps.push(props as unknown as Record<string, unknown>);
      return actual.VideoShots(props);
    },
  };
});

const { default: EpisodePage } = await import("@/app/(app)/dashboard/stories/[id]/episodes/[number]/page");

const AVAILABLE = { available: true, imageProvider: "gemini", video: { available: true, provider: "kling" } } as const;

function story(): StoryDetail {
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
    updatedAt: "2026-10-05T10:00:00.000Z",
    premise: "Mara returns home to find the lighthouse her mother kept sold under a forged deed.",
    tone: null,
    targetAudience: null,
    episodeLengthSeconds: 90,
    sourceAnalysisId: null,
    currentVersionId: STORY_VERSION,
  };
}

function version(id: string, versionNumber: number, extra: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  return {
    id,
    kind: "episode",
    target: null,
    versionNumber,
    baseVersionId: null,
    storyVersionId: STORY_VERSION,
    status: "completed",
    errorCode: null,
    direction: null,
    creditsCharged: 10,
    creditsRefunded: false,
    createdAt: `2026-10-0${versionNumber}T10:00:00.000Z`,
    updatedAt: `2026-10-0${versionNumber}T10:00:00.000Z`,
    completedAt: `2026-10-0${versionNumber}T10:00:00.000Z`,
    ...extra,
  };
}

function episode(currentVersionId: string | null): EpisodeSummary {
  return {
    id: EPISODE_ID,
    storyId: STORY_ID,
    episodeNumber: 1,
    currentVersionId,
    processing: false,
    updatedAt: "2026-10-09T10:00:00.000Z",
  };
}

/** Sets up the episode's versions (newest first) and their scripts. */
function seed({
  versions = [version(V1, 1)],
  current = V1 as string | null,
  scripts = { [V1]: sampleEpisodeScript(3) } as Record<string, EpisodeScript | null>,
} = {}) {
  mocks.readStory.mockResolvedValue(story());
  mocks.readStoryVersion.mockResolvedValue({
    id: STORY_VERSION,
    kind: "story",
    target: null,
    versionNumber: 1,
    baseVersionId: null,
    status: "completed",
    errorCode: null,
    direction: null,
    creditsCharged: 0,
    creditsRefunded: false,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-01T10:00:00.000Z",
    completedAt: "2026-10-01T10:00:00.000Z",
    content: { bible: sampleStoryBible(), outline: sampleEpisodeOutline(10) },
  });
  mocks.readEpisode.mockResolvedValue(episode(current));
  mocks.listEpisodeVersions.mockResolvedValue(versions);
  mocks.readEpisodeVersion.mockImplementation(async (_episodeId: string, id: string): Promise<EpisodeVersionDetail | null> => {
    const row = versions.find((candidate) => candidate.id === id);
    if (!row) return null;
    const script = row.status === "completed" ? (scripts[id] ?? null) : null;
    // No stored screenplay text: the page renders it from the package (or can't display the version).
    return { ...row, script, scriptText: null };
  });
}

function decode(html: string): string {
  return html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

async function renderEpisode(searchParams: Record<string, string> = {}): Promise<string> {
  const page = await EpisodePage({
    params: Promise.resolve({ id: STORY_ID, number: "1" }),
    searchParams: Promise.resolve(searchParams),
  } as Parameters<typeof EpisodePage>[0]);
  return decode(renderToStaticMarkup(page as ReactElement));
}

const lastProps = () => mocks.videoShotsProps[mocks.videoShotsProps.length - 1] as Record<string, unknown>;

function profile(name: string, approved: boolean): CharacterMedia {
  return {
    profile: {
      id: name === "Mara Quinn" ? "00000000-0000-4000-8000-0000000000c1" : "00000000-0000-4000-8000-0000000000c2",
      storyId: STORY_ID,
      nameKey: name.toLowerCase(),
      displayName: name,
      linkedStoryVersionId: null,
      appearance: "Salt-stiff braid",
      wardrobe: "",
      consistentTraits: "",
      approvedAssetId: approved ? "00000000-0000-4000-8000-0000000000d1" : null,
      profileRevision: 2,
      createdAt: "2026-10-05T10:00:00.000Z",
      updatedAt: "2026-10-05T10:00:00.000Z",
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.videoShotsProps = [];
  mocks.isAIConfigured.mockReturnValue(true);
  mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 500, lifetimeCredits: 500 });
  mocks.getCreditTopUpPath.mockResolvedValue({ kind: "upgrade" } satisfies CreditTopUpPath);
  mocks.settleEpisodes.mockResolvedValue(undefined);
  // Media is invite-only: unavailable unless a test says otherwise.
  mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
  mocks.settleMedia.mockResolvedValue(undefined);
  mocks.getMediaService.mockImplementation(() => ({ getAvailability: mocks.getAvailability, settleUnfinished: mocks.settleMedia }));
  mocks.listVersionShots.mockResolvedValue([] satisfies ShotMedia[]);
  mocks.listStoryCharacterMedia.mockResolvedValue([profile("Mara Quinn", true), profile("Elias Venn", false)]);
  seed();
});

describe("episode page: video shots (invite-only media with clips)", () => {
  it.each(["no_access", "disabled", "no_spend_caps", "no_image_provider"])(
    "renders nothing about shots when media is unavailable (%s): no section, no reads or settling",
    async (reason) => {
      mocks.getAvailability.mockResolvedValue({ available: false, reason });
      const html = await renderEpisode();
      expect(html).toContain('id="episode-script-heading"');
      expect(html).not.toContain(SECTION);
      expect(html).not.toContain("Video shots");
      expect(html).not.toContain("keyframe");
      expect(mocks.listVersionShots).not.toHaveBeenCalled();
      expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();
      expect(mocks.settleMedia).not.toHaveBeenCalled();
      expect(mocks.getAvailability).toHaveBeenCalledWith(USER_ID);
    },
  );

  it.each(["no_video_provider", "no_video_access"])(
    "renders nothing about shots when clips aren't available to the user (%s), still settling media",
    async (reason) => {
      mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini", video: { available: false, reason } });
      const html = await renderEpisode();
      expect(html).not.toContain(SECTION);
      expect(html).not.toContain("Video shots");
      expect(mocks.listVersionShots).not.toHaveBeenCalled();
      expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();
      expect(mocks.settleMedia).toHaveBeenCalledWith(USER_ID);
    },
  );

  it("renders the section after the script for the current generated version, with its scenes, shots and the story's profiles", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    const html = await renderEpisode();

    expect(mocks.settleMedia).toHaveBeenCalledWith(USER_ID);
    expect(mocks.listVersionShots).toHaveBeenCalledWith(V1);
    expect(mocks.listStoryCharacterMedia).toHaveBeenCalledWith(STORY_ID);
    expect(html.indexOf(SECTION)).toBeGreaterThan(html.indexOf('id="episode-script-heading"'));
    const props = lastProps();
    expect(props).toMatchObject({
      storyId: STORY_ID,
      shown: { id: V1, versionNumber: 1, kind: "episode" },
      pin: { id: V1, versionNumber: 1 },
      shots: [],
      imageProvider: "gemini",
      videoProvider: "kling",
      balance: 500,
      creditPath: { kind: "upgrade" },
    });
    expect(props.script).toEqual(sampleEpisodeScript(3));
    // Prefilled from the scene, with the scene's characters (only the approved one can be chosen).
    expect(html).toContain(`>${sampleEpisodeScript(3).scenes[0].visualDirection}\nFog presses against the cracked window.</textarea>`);
    expect(html).toContain("No approved reference yet: approve one on the story page.");
    expect(html).not.toContain("Simulated");
  });

  it("shows the simulated banner when the local simulators make the media", async () => {
    mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "simulated", video: { available: true, provider: "simulated" } });
    expect(await renderEpisode()).toContain("Simulated images and clips — local development only; no provider is called");
  });

  it("pins a text edit's shots to the generated version it came from, read for its own scenes", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    const ancestorScript = sampleEpisodeScript(4);
    seed({
      versions: [version(V3, 3, { kind: "edit", baseVersionId: V2 }), version(V2, 2, { kind: "edit", baseVersionId: V1 }), version(V1, 1)],
      current: V3,
      scripts: { [V3]: sampleEpisodeScript(3), [V2]: sampleEpisodeScript(3), [V1]: ancestorScript },
    });
    const html = await renderEpisode();

    expect(mocks.listVersionShots).toHaveBeenCalledWith(V1);
    expect(mocks.listVersionShots).not.toHaveBeenCalledWith(V3);
    expect(mocks.readEpisodeVersion).toHaveBeenCalledWith(EPISODE_ID, V1);
    expect(lastProps()).toMatchObject({ shown: { id: V3, kind: "edit" }, pin: { id: V1, versionNumber: 1 } });
    expect(lastProps().script).toEqual(ancestorScript);
    expect(html).toContain("Its shots belong to version 1, the generated version it was edited from");
    expect(html).toContain(`<input type="hidden" name="episodeVersionId" value="${V1}"/>`);
  });

  it("explains, and reads no shots, when an edit's generated version isn't in the loaded history", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    seed({
      versions: [version(V3, 3, { kind: "edit", baseVersionId: V2 })],
      current: V3,
      scripts: { [V3]: sampleEpisodeScript(3) },
    });
    const html = await renderEpisode();

    expect(html).toContain("Shots need a generated script version");
    expect(lastProps()).toMatchObject({ pin: null, shots: null });
    expect(mocks.listVersionShots).not.toHaveBeenCalled();
    expect(mocks.listStoryCharacterMedia).not.toHaveBeenCalled();
    expect(html).not.toContain('name="episodeVersionId"');
  });

  it("follows the version being viewed (an earlier generated version gets its own shots)", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    seed({
      versions: [version(V2, 2, { kind: "scene", baseVersionId: V1, target: 2 }), version(V1, 1)],
      current: V2,
      scripts: { [V2]: sampleEpisodeScript(3), [V1]: sampleEpisodeScript(2) },
    });
    const html = await renderEpisode({ version: V1 });
    expect(html).toContain("You're viewing version 1");
    expect(mocks.listVersionShots).toHaveBeenCalledWith(V1);
    expect(lastProps()).toMatchObject({ shown: { id: V1 }, pin: { id: V1 } });
    expect(lastProps().script).toEqual(sampleEpisodeScript(2));
  });

  it("isn't shown without a script, or for a version that can't be displayed", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    seed({ versions: [], current: null, scripts: {} });
    expect(await renderEpisode()).not.toContain(SECTION);

    seed({ scripts: { [V1]: null } });
    const unreadable = await renderEpisode();
    expect(unreadable).toContain("This version can't be displayed");
    expect(unreadable).not.toContain(SECTION);
    expect(mocks.listVersionShots).not.toHaveBeenCalled();
  });

  it("treats a media service that can't be built as unavailable (the page still renders)", async () => {
    mocks.getMediaService.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
    });
    const html = await renderEpisode();
    expect(html).toContain('id="episode-script-heading"');
    expect(html).not.toContain(SECTION);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.episode_availability_failed", expect.objectContaining({ userId: USER_ID }));
  });

  it("still renders when settling media fails", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    mocks.settleMedia.mockRejectedValue(new Error("db down"));
    expect(await renderEpisode()).toContain(SECTION);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.episode_settle_failed", expect.objectContaining({ userId: USER_ID }));
  });

  it("says so when the shots or the profiles can't be read", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    mocks.listVersionShots.mockRejectedValue(new Error("db down"));
    expect(await renderEpisode()).toContain("Shots couldn't be loaded");
    expect(mocks.logger.warn).toHaveBeenCalledWith("media.episode_shots_failed", expect.anything());

    mocks.listVersionShots.mockResolvedValue([]);
    mocks.listStoryCharacterMedia.mockRejectedValue(new Error("db down"));
    const html = await renderEpisode();
    expect(html).toContain("Characters couldn't be loaded");
    expect(lastProps().characterMedia).toBeNull();
  });

  it("says so when an edit's generated version can't be read (shots still listed, no new ones)", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    seed({
      versions: [version(V2, 2, { kind: "edit", baseVersionId: V1 }), version(V1, 1)],
      current: V2,
      scripts: { [V2]: sampleEpisodeScript(3), [V1]: null },
    });
    const html = await renderEpisode();
    expect(lastProps()).toMatchObject({ pin: { id: V1 }, script: null });
    expect(html).toContain("This version's scenes can't be read");
    expect(html).not.toContain(">Add a shot</h3>");
  });

  it("gives the section the page's balance and the server's top-up path", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 3, lifetimeCredits: 100 });
    mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" } satisfies CreditTopUpPath);
    const shot: ShotMedia = {
      shot: {
        id: "00000000-0000-4000-8000-0000000005a1",
        storyId: STORY_ID,
        episodeId: EPISODE_ID,
        episodeVersionId: V1,
        sceneNumber: 1,
        position: 0,
        prompt: "Close on the ledger",
        durationSeconds: 5,
        audioMode: "native",
        keyframeAssetId: null,
        selectedTakeAssetId: null,
        locationId: null,
        revision: 1,
        createdAt: "2026-10-09T10:00:00.000Z",
        updatedAt: "2026-10-09T10:00:00.000Z",
      },
      characterIds: [],
      keyframes: [],
      takes: [],
      keyframeJob: null,
      clipJob: null,
      keyframesUsed: 0,
      clipsUsed: 0,
      hasJobs: false,
    };
    mocks.listVersionShots.mockResolvedValue([shot]);
    const html = await renderEpisode();
    expect(html).toContain("you have 3 credits. More credits can't be added right now; your saved work stays available.");
  });
});
