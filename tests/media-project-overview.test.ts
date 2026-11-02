import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CharacterMediaJob,
  ProjectMediaCharacter,
  ProjectMediaOverview,
  ProjectMediaShot,
  ProjectMediaShotGroup,
  ShotJob,
} from "@/lib/db/media";
import { describeMediaFailure } from "@/lib/media/errors";
import type { MediaAvailability } from "@/lib/media/service";

/*
 * The project page's Media tab (M11 P1.4) as the server renders it: a
 * read-only overview of the project's characters (approved reference
 * thumbnail, candidate count) and shots by episode and pinned version
 * (scene, newest keyframe and clip status, selected take thumbnail or "No
 * take yet"), links to the story and episode pages, totals, honest status
 * copy (the story and episode pages' titles, never a percentage) and
 * "showing the first N". When media isn't available to the user the tab is
 * read-only with a notice and offers Cancel only for jobs that are queued and
 * were never sent to the provider (cancelMediaJobAction; the server checks
 * again). The Cancel button's behaviour runs here too: transitions run to the
 * end and Button props are captured, since server rendering can't click.
 */

const hooks = vi.hoisted(() => ({
  transitions: [] as Promise<unknown>[],
  buttons: [] as Record<string, unknown>[],
  refresh: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useTransition: () => {
      const [pending] = actual.useTransition();
      return [
        pending,
        (callback: () => unknown) => {
          hooks.transitions.push(Promise.resolve(callback()));
        },
      ];
    },
  };
});
vi.mock("@/components/ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/button")>();
  const react = await import("react");
  return {
    ...actual,
    Button: (props: Record<string, unknown>) => {
      hooks.buttons.push(props);
      return react.createElement(actual.Button, props);
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: hooks.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/actions", () => ({ cancelMediaJobAction: vi.fn() }));

const { ProjectMedia } = await import("@/components/media/project-media");
const labels = await import("@/components/media/project-media-labels");
const { CANCELLED_TOAST, CANCEL_CONNECTION_ERROR } = await import("@/components/media/project-media-cancel");
const { CANCEL_HINT } = await import("@/components/media/labels");
const { cancelMediaJobAction } = await import("@/lib/media/actions");
const { toast } = await import("sonner");

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const STORY_2 = "7c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const JONAH = "00000000-0000-4000-8000-0000000000c2";
const REF = "00000000-0000-4000-8000-0000000000a1";
const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OLD_VERSION = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT_A = "00000000-0000-4000-8000-0000000005a1";
const SHOT_B = "00000000-0000-4000-8000-0000000005b2";
const TAKE = "00000000-0000-4000-8000-0000000007a1";
const JOB = "00000000-0000-4000-8000-0000000008a1";

const LIVE = { referencesLive: true, shotsLive: true };
const READ_ONLY = { referencesLive: false, shotsLive: false };
const SHOTS_READ_ONLY = { referencesLive: true, shotsLive: false };

function characterJob(status: CharacterMediaJob["status"], extra: Partial<CharacterMediaJob> = {}): CharacterMediaJob {
  return {
    id: JOB,
    characterId: MARA,
    status,
    creditsCharged: 10,
    creditsRefunded: false,
    submittedAt: null,
    completedAt: null,
    errorCode: null,
    errorRetryable: null,
    outputAssetId: null,
    createdAt: "2026-10-11T10:00:00.000Z",
    updatedAt: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

function shotJob(kind: ShotJob["kind"], status: ShotJob["status"], extra: Partial<ShotJob> = {}): ShotJob {
  return {
    id: kind === "keyframe" ? "00000000-0000-4000-8000-0000000008b1" : "00000000-0000-4000-8000-0000000008c1",
    shotId: SHOT_A,
    kind,
    status,
    creditsCharged: kind === "keyframe" ? 10 : 100,
    creditsRefunded: false,
    submittedAt: null,
    completedAt: null,
    errorCode: null,
    errorRetryable: null,
    outputAssetId: null,
    createdAt: "2026-10-11T10:00:00.000Z",
    updatedAt: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

function character(id: string, name: string, extra: Partial<ProjectMediaCharacter> = {}): ProjectMediaCharacter {
  return { id, storyId: STORY, displayName: name, approvedReference: null, referenceCount: 0, latestJob: null, ...extra };
}

function shotEntry(id: string, scene: number, extra: Partial<ProjectMediaShot> = {}, shot: Partial<ProjectMediaShot["shot"]> = {}): ProjectMediaShot {
  return {
    shot: {
      id,
      storyId: STORY,
      episodeId: "00000000-0000-4000-8000-0000000000e1",
      episodeVersionId: VERSION,
      sceneNumber: scene,
      position: 0,
      prompt: `Prompt of ${id.slice(-3)}`,
      durationSeconds: 5,
      audioMode: "native",
      keyframeAssetId: null,
      selectedTakeAssetId: null,
      locationId: null,
      revision: 1,
      createdAt: "2026-10-11T10:00:00.000Z",
      updatedAt: "2026-10-11T10:00:00.000Z",
      ...shot,
    },
    approvedKeyframe: null,
    selectedTake: null,
    takeCount: 0,
    keyframeJob: null,
    clipJob: null,
    ...extra,
  };
}

function group(shots: ProjectMediaShot[], extra: Partial<ProjectMediaShotGroup> = {}): ProjectMediaShotGroup {
  return { episodeId: "00000000-0000-4000-8000-0000000000e1", episodeNumber: 2, episodeVersionId: VERSION, versionNumber: 3, current: true, shots, ...extra };
}

function overviewOf(extra: Partial<ProjectMediaOverview> = {}): ProjectMediaOverview {
  return {
    stories: [
      {
        id: STORY,
        title: "The Ledger",
        characters: [
          character(MARA, "Mara", {
            approvedReference: { id: REF, characterId: MARA, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-11T10:00:00.000Z" },
            referenceCount: 3,
          }),
          character(JONAH, "Jonah", { latestJob: characterJob("running", { characterId: JONAH }) }),
        ],
        locations: [],
        shotGroups: [
          group([
            shotEntry(SHOT_A, 1, {
              selectedTake: {
                id: TAKE,
                shotId: SHOT_A,
                jobId: null,
                mime: "video/mp4",
                width: 720,
                height: 1280,
                durationMs: 5_040,
                hasAudio: true,
                byteSize: 4_000_000,
                createdAt: "2026-10-11T10:00:00.000Z",
              },
              takeCount: 2,
              approvedKeyframe: { id: "00000000-0000-4000-8000-0000000006a1", shotId: SHOT_A, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-11T10:00:00.000Z" },
              clipJob: shotJob("video_clip", "provider_processing", { submittedAt: "2026-10-11T10:01:00.000Z" }),
            }),
            shotEntry(SHOT_B, 1, {}, { durationSeconds: 8, audioMode: "off" }),
          ]),
          group([shotEntry("00000000-0000-4000-8000-0000000005c3", 4)], { episodeVersionId: OLD_VERSION, versionNumber: 1, current: false }),
        ],
      },
      { id: STORY_2, title: "Second", characters: [character("00000000-0000-4000-8000-0000000000c9", "Wynn", { storyId: STORY_2 })], locations: [], shotGroups: [] },
    ],
    totals: { characters: 3, locations: 0, referencesApproved: 1, shots: 3, clipsReady: 2, jobsRunning: 2, jobsFailed: 4, jobsRefunded: 3 },
    limited: { stories: false, characters: false, locations: false, shots: false, details: false },
    bounds: { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 },
    ...extra,
  };
}

function render(overview: ProjectMediaOverview | null, mode = LIVE): string {
  return renderToStaticMarkup(createElement(ProjectMedia, { overview, mode })).replace(/&#x27;/g, "'");
}

const cancelButtons = () => hooks.buttons.filter((props) => typeof props.onClick === "function" && props["aria-describedby"]);
const AVAILABLE: MediaAvailability = { available: true, imageProvider: "gemini", video: { available: true, provider: "kling" } };

beforeEach(() => {
  vi.clearAllMocks();
  hooks.transitions = [];
  hooks.buttons = [];
});

describe("the project Media tab: visibility and mode", () => {
  const withMedia = overviewOf();
  const withoutMedia = overviewOf({ stories: [] });

  it("is shown when media is available, also without any media yet", () => {
    expect(labels.showProjectMediaTab(AVAILABLE, withoutMedia)).toBe(true);
    expect(labels.showProjectMediaTab(AVAILABLE, null)).toBe(true);
  });

  it.each([
    ["disabled", { available: false, reason: "disabled" }],
    ["no_access", { available: false, reason: "no_access" }],
    ["no_spend_caps", { available: false, reason: "no_spend_caps" }],
  ] as const)("is shown read-only when media is unavailable (%s) but the user has media in the project; hidden otherwise", (_reason, availability) => {
    expect(labels.showProjectMediaTab(availability, withMedia)).toBe(true);
    expect(labels.projectMediaMode(availability)).toEqual(READ_ONLY);
    // No media rows, or they couldn't be read: no tab, no teaser.
    expect(labels.showProjectMediaTab(availability, withoutMedia)).toBe(false);
    expect(labels.showProjectMediaTab(availability, null)).toBe(false);
  });

  it("keeps shots read-only while clips aren't available, references live", () => {
    expect(labels.projectMediaMode(AVAILABLE)).toEqual(LIVE);
    expect(labels.projectMediaMode({ ...AVAILABLE, video: { available: false, reason: "no_video_access" } })).toEqual(SHOTS_READ_ONLY);
    expect(labels.projectMediaMode({ ...AVAILABLE, video: { available: false, reason: "no_video_provider" } })).toEqual(SHOTS_READ_ONLY);
  });
});

describe("the project Media tab (live)", () => {
  it("lists characters with the approved reference thumbnail and candidate count, linked to the story page", () => {
    const html = render(overviewOf());
    expect(html).toContain('id="project-media-heading"');
    expect(html).toContain(`href="/dashboard/stories/${STORY}"`);
    expect(html).toContain(">The Ledger</a>");
    expect(html).toMatch(new RegExp(`<img[^>]*src="/api/media/assets/${REF}"[^>]*alt="Mara — approved reference"`));
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("Approved reference");
    expect(html).toContain("3 reference images");
    expect(html).toContain("No approved reference yet");
    expect(html).toContain("0 reference images");
    // Jonah's running reference job, with the story page's title and no figure.
    expect(html).toContain("Generating…");
    expect(html).toContain("If it fails, your credits are refunded automatically.");
  });

  it("groups shots by episode and pinned version, linking to the version the shots belong to", () => {
    const html = render(overviewOf());
    expect(html).toContain(`href="/dashboard/stories/${STORY}/episodes/2"`);
    expect(html).toContain("Episode 2 · version 3 (current)");
    // An earlier version opens through ?version= (the episode page shows its shots read-only from there).
    expect(html).toContain(`href="/dashboard/stories/${STORY}/episodes/2?version=${OLD_VERSION}"`);
    expect(html).toContain("Episode 2 · version 1<");
    expect(html).toContain("Scene 1, shot 1");
    expect(html).toContain("Scene 1, shot 2");
    expect(html).toContain("Scene 4, shot 1");
    expect(html).toContain("Prompt of 5a1");
    expect(html).toContain("8 s · Silent");
  });

  it("shows the selected take's thumbnail or says there's no take yet, with honest clip status", () => {
    const html = render(overviewOf());
    expect(html).toMatch(new RegExp(`<video[^>]*src="/api/media/assets/${TAKE}#t=0.1"[^>]*preload="metadata"`));
    expect(html).toContain("Take selected (5.0 s) · 2 takes");
    expect(html).toContain("No take yet · 0 takes");
    expect(html).toContain("Rendering at the provider (can take several minutes)");
    expect(html).toContain("Not approved yet");
    expect(html).toContain(">Approved<");
    // Nothing is made here: no Cancel, no generate, no read-only notice.
    expect(html).not.toContain("Cancel generation");
    expect(html).not.toContain("Generate");
    expect(html).not.toContain(labels.READ_ONLY_TITLE);
    expect(html).not.toContain(labels.SHOTS_READ_ONLY_TITLE);
  });

  it("shows the totals, and never a progress figure", () => {
    const html = render(overviewOf());
    for (const [label, value] of [
      ["References approved", "1 of 3"],
      ["Shots", "3"],
      ["Clips ready", "2"],
      ["Generations running", "2"],
      ["Generations failed", "4"],
      ["Generations refunded", "3"],
    ]) {
      expect(html).toContain(`<dt class="text-xs text-muted-foreground">${label}</dt><dd class="text-lg font-semibold tabular-nums">${value}</dd>`);
    }
    expect(html).toContain("Statuses are as of when this page loaded. Refresh to see the latest.");
    expect(html).not.toMatch(/\d\s?%/);
    expect(html).not.toContain("progress");
  });

  it("says a failed job's reason and refund the way the story and episode pages do (they can try again)", () => {
    const failed = shotJob("video_clip", "failed", { errorCode: "PROVIDER_FAILED", creditsRefunded: true });
    const overview = overviewOf();
    overview.stories[0].shotGroups[0].shots[0].clipJob = failed;
    const html = render(overview);
    expect(html).toContain("The last clip failed");
    expect(html).toContain(describeMediaFailure("PROVIDER_FAILED", { refunded: true }));
  });

  it("explains an empty project, and a failed read", () => {
    const empty = render(overviewOf({ stories: [] }));
    expect(empty).toContain("No media yet");
    expect(empty).toContain("Character reference images are made on a story's page");
    expect(empty).not.toContain("References approved");

    expect(render(null)).toContain("We couldn't load this project's media. Please refresh to try again.");
  });

  it("says what the bounded reads left out ('showing the first N' / the newest N) and that the totals count what is shown", () => {
    const html = render(overviewOf({ limited: { stories: true, characters: true, locations: false, shots: true, details: true } }));
    expect(html).toContain("Showing the first 10 stories with media, newest first (from this project's 100 newest stories).");
    expect(html).toContain("Showing the 100 newest characters.");
    expect(html).toContain("Showing the 100 newest shots.");
    expect(html).toContain("Some older statuses or files of very busy characters or shots aren't included.");
    expect(html).toContain("The totals count only what's shown here.");
    expect(render(overviewOf())).not.toContain("Showing the first");
  });
});

describe("the project Media tab (read-only)", () => {
  /** Every job state a character or shot can show, read-only. */
  function readOnlyOverview(): ProjectMediaOverview {
    const overview = overviewOf();
    const [first] = overview.stories;
    first.characters = [
      character(MARA, "Mara", { latestJob: characterJob("queued") }),
      character(JONAH, "Jonah", { latestJob: characterJob("running", { id: "00000000-0000-4000-8000-0000000009a2", characterId: JONAH }) }),
      character("00000000-0000-4000-8000-0000000000c5", "Ines", { latestJob: characterJob("claimed", { id: "00000000-0000-4000-8000-0000000009a3" }) }),
      character("00000000-0000-4000-8000-0000000000c6", "Odo", {
        latestJob: characterJob("failed", { id: "00000000-0000-4000-8000-0000000009a4", errorCode: "TIMEOUT", creditsRefunded: false }),
      }),
    ];
    first.shotGroups = [
      group([
        // A queued keyframe never sent, and a clip waiting for a slot (never sent): both cancellable.
        shotEntry(SHOT_A, 1, {
          keyframeJob: shotJob("keyframe", "queued", { id: "00000000-0000-4000-8000-0000000009b1" }),
          clipJob: shotJob("video_clip", "queued", { id: "00000000-0000-4000-8000-0000000009b2" }),
        }),
        // Sent clips (queued again after an ambiguous submit, at the provider, reconciling) and a running keyframe: no Cancel.
        shotEntry(SHOT_B, 1, {
          keyframeJob: shotJob("keyframe", "running", { id: "00000000-0000-4000-8000-0000000009b3" }),
          clipJob: shotJob("video_clip", "queued", { id: "00000000-0000-4000-8000-0000000009b4", submittedAt: "2026-10-11T10:01:00.000Z" }),
        }),
        shotEntry("00000000-0000-4000-8000-0000000005c3", 2, {
          clipJob: shotJob("video_clip", "provider_processing", { id: "00000000-0000-4000-8000-0000000009b5", submittedAt: "2026-10-11T10:01:00.000Z" }),
        }),
        shotEntry("00000000-0000-4000-8000-0000000005c4", 2, {
          clipJob: shotJob("video_clip", "reconciling", { id: "00000000-0000-4000-8000-0000000009b6", submittedAt: "2026-10-11T10:01:00.000Z" }),
        }),
        shotEntry("00000000-0000-4000-8000-0000000005c5", 3, {
          clipJob: shotJob("video_clip", "cancelled", { id: "00000000-0000-4000-8000-0000000009b7", errorCode: "CANCELLED", creditsRefunded: true }),
        }),
      ]),
    ];
    return overview;
  }

  it("says it is read-only and offers Cancel only for queued jobs never sent to the provider", () => {
    const html = render(readOnlyOverview(), READ_ONLY);
    expect(html).toContain(labels.READ_ONLY_TITLE);
    expect(html).toContain(labels.READ_ONLY_COPY);

    expect(cancelButtons()).toHaveLength(3);
    const labelsOf = cancelButtons().map((props) => renderToStaticMarkup(createElement("span", null, props.children as never)));
    expect(labelsOf.join("|")).toContain("of a reference image of Mara");
    expect(labelsOf.join("|")).toContain("of the keyframe of Scene 1, shot 1");
    expect(labelsOf.join("|")).toContain("of the clip of Scene 1, shot 1");
    expect(labelsOf.join("|")).not.toMatch(/Jonah|Ines|Odo|shot 2|Scene 2|Scene 3/);
    // Each Cancel says what it can do (the P1.2 / P1.3 hint).
    expect(html.split(CANCEL_HINT).length - 1).toBe(3);
  });

  it("offers no Cancel at all while media is available (the story and episode pages have it)", () => {
    const html = render(readOnlyOverview(), LIVE);
    expect(cancelButtons()).toHaveLength(0);
    expect(html).not.toContain("Cancel generation");
    expect(html).not.toContain(labels.READ_ONLY_TITLE);
    // Their full wording instead (those pages can try again).
    expect(html).toContain(describeMediaFailure("TIMEOUT", { refunded: false }));
  });

  it("states a finished job's refund without suggesting a retry it can't offer", () => {
    const html = render(readOnlyOverview(), READ_ONLY);
    expect(html).toContain("Your refund is pending.");
    expect(html).toContain("Your credits were refunded.");
    expect(html).not.toContain("You can try again.");
    expect(html).not.toContain("You can start it again.");
  });

  it("with clips unavailable, keeps references live and only the shots read-only", () => {
    const html = render(readOnlyOverview(), SHOTS_READ_ONLY);
    expect(html).not.toContain(labels.READ_ONLY_TITLE);
    expect(html).toContain(labels.SHOTS_READ_ONLY_TITLE);
    const labelsOf = cancelButtons().map((props) => renderToStaticMarkup(createElement("span", null, props.children as never)));
    expect(labelsOf).toHaveLength(2);
    expect(labelsOf.join("|")).not.toContain("Mara");
    // No shots: no shots notice.
    const noShots = readOnlyOverview();
    noShots.stories[0].shotGroups = [];
    expect(render(noShots, SHOTS_READ_ONLY)).not.toContain(labels.SHOTS_READ_ONLY_TITLE);
  });

  it("cancels through cancelMediaJobAction, then confirms and moves focus to the item", async () => {
    vi.mocked(cancelMediaJobAction).mockResolvedValue({ status: "ok", message: "Generation cancelled. Its refund is shown below." });
    const focused: string[] = [];
    vi.stubGlobal("document", { getElementById: (id: string) => ({ focus: () => focused.push(id) }) });
    render(readOnlyOverview(), READ_ONLY);

    (cancelButtons()[0].onClick as () => void)();
    await Promise.all(hooks.transitions);

    expect(cancelMediaJobAction).toHaveBeenCalledWith({ jobId: JOB });
    expect(toast.success).toHaveBeenCalledWith(CANCELLED_TOAST);
    expect(focused).toEqual([`project-media-character-${MARA}`]);
    expect(hooks.refresh).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("shows a refusal (e.g. sent meanwhile) and a lost answer, and refreshes to show what the job does now", async () => {
    vi.stubGlobal("document", { getElementById: () => null });
    vi.mocked(cancelMediaJobAction).mockResolvedValueOnce({ status: "error", message: "This generation can't be cancelled any more.", retryable: false });
    render(readOnlyOverview(), READ_ONLY);
    (cancelButtons()[1].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(cancelMediaJobAction).toHaveBeenCalledWith({ jobId: "00000000-0000-4000-8000-0000000009b1" });
    expect(toast.error).toHaveBeenCalledWith("This generation can't be cancelled any more.");
    expect(hooks.refresh).toHaveBeenCalledTimes(1);

    vi.mocked(cancelMediaJobAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    (cancelButtons()[2].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(toast.error).toHaveBeenCalledWith(CANCEL_CONNECTION_ERROR);
    expect(hooks.refresh).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});

describe("project Media tab labels", () => {
  it("words a refund exactly as describeMediaFailure does, and never calls a failed charge refunded", () => {
    for (const code of ["TIMEOUT", "REFUSED", "PROVIDER_FAILED", "EXPIRED", "INTERRUPTED", "SAVE_FAILED", "CANCELLED", "CREDITS_FAILED", null]) {
      for (const refunded of [true, false]) {
        expect(describeMediaFailure(code, { refunded }), `${code} ${refunded}`).toContain(labels.refundNote(code, refunded));
      }
    }
    expect(labels.refundNote("CREDITS_FAILED", false)).not.toMatch(/refunded/);
  });

  it("offers Cancel only read-only, and only for a queued job never sent to the provider", () => {
    expect(labels.characterJobOverview(characterJob("queued"), false)?.cancellable).toBe(true);
    expect(labels.characterJobOverview(characterJob("queued"), true)?.cancellable).toBe(false);
    for (const status of ["claimed", "running", "provider_processing", "reconciling"] as const) {
      expect(labels.characterJobOverview(characterJob(status), false)?.cancellable, status).toBe(false);
      expect(labels.shotJobOverview(shotJob("keyframe", status), "keyframe", false)?.cancellable, status).toBe(false);
      expect(labels.shotJobOverview(shotJob("video_clip", status), "video_clip", false)?.cancellable, status).toBe(false);
    }
    expect(labels.shotJobOverview(shotJob("keyframe", "queued"), "keyframe", false)?.cancellable).toBe(true);
    expect(labels.shotJobOverview(shotJob("video_clip", "queued"), "video_clip", false)?.cancellable).toBe(true);
    const sent = { submittedAt: "2026-10-11T10:01:00.000Z" };
    expect(labels.shotJobOverview(shotJob("video_clip", "queued", sent), "video_clip", false)?.cancellable).toBe(false);
    expect(labels.characterJobOverview(characterJob("queued", sent), false)?.cancellable).toBe(false);
    // Nothing to say for none or a success.
    expect(labels.characterJobOverview(null, false)).toBeNull();
    expect(labels.characterJobOverview(characterJob("completed"), false)).toBeNull();
    expect(labels.shotJobOverview(shotJob("video_clip", "completed"), "video_clip", false)).toBeNull();
  });

  it("reuses the story and episode pages' status titles", () => {
    expect(labels.characterJobOverview(characterJob("queued"), true)?.title).toBe("Queued");
    expect(labels.shotJobOverview(shotJob("video_clip", "queued"), "video_clip", true)?.title).toBe("Waiting for a free generation slot");
    expect(labels.shotJobOverview(shotJob("video_clip", "reconciling", { submittedAt: "x" }), "video_clip", true)?.title).toBe("Checking with the provider");
    expect(labels.shotJobOverview(shotJob("keyframe", "failed", { errorCode: "REFUSED" }), "keyframe", true)?.title).toBe("The last keyframe failed");
  });

  it("names and links shot groups and numbers shots within their scene", () => {
    expect(labels.shotGroupLabel({ episodeNumber: 4, versionNumber: 2, current: false })).toBe("Episode 4 · version 2");
    expect(labels.shotGroupLabel({ episodeNumber: 4, versionNumber: null, current: true })).toBe("Episode 4 (current)");
    expect(labels.shotGroupHref(STORY, { episodeNumber: 4, episodeVersionId: VERSION, current: true })).toBe(`/dashboard/stories/${STORY}/episodes/4`);
    expect(labels.shotGroupHref(STORY, { episodeNumber: 4, episodeVersionId: VERSION, current: false })).toBe(
      `/dashboard/stories/${STORY}/episodes/4?version=${VERSION}`,
    );
    const scenes = [1, 1, 3, 3, 3].map((sceneNumber) => ({ shot: { sceneNumber } }));
    expect(labels.shotTitles(scenes)).toEqual(["Scene 1, shot 1", "Scene 1, shot 2", "Scene 3, shot 1", "Scene 3, shot 2", "Scene 3, shot 3"]);
    expect(labels.plural(1, "take", "takes")).toBe("1 take");
  });
});
