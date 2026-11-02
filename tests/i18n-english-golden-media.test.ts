import { cloneElement, createElement, type ReactElement } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Golden English renders of the media components (review item R-14, phase 2;
 * see tests/support/i18n-golden.ts): the story page's character references,
 * the episode page's video shots, the project page's Media tab, their
 * polling notices and banners, the toasts their actions show, and every
 * label helper's output. Captured from the code BEFORE the phase 2
 * migration (fingerprints "en-app/media/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff)
 * and never regenerated during it.
 *
 * Server rendering shows only a component's first render, so a few React
 * hooks are steered (mocks.hooks) to reach the states a browser reaches
 * after an interaction: a form that was edited (or saved in another tab),
 * a save, start, cancel, approval or removal that is running, a polling
 * notice that gave up, and server field errors. Everything else renders as
 * the app renders it. The toasts come from running the components' own
 * action handlers against mocked server actions. Keep every mock as it is:
 * the migration's comparison runs with the same ones.
 */

type HookState = {
  /** The profile or shot form's state as an earlier render left it (null: React's own initial state). */
  staleForm: unknown;
  /** Values for useState(null) calls, in call order (startingKind / actingKey), each used once. */
  nullStates: unknown[];
  /** useState(false) starts true (the polling notices' "exhausted" state). */
  exhausted: boolean;
  /** Every useTransition reports a running transition. */
  pending: boolean;
  /** useActionState's state and pending flag (null: React's own). */
  action: { state: unknown; pending: boolean } | null;
};

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
  hooks: { staleForm: null, nullStates: [], exhausted: false, pending: false, action: null } as {
    staleForm: unknown;
    nullStates: unknown[];
    exhausted: boolean;
    pending: boolean;
    action: { state: unknown; pending: boolean } | null;
  },
  /** useActionState handlers, in render order (to run them as a submit would). */
  actionFns: [] as ((previous: unknown, formData: FormData) => Promise<unknown>)[],
  /** Transitions started by a handler (server rendering can't run them). */
  transitions: [] as Promise<unknown>[],
  /** Every Button's props, in render order (to click them). */
  buttons: [] as Record<string, unknown>[],
  toasts: [] as [string, unknown][],
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const isForm = (value: unknown) => value !== null && typeof value === "object" && "base" in value && "draft" in value && "seen" in value;
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(() => {
        const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
        const { hooks } = mocks;
        if (hooks.staleForm !== null && isForm(value)) return hooks.staleForm;
        if (value === null && hooks.nullStates.length > 0) return hooks.nullStates.shift();
        if (value === false && hooks.exhausted) return true;
        return value;
      }),
    useTransition: () => {
      const [pending] = actual.useTransition();
      return [
        mocks.hooks.pending || pending,
        (callback: () => unknown) => {
          mocks.transitions.push(Promise.resolve(callback()));
        },
      ];
    },
    useActionState: (fn: (previous: unknown, formData: FormData) => Promise<unknown>, initial: unknown, permalink?: string) => {
      const [state, dispatch, pending] = actual.useActionState(fn as never, initial as never, permalink);
      mocks.actionFns.push(fn);
      const override = mocks.hooks.action;
      return override ? [override.state, dispatch, override.pending] : [state, dispatch, pending];
    },
  };
});
vi.mock("@/components/ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/button")>();
  const react = await import("react");
  return {
    ...actual,
    Button: (props: Record<string, unknown>) => {
      mocks.buttons.push(props);
      return react.createElement(actual.Button, props as never);
    },
  };
});
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/stories/5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({
  toast: {
    success: (message: unknown) => mocks.toasts.push(["success", message]),
    error: (message: unknown) => mocks.toasts.push(["error", message]),
  },
}));
vi.mock("@/components/stories/request-id", () => ({ newRequestId: () => "00000000-0000-4000-8000-00000000beef" }));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
  createShotAction: vi.fn(),
  updateShotAction: vi.fn(),
  removeShotAction: vi.fn(),
  startKeyframeAction: vi.fn(),
  startClipAction: vi.fn(),
  approveKeyframeAction: vi.fn(),
  selectTakeAction: vi.fn(),
  refreshMediaAction: vi.fn(),
}));
// R-15: the looks' paid actions (the section's provider calls them; new cases below).
const looksActions = vi.hoisted(() => ({ draftCastLooksAction: vi.fn(), redraftCharacterLookAction: vi.fn() }));
// R-15 phase 2: the locations' extraction and free edits (new cases below).
const locationActions = vi.hoisted(() => ({
  extractLocationsAction: vi.fn(),
  createLocationAction: vi.fn(),
  updateLocationAction: vi.fn(),
  moveSceneAction: vi.fn(),
  mergeLocationsAction: vi.fn(),
  removeLocationAction: vi.fn(),
}));
vi.mock("@/lib/visual-bible/actions", () => ({ ...looksActions, ...locationActions }));

import { AddShotForm, type AddShotFormProps } from "@/components/media/add-shot-form";
import { CharacterReferenceCard, type CharacterReferenceCardProps } from "@/components/media/character-reference-card";
import { CharacterReferences, type CharacterReferencesProps } from "@/components/media/character-references";
import * as labels from "@/components/media/labels";
import { MediaProcessing } from "@/components/media/media-processing";
import { editField, initialProfileForm } from "@/components/media/profile-form";
import { ProjectMedia } from "@/components/media/project-media";
import { CANCEL_CONNECTION_ERROR, CANCELLED_TOAST, ProjectMediaCancel } from "@/components/media/project-media-cancel";
import * as projectLabels from "@/components/media/project-media-labels";
import { ShotCard, type ShotCardProps } from "@/components/media/shot-card";
import { editShot, initialShotForm } from "@/components/media/shot-form";
import * as shotLabels from "@/components/media/shot-labels";
import { ShotsProcessing } from "@/components/media/shots-processing";
import { SimulatedBanner } from "@/components/media/simulated-banner";
import { VideoShots, type VideoShotsProps } from "@/components/media/video-shots";
import * as lookLabels from "@/components/media/look-labels";
import { LookRunProvider, useLookRun, type LookRunProviderProps } from "@/components/media/look-run";
import { applySuggestion } from "@/components/media/profile-form";
import { AddLocationForm } from "@/components/media/location-add-form";
import { LocationCard } from "@/components/media/location-card";
import { editLocationField, initialLocationForm } from "@/components/media/location-form";
import * as locationLabels from "@/components/media/location-labels";
import { LocationRunProvider, useLocationRun, type LocationRunProviderProps } from "@/components/media/location-run";
import { LocationSection } from "@/components/media/location-section";
import type { AppI18n } from "@/lib/i18n/app";
import { describeLocationFailure, describeLookFailure } from "@/lib/visual-bible/errors";
import { groupLocationScenes, summarizeLocationScenes } from "@/lib/visual-bible/locations";
import type {
  ExtractLocationsActionResult,
  FailedLookRun,
  LocationEditActionResult,
  LocationScene,
  LocationSceneSummary,
  LookDraft,
  StoryLocation,
  StoryLocations,
  StoryLookDrafts,
  VisualBibleActionResult,
} from "@/lib/visual-bible/types";
import { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type {
  CharacterMedia,
  CharacterMediaJob,
  CharacterReferenceImage,
  ProjectMediaCharacter,
  ProjectMediaOverview,
  ProjectMediaShot,
  ProjectMediaShotGroup,
  ShotClip,
  ShotJob,
  ShotKeyframe,
  ShotMedia,
} from "@/lib/db/media";
import * as actions from "@/lib/media/actions";
import { MEDIA_ERROR_MESSAGES, MEDIA_FAILURE_CODES, describeMediaFailure } from "@/lib/media/errors";
import { getAppI18n } from "@/lib/i18n/messages";
import { t as fill } from "@/lib/i18n/format";
import { sampleEpisodeScript } from "@/tests/support/fake-ai";
import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "@/tests/support/i18n-golden";

const AREA = "media";

// ---------------------------------------------------------------- fixtures (tests/media-components.test.ts, media-project-overview.test.ts)

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const STORY_2 = "7c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const JONAH = "00000000-0000-4000-8000-0000000000c2";
const OLD = "00000000-0000-4000-8000-0000000000c3";
const ELIAS = "00000000-0000-4000-8000-0000000000c4";
const TOM = "00000000-0000-4000-8000-0000000000c7";
const IMG1 = "00000000-0000-4000-8000-0000000000a1";
const IMG2 = "00000000-0000-4000-8000-0000000000a2";
const IMG3 = "00000000-0000-4000-8000-0000000000a3";
const IMG4 = "00000000-0000-4000-8000-0000000000a4";
const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ANCESTOR = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OLD_VERSION = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT1 = "00000000-0000-4000-8000-0000000005a1";
const SHOT2 = "00000000-0000-4000-8000-0000000005b2";
const SHOT3 = "00000000-0000-4000-8000-0000000005c3";
const KF1 = "00000000-0000-4000-8000-0000000006a1";
const KF2 = "00000000-0000-4000-8000-0000000006a2";
const TAKE1 = "00000000-0000-4000-8000-0000000007a1";
const TAKE2 = "00000000-0000-4000-8000-0000000007a2";
const JOB = "00000000-0000-4000-8000-0000000008a1";
const SENT = "2026-10-11T10:01:00.000Z";
const CAST = [
  { name: "Mara", role: "protagonist" as const },
  { name: "Jonah", role: "antagonist" as const },
];
const SCENE1 = "Scene 1 · Lighthouse stairwell · Night";
const UPGRADE: CreditTopUpPath = { kind: "upgrade" };
const CREDIT_PATHS: [string, CreditTopUpPath][] = [
  ["upgrade", { kind: "upgrade" }],
  ["manage", { kind: "manage" }],
  ["renewal", { kind: "renewal", planId: "studio", on: "2026-11-01T12:00:00Z" }],
  ["renewal-no-date", { kind: "renewal", planId: "pro", on: null }],
  ["unavailable", { kind: "unavailable" }],
];
const JOB_STATUSES = ["claimed", "queued", "running", "provider_processing", "reconciling", "completed", "failed", "cancelled"] as const;
const FAILURE_CODES: (string | null)[] = [...MEDIA_FAILURE_CODES, null, "UNKNOWN_CODE"];

type JobStatus = CharacterMediaJob["status"];

function image(id: string, characterId = MARA): CharacterReferenceImage {
  return { id, characterId, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-10T10:00:00.000Z" };
}

function jobOf(status: JobStatus, extra: Partial<CharacterMediaJob> = {}): CharacterMediaJob {
  return {
    id: "00000000-0000-4000-8000-0000000000f1",
    characterId: MARA,
    status,
    creditsCharged: 10,
    creditsRefunded: false,
    submittedAt: null,
    completedAt: null,
    errorCode: null,
    errorRetryable: null,
    outputAssetId: null,
    createdAt: "2026-10-10T10:00:00.000Z",
    updatedAt: "2026-10-10T10:00:00.000Z",
    ...extra,
  };
}

function entry(id: string, name: string, extra: Partial<CharacterMedia> = {}, profile: Partial<CharacterMedia["profile"]> = {}): CharacterMedia {
  return {
    profile: {
      id,
      storyId: STORY,
      nameKey: name.trim().toLowerCase(),
      displayName: name,
      linkedStoryVersionId: null,
      appearance: "Tall, grey eyes, weathered hands",
      wardrobe: "Oilskin coat",
      consistentTraits: "",
      approvedAssetId: null,
      profileRevision: 4,
      createdAt: "2026-10-10T10:00:00.000Z",
      updatedAt: "2026-10-10T10:00:00.000Z",
      ...profile,
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
    ...extra,
  };
}

function shotJobOf(kind: ShotJob["kind"], status: JobStatus, extra: Partial<ShotJob> = {}): ShotJob {
  return {
    id: kind === "keyframe" ? "00000000-0000-4000-8000-0000000008a1" : "00000000-0000-4000-8000-0000000008b1",
    shotId: SHOT1,
    kind,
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

function keyframe(id: string, shotId = SHOT1): ShotKeyframe {
  return { id, shotId, jobId: null, mime: "image/jpeg", width: 768, height: 1376, createdAt: "2026-10-11T10:00:00.000Z" };
}

function take(id: string, extra: Partial<ShotClip> = {}): ShotClip {
  return {
    id,
    shotId: SHOT1,
    jobId: null,
    mime: "video/mp4",
    width: 720,
    height: 1280,
    durationMs: 5_040,
    hasAudio: true,
    byteSize: 4_000_000,
    createdAt: "2026-10-11T10:00:00.000Z",
    ...extra,
  };
}

function shotEntry(extra: Partial<ShotMedia> = {}, shot: Partial<ShotMedia["shot"]> = {}): ShotMedia {
  return {
    shot: {
      id: SHOT1,
      storyId: STORY,
      episodeId: "00000000-0000-4000-8000-0000000000e1",
      episodeVersionId: VERSION,
      sceneNumber: 1,
      position: 0,
      prompt: "Handheld close-up on Mara's hands turning the ledger page.",
      durationSeconds: 5,
      audioMode: "native",
      keyframeAssetId: null,
      selectedTakeAssetId: null,
      locationId: null,
      revision: 3,
      createdAt: "2026-10-11T10:00:00.000Z",
      updatedAt: "2026-10-11T10:00:00.000Z",
      ...shot,
    },
    characterIds: [],
    keyframes: [],
    takes: [],
    keyframeJob: null,
    clipJob: null,
    keyframesUsed: 0,
    clipsUsed: 0,
    hasJobs: false,
    ...extra,
  };
}

/** A shot whose keyframe KF1 is approved (Generate clip is open). */
function approvedShot(extra: Partial<ShotMedia> = {}, shot: Partial<ShotMedia["shot"]> = {}): ShotMedia {
  return shotEntry({ keyframes: [keyframe(KF1)], keyframesUsed: 1, hasJobs: true, ...extra }, { keyframeAssetId: KF1, ...shot });
}

/** The story's profiles: Mara Quinn with an approved reference, Elias Venn without. */
function castMedia(): CharacterMedia[] {
  return [entry(MARA, "Mara Quinn", { references: [image(IMG1)] }, { approvedAssetId: IMG1 }), entry(ELIAS, "Elias Venn")];
}

// Project overview (tests/media-project-overview.test.ts).
const LIVE = { referencesLive: true, shotsLive: true };
const READ_ONLY = { referencesLive: false, shotsLive: false };
const SHOTS_READ_ONLY = { referencesLive: true, shotsLive: false };

function projectCharacterJob(status: JobStatus, extra: Partial<CharacterMediaJob> = {}): CharacterMediaJob {
  return { ...jobOf(status), id: JOB, createdAt: "2026-10-11T10:00:00.000Z", updatedAt: "2026-10-11T10:00:00.000Z", ...extra };
}

function projectShotJob(kind: ShotJob["kind"], status: JobStatus, extra: Partial<ShotJob> = {}): ShotJob {
  return {
    ...shotJobOf(kind, status),
    id: kind === "keyframe" ? "00000000-0000-4000-8000-0000000008b1" : "00000000-0000-4000-8000-0000000008c1",
    creditsCharged: kind === "keyframe" ? 10 : 100,
    ...extra,
  };
}

function projectCharacter(id: string, name: string, extra: Partial<ProjectMediaCharacter> = {}): ProjectMediaCharacter {
  return { id, storyId: STORY, displayName: name, approvedReference: null, referenceCount: 0, latestJob: null, ...extra };
}

function projectShot(id: string, scene: number, extra: Partial<ProjectMediaShot> = {}, shot: Partial<ProjectMediaShot["shot"]> = {}): ProjectMediaShot {
  return {
    shot: { ...shotEntry().shot, id, sceneNumber: scene, prompt: `Prompt of ${id.slice(-3)}`, revision: 1, ...shot },
    approvedKeyframe: null,
    selectedTake: null,
    takeCount: 0,
    keyframeJob: null,
    clipJob: null,
    ...extra,
  };
}

function projectGroup(shots: ProjectMediaShot[], extra: Partial<ProjectMediaShotGroup> = {}): ProjectMediaShotGroup {
  return { episodeId: "00000000-0000-4000-8000-0000000000e1", episodeNumber: 2, episodeVersionId: VERSION, versionNumber: 3, current: true, shots, ...extra };
}

function overviewOf(extra: Partial<ProjectMediaOverview> = {}): ProjectMediaOverview {
  return {
    stories: [
      {
        id: STORY,
        title: "The Ledger",
        characters: [
          projectCharacter(MARA, "Mara", { approvedReference: { ...image(IMG1), createdAt: "2026-10-11T10:00:00.000Z" }, referenceCount: 3 }),
          projectCharacter(JONAH, "Jonah", { latestJob: projectCharacterJob("running", { characterId: JONAH }) }),
        ],
        locations: [],
        shotGroups: [
          projectGroup([
            projectShot(SHOT1, 1, {
              selectedTake: take(TAKE1),
              takeCount: 2,
              approvedKeyframe: keyframe(KF1),
              clipJob: projectShotJob("video_clip", "provider_processing", { submittedAt: SENT }),
            }),
            projectShot(SHOT2, 1, { takeCount: 1 }, { durationSeconds: 8, audioMode: "off" }),
          ]),
          projectGroup([projectShot(SHOT3, 4)], { episodeVersionId: OLD_VERSION, versionNumber: 1, current: false }),
        ],
      },
      { id: STORY_2, title: "Second", characters: [projectCharacter("00000000-0000-4000-8000-0000000000c9", "Wynn", { storyId: STORY_2, referenceCount: 1 })], locations: [], shotGroups: [] },
    ],
    totals: { characters: 3, locations: 0, referencesApproved: 1, shots: 3, clipsReady: 2, jobsRunning: 2, jobsFailed: 4, jobsRefunded: 3 },
    limited: { stories: false, characters: false, locations: false, shots: false, details: false },
    bounds: { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 },
    ...extra,
  };
}

/** Every job state a character or shot can show (tests/media-project-overview.test.ts readOnlyOverview). */
function everyStateOverview(): ProjectMediaOverview {
  const overview = overviewOf();
  const [first] = overview.stories;
  first.characters = [
    projectCharacter(MARA, "Mara", { latestJob: projectCharacterJob("queued") }),
    projectCharacter(JONAH, "Jonah", { latestJob: projectCharacterJob("running", { id: "00000000-0000-4000-8000-0000000009a2", characterId: JONAH }) }),
    projectCharacter("00000000-0000-4000-8000-0000000000c5", "Ines", { latestJob: projectCharacterJob("claimed", { id: "00000000-0000-4000-8000-0000000009a3" }) }),
    projectCharacter("00000000-0000-4000-8000-0000000000c6", "Odo", {
      latestJob: projectCharacterJob("failed", { id: "00000000-0000-4000-8000-0000000009a4", errorCode: "TIMEOUT", creditsRefunded: false }),
    }),
    projectCharacter("00000000-0000-4000-8000-0000000000c8", "Pia", {
      referenceCount: 1,
      latestJob: projectCharacterJob("cancelled", { id: "00000000-0000-4000-8000-0000000009a5", errorCode: "CANCELLED", creditsRefunded: true }),
    }),
  ];
  first.shotGroups = [
    projectGroup([
      projectShot(SHOT1, 1, {
        keyframeJob: projectShotJob("keyframe", "queued", { id: "00000000-0000-4000-8000-0000000009b1" }),
        clipJob: projectShotJob("video_clip", "queued", { id: "00000000-0000-4000-8000-0000000009b2" }),
      }),
      projectShot(SHOT2, 1, {
        keyframeJob: projectShotJob("keyframe", "running", { id: "00000000-0000-4000-8000-0000000009b3" }),
        clipJob: projectShotJob("video_clip", "queued", { id: "00000000-0000-4000-8000-0000000009b4", submittedAt: SENT }),
      }),
      projectShot(SHOT3, 2, {
        clipJob: projectShotJob("video_clip", "provider_processing", { id: "00000000-0000-4000-8000-0000000009b5", submittedAt: SENT }),
      }),
      projectShot("00000000-0000-4000-8000-0000000005c4", 2, {
        clipJob: projectShotJob("video_clip", "reconciling", { id: "00000000-0000-4000-8000-0000000009b6", submittedAt: SENT }),
      }),
      projectShot("00000000-0000-4000-8000-0000000005c5", 3, {
        clipJob: projectShotJob("video_clip", "cancelled", { id: "00000000-0000-4000-8000-0000000009b7", errorCode: "CANCELLED", creditsRefunded: true }),
      }),
      projectShot("00000000-0000-4000-8000-0000000005c6", 3, {
        approvedKeyframe: keyframe(KF1),
        keyframeJob: projectShotJob("keyframe", "failed", { id: "00000000-0000-4000-8000-0000000009b8", errorCode: "REFUSED", creditsRefunded: true }),
        clipJob: projectShotJob("video_clip", "failed", { id: "00000000-0000-4000-8000-0000000009b9", errorCode: "CREDITS_FAILED", creditsRefunded: false }),
        selectedTake: take(TAKE2, { durationMs: null }),
        takeCount: 1,
      }),
    ]),
  ];
  return overview;
}

// ---------------------------------------------------------------- element builders

function referencesEl(props: Partial<CharacterReferencesProps> = {}): ReactElement {
  return createElement(CharacterReferences, {
    storyId: STORY,
    characters: CAST,
    media: [],
    imageProvider: "gemini",
    balance: 100,
    creditPath: UPGRADE,
    ...props,
  });
}

function cardEl(media: CharacterMedia | null, props: Partial<CharacterReferenceCardProps> = {}): ReactElement {
  return createElement(CharacterReferenceCard, {
    storyId: STORY,
    name: "Mara",
    role: "protagonist",
    media,
    cost: 10,
    balance: 100,
    creditPath: UPGRADE,
    ...props,
  });
}

const mara = (extra: Partial<CharacterMedia> = {}, profile: Partial<CharacterMedia["profile"]> = {}) => entry(MARA, "Mara", extra, profile);

function shotsEl(props: Partial<VideoShotsProps> = {}): ReactElement {
  return createElement(VideoShots, {
    storyId: STORY,
    shown: { id: VERSION, versionNumber: 2, kind: "episode" },
    pin: { id: VERSION, versionNumber: 2 },
    script: sampleEpisodeScript(3),
    shots: [],
    characterMedia: castMedia(),
    imageProvider: "gemini",
    videoProvider: "kling",
    balance: 1000,
    creditPath: UPGRADE,
    ...props,
  });
}

function shotCardEl(value: ShotMedia, props: Partial<ShotCardProps> = {}): ReactElement {
  return createElement(ShotCard, {
    entry: value,
    title: "Shot 1",
    sceneLabel: SCENE1,
    characters: [],
    balance: 1000,
    creditPath: UPGRADE,
    videoProvider: "kling",
    storyHref: `/dashboard/stories/${STORY}`,
    neighbours: { next: null, previous: null },
    ...props,
  });
}

const SCENES = () => shotLabels.shotScenes(sampleEpisodeScript(3), castMedia());

function addShotEl(props: Partial<AddShotFormProps> = {}): ReactElement {
  return createElement(AddShotForm, { episodeVersionId: VERSION, scenes: SCENES(), remaining: MEDIA_LIMITS.shotsPerVersion, ...props });
}

const projectEl = (overview: ProjectMediaOverview | null, mode = LIVE) => createElement(ProjectMedia, { overview, mode });

// ---------------------------------------------------------------- hooks

const NO_HOOKS: HookState = { staleForm: null, nullStates: [], exhausted: false, pending: false, action: null };

function resetHooks() {
  Object.assign(mocks.hooks, { ...NO_HOOKS, nullStates: [] });
}

/** Runs `run` with the hooks steered as `state` says, then puts them back. */
function withHooks<T>(state: Partial<HookState> | undefined, run: () => T): T {
  Object.assign(mocks.hooks, { ...NO_HOOKS, ...state, nullStates: [...(state?.nullStates ?? [])] });
  try {
    return run();
  } finally {
    resetHooks();
  }
}

/** A running save (useActionState pending) and transitions. */
const BUSY = (nullStates: unknown[] = []): Partial<HookState> => ({ pending: true, action: { state: { status: "idle" }, pending: true }, nullStates });

/** The card's form after an edit of the shown profile (revision 4): unsaved changes. */
const dirtyProfile = () =>
  editField(
    initialProfileForm({ revision: 4, appearance: "Tall, grey eyes, weathered hands", wardrobe: "Oilskin coat", consistentTraits: "" }),
    "appearance",
    "Tall, grey eyes, weathered hands, a scar on the chin",
  );
/** Edits of revision 3 while the page now shows revision 4 (saved in another tab). */
const staleProfile = () =>
  editField(initialProfileForm({ revision: 3, appearance: "Short, dark hair", wardrobe: "", consistentTraits: "" }), "appearance", "Short, dark hair, freckles");
/** The shot form after an edit of the shown direction (revision 3): unsaved changes. */
const dirtyShot = () =>
  editShot(initialShotForm({ revision: 3, prompt: "Handheld close-up on Mara's hands turning the ledger page.", durationSeconds: 5, audioMode: "native" , locationId: null }), {
    durationSeconds: 8,
  });
/** Edits of revision 2 while the page now shows revision 3 (changed in another tab). */
const staleShot = () =>
  editShot(initialShotForm({ revision: 2, prompt: "Wide shot of the archive.", durationSeconds: 5, audioMode: "native" , locationId: null }), {
    prompt: "Wide shot of the archive, at night.",
  });

// ---------------------------------------------------------------- render cases

type RenderCase = { name: string; element: () => ReactElement; hooks?: () => Partial<HookState>; strip?: string };

const CHARACTER_JOB_CASES: [string, CharacterMediaJob][] = [
  ["claimed", jobOf("claimed")],
  ["queued", jobOf("queued")],
  ["running", jobOf("running")],
  ["provider-processing", jobOf("provider_processing")],
  ["reconciling", jobOf("reconciling")],
  ["completed", jobOf("completed")],
  ["failed-timeout-refunded", jobOf("failed", { errorCode: "TIMEOUT", creditsRefunded: true })],
  ["failed-refused-pending", jobOf("failed", { errorCode: "REFUSED", creditsRefunded: false })],
  ["failed-expired-refunded", jobOf("failed", { errorCode: "EXPIRED", creditsRefunded: true })],
  ["failed-provider-rejected-pending", jobOf("failed", { errorCode: "PROVIDER_REJECTED", creditsRefunded: false })],
  ["failed-credits-failed-refunded", jobOf("failed", { errorCode: "CREDITS_FAILED", creditsRefunded: true })],
  ["failed-credits-failed-pending", jobOf("failed", { errorCode: "CREDITS_FAILED", creditsRefunded: false })],
  ["failed-unknown-refunded", jobOf("failed", { errorCode: null, creditsRefunded: true })],
  ["cancelled-refunded", jobOf("cancelled", { errorCode: "CANCELLED", creditsRefunded: true })],
  ["cancelled-pending", jobOf("cancelled", { errorCode: "CANCELLED", creditsRefunded: false })],
];

const REFERENCE_CASES: RenderCase[] = [
  { name: "character-references-empty.html", element: () => referencesEl() },
  { name: "character-references-simulated.html", element: () => referencesEl({ imageProvider: "simulated" }) },
  { name: "character-references-unreadable.html", element: () => referencesEl({ media: null }) },
  { name: "character-references-unreadable-simulated.html", element: () => referencesEl({ media: null, imageProvider: "simulated" }) },
  {
    name: "character-references-populated.html",
    element: () =>
      referencesEl({
        media: [
          mara({ references: [image(IMG2), image(IMG1)], latestJob: jobOf("completed"), generationsUsed: 2 }, { approvedAssetId: IMG1 }),
          entry(JONAH, "Jonah", { generationsUsed: 0 }, { appearance: "Broad, shaved head", wardrobe: "", consistentTraits: "A gold tooth" }),
          entry(
            OLD,
            "Elder Wynn",
            {
              references: [image(IMG4, OLD), image(IMG3, OLD)],
              latestJob: jobOf("failed", { characterId: OLD, errorCode: "REFUSED", creditsRefunded: false }),
            },
            { approvedAssetId: IMG3, wardrobe: "", consistentTraits: "Silver ring" },
          ),
          entry(TOM, "Old Tom", {}, { appearance: "", wardrobe: "", consistentTraits: "" }),
        ],
      }),
  },
  {
    name: "character-references-polling.html",
    element: () => referencesEl({ media: [mara(), entry(JONAH, "Jonah", { latestJob: jobOf("running", { characterId: JONAH }), generationsUsed: 1 })] }),
  },
  {
    name: "character-references-departed-running.html",
    element: () =>
      referencesEl({
        media: [
          mara({ latestJob: jobOf("completed"), references: [image(IMG1)], generationsUsed: 1 }),
          entry(OLD, "Elder Wynn", { latestJob: jobOf("running", { characterId: OLD }) }),
          entry(TOM, "Old Tom", { latestJob: jobOf("cancelled", { characterId: TOM, creditsRefunded: true }) }, { wardrobe: "" }),
        ],
      }),
  },
  {
    name: "character-references-all-roles.html",
    element: () => referencesEl({ characters: CHARACTER_ROLES.map((role, index) => ({ name: `Character ${index + 1}`, role })) }),
  },
  { name: "character-references-non-latin.html", element: () => referencesEl({ characters: [{ name: "林夏", role: "protagonist" }, { name: "陈默", role: "rival" }] }) },
  { name: "character-references-low-balance.html", element: () => referencesEl({ media: [mara()], balance: 4, creditPath: { kind: "manage" } }) },
];

const CARD_CASES: RenderCase[] = [
  { name: "card-no-profile.html", element: () => cardEl(null) },
  { name: "card-saved.html", element: () => cardEl(mara()) },
  { name: "card-saved-all-fields.html", element: () => cardEl(mara({}, { consistentTraits: "A scar over the left brow" })) },
  { name: "card-appearance-missing.html", element: () => cardEl(mara({}, { appearance: "" })) },
  ...CHARACTER_JOB_CASES.map(([label, job]): RenderCase => ({
    name: `card-job-${label}.html`,
    element: () => cardEl(mara({ latestJob: job, generationsUsed: 1 })),
  })),
  { name: "card-tiles.html", element: () => cardEl(mara({ references: [image(IMG2), image(IMG1)], latestJob: jobOf("completed"), generationsUsed: 2 })) },
  { name: "card-approved.html", element: () => cardEl(mara({ references: [image(IMG2), image(IMG1)], generationsUsed: 2 }, { approvedAssetId: IMG1 })) },
  { name: "card-approved-only.html", element: () => cardEl(mara({ references: [image(IMG1)], generationsUsed: 1 }, { approvedAssetId: IMG1 })) },
  { name: "card-approval-missing-image.html", element: () => cardEl(mara({ references: [image(IMG2)], generationsUsed: 1 }, { approvedAssetId: IMG1 })) },
  { name: "card-generations-left-many.html", element: () => cardEl(mara({ generationsUsed: 2 })) },
  { name: "card-generations-left-one.html", element: () => cardEl(mara({ generationsUsed: MEDIA_LIMITS.regenerationsPerSubject - 1 })) },
  { name: "card-limit-reached.html", element: () => cardEl(mara({ generationsUsed: MEDIA_LIMITS.regenerationsPerSubject })) },
  ...CREDIT_PATHS.map(([label, creditPath]): RenderCase => ({
    name: `card-low-balance-${label}.html`,
    element: () => cardEl(mara(), { balance: 4, creditPath }),
  })),
  { name: "card-low-balance-singular.html", element: () => cardEl(mara(), { cost: 1, balance: 0 }) },
  { name: "card-low-balance-one-credit.html", element: () => cardEl(mara(), { cost: 10, balance: 1 }) },
  { name: "card-balance-unknown.html", element: () => cardEl(mara(), { balance: null }) },
  { name: "card-limit-and-low-balance.html", element: () => cardEl(mara({ generationsUsed: MEDIA_LIMITS.regenerationsPerSubject }), { balance: 0 }) },
  { name: "card-non-latin-name.html", element: () => cardEl(entry(MARA, "林夏"), { name: "林夏", role: "love_interest" }) },
  { name: "card-dirty.html", element: () => cardEl(mara()), hooks: () => ({ staleForm: dirtyProfile() }) },
  { name: "card-stale-edits.html", element: () => cardEl(mara()), hooks: () => ({ staleForm: staleProfile() }) },
  { name: "card-busy.html", element: () => cardEl(mara({ latestJob: jobOf("queued"), generationsUsed: 1 })), hooks: () => BUSY(["cancel"]) },
  { name: "card-busy-starting.html", element: () => cardEl(mara()), hooks: () => ({ pending: true }) },
  {
    name: "card-busy-approve.html",
    element: () => cardEl(mara({ references: [image(IMG2), image(IMG1)], generationsUsed: 2 })),
    hooks: () => ({ pending: true, nullStates: [`approve:${IMG2}`] }),
  },
  {
    name: "card-busy-clear.html",
    element: () => cardEl(mara({ references: [image(IMG2), image(IMG1)], generationsUsed: 2 }, { approvedAssetId: IMG1 })),
    hooks: () => ({ pending: true, nullStates: ["clear"] }),
  },
  {
    name: "card-field-errors.html",
    element: () => cardEl(mara()),
    hooks: () => ({
      action: {
        state: {
          status: "error",
          message: MEDIA_ERROR_MESSAGES.SAVE_FAILED,
          fieldErrors: {
            appearance: ["Keep the appearance under 600 characters."],
            wardrobe: ["Keep the wardrobe under 400 characters."],
            consistentTraits: ["Keep the consistent traits under 400 characters."],
          },
        },
        pending: false,
      },
    }),
  },
];

const CLIP_JOB_CASES: [string, ShotJob][] = [
  ["claimed", shotJobOf("video_clip", "claimed")],
  ["queued-unsent", shotJobOf("video_clip", "queued")],
  ["queued-sent", shotJobOf("video_clip", "queued", { submittedAt: SENT })],
  ["running", shotJobOf("video_clip", "running")],
  ["provider-processing", shotJobOf("video_clip", "provider_processing", { submittedAt: SENT })],
  ["reconciling", shotJobOf("video_clip", "reconciling", { submittedAt: SENT })],
  ["completed", shotJobOf("video_clip", "completed", { submittedAt: SENT })],
  ["failed-expired-refunded", shotJobOf("video_clip", "failed", { errorCode: "EXPIRED", creditsRefunded: true })],
  ["failed-refused-pending", shotJobOf("video_clip", "failed", { errorCode: "REFUSED", creditsRefunded: false })],
  ["failed-provider-failed-refunded", shotJobOf("video_clip", "failed", { errorCode: "PROVIDER_FAILED", creditsRefunded: true })],
  ["failed-credits-failed-pending", shotJobOf("video_clip", "failed", { errorCode: "CREDITS_FAILED", creditsRefunded: false })],
  ["cancelled-refunded", shotJobOf("video_clip", "cancelled", { errorCode: "CANCELLED", creditsRefunded: true })],
  ["cancelled-pending", shotJobOf("video_clip", "cancelled", { errorCode: "CANCELLED", creditsRefunded: false })],
];

const KEYFRAME_JOB_CASES: [string, ShotJob][] = [
  ["claimed", shotJobOf("keyframe", "claimed")],
  ["queued", shotJobOf("keyframe", "queued")],
  ["running", shotJobOf("keyframe", "running")],
  ["provider-processing", shotJobOf("keyframe", "provider_processing")],
  ["reconciling", shotJobOf("keyframe", "reconciling")],
  ["completed", shotJobOf("keyframe", "completed")],
  ["failed-timeout-refunded", shotJobOf("keyframe", "failed", { errorCode: "TIMEOUT", creditsRefunded: true })],
  ["failed-refused-pending", shotJobOf("keyframe", "failed", { errorCode: "REFUSED", creditsRefunded: false })],
  ["failed-interrupted-refunded", shotJobOf("keyframe", "failed", { errorCode: "INTERRUPTED", creditsRefunded: true })],
  ["cancelled-refunded", shotJobOf("keyframe", "cancelled", { errorCode: "CANCELLED", creditsRefunded: true })],
  ["cancelled-pending", shotJobOf("keyframe", "cancelled", { errorCode: "CANCELLED", creditsRefunded: false })],
];

const MARA_APPROVED = { id: MARA, name: "Mara Quinn", approved: true };

const SHOT_CARD_CASES: RenderCase[] = [
  { name: "shot-card-new.html", element: () => shotCardEl(shotEntry()) },
  { name: "shot-card-characters-approved.html", element: () => shotCardEl(shotEntry({ characterIds: [MARA] }), { characters: [MARA_APPROVED] }) },
  {
    name: "shot-card-missing-reference-one.html",
    element: () =>
      shotCardEl(shotEntry({ characterIds: [MARA, ELIAS] }), { characters: [MARA_APPROVED, { id: ELIAS, name: "Elias Venn", approved: false }] }),
  },
  {
    name: "shot-card-missing-reference-two.html",
    element: () =>
      shotCardEl(shotEntry({ characterIds: [MARA, ELIAS] }), {
        characters: [
          { id: MARA, name: "Mara Quinn", approved: false },
          { id: ELIAS, name: "Elias Venn", approved: false },
        ],
      }),
  },
  {
    name: "shot-card-missing-reference-three.html",
    element: () =>
      shotCardEl(shotEntry({ characterIds: [MARA, ELIAS, JONAH] }), {
        characters: [
          { id: MARA, name: "Mara Quinn", approved: false },
          { id: ELIAS, name: "Elias Venn", approved: false },
          { id: JONAH, name: "Jonah", approved: false },
        ],
      }),
  },
  { name: "shot-card-characters-unknown.html", element: () => shotCardEl(shotEntry({ characterIds: [MARA] }), { characters: [{ id: MARA, name: "A character", approved: null }] }) },
  ...(
    [
      [5, "native"],
      [5, "off"],
      [8, "native"],
      [8, "off"],
    ] as const
  ).map(([durationSeconds, audioMode]): RenderCase => ({
    name: `shot-card-direction-${durationSeconds}-${audioMode}.html`,
    element: () => shotCardEl(approvedShot({}, { durationSeconds, audioMode })),
  })),
  { name: "shot-card-direction-unpriced.html", element: () => shotCardEl(approvedShot({}, { durationSeconds: 6 })) },
  ...KEYFRAME_JOB_CASES.map(([label, job]): RenderCase => ({
    name: `shot-card-keyframe-${label}.html`,
    element: () => shotCardEl(shotEntry({ keyframeJob: job, keyframesUsed: 1, hasJobs: true })),
  })),
  ...(["kling", "simulated"] as const).flatMap((provider) =>
    CLIP_JOB_CASES.map(([label, job]): RenderCase => ({
      name: `shot-card-clip-${provider}-${label}.html`,
      element: () => shotCardEl(approvedShot({ clipJob: job, clipsUsed: 1 }), { videoProvider: provider }),
    })),
  ),
  { name: "shot-card-keyframes.html", element: () => shotCardEl(shotEntry({ keyframes: [keyframe(KF2), keyframe(KF1)], keyframesUsed: 2, hasJobs: true })) },
  {
    name: "shot-card-keyframe-approved.html",
    element: () => shotCardEl(shotEntry({ keyframes: [keyframe(KF2), keyframe(KF1)], keyframesUsed: 2, hasJobs: true }, { keyframeAssetId: KF1 })),
  },
  {
    name: "shot-card-takes.html",
    element: () =>
      shotCardEl(
        approvedShot(
          { takes: [take(TAKE2, { hasAudio: false, durationMs: 8_000 }), take(TAKE1)], clipsUsed: 2, clipJob: shotJobOf("video_clip", "completed") },
          { selectedTakeAssetId: TAKE1 },
        ),
      ),
  },
  {
    name: "shot-card-take-unselected.html",
    element: () => shotCardEl(shotEntry({ takes: [take(TAKE1, { hasAudio: null, durationMs: null })], clipsUsed: 1, hasJobs: true })),
  },
  {
    name: "shot-card-pointers-missing.html",
    element: () =>
      shotCardEl(shotEntry({ keyframes: [keyframe(KF2)], takes: [take(TAKE2)], hasJobs: true }, { keyframeAssetId: KF1, selectedTakeAssetId: TAKE1 })),
  },
  { name: "shot-card-keyframe-limit.html", element: () => shotCardEl(shotEntry({ keyframesUsed: MEDIA_LIMITS.regenerationsPerSubject, hasJobs: true })) },
  { name: "shot-card-keyframe-one-left.html", element: () => shotCardEl(shotEntry({ keyframesUsed: MEDIA_LIMITS.regenerationsPerSubject - 1, hasJobs: true })) },
  { name: "shot-card-clip-limit.html", element: () => shotCardEl(approvedShot({ clipsUsed: MEDIA_LIMITS.regenerationsPerSubject })) },
  ...CREDIT_PATHS.map(([label, creditPath]): RenderCase => ({
    name: `shot-card-low-balance-${label}.html`,
    element: () => shotCardEl(shotEntry(), { balance: 4, creditPath }),
  })),
  { name: "shot-card-clip-low-balance.html", element: () => shotCardEl(approvedShot(), { balance: 99 }) },
  { name: "shot-card-low-balance-singular.html", element: () => shotCardEl(shotEntry(), { balance: 1 }) },
  { name: "shot-card-balance-unknown.html", element: () => shotCardEl(approvedShot(), { balance: null }) },
  { name: "shot-card-dirty.html", element: () => shotCardEl(approvedShot()), hooks: () => ({ staleForm: dirtyShot() }) },
  {
    name: "shot-card-dirty-missing-reference.html",
    element: () => shotCardEl(shotEntry({ characterIds: [ELIAS] }), { characters: [{ id: ELIAS, name: "Elias Venn", approved: false }] }),
    hooks: () => ({ staleForm: dirtyShot() }),
  },
  { name: "shot-card-stale-edits.html", element: () => shotCardEl(shotEntry()), hooks: () => ({ staleForm: staleShot() }) },
  {
    name: "shot-card-busy-keyframe.html",
    element: () => shotCardEl(shotEntry({ keyframeJob: shotJobOf("keyframe", "queued"), keyframesUsed: 1, hasJobs: true })),
    hooks: () => BUSY(["keyframe", "cancel:keyframe"]),
  },
  {
    name: "shot-card-busy-clip.html",
    element: () => shotCardEl(approvedShot({ clipJob: shotJobOf("video_clip", "queued"), clipsUsed: 1 })),
    hooks: () => BUSY(["video_clip", "cancel:video_clip"]),
  },
  { name: "shot-card-busy-remove.html", element: () => shotCardEl(shotEntry()), hooks: () => ({ pending: true, nullStates: [null, "remove"] }) },
  {
    name: "shot-card-busy-keyframe-tile.html",
    element: () => shotCardEl(shotEntry({ keyframes: [keyframe(KF2), keyframe(KF1)], keyframesUsed: 2, hasJobs: true }, { keyframeAssetId: KF1 })),
    hooks: () => ({ pending: true, nullStates: [null, `keyframe:${KF1}`] }),
  },
  {
    name: "shot-card-busy-take.html",
    element: () => shotCardEl(approvedShot({ takes: [take(TAKE2), take(TAKE1)], clipsUsed: 2 }, { selectedTakeAssetId: TAKE1 })),
    hooks: () => ({ pending: true, nullStates: [null, `take:${TAKE2}`] }),
  },
  {
    name: "shot-card-field-errors.html",
    element: () => shotCardEl(shotEntry()),
    hooks: () => ({
      action: {
        state: {
          status: "error",
          message: MEDIA_ERROR_MESSAGES.SAVE_FAILED,
          fieldErrors: {
            prompt: ["Keep the prompt under 2,000 characters."],
            durationSeconds: ["Choose a clip length."],
            audioMode: ["Choose whether the clip has sound."],
          },
        },
        pending: false,
      },
    }),
  },
];

const SIXTY_SHOTS = () =>
  Array.from({ length: MEDIA_LIMITS.shotsPerVersion }, (_, index) =>
    shotEntry({}, { id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, position: index }),
  );

const VIDEO_SHOTS_CASES: RenderCase[] = [
  { name: "video-shots-empty.html", element: () => shotsEl() },
  { name: "video-shots-simulated-images-and-clips.html", element: () => shotsEl({ imageProvider: "simulated", videoProvider: "simulated" }) },
  { name: "video-shots-simulated-clips.html", element: () => shotsEl({ imageProvider: "gemini", videoProvider: "simulated" }) },
  { name: "video-shots-simulated-images.html", element: () => shotsEl({ imageProvider: "simulated", videoProvider: "kling" }) },
  {
    name: "video-shots-no-pin.html",
    element: () => shotsEl({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: null, script: null, shots: null }),
  },
  {
    name: "video-shots-from-edit.html",
    element: () => shotsEl({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: { id: ANCESTOR, versionNumber: 2 } }),
  },
  {
    name: "video-shots-from-edit-unnumbered.html",
    element: () => shotsEl({ shown: { id: VERSION, versionNumber: 4, kind: "edit" }, pin: { id: ANCESTOR, versionNumber: null } }),
  },
  { name: "video-shots-unreadable.html", element: () => shotsEl({ shots: null }) },
  { name: "video-shots-characters-unreadable.html", element: () => shotsEl({ characterMedia: null, shots: [shotEntry({ characterIds: [MARA] })] }) },
  { name: "video-shots-unknown-character.html", element: () => shotsEl({ shots: [shotEntry({ characterIds: [JONAH] })] }) },
  { name: "video-shots-script-unreadable.html", element: () => shotsEl({ script: null, shots: [shotEntry({}, { sceneNumber: 2 })] }) },
  // The 60 cards are rendered (they count towards the limit) but left out of the golden: only the section around them is compared.
  { name: "video-shots-limit.html", element: () => shotsEl({ shots: SIXTY_SHOTS() }), strip: "data-shot-id=" },
  {
    name: "video-shots-grouped.html",
    element: () =>
      shotsEl({
        shots: [
          shotEntry({}, { id: SHOT1, sceneNumber: 3, position: 0 }),
          shotEntry({}, { id: SHOT2, sceneNumber: 1, position: 0 }),
          shotEntry({}, { id: SHOT3, sceneNumber: 1, position: 1 }),
        ],
      }),
  },
  { name: "video-shots-polling-keyframe.html", element: () => shotsEl({ shots: [shotEntry({ keyframeJob: shotJobOf("keyframe", "queued"), keyframesUsed: 1, hasJobs: true })] }) },
  {
    name: "video-shots-polling-clip.html",
    element: () =>
      shotsEl({
        shots: [approvedShot({ clipJob: shotJobOf("video_clip", "provider_processing", { submittedAt: SENT }), clipsUsed: 1 })],
      }),
  },
  {
    name: "video-shots-populated.html",
    element: () =>
      shotsEl({
        shots: [
          shotEntry(
            {
              characterIds: [MARA],
              keyframes: [keyframe(KF2), keyframe(KF1)],
              takes: [take(TAKE2, { hasAudio: false, durationMs: 8_000 }), take(TAKE1)],
              keyframeJob: shotJobOf("keyframe", "completed"),
              clipJob: shotJobOf("video_clip", "completed", { submittedAt: SENT }),
              keyframesUsed: 2,
              clipsUsed: 2,
              hasJobs: true,
            },
            { keyframeAssetId: KF1, selectedTakeAssetId: TAKE1 },
          ),
          shotEntry({ characterIds: [MARA, ELIAS] }, { id: SHOT2, position: 1, prompt: "Wide shot: Elias waits at the top of the stairs.", durationSeconds: 8, audioMode: "off" }),
          shotEntry({}, { id: SHOT3, sceneNumber: 2, position: 0, prompt: "The archive at dawn, dust in the light." }),
        ],
      }),
  },
  {
    name: "video-shots-four-characters.html",
    element: () => {
      const script = sampleEpisodeScript(2);
      const names = ["Mara Quinn", "Elias Venn", "Juno Park", "Captain Rhee"];
      script.scenes[0] = { ...script.scenes[0], characters: names };
      const media = names.map((name, index) => entry(`00000000-0000-4000-8000-0000000009a${index}`, name, { references: [image(IMG1)] }, { approvedAssetId: IMG1 }));
      return shotsEl({ script, characterMedia: media });
    },
  },
  { name: "video-shots-no-profile.html", element: () => shotsEl({ characterMedia: [castMedia()[0]] }) },
  { name: "video-shots-no-balance.html", element: () => shotsEl({ balance: null, creditPath: { kind: "unavailable" }, shots: [shotEntry()] }) },
];

const ADD_SHOT_CASES: RenderCase[] = [
  { name: "add-shot-form-default.html", element: () => addShotEl() },
  { name: "add-shot-form-remaining-6.html", element: () => addShotEl({ remaining: 6 }) },
  { name: "add-shot-form-remaining-5.html", element: () => addShotEl({ remaining: 5 }) },
  { name: "add-shot-form-remaining-2.html", element: () => addShotEl({ remaining: 2 }) },
  { name: "add-shot-form-remaining-1.html", element: () => addShotEl({ remaining: 1 }) },
  { name: "add-shot-form-remaining-0.html", element: () => addShotEl({ remaining: 0 }) },
  {
    name: "add-shot-form-no-cast.html",
    element: () => addShotEl({ scenes: SCENES().map((scene) => ({ ...scene, cast: [] })) }),
  },
  { name: "add-shot-form-characters-unreadable.html", element: () => addShotEl({ scenes: shotLabels.shotScenes(sampleEpisodeScript(3), null) }) },
  { name: "add-shot-form-no-scenes.html", element: () => addShotEl({ scenes: [] }) },
  { name: "add-shot-form-pending.html", element: () => addShotEl(), hooks: () => ({ action: { state: { status: "idle" }, pending: true } }) },
  {
    name: "add-shot-form-error.html",
    element: () => addShotEl(),
    hooks: () => ({ action: { state: { status: "error", message: MEDIA_ERROR_MESSAGES.SCENE_NOT_FOUND }, pending: false } }),
  },
  {
    name: "add-shot-form-field-errors.html",
    element: () => addShotEl(),
    hooks: () => ({
      action: {
        state: {
          status: "error",
          message: MEDIA_ERROR_MESSAGES.SAVE_FAILED,
          fieldErrors: {
            sceneNumber: ["Choose a scene."],
            prompt: ["Keep the prompt under 2,000 characters."],
            characterIds: [`Choose at most ${MEDIA_LIMITS.maxCharactersPerShot} characters.`],
            durationSeconds: ["Choose a clip length."],
            audioMode: ["Choose whether the clip has sound."],
          },
        },
        pending: false,
      },
    }),
  },
];

const NOTICE_CASES: RenderCase[] = [
  { name: "media-processing.html", element: () => createElement(MediaProcessing) },
  { name: "media-processing-exhausted.html", element: () => createElement(MediaProcessing), hooks: () => ({ exhausted: true }) },
  { name: "media-processing-checking.html", element: () => createElement(MediaProcessing), hooks: () => ({ exhausted: true, pending: true }) },
  ...([false, true] as const).flatMap((clip): RenderCase[] => {
    const kind = clip ? "clip" : "keyframe";
    return [
      { name: `shots-processing-${kind}.html`, element: () => createElement(ShotsProcessing, { clip }) },
      { name: `shots-processing-${kind}-exhausted.html`, element: () => createElement(ShotsProcessing, { clip }), hooks: () => ({ exhausted: true }) },
      {
        name: `shots-processing-${kind}-checking.html`,
        element: () => createElement(ShotsProcessing, { clip }),
        hooks: () => ({ exhausted: true, pending: true }),
      },
    ];
  }),
  { name: "simulated-banner-default.html", element: () => createElement(SimulatedBanner) },
  ...(["images", "clips", "images-and-clips"] as const).map((media): RenderCase => ({
    name: `simulated-banner-${media}.html`,
    element: () => createElement(SimulatedBanner, { media }),
  })),
  {
    name: "project-media-cancel.html",
    element: () => createElement(ProjectMediaCancel, { jobId: JOB, label: "of a reference image of Mara", focusId: `project-media-character-${MARA}` }),
  },
  {
    name: "project-media-cancel-pending.html",
    element: () => createElement(ProjectMediaCancel, { jobId: JOB, label: "of the clip of Scene 1, shot 1", focusId: `project-media-shot-${SHOT1}` }),
    hooks: () => ({ pending: true }),
  },
];

const PROJECT_CASES: RenderCase[] = [
  { name: "project-media-live.html", element: () => projectEl(overviewOf()) },
  {
    name: "project-media-live-failed.html",
    element: () => {
      const overview = overviewOf();
      overview.stories[0].shotGroups[0].shots[0].clipJob = projectShotJob("video_clip", "failed", { errorCode: "PROVIDER_FAILED", creditsRefunded: true });
      return projectEl(overview);
    },
  },
  { name: "project-media-live-empty.html", element: () => projectEl(overviewOf({ stories: [] })) },
  { name: "project-media-live-unreadable.html", element: () => projectEl(null) },
  { name: "project-media-read-only-unreadable.html", element: () => projectEl(null, READ_ONLY) },
  { name: "project-media-read-only-empty.html", element: () => projectEl(overviewOf({ stories: [] }), READ_ONLY) },
  {
    name: "project-media-limited-all.html",
    element: () => projectEl(overviewOf({ limited: { stories: true, characters: true, locations: false, shots: true, details: true } })),
  },
  {
    name: "project-media-limited-details.html",
    element: () => projectEl(overviewOf({ limited: { stories: false, characters: false, locations: false, shots: false, details: true } })),
  },
  {
    name: "project-media-nothing-running.html",
    element: () => projectEl(overviewOf({ totals: { characters: 1, locations: 0, referencesApproved: 0, shots: 0, clipsReady: 0, jobsRunning: 0, jobsFailed: 0, jobsRefunded: 0 } })),
  },
  { name: "project-media-every-state-read-only.html", element: () => projectEl(everyStateOverview(), READ_ONLY) },
  { name: "project-media-every-state-live.html", element: () => projectEl(everyStateOverview(), LIVE) },
  { name: "project-media-every-state-shots-read-only.html", element: () => projectEl(everyStateOverview(), SHOTS_READ_ONLY) },
  {
    name: "project-media-shots-read-only-no-shots.html",
    element: () => {
      const overview = everyStateOverview();
      overview.stories[0].shotGroups = [];
      return projectEl(overview, SHOTS_READ_ONLY);
    },
  },
  { name: "project-media-read-only.html", element: () => projectEl(overviewOf(), READ_ONLY) },
];

const COMPONENT_CASES: RenderCase[] = [
  ...REFERENCE_CASES,
  ...CARD_CASES,
  ...VIDEO_SHOTS_CASES,
  ...SHOT_CARD_CASES,
  ...ADD_SHOT_CASES,
  ...NOTICE_CASES,
  ...PROJECT_CASES,
];

/** Removes every element carrying `marker` in its opening tag, nested children included (like removeSlot). */
function removeMarked(html: string, marker: string): string {
  let out = html;
  for (let at = out.indexOf(marker); at !== -1; at = out.indexOf(marker)) {
    const open = out.lastIndexOf("<", at);
    const tag = /^<([a-zA-Z0-9-]+)/.exec(out.slice(open))?.[1];
    if (!tag) throw new Error(`No element around ${marker}`);
    const pattern = new RegExp(`<${tag}[\\s>/]|</${tag}>`, "g");
    pattern.lastIndex = open + 1;
    let depth = 1;
    let end = -1;
    for (let match = pattern.exec(out); match; match = pattern.exec(out)) {
      depth += match[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        end = match.index + match[0].length;
        break;
      }
    }
    if (end === -1) throw new Error(`Unclosed <${tag}> around ${marker}`);
    out = out.slice(0, open) + out.slice(end);
  }
  return out;
}

function renderCase(testCase: RenderCase, locale: "en" | "zh-CN" = "en"): string {
  const html = withHooks(testCase.hooks?.(), () => renderHtml(testCase.element(), locale));
  return testCase.strip ? removeMarked(html, testCase.strip) : html;
}

// ---------------------------------------------------------------- label outputs

const byCount = <T>(counts: readonly number[], format: (count: number) => T) => Object.fromEntries(counts.map((count) => [String(count), format(count)]));
const refundedKey = (refunded: boolean) => (refunded ? "refunded" : "pending");

function labelsOutputs() {
  const base = { name: "Mara", saved: { appearance: "Tall" }, dirty: false, job: null, generationsUsed: 0, balance: 100, cost: 10 };
  const statusCopy: Record<string, unknown> = { none: labels.jobStatusCopy(null) };
  for (const status of JOB_STATUSES) {
    if (status === "failed" || status === "cancelled") continue;
    statusCopy[status] = labels.jobStatusCopy(jobOf(status));
    statusCopy[`${status}:sent`] = labels.jobStatusCopy(jobOf(status, { submittedAt: SENT }));
  }
  for (const code of FAILURE_CODES) {
    for (const refunded of [true, false]) {
      statusCopy[`failed:${code}:${refundedKey(refunded)}`] = labels.jobStatusCopy(jobOf("failed", { errorCode: code, creditsRefunded: refunded }));
    }
  }
  for (const refunded of [true, false]) {
    statusCopy[`cancelled:${refundedKey(refunded)}`] = labels.jobStatusCopy(jobOf("cancelled", { errorCode: "CANCELLED", creditsRefunded: refunded }));
    statusCopy[`cancelled-without-code:${refundedKey(refunded)}`] = labels.jobStatusCopy(jobOf("cancelled", { creditsRefunded: refunded }));
  }
  return {
    CANCEL_HINT: labels.CANCEL_HINT,
    creditsLabel: byCount([0, 1, 2, 10, 1_000, 12_345], labels.creditsLabel),
    generationsLeft: byCount([0, 1, 2, 4, 5, 6], labels.generationsLeft),
    jobStatusCopy: statusCopy,
    generateState: {
      ready: labels.generateState(base),
      "no profile": labels.generateState({ ...base, saved: null }),
      "no profile, non-Latin name": labels.generateState({ ...base, name: "林夏", saved: null }),
      "no profile, dirty, no credits": labels.generateState({ ...base, saved: null, dirty: true, balance: 0 }),
      dirty: labels.generateState({ ...base, dirty: true, job: jobOf("running") }),
      "appearance blank": labels.generateState({ ...base, saved: { appearance: "  " }, job: jobOf("queued") }),
      ...Object.fromEntries(
        (["claimed", "queued", "running", "provider_processing", "reconciling"] as const).map((status) => [
          `job ${status}`,
          labels.generateState({ ...base, job: jobOf(status), generationsUsed: MEDIA_LIMITS.regenerationsPerSubject }),
        ]),
      ),
      ...Object.fromEntries(
        (["completed", "failed", "cancelled"] as const).map((status) => [`job ${status}`, labels.generateState({ ...base, job: jobOf(status) })]),
      ),
      "limit reached": labels.generateState({ ...base, generationsUsed: MEDIA_LIMITS.regenerationsPerSubject, balance: 0 }),
      "limit reached, other name": labels.generateState({ ...base, name: "Elder Wynn", generationsUsed: MEDIA_LIMITS.regenerationsPerSubject + 1 }),
      "below the cost": labels.generateState({ ...base, balance: 9 }),
      "exactly the cost": labels.generateState({ ...base, balance: 10 }),
      "balance unknown": labels.generateState({ ...base, balance: null }),
    },
  };
}

function shotLabelsOutputs() {
  const scene = sampleEpisodeScript(2).scenes[0];
  const statusCopy: Record<string, unknown> = {};
  for (const kind of ["keyframe", "video_clip"] as const) {
    for (const provider of ["kling", "simulated"] as const) {
      statusCopy[`${kind}:${provider}:none`] = shotLabels.shotJobStatusCopy(null, kind, provider);
      for (const status of JOB_STATUSES) {
        if (status === "failed" || status === "cancelled") continue;
        statusCopy[`${kind}:${provider}:${status}`] = shotLabels.shotJobStatusCopy(shotJobOf(kind, status), kind, provider);
        statusCopy[`${kind}:${provider}:${status}:sent`] = shotLabels.shotJobStatusCopy(shotJobOf(kind, status, { submittedAt: SENT }), kind, provider);
      }
      for (const refunded of [true, false]) {
        statusCopy[`${kind}:${provider}:cancelled:${refundedKey(refunded)}`] = shotLabels.shotJobStatusCopy(
          shotJobOf(kind, "cancelled", { errorCode: "CANCELLED", creditsRefunded: refunded }),
          kind,
          provider,
        );
      }
    }
    for (const code of FAILURE_CODES) {
      for (const refunded of [true, false]) {
        statusCopy[`${kind}:failed:${code}:${refundedKey(refunded)}`] = shotLabels.shotJobStatusCopy(
          shotJobOf(kind, "failed", { errorCode: code, creditsRefunded: refunded }),
          kind,
          "kling",
        );
      }
    }
  }
  const keyframeBase = { dirty: false, missingReferences: [] as string[], job: null, used: 0, balance: 100, cost: 10 };
  const clipBase = { dirty: false, keyframeApproved: true, job: null, used: 0, balance: 1000, cost: 100 as number | null };
  const media = castMedia();
  return {
    KEYFRAME_COST: shotLabels.KEYFRAME_COST,
    CLIP_PRICE_SUMMARY: shotLabels.CLIP_PRICE_SUMMARY,
    SHOT_CANCEL_HINT: shotLabels.SHOT_CANCEL_HINT,
    clipCost: Object.fromEntries(
      [3, 5, 6, 8, 10].flatMap((seconds) => (["native", "off"] as const).map((mode) => [`${seconds}:${mode}`, shotLabels.clipCost(seconds, mode)])),
    ),
    audioLabel: { native: shotLabels.audioLabel("native"), off: shotLabels.audioLabel("off") },
    durationLabel: byCount([5, 6, 8, 15], shotLabels.durationLabel),
    measuredDuration: Object.fromEntries(
      ([null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1, 999, 1_000, 5_040, 7_960, 8_000, 12_345] as (number | null)[]).map((ms) => [
        String(ms),
        shotLabels.measuredDuration(ms),
      ]),
    ),
    shotGenerationsLeft: byCount([0, 1, 4, 5, 7], shotLabels.shotGenerationsLeft),
    shotPromptDraft: {
      sample: shotLabels.shotPromptDraft(scene),
      many: shotLabels.shotPromptDraft({
        visualDirection: "Wide shot.",
        lines: [
          { kind: "dialogue", character: "Mara Quinn", text: "Hi.", direction: null },
          { kind: "action", character: null, text: "  She waits. ", direction: null },
          { kind: "action", character: null, text: "The bell rings.", direction: null },
          { kind: "action", character: null, text: "Never included.", direction: null },
        ],
      }),
      "no direction": shotLabels.shotPromptDraft({ visualDirection: "  ", lines: [{ kind: "action", character: null, text: "Rain.", direction: null }] }),
      empty: shotLabels.shotPromptDraft({ visualDirection: "", lines: [] }),
      "bounded length": shotLabels.shotPromptDraft({ visualDirection: "x".repeat(3000), lines: [] }).length,
    },
    sceneLabel: Object.fromEntries(
      ["day", "night", "dawn", "dusk", "continuous", "golden hour"].map((timeOfDay, index) => [
        timeOfDay,
        shotLabels.sceneLabel({ number: index + 1, location: "Town archive", timeOfDay: timeOfDay as never }),
      ]),
    ),
    sceneCast: {
      mixed: shotLabels.sceneCast(["Mara Quinn", " mara quinn ", "Elias Venn", "Juno Park", "  "], media),
      unreadable: shotLabels.sceneCast(["Mara Quinn"], null),
      none: shotLabels.sceneCast([], media),
    },
    shotScenes: shotLabels.shotScenes(sampleEpisodeScript(3), media),
    noCancelCopy: { kling: shotLabels.noCancelCopy("kling"), simulated: shotLabels.noCancelCopy("simulated") },
    shotJobStatusCopy: statusCopy,
    keyframeGenerateState: {
      ready: shotLabels.keyframeGenerateState(keyframeBase),
      dirty: shotLabels.keyframeGenerateState({ ...keyframeBase, dirty: true, missingReferences: ["Mara"], balance: 0 }),
      "missing one": shotLabels.keyframeGenerateState({ ...keyframeBase, missingReferences: ["Mara"] }),
      "missing two": shotLabels.keyframeGenerateState({ ...keyframeBase, missingReferences: ["Mara", "Jonah"], job: shotJobOf("keyframe", "queued") }),
      "missing three": shotLabels.keyframeGenerateState({ ...keyframeBase, missingReferences: ["Mara", "Jonah", "Wynn"] }),
      ...Object.fromEntries(
        (["claimed", "queued", "running", "provider_processing", "reconciling"] as const).map((status) => [
          `job ${status}`,
          shotLabels.keyframeGenerateState({ ...keyframeBase, job: shotJobOf("keyframe", status), used: 5 }),
        ]),
      ),
      ...Object.fromEntries(
        (["completed", "failed", "cancelled"] as const).map((status) => [
          `job ${status}`,
          shotLabels.keyframeGenerateState({ ...keyframeBase, job: shotJobOf("keyframe", status) }),
        ]),
      ),
      "limit reached": shotLabels.keyframeGenerateState({ ...keyframeBase, used: MEDIA_LIMITS.regenerationsPerSubject, balance: 0 }),
      "below the cost": shotLabels.keyframeGenerateState({ ...keyframeBase, balance: 9 }),
      "balance unknown": shotLabels.keyframeGenerateState({ ...keyframeBase, balance: null }),
    },
    clipGenerateState: {
      ready: shotLabels.clipGenerateState(clipBase),
      dirty: shotLabels.clipGenerateState({ ...clipBase, dirty: true, keyframeApproved: false }),
      "no approved keyframe": shotLabels.clipGenerateState({ ...clipBase, keyframeApproved: false, job: shotJobOf("video_clip", "queued") }),
      ...Object.fromEntries(
        (["claimed", "queued", "running", "provider_processing", "reconciling"] as const).map((status) => [
          `job ${status}`,
          shotLabels.clipGenerateState({ ...clipBase, job: shotJobOf("video_clip", status), used: 5 }),
        ]),
      ),
      ...Object.fromEntries(
        (["completed", "failed", "cancelled"] as const).map((status) => [
          `job ${status}`,
          shotLabels.clipGenerateState({ ...clipBase, job: shotJobOf("video_clip", status) }),
        ]),
      ),
      "limit reached": shotLabels.clipGenerateState({ ...clipBase, used: MEDIA_LIMITS.regenerationsPerSubject, cost: null }),
      unpriced: shotLabels.clipGenerateState({ ...clipBase, cost: null, balance: 0 }),
      "below the cost": shotLabels.clipGenerateState({ ...clipBase, balance: 99 }),
      "balance unknown": shotLabels.clipGenerateState({ ...clipBase, balance: null }),
    },
    listNames: Object.fromEntries(
      [[], ["Mara"], ["Mara", "Jonah"], ["Mara", "Jonah", "Wynn"], ["Mara", "Jonah", "Wynn", "Ines"]].map((names) => [String(names.length), shotLabels.listNames(names)]),
    ),
  };
}

function projectLabelsOutputs() {
  const refundNote: Record<string, string> = {};
  for (const code of FAILURE_CODES) {
    for (const refunded of [true, false]) refundNote[`${code}:${refundedKey(refunded)}`] = projectLabels.refundNote(code, refunded);
  }
  const characterOverview: Record<string, unknown> = { none: projectLabels.characterJobOverview(null, true) };
  const shotOverview: Record<string, unknown> = {};
  for (const live of [true, false]) {
    const mode = live ? "live" : "read-only";
    for (const status of JOB_STATUSES) {
      if (status === "failed" || status === "cancelled") continue;
      characterOverview[`${mode}:${status}`] = projectLabels.characterJobOverview(projectCharacterJob(status), live);
      characterOverview[`${mode}:${status}:sent`] = projectLabels.characterJobOverview(projectCharacterJob(status, { submittedAt: SENT }), live);
      for (const kind of ["keyframe", "video_clip"] as const) {
        shotOverview[`${mode}:${kind}:${status}`] = projectLabels.shotJobOverview(projectShotJob(kind, status), kind, live);
        shotOverview[`${mode}:${kind}:${status}:sent`] = projectLabels.shotJobOverview(projectShotJob(kind, status, { submittedAt: SENT }), kind, live);
      }
    }
    for (const kind of ["keyframe", "video_clip"] as const) shotOverview[`${mode}:${kind}:none`] = projectLabels.shotJobOverview(null, kind, live);
    for (const code of FAILURE_CODES) {
      for (const refunded of [true, false]) {
        const key = `${mode}:failed:${code}:${refundedKey(refunded)}`;
        characterOverview[key] = projectLabels.characterJobOverview(projectCharacterJob("failed", { errorCode: code, creditsRefunded: refunded }), live);
        for (const kind of ["keyframe", "video_clip"] as const) {
          shotOverview[`${mode}:${kind}:failed:${code}:${refundedKey(refunded)}`] = projectLabels.shotJobOverview(
            projectShotJob(kind, "failed", { errorCode: code, creditsRefunded: refunded }),
            kind,
            live,
          );
        }
      }
    }
    for (const refunded of [true, false]) {
      characterOverview[`${mode}:cancelled:${refundedKey(refunded)}`] = projectLabels.characterJobOverview(
        projectCharacterJob("cancelled", { errorCode: "CANCELLED", creditsRefunded: refunded }),
        live,
      );
      for (const kind of ["keyframe", "video_clip"] as const) {
        shotOverview[`${mode}:${kind}:cancelled:${refundedKey(refunded)}`] = projectLabels.shotJobOverview(
          projectShotJob(kind, "cancelled", { errorCode: "CANCELLED", creditsRefunded: refunded }),
          kind,
          live,
        );
      }
    }
  }
  const flags = ["stories", "characters", "shots", "details"] as const;
  const bounds = { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 };
  const none = { stories: false, characters: false, locations: false, shots: false, details: false };
  return {
    READ_ONLY_TITLE: projectLabels.READ_ONLY_TITLE,
    READ_ONLY_COPY: projectLabels.READ_ONLY_COPY,
    SHOTS_READ_ONLY_TITLE: projectLabels.SHOTS_READ_ONLY_TITLE,
    SHOTS_READ_ONLY_COPY: projectLabels.SHOTS_READ_ONLY_COPY,
    CANCEL_HINT_COPY: projectLabels.CANCEL_HINT_COPY,
    refundNote,
    characterJobOverview: characterOverview,
    shotJobOverview: shotOverview,
    storyMediaHref: projectLabels.storyMediaHref(STORY),
    shotGroupHref: {
      current: projectLabels.shotGroupHref(STORY, { episodeNumber: 4, episodeVersionId: VERSION, current: true }),
      earlier: projectLabels.shotGroupHref(STORY, { episodeNumber: 4, episodeVersionId: VERSION, current: false }),
    },
    shotGroupLabel: Object.fromEntries(
      [null, 1, 3].flatMap((versionNumber) =>
        [true, false].map((current) => [
          `${versionNumber}:${current ? "current" : "earlier"}`,
          projectLabels.shotGroupLabel({ episodeNumber: 4, versionNumber, current }),
        ]),
      ),
    ),
    shotTitles: projectLabels.shotTitles([1, 1, 3, 3, 3, 2].map((sceneNumber) => ({ shot: { sceneNumber } }))),
    plural: {
      take: byCount([0, 1, 2, 12], (count) => projectLabels.plural(count, "take", "takes")),
      reference: byCount([0, 1, 3], (count) => projectLabels.plural(count, "reference image", "reference images")),
    },
    totalsList: {
      zero: projectLabels.totalsList({ characters: 0, locations: 0, referencesApproved: 0, shots: 0, clipsReady: 0, jobsRunning: 0, jobsFailed: 0, jobsRefunded: 0 }),
      populated: projectLabels.totalsList({ characters: 3, locations: 0, referencesApproved: 1, shots: 12, clipsReady: 2, jobsRunning: 2, jobsFailed: 4, jobsRefunded: 3 }),
    },
    limitNotes: {
      none: projectLabels.limitNotes({ limited: none, bounds }),
      ...Object.fromEntries(flags.map((flag) => [flag, projectLabels.limitNotes({ limited: { ...none, [flag]: true }, bounds })])),
      all: projectLabels.limitNotes({ limited: { stories: true, characters: true, locations: false, shots: true, details: true }, bounds: { storyScan: 50, stories: 5, characters: 40, locations: 40, shots: 60 } }),
    },
  };
}

const LABEL_CASES: [string, () => unknown][] = [
  ["labels.json", labelsOutputs],
  ["shot-labels.json", shotLabelsOutputs],
  ["project-media-labels.json", projectLabelsOutputs],
  ["project-media-cancel.json", () => ({ CANCELLED_TOAST, CANCEL_CONNECTION_ERROR })],
];

// ---------------------------------------------------------------- toasts (the components' own handlers, mocked server actions)

const dropped = () => new TypeError("Failed to fetch");

/** Renders `element` (capturing its action handlers and buttons) and returns them. */
function mount(element: ReactElement) {
  mocks.actionFns = [];
  mocks.buttons = [];
  renderHtml(element);
  return { save: mocks.actionFns[0], buttons: [...mocks.buttons] };
}

function click(buttons: Record<string, unknown>[], match: (props: Record<string, unknown>) => boolean) {
  const button = buttons.find(match);
  expect(button, "button to click").toBeDefined();
  (button!.onClick as () => void)();
}

const describedBy = (suffix: string) => (props: Record<string, unknown>) => String(props["aria-describedby"] ?? "").endsWith(suffix);

/** Runs a scenario and returns the toasts it showed (and what a form's handler returned). */
async function toastsOf(scenario: () => Promise<unknown> | void): Promise<{ toasts: [string, unknown][]; returned?: unknown }> {
  mocks.toasts = [];
  mocks.transitions = [];
  const returned = await scenario();
  await Promise.all(mocks.transitions);
  return returned === undefined ? { toasts: mocks.toasts } : { toasts: mocks.toasts, returned };
}

const savedProfile = { characterId: MARA, revision: 5, appearance: "Tall", wardrobe: "", consistentTraits: "" };
const savedShot = { shotId: SHOT1, revision: 4, prompt: "Wide shot.", durationSeconds: 5, audioMode: "native" as const, locationId: null };

const TOAST_CASES: [string, () => Promise<unknown> | void][] = [
  [
    "card save: connection dropped",
    () => {
      vi.mocked(actions.saveCharacterProfileAction).mockRejectedValueOnce(dropped());
      return mount(cardEl(mara())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "card save: saved, no message",
    () => {
      vi.mocked(actions.saveCharacterProfileAction).mockResolvedValueOnce({ status: "success", saved: savedProfile });
      return mount(cardEl(mara())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "card save: refused, no message",
    () => {
      vi.mocked(actions.saveCharacterProfileAction).mockResolvedValueOnce({ status: "error" });
      return mount(cardEl(mara())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "card generate: connection dropped",
    () => {
      vi.mocked(actions.startCharacterReferenceAction).mockRejectedValueOnce(dropped());
      click(mount(cardEl(mara())).buttons, (props) => props["data-card-focus"] === "generate");
    },
  ],
  [
    "card cancel: connection dropped",
    () => {
      vi.mocked(actions.cancelMediaJobAction).mockRejectedValueOnce(dropped());
      click(mount(cardEl(mara({ latestJob: jobOf("queued"), generationsUsed: 1 }))).buttons, describedBy("-cancel-hint"));
    },
  ],
  [
    "card approve: connection dropped",
    () => {
      vi.mocked(actions.approveReferenceAction).mockRejectedValueOnce(dropped());
      click(mount(cardEl(mara({ references: [image(IMG1)], generationsUsed: 1 }))).buttons, (props) => props["data-card-focus"] === `tile:${IMG1}`);
    },
  ],
  [
    "shot save: connection dropped",
    () => {
      vi.mocked(actions.updateShotAction).mockRejectedValueOnce(dropped());
      return mount(shotCardEl(shotEntry())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "shot save: saved, no message",
    () => {
      vi.mocked(actions.updateShotAction).mockResolvedValueOnce({ status: "success", saved: savedShot });
      return mount(shotCardEl(shotEntry())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "shot save: refused, no message",
    () => {
      vi.mocked(actions.updateShotAction).mockResolvedValueOnce({ status: "error" });
      return mount(shotCardEl(shotEntry())).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "shot keyframe: connection dropped",
    () => {
      vi.mocked(actions.startKeyframeAction).mockRejectedValueOnce(dropped());
      click(mount(shotCardEl(shotEntry())).buttons, (props) => props["data-shot-focus"] === "generate:keyframe");
    },
  ],
  [
    "shot clip: connection dropped",
    () => {
      vi.mocked(actions.startClipAction).mockRejectedValueOnce(dropped());
      click(mount(shotCardEl(approvedShot())).buttons, (props) => props["data-shot-focus"] === "generate:video_clip");
    },
  ],
  [
    "shot cancel: connection dropped",
    () => {
      vi.mocked(actions.cancelMediaJobAction).mockRejectedValueOnce(dropped());
      click(mount(shotCardEl(shotEntry({ keyframeJob: shotJobOf("keyframe", "queued"), keyframesUsed: 1, hasJobs: true }))).buttons, describedBy("-keyframe-cancel-hint"));
    },
  ],
  [
    "shot remove: connection dropped",
    () => {
      vi.mocked(actions.removeShotAction).mockRejectedValueOnce(dropped());
      click(mount(shotCardEl(shotEntry())).buttons, (props) => props["data-shot-focus"] === "remove");
    },
  ],
  [
    "add shot: connection dropped",
    () => {
      vi.mocked(actions.createShotAction).mockRejectedValueOnce(dropped());
      return mount(addShotEl()).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "add shot: added, no message",
    () => {
      vi.mocked(actions.createShotAction).mockResolvedValueOnce({ status: "success", created: { shotId: SHOT1, sceneNumber: 1 } });
      return mount(addShotEl()).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "add shot: refused, no message",
    () => {
      vi.mocked(actions.createShotAction).mockResolvedValueOnce({ status: "error" });
      return mount(addShotEl()).save({ status: "idle" }, new FormData());
    },
  ],
  [
    "project cancel: cancelled",
    () => {
      vi.mocked(actions.cancelMediaJobAction).mockResolvedValueOnce({ status: "ok", message: "Generation cancelled. Its refund is shown below." });
      click(mount(createElement(ProjectMediaCancel, { jobId: JOB, label: "of a reference image of Mara", focusId: "x" })).buttons, (props) => typeof props.onClick === "function");
    },
  ],
  [
    "project cancel: connection dropped",
    () => {
      vi.mocked(actions.cancelMediaJobAction).mockRejectedValueOnce(dropped());
      click(mount(createElement(ProjectMediaCancel, { jobId: JOB, label: "of a reference image of Mara", focusId: "x" })).buttons, (props) => typeof props.onClick === "function");
    },
  ],
];

// ---------------------------------------------------------------- R-15: the cast's drafted looks (new keys, captured with the feature)

const LOOK_RUN = "00000000-0000-4000-8000-0000000007b1";
const MARA_LOOK = {
  appearance: "Early thirties, wind-burned cheeks, a dark braid.",
  wardrobe: "A navy oilskin over a cable-knit sweater.",
  consistentTraits: "A brass lighthouse key on a cord.",
};
const JONAH_LOOK = {
  appearance: "Fifties, broad, a shaved head and a grey beard.",
  wardrobe: "A dock worker's canvas jacket.",
  consistentTraits: "A gold tooth.",
};

function lookDraftOf(name: string, look: LookDraft["look"], extra: Partial<LookDraft> = {}): LookDraft {
  return {
    nameKey: name.toLowerCase(),
    name,
    look: { ...look },
    runId: LOOK_RUN,
    kind: "cast_looks",
    storyVersionId: VERSION,
    completedAt: "2026-10-12T09:00:00.000Z",
    fromCurrentStoryVersion: true,
    ...extra,
  };
}

function lookFailureOf(extra: Partial<FailedLookRun> = {}): FailedLookRun {
  return {
    runId: "00000000-0000-4000-8000-0000000007f1",
    kind: "cast_looks",
    targetNameKey: null,
    errorCode: "TIMEOUT",
    creditsCharged: 10,
    refunded: true,
    at: "2026-10-12T10:00:00.000Z",
    ...extra,
  };
}

const draftsOf = (extra: Partial<StoryLookDrafts> = {}): StoryLookDrafts => ({ drafts: {}, skipped: {}, processing: null, lastFailure: null, ...extra });
const LOOK_COSTS = { cast: 10, character: 3 };

/** The section as the story page renders it with looks (`i18n`: the page's language, which also words its reasons). */
function looksSectionEl(
  i18n: AppI18n,
  drafts: StoryLookDrafts | null,
  props: Partial<CharacterReferencesProps> = {},
  blocked: ((i18n: AppI18n) => string) | null = null,
): ReactElement {
  return createElement(CharacterReferences, {
    storyId: STORY,
    characters: CAST,
    media: [mara()],
    imageProvider: "gemini",
    balance: 100,
    creditPath: UPGRADE,
    i18n,
    looks: { drafts, baseStoryVersionId: VERSION, costs: LOOK_COSTS, blockedReason: blocked ? blocked(i18n) : null },
    ...props,
  });
}

const providerProps = (extra: Partial<LookRunProviderProps> = {}): Omit<LookRunProviderProps, "children"> => ({
  storyId: STORY,
  baseStoryVersionId: VERSION,
  balance: 100,
  creditPath: UPGRADE,
  costs: LOOK_COSTS,
  blockedReason: null,
  processing: false,
  ...extra,
});

/** A card as the section renders it with looks: inside the section's provider. */
function lookCardEl(media: CharacterMedia | null, look: lookLabels.CardLook, provider: Partial<LookRunProviderProps> = {}): ReactElement {
  return createElement(LookRunProvider, providerProps(provider) as LookRunProviderProps, createElement(CharacterReferenceCard, {
    storyId: STORY,
    name: "Mara",
    role: "protagonist",
    media,
    cost: 10,
    balance: 100,
    creditPath: UPGRADE,
    look,
  }));
}

const lookOf = (extra: Partial<lookLabels.CardLook> = {}): lookLabels.CardLook => ({ draft: lookDraftOf("Mara", MARA_LOOK), skipped: false, failure: null, ...extra });
/** Mara's saved profile with the suggestion's text (revision 4). */
const maraAsSuggested = () => mara({}, { ...MARA_LOOK });

type LookCase = { name: string; element: (i18n: AppI18n) => ReactElement; hooks?: () => Partial<HookState> };

const LOOK_CASES: LookCase[] = [
  // The section.
  { name: "looks-section-empty.html", element: (i18n) => looksSectionEl(i18n, draftsOf()) },
  {
    name: "looks-section-suggestions.html",
    element: (i18n) =>
      looksSectionEl(
        i18n,
        draftsOf({
          drafts: { mara: lookDraftOf("Mara", MARA_LOOK) },
          skipped: { jonah: { nameKey: "jonah", name: "Jonah", runId: LOOK_RUN, storyVersionId: VERSION, fromCurrentStoryVersion: true } },
        }),
      ),
  },
  {
    name: "looks-section-processing-cast.html",
    element: (i18n) => looksSectionEl(i18n, draftsOf({ processing: { runId: LOOK_RUN, kind: "cast_looks", targetNameKey: null, startedAt: "2026-10-13T11:59:00.000Z" } })),
  },
  {
    name: "looks-section-processing-character.html",
    element: (i18n) =>
      looksSectionEl(i18n, draftsOf({ processing: { runId: LOOK_RUN, kind: "character_look", targetNameKey: "jonah", startedAt: "2026-10-13T11:59:00.000Z" } })),
  },
  {
    // An image is generating too: the section's image notice refreshes the page; the drafting notice only says so.
    name: "looks-section-processing-with-image-job.html",
    element: (i18n) =>
      looksSectionEl(i18n, draftsOf({ processing: { runId: LOOK_RUN, kind: "cast_looks", targetNameKey: null, startedAt: "2026-10-13T11:59:00.000Z" } }), {
        media: [mara(), entry(JONAH, "Jonah", { latestJob: jobOf("running", { characterId: JONAH }), generationsUsed: 1 })],
      }),
  },
  {
    name: "looks-section-processing-exhausted.html",
    element: (i18n) => looksSectionEl(i18n, draftsOf({ processing: { runId: LOOK_RUN, kind: "cast_looks", targetNameKey: null, startedAt: "2026-10-13T11:59:00.000Z" } })),
    hooks: () => ({ exhausted: true }),
  },
  { name: "looks-section-cast-failed-refunded.html", element: (i18n) => looksSectionEl(i18n, draftsOf({ lastFailure: lookFailureOf() })) },
  {
    name: "looks-section-cast-failed-pending.html",
    element: (i18n) => looksSectionEl(i18n, draftsOf({ lastFailure: lookFailureOf({ errorCode: "INTERRUPTED", refunded: false }) })),
  },
  {
    name: "looks-section-cast-failed-not-charged.html",
    element: (i18n) => looksSectionEl(i18n, draftsOf({ lastFailure: lookFailureOf({ errorCode: "CREDITS_FAILED", creditsCharged: 0 }) })),
  },
  {
    // A redraft of a character the current bible no longer has: the section says so (there is no card for it).
    name: "looks-section-redraft-failed-departed.html",
    element: (i18n) =>
      looksSectionEl(i18n, draftsOf({ lastFailure: lookFailureOf({ kind: "character_look", targetNameKey: "elder wynn", creditsCharged: 3, refunded: false }) })),
  },
  {
    name: "looks-section-blocked.html",
    element: (i18n) => looksSectionEl(i18n, draftsOf(), {}, (copy) => copy.m.media.looks.gate.aiUnavailable),
  },
  { name: "looks-section-low-balance.html", element: (i18n) => looksSectionEl(i18n, draftsOf(), { balance: 2, creditPath: { kind: "manage" } }) },
  { name: "looks-section-balance-unknown.html", element: (i18n) => looksSectionEl(i18n, draftsOf(), { balance: null }) },
  { name: "looks-section-unreadable.html", element: (i18n) => looksSectionEl(i18n, null) },

  // A card with its look.
  { name: "looks-card-no-profile.html", element: () => lookCardEl(null, lookOf()) },
  { name: "looks-card-replace.html", element: () => lookCardEl(mara(), lookOf()) },
  // The profile already says what the suggestion says: folded away, nothing left to use.
  { name: "looks-card-saved-as-suggested.html", element: () => lookCardEl(maraAsSuggested(), lookOf()) },
  // Saved after the draft: folded away, still usable.
  { name: "looks-card-saved-after.html", element: () => lookCardEl(mara({}, { updatedAt: "2026-10-12T12:00:00.000Z" }), lookOf()) },
  { name: "looks-card-earlier-version.html", element: () => lookCardEl(mara(), lookOf({ draft: lookDraftOf("Mara", MARA_LOOK, { fromCurrentStoryVersion: false, kind: "character_look" }) })) },
  {
    // "Use all" was chosen: the form holds the suggestion, unsaved.
    name: "looks-card-used.html",
    element: () => lookCardEl(mara(), lookOf()),
    hooks: () => ({
      staleForm: applySuggestion(
        initialProfileForm({ revision: 4, appearance: "Tall, grey eyes, weathered hands", wardrobe: "Oilskin coat", consistentTraits: "" }),
        MARA_LOOK,
      ),
    }),
  },
  { name: "looks-card-saving.html", element: () => lookCardEl(mara(), lookOf()), hooks: () => ({ action: { state: { status: "idle" }, pending: true } }) },
  { name: "looks-card-skipped.html", element: () => lookCardEl(mara(), lookOf({ draft: null, skipped: true })) },
  {
    name: "looks-card-redraft-failed-pending.html",
    element: () =>
      lookCardEl(mara(), lookOf({ failure: lookFailureOf({ kind: "character_look", targetNameKey: "mara", creditsCharged: 3, refunded: false }) })),
  },
  {
    name: "looks-card-draft-failed-refunded.html",
    element: () =>
      lookCardEl(mara(), lookOf({ draft: null, failure: lookFailureOf({ kind: "character_look", targetNameKey: "mara", errorCode: "REFUSED", creditsCharged: 3 }) })),
  },
  { name: "looks-card-blocked.html", element: (i18n) => lookCardEl(mara(), lookOf(), { blockedReason: i18n.m.media.looks.gate.storyRunning }) },
  { name: "looks-card-processing.html", element: () => lookCardEl(mara(), lookOf(), { processing: true }) },
  { name: "looks-card-low-balance.html", element: () => lookCardEl(mara(), lookOf(), { balance: 2, creditPath: { kind: "unavailable" } }) },
];

/** The look helpers' outputs, every branch. */
function lookLabelsOutputs(i18n: AppI18n = getAppI18n("en")) {
  const gate = (input: Partial<Parameters<typeof lookLabels.lookDraftGate>[0]>) =>
    lookLabels.lookDraftGate({ blockedReason: null, processing: false, runningHere: false, balance: 100, cost: 10, ...input }, i18n);
  const failures = Object.fromEntries(
    (["cast_looks", "character_look"] as const).flatMap((kind) =>
      [
        ["refunded", { creditsCharged: 10, refunded: true }],
        ["pending", { creditsCharged: 10, refunded: false }],
        ["not-charged", { creditsCharged: 0, refunded: true }],
      ].flatMap(([label, credits]) =>
        ["TIMEOUT", "REFUSED", "INTERRUPTED", "CREDITS_FAILED", "SOMETHING_ELSE"].map((errorCode) => [
          `${kind}:${String(label)}:${errorCode}`,
          lookLabels.lookFailureCopy(lookFailureOf({ kind, errorCode, ...(credits as object) }), i18n),
        ]),
      ),
    ),
  );
  const ok = (outcome: "drafted" | "skipped"): Extract<VisualBibleActionResult, { status: "ok" }> => ({ status: "ok", outcome, replayed: false });
  return {
    gate: {
      open: gate({}),
      blocked: gate({ blockedReason: "The page's reason.", processing: true, runningHere: true }),
      runningHere: gate({ processing: true, runningHere: true }),
      processing: gate({ processing: true }),
      insufficient: gate({ balance: 9 }),
      exact: gate({ balance: 10 }),
      balanceUnknown: gate({ balance: null }),
    },
    draftAll: [1, 2, 3, 8].map((count) => lookLabels.draftAllLabel(count, i18n)),
    castDialogTitle: [1, 3].map((count) => lookLabels.castDialogTitle(count, i18n)),
    processingTitle: {
      cast: lookLabels.lookProcessingTitle({ kind: "cast_looks", targetNameKey: null }, ["Mara", "Jonah"], i18n),
      character: lookLabels.lookProcessingTitle({ kind: "character_look", targetNameKey: "jonah" }, ["Mara", "Jonah"], i18n),
      departed: lookLabels.lookProcessingTitle({ kind: "character_look", targetNameKey: "wynn" }, ["Mara", "Jonah"], i18n),
    },
    suggestionButton: {
      empty: lookLabels.suggestionButton("", "Tall", i18n),
      blank: lookLabels.suggestionButton("  ", "Tall", i18n),
      other: lookLabels.suggestionButton("Short", "Tall", i18n),
      same: lookLabels.suggestionButton("Tall", "Tall", i18n),
    },
    usedStatus: {
      appearance: lookLabels.suggestionUsedStatus(["appearance"], i18n),
      wardrobe: lookLabels.suggestionUsedStatus(["wardrobe"], i18n),
      consistentTraits: lookLabels.suggestionUsedStatus(["consistentTraits"], i18n),
      all: lookLabels.suggestionUsedStatus(["appearance", "wardrobe", "consistentTraits"], i18n),
    },
    failures,
    failuresOnSection: {
      cast: lookLabels.lookFailureCopy(lookFailureOf(), i18n, "section"),
      character: lookLabels.lookFailureCopy(lookFailureOf({ kind: "character_look", targetNameKey: "wynn", refunded: false }), i18n, "section"),
    },
    outcome: {
      cast: lookLabels.lookOutcomeMessage(ok("drafted"), { kind: "cast_looks", name: null }, i18n),
      castSkipped: lookLabels.lookOutcomeMessage(ok("skipped"), { kind: "cast_looks", name: null }, i18n),
      character: lookLabels.lookOutcomeMessage(ok("drafted"), { kind: "character_look", name: "Mara" }, i18n),
      characterSkipped: lookLabels.lookOutcomeMessage(ok("skipped"), { kind: "character_look", name: "Mara" }, i18n),
    },
  };
}

/** The section provider's value, as its dialogs use it (a render captures it; the handlers then run as a click would). */
function LookRunProbe({ onValue }: { onValue: (value: ReturnType<typeof useLookRun>) => void }) {
  onValue(useLookRun());
  return null;
}

function mountLookRun(provider: Partial<LookRunProviderProps> = {}, locale: "en" | "zh-CN" = "en") {
  const values: ReturnType<typeof useLookRun>[] = [];
  renderHtml(
    createElement(LookRunProvider, providerProps(provider) as LookRunProviderProps, createElement(LookRunProbe, { onValue: (value) => values.push(value) })),
    locale,
  );
  if (values.length === 0) throw new Error("no provider value");
  return values[0];
}

const LOOK_TOAST_CASES: [string, (locale: "en" | "zh-CN") => void][] = [
  [
    "cast: drafted",
    (locale) => {
      looksActions.draftCastLooksAction.mockResolvedValueOnce({ status: "ok", outcome: "drafted", replayed: false });
      mountLookRun({}, locale).start("cast", { kind: "cast_looks" });
    },
  ],
  [
    "cast: drafted, minors skipped",
    (locale) => {
      looksActions.draftCastLooksAction.mockResolvedValueOnce({ status: "ok", outcome: "skipped", replayed: false });
      mountLookRun({}, locale).start("cast", { kind: "cast_looks" });
    },
  ],
  [
    "character: drafted (a replay)",
    (locale) => {
      looksActions.redraftCharacterLookAction.mockResolvedValueOnce({ status: "ok", outcome: "drafted", replayed: true });
      mountLookRun({}, locale).start("character:Mara", { kind: "character_look", name: "Mara", direction: "" });
    },
  ],
  [
    "character: refused while its dialog was closed",
    (locale) => {
      looksActions.redraftCharacterLookAction.mockResolvedValueOnce({ status: "error", code: "STORY_CHANGED", message: "The server's message.", retryable: false });
      mountLookRun({}, locale).start("character:Mara", { kind: "character_look", name: "Mara", direction: "Older." });
    },
  ],
  [
    "cast: connection dropped",
    (locale) => {
      looksActions.draftCastLooksAction.mockRejectedValueOnce(dropped());
      mountLookRun({}, locale).start("cast", { kind: "cast_looks" });
    },
  ],
];

// ---------------------------------------------------------------- R-15 phase 2: the story's locations (new keys)

const LOC_A = "00000000-0000-4000-8000-0000000008a1";
const LOC_B = "00000000-0000-4000-8000-0000000008a2";
const LOC_RUN = "00000000-0000-4000-8000-0000000008b1";
const EPISODE_1 = { episodeId: "00000000-0000-4000-8000-000000000101", episodeNumber: 1, episodeVersionId: "00000000-0000-4000-8000-000000000801" };
const EPISODE_2 = { episodeId: "00000000-0000-4000-8000-000000000102", episodeNumber: 2, episodeVersionId: "00000000-0000-4000-8000-000000000802" };

function locationOf(id: string, name: string, extra: Partial<StoryLocation> = {}): StoryLocation {
  return {
    id,
    name,
    description: "",
    dayNotes: "",
    nightNotes: "",
    origin: "extracted",
    revision: 1,
    createdAt: "2026-10-12T09:00:00.000Z",
    updatedAt: "2026-10-12T09:00:00.000Z",
    ...extra,
  };
}

const ARCHIVE = locationOf(LOC_A, "Town archive", {
  description: "A low stone reading room from the 1890s: oak shelves, green lamps, dust in the light.",
  dayNotes: "Pale light from the high windows.",
  nightNotes: "Only the green lamps.",
  revision: 2,
});
const QUAY = locationOf(LOC_B, "Harbor quay", { origin: "user" });

function sceneOf(
  episode: typeof EPISODE_1,
  sceneNumber: number,
  location: string,
  timeOfDay: string,
  status: LocationScene["status"],
  locationId: string | null = null,
  earlier: LocationScene["earlier"] = null,
): LocationScene {
  return { ...episode, sceneNumber, location, timeOfDay, status, locationId, earlier };
}

const LOCATION_SCENES: LocationScene[] = [
  sceneOf(EPISODE_1, 1, "Town archive", "day", "mapped", LOC_A),
  sceneOf(EPISODE_1, 2, "Harbor quay", "night", "carried", LOC_B),
  sceneOf(EPISODE_1, 3, "Lighthouse stairs", "dusk", "no_location"),
  sceneOf(EPISODE_2, 1, "The town archive", "continuous", "outdated", LOC_A, {
    episodeVersionId: "00000000-0000-4000-8000-000000000892",
    location: "Town archive",
    timeOfDay: "night",
  }),
  sceneOf(EPISODE_2, 2, "Ferry deck", "dawn", "not_mapped"),
];

function locationsOf(locations: StoryLocation[], scenes: LocationScene[], extra: Partial<StoryLocations> = {}): StoryLocations {
  return { ...groupLocationScenes(locations, scenes), summary: summarizeLocationScenes(scenes), processing: null, lastFailure: null, ...extra };
}

const populatedLocationData = (extra: Partial<StoryLocations> = {}) => locationsOf([ARCHIVE, QUAY], LOCATION_SCENES, extra);
const firstRunLocationData = () =>
  locationsOf(
    [],
    [sceneOf(EPISODE_1, 1, "Town archive", "day", "not_mapped"), sceneOf(EPISODE_1, 2, "Harbor quay", "night", "not_mapped")],
  );

function locationFailureOf(extra: Partial<FailedLookRun> = {}): FailedLookRun {
  return {
    runId: "00000000-0000-4000-8000-0000000008f1",
    kind: "locations",
    targetNameKey: null,
    errorCode: "TIMEOUT",
    creditsCharged: 10,
    refunded: true,
    at: "2026-10-12T10:00:00.000Z",
    ...extra,
  };
}

const locationProviderProps = (extra: Partial<LocationRunProviderProps> = {}): Omit<LocationRunProviderProps, "children"> => ({
  storyId: STORY,
  baseStoryVersionId: VERSION,
  balance: 100,
  creditPath: UPGRADE,
  cost: 10,
  blockedReason: null,
  processing: null,
  ...extra,
});

/** The Locations subsection as the story page renders it: inside its provider. */
function locationSectionEl(data: StoryLocations, provider: Partial<LocationRunProviderProps> = {}, poll = true): ReactElement {
  return createElement(
    LocationRunProvider,
    locationProviderProps({ processing: data.processing, ...provider }) as LocationRunProviderProps,
    createElement(LocationSection, { data, poll }),
  );
}

/** One location card, inside the provider. */
function locationCardEl(location = ARCHIVE): ReactElement {
  const data = populatedLocationData();
  const card = data.locations.find((entry) => entry.id === location.id) ?? { ...location, scenes: [], earlierScenes: [] };
  return createElement(
    LocationRunProvider,
    locationProviderProps() as LocationRunProviderProps,
    createElement(LocationCard, {
      location: { ...card, ...location },
      locations: data.locations.map(({ id, name }) => ({ id, name })),
      busyReason: null,
      busyId: "location-busy",
    }),
  );
}

/** The archive's form after an edit of the shown location (revision 2): unsaved changes. */
const dirtyLocation = () =>
  editLocationField(
    initialLocationForm({ revision: 2, name: ARCHIVE.name, description: ARCHIVE.description, dayNotes: ARCHIVE.dayNotes, nightNotes: ARCHIVE.nightNotes }),
    "nightNotes",
    "Only the green lamps, and rain on the windows.",
  );
/** Edits of revision 1 while the page now shows revision 2 (saved in another tab). */
const staleLocation = () =>
  editLocationField(
    initialLocationForm({ revision: 1, name: ARCHIVE.name, description: "", dayNotes: "", nightNotes: "" }),
    "description",
    "A cold stone room.",
  );

type LocationCase = { name: string; element: (i18n: AppI18n) => ReactElement; hooks?: () => Partial<HookState> };

const LOCATION_CASES: LocationCase[] = [
  { name: "locations-first-run.html", element: () => locationSectionEl(firstRunLocationData()) },
  { name: "locations-populated.html", element: () => locationSectionEl(populatedLocationData()) },
  { name: "locations-no-scripts.html", element: () => locationSectionEl(locationsOf([], [])) },
  {
    name: "locations-processing.html",
    element: () => locationSectionEl(populatedLocationData({ processing: { runId: LOC_RUN, kind: "locations", startedAt: "2026-10-13T11:59:00.000Z" } })),
  },
  {
    name: "locations-looks-processing.html",
    element: () => locationSectionEl(firstRunLocationData(), { processing: { runId: LOC_RUN, kind: "character_look", startedAt: "2026-10-13T11:59:00.000Z" } }),
  },
  { name: "locations-failed-refunded.html", element: () => locationSectionEl(populatedLocationData({ lastFailure: locationFailureOf() })) },
  {
    name: "locations-failed-pending.html",
    element: () => locationSectionEl(populatedLocationData({ lastFailure: locationFailureOf({ errorCode: "SAVE_FAILED", refunded: false }) })),
  },
  {
    name: "locations-failed-not-charged.html",
    element: () => locationSectionEl(populatedLocationData({ lastFailure: locationFailureOf({ errorCode: "CREDITS_FAILED", creditsCharged: 0 }) })),
  },
  // The page words its reason in its language.
  { name: "locations-blocked.html", element: (i18n) => locationSectionEl(firstRunLocationData(), { blockedReason: i18n.m.media.locations.gate.aiUnavailable }) },
  { name: "locations-low-balance.html", element: () => locationSectionEl(firstRunLocationData(), { balance: 4, creditPath: { kind: "manage" } }) },
  { name: "locations-balance-unknown.html", element: () => locationSectionEl(firstRunLocationData(), { balance: null }) },
  { name: "location-card.html", element: () => locationCardEl() },
  { name: "location-card-dirty.html", element: () => locationCardEl(), hooks: () => ({ staleForm: dirtyLocation() }) },
  { name: "location-card-stale-edits.html", element: () => locationCardEl(), hooks: () => ({ staleForm: staleLocation() }) },
  { name: "location-card-no-scenes.html", element: () => locationCardEl(locationOf("00000000-0000-4000-8000-0000000008a9", "Empty lot")) },
  {
    name: "location-add-form-limit.html",
    element: () =>
      createElement(
        LocationRunProvider,
        locationProviderProps() as LocationRunProviderProps,
        createElement(AddLocationForm, { locationCount: 40, busyReason: null, busyId: "location-busy" }),
      ),
  },
];

const SUMMARY = (extra: Partial<LocationSceneSummary> = {}): LocationSceneSummary => ({
  scenes: 5,
  mapped: 2,
  carried: 1,
  noLocation: 0,
  outdated: 1,
  notMapped: 1,
  unmapped: 2,
  ...extra,
});

/** The location helpers' outputs, every branch. */
function locationLabelsOutputs(i18n: AppI18n = getAppI18n("en")) {
  const gate = (input: Partial<Parameters<typeof locationLabels.locationExtractGate>[0]>) =>
    locationLabels.locationExtractGate(
      { blockedReason: null, runningHere: false, processing: null, summary: SUMMARY(), locationCount: 3, balance: 100, cost: 10, ...input },
      i18n,
    );
  const choices = [
    { id: LOC_A, name: "Town archive" },
    { id: LOC_B, name: "Harbor quay" },
  ];
  const failures = Object.fromEntries(
    [
      ["refunded", { creditsCharged: 10, refunded: true }],
      ["pending", { creditsCharged: 10, refunded: false }],
      ["not-charged", { creditsCharged: 0, refunded: true }],
    ].flatMap(([label, credits]) =>
      ["TIMEOUT", "REFUSED", "INVALID_OUTPUT", "SAVE_FAILED", "INTERRUPTED", "SOMETHING_ELSE"].map((errorCode) => [
        `${String(label)}:${errorCode}`,
        locationLabels.locationFailureCopy(locationFailureOf({ errorCode, ...(credits as object) }), i18n),
      ]),
    ),
  );
  const extracted = (summary: Extract<ExtractLocationsActionResult, { status: "ok" }>["summary"]) =>
    locationLabels.extractOutcomeMessage({ status: "ok", outcome: "extracted", replayed: false, summary }, i18n);
  const edited = (outcome: Extract<LocationEditActionResult, { status: "ok" }>["outcome"], changed = true) =>
    locationLabels.editOutcomeMessage({ status: "ok", outcome, changed }, i18n);
  const scene = LOCATION_SCENES[3];
  return {
    extractLabel: [false, true].map((has) => locationLabels.extractLabel(has, i18n)),
    extractDialogCopy: [false, true].map((has) => locationLabels.extractDialogCopy(has, i18n)),
    summary: {
      noScenes: locationLabels.locationSummaryLines(SUMMARY({ scenes: 0, mapped: 0, carried: 0, outdated: 0, notMapped: 0, unmapped: 0 }), i18n),
      oneNotMapped: locationLabels.locationSummaryLines(SUMMARY({ outdated: 0, unmapped: 1 }), i18n),
      both: locationLabels.locationSummaryLines(SUMMARY({ notMapped: 3, outdated: 2, unmapped: 5 }), i18n),
      outdatedOnly: locationLabels.locationSummaryLines(SUMMARY({ notMapped: 0, unmapped: 1 }), i18n),
      allMapped: locationLabels.locationSummaryLines(SUMMARY({ notMapped: 0, outdated: 0, unmapped: 0 }), i18n),
    },
    gate: {
      open: gate({}),
      blocked: gate({ blockedReason: "The page's reason.", runningHere: true, processing: "locations" }),
      runningHere: gate({ runningHere: true, processing: "locations" }),
      processing: gate({ processing: "locations" }),
      looksProcessing: gate({ processing: "cast_looks" }),
      noScenes: gate({ summary: SUMMARY({ scenes: 0, unmapped: 0 }) }),
      allMapped: gate({ summary: SUMMARY({ unmapped: 0 }) }),
      limit: gate({ locationCount: 40 }),
      insufficient: gate({ balance: 9 }),
      exact: gate({ balance: 10 }),
      balanceUnknown: gate({ balance: null }),
    },
    looksBlockedReason: {
      page: locationLabels.looksBlockedReason("The page's reason.", { extractingHere: true, locationsProcessing: true }, i18n),
      extractingHere: locationLabels.looksBlockedReason(null, { extractingHere: true, locationsProcessing: false }, i18n),
      processing: locationLabels.looksBlockedReason(null, { extractingHere: false, locationsProcessing: true }, i18n),
      none: locationLabels.looksBlockedReason(null, { extractingHere: false, locationsProcessing: false }, i18n),
    },
    sceneLabel: locationLabels.locationSceneLabel(scene, i18n),
    sceneDetail: {
      current: locationLabels.locationSceneDetail(scene, i18n),
      earlier: locationLabels.locationSceneDetail(scene, i18n, true),
      unknownTime: locationLabels.locationSceneDetail({ ...scene, timeOfDay: "golden_hour" }, i18n),
    },
    moveOptions: {
      underArchive: locationLabels.moveOptions({ kind: "location", locationId: LOC_A }, choices, i18n),
      noLocation: locationLabels.moveOptions({ kind: "none" }, choices, i18n),
      unmapped: locationLabels.moveOptions({ kind: "unmapped" }, choices, i18n),
      noLocations: locationLabels.moveOptions({ kind: "unmapped" }, [], i18n),
    },
    moveTarget: [locationLabels.moveTarget(LOC_A), locationLabels.moveTarget(locationLabels.NO_LOCATION_VALUE)],
    mergeTargets: locationLabels.mergeTargets(LOC_A, choices),
    failures,
    extractOutcome: {
      replay: extracted(null),
      placedAll: extracted({ newLocations: 3, mappedScenes: 9, unplacedScenes: 0, keptScenes: 1 }),
      oneUnplaced: extracted({ newLocations: 20, mappedScenes: 9, unplacedScenes: 1, keptScenes: 0 }),
      unplaced: extracted({ newLocations: 20, mappedScenes: 9, unplacedScenes: 4, keptScenes: 0 }),
    },
    editOutcome: {
      created: edited("location_created"),
      saved: edited("location_saved"),
      moved: edited("scene_moved"),
      merged: edited("locations_merged"),
      removed: edited("location_removed"),
      unchanged: edited("location_saved", false),
    },
  };
}

/** The provider's value, as its dialogs and cards use it (a render captures it; the handlers then run as a click would). */
function LocationRunProbe({ onValue }: { onValue: (value: ReturnType<typeof useLocationRun>) => void }) {
  onValue(useLocationRun());
  return null;
}

function mountLocationRun(locale: "en" | "zh-CN" = "en") {
  const values: ReturnType<typeof useLocationRun>[] = [];
  renderHtml(
    createElement(
      LocationRunProvider,
      locationProviderProps() as LocationRunProviderProps,
      createElement(LocationRunProbe, { onValue: (value) => values.push(value) }),
    ),
    locale,
  );
  if (values.length === 0) throw new Error("no provider value");
  return values[0];
}

const editOk = (outcome: Extract<LocationEditActionResult, { status: "ok" }>["outcome"], changed = true): LocationEditActionResult => ({
  status: "ok",
  outcome,
  changed,
});
const refused: LocationEditActionResult = { status: "error", code: "LOCATION_CHANGED", message: "The server's message.", retryable: false };

const LOCATION_TOAST_CASES: [string, (locale: "en" | "zh-CN") => Promise<unknown> | void][] = [
  [
    "extract: extracted",
    (locale) => {
      locationActions.extractLocationsAction.mockResolvedValueOnce({
        status: "ok",
        outcome: "extracted",
        replayed: false,
        summary: { newLocations: 4, mappedScenes: 12, unplacedScenes: 0, keptScenes: 0 },
      });
      mountLocationRun(locale).extract();
    },
  ],
  [
    "extract: extracted, scenes left unplaced",
    (locale) => {
      locationActions.extractLocationsAction.mockResolvedValueOnce({
        status: "ok",
        outcome: "extracted",
        replayed: false,
        summary: { newLocations: 20, mappedScenes: 30, unplacedScenes: 2, keptScenes: 0 },
      });
      mountLocationRun(locale).extract();
    },
  ],
  [
    "extract: refused while its dialog was closed",
    (locale) => {
      locationActions.extractLocationsAction.mockResolvedValueOnce({ status: "error", code: "NOTHING_TO_EXTRACT", message: "The server's message.", retryable: false });
      mountLocationRun(locale).extract();
    },
  ],
  [
    "extract: connection dropped",
    (locale) => {
      locationActions.extractLocationsAction.mockRejectedValueOnce(dropped());
      mountLocationRun(locale).extract();
    },
  ],
  [
    "edit: location added",
    (locale) => {
      locationActions.createLocationAction.mockResolvedValueOnce(editOk("location_created"));
      return mountLocationRun(locale).edit("create", () => locationActions.createLocationAction());
    },
  ],
  [
    "edit: location saved",
    (locale) => {
      locationActions.updateLocationAction.mockResolvedValueOnce(editOk("location_saved"));
      return mountLocationRun(locale).edit("save", () => locationActions.updateLocationAction());
    },
  ],
  [
    "edit: saved with nothing changed",
    (locale) => {
      locationActions.updateLocationAction.mockResolvedValueOnce(editOk("location_saved", false));
      return mountLocationRun(locale).edit("save", () => locationActions.updateLocationAction());
    },
  ],
  [
    "edit: refused (a stale revision)",
    (locale) => {
      locationActions.updateLocationAction.mockResolvedValueOnce(refused);
      return mountLocationRun(locale).edit("save", () => locationActions.updateLocationAction());
    },
  ],
  [
    "edit: scene moved",
    (locale) => {
      locationActions.moveSceneAction.mockResolvedValueOnce(editOk("scene_moved"));
      return mountLocationRun(locale).edit("move", () => locationActions.moveSceneAction());
    },
  ],
  [
    "edit: locations merged",
    (locale) => {
      locationActions.mergeLocationsAction.mockResolvedValueOnce(editOk("locations_merged"));
      return mountLocationRun(locale).edit("merge", () => locationActions.mergeLocationsAction());
    },
  ],
  [
    "edit: location removed",
    (locale) => {
      locationActions.removeLocationAction.mockResolvedValueOnce(editOk("location_removed"));
      return mountLocationRun(locale).edit("remove", () => locationActions.removeLocationAction());
    },
  ],
  [
    "edit: connection dropped (the shared message)",
    (locale) => {
      locationActions.moveSceneAction.mockRejectedValueOnce(dropped());
      return mountLocationRun(locale).edit("move", () => locationActions.moveSceneAction());
    },
  ],
  [
    "edit: connection dropped while saving (the card's message)",
    (locale) => {
      locationActions.updateLocationAction.mockRejectedValueOnce(dropped());
      const run = mountLocationRun(locale);
      return run.edit("save", () => locationActions.updateLocationAction(), getAppI18n(locale).m.media.locations.card.saveConnectionError);
    },
  ],
];

// ---------------------------------------------------------------- the comparison

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
afterEach(() => {
  resetHooks();
  mocks.locale = "en";
  mocks.actionFns = [];
  mocks.buttons = [];
  mocks.transitions = [];
  mocks.toasts = [];
});

describe("English renders of the media components are unchanged by phase 2", () => {
  it.each(COMPONENT_CASES)("$name", (testCase) => {
    golden(AREA, testCase.name, renderCase(testCase));
  });

  it.each(LABEL_CASES)("%s", (name, outputs) => {
    golden(AREA, name, json(outputs()));
  });

  it("toasts.json", async () => {
    const outcomes: Record<string, unknown> = {};
    for (const [name, scenario] of TOAST_CASES) outcomes[name] = await toastsOf(scenario);
    golden(AREA, "toasts.json", json(outcomes));
  });

  it("covers every case once (unique golden names)", () => {
    const names = [...COMPONENT_CASES.map((testCase) => testCase.name), ...LABEL_CASES.map(([name]) => name), "toasts.json"];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("English renders of the cast's drafted looks (R-15; new keys)", () => {
  it.each(LOOK_CASES)("$name", (testCase) => {
    golden(AREA, testCase.name, withHooks(testCase.hooks?.(), () => renderHtml(testCase.element(getAppI18n("en")))));
  });

  it("look-labels.json", () => {
    golden(AREA, "look-labels.json", json(lookLabelsOutputs()));
  });

  it("looks-toasts.json", async () => {
    const outcomes: Record<string, unknown> = {};
    for (const [name, scenario] of LOOK_TOAST_CASES) outcomes[name] = await toastsOf(() => scenario("en"));
    golden(AREA, "looks-toasts.json", json(outcomes));
  });

  it("covers every case once (unique golden names, none shared with the cases above)", () => {
    const names = [...LOOK_CASES.map((testCase) => testCase.name), "look-labels.json", "looks-toasts.json"];
    const earlier = new Set([...COMPONENT_CASES.map((testCase) => testCase.name), ...LABEL_CASES.map(([name]) => name), "toasts.json"]);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => earlier.has(name))).toEqual([]);
  });
});

describe("English renders of the story's locations (R-15 phase 2; new keys)", () => {
  it.each(LOCATION_CASES)("$name", (testCase) => {
    golden(AREA, testCase.name, withHooks(testCase.hooks?.(), () => renderHtml(testCase.element(getAppI18n("en")))));
  });

  it("location-labels.json", () => {
    golden(AREA, "location-labels.json", json(locationLabelsOutputs()));
  });

  it("location-toasts.json", async () => {
    const outcomes: Record<string, unknown> = {};
    for (const [name, scenario] of LOCATION_TOAST_CASES) outcomes[name] = await toastsOf(async () => void (await scenario("en")));
    golden(AREA, "location-toasts.json", json(outcomes));
  });

  it("covers every case once (unique golden names, none shared with the cases above)", () => {
    const names = [...LOCATION_CASES.map((testCase) => testCase.name), "location-labels.json", "location-toasts.json"];
    const earlier = new Set([
      ...COMPONENT_CASES.map((testCase) => testCase.name),
      ...LABEL_CASES.map(([name]) => name),
      "toasts.json",
      ...LOOK_CASES.map((testCase) => testCase.name),
      "look-labels.json",
      "looks-toasts.json",
    ]);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => earlier.has(name))).toEqual([]);
  });
});

// ---------------------------------------------------------------- zh-CN: the same cases in Chinese

/*
 * The same renders and label outputs in Simplified Chinese: no English app
 * copy may show (englishLeaks), in the text or in accessible names. The
 * fixtures' own text (names, descriptions, prompts, the script) is data and
 * stays English, and so do the server's messages that phase 3 translates
 * (describeMediaFailure, MEDIA_ERROR_MESSAGES, field errors). Server
 * components get the Chinese strings as `i18n`; the props a section hands its
 * client cards (shot titles, scene labels, reasons, Cancel's screen-reader
 * label) are built in Chinese as the section builds them.
 */
describe("zh-CN", () => {
  const ZH = getAppI18n("zh-CN");
  const EN = getAppI18n("en");
  const CJK = /[㐀-鿿]/;

  beforeEach(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });

  /** English media copy → its Chinese (same key), to translate the English props a section would have built. */
  const translations = new Map<string, string>();
  (function collect(en: unknown, zh: unknown) {
    if (typeof en === "string" && typeof zh === "string") translations.set(en, zh);
    else if (en && typeof en === "object") for (const [key, child] of Object.entries(en)) collect(child, (zh as Record<string, unknown>)[key]);
  })(EN.m.media, ZH.m.media);
  const translate = (text: string | null) => (text === null ? null : (translations.get(text) ?? text));

  const scenes = sampleEpisodeScript(3).scenes;
  const zhSceneLabel = (number: number) => shotLabels.sceneLabel(scenes.find((scene) => scene.number === number)!, ZH);

  /** The element as the Chinese page renders it. */
  function zhElement(element: ReactElement): ReactElement {
    const props = element.props as Record<string, unknown>;
    switch (element.type) {
      case CharacterReferences:
      case VideoShots:
      case ProjectMedia:
      case SimulatedBanner:
        return cloneElement(element as ReactElement<{ i18n?: unknown }>, { i18n: ZH });
      case ShotCard:
        return cloneElement(element as ReactElement<ShotCardProps>, {
          title: shotLabels.shotTitle(1, ZH),
          sceneLabel: zhSceneLabel(1),
          characters: (props.characters as ShotCardProps["characters"]).map((character) => ({ ...character, name: translate(character.name)! })),
        });
      case AddShotForm:
        return cloneElement(element as ReactElement<AddShotFormProps>, {
          scenes: (props.scenes as AddShotFormProps["scenes"]).map((scene) => ({
            ...scene,
            label: zhSceneLabel(scene.number),
            cast: scene.cast.map((member) => ({ ...member, reason: translate(member.reason) })),
          })),
        });
      case ProjectMediaCancel: {
        const label = String(props.label);
        const zhLabel = label.startsWith("of a reference image of ")
          ? fill(ZH.m.media.project.cancelReference, { name: label.replace("of a reference image of ", "") })
          : fill(ZH.m.media.project.cancelClip, { shot: projectLabels.shotTitles([{ shot: { sceneNumber: 1 } }], ZH)[0] });
        return cloneElement(element as ReactElement<{ label: string }>, { label: zhLabel });
      }
      default:
        return element;
    }
  }

  /** The fixtures' own text and the server's (phase 3) messages: allowed to stay English. */
  const ALLOWED: string[] = (() => {
    const failures = [...FAILURE_CODES, "CANCELLED"].flatMap((code) => [true, false].map((refunded) => describeMediaFailure(code, { refunded })));
    const script = sampleEpisodeScript(3);
    const scriptText = script.scenes.flatMap((scene) => [scene.location, scene.visualDirection, ...scene.lines.map((line) => line.text), ...scene.characters]);
    return [
      ...failures,
      ...Object.values(MEDIA_ERROR_MESSAGES),
      // Field errors (lib/validation, phase 3).
      "Keep the appearance under 600 characters.",
      "Keep the wardrobe under 400 characters.",
      "Keep the consistent traits under 400 characters.",
      "Keep the prompt under 2,000 characters.",
      "Choose a clip length.",
      "Choose whether the clip has sound.",
      "Choose a scene.",
      `Choose at most ${MEDIA_LIMITS.maxCharactersPerShot} characters.`,
      ...scriptText,
      ...["Mara Quinn", "Elias Venn", "Juno Park", "Captain Rhee", "Elder Wynn", "Old Tom", "Mara", "Jonah", "Wynn", "Ines", "Odo", "Pia"],
      ...CHARACTER_ROLES.map((_, index) => `Character ${index + 1}`),
      "Tall, grey eyes, weathered hands, a scar on the chin",
      "Tall, grey eyes, weathered hands",
      "Short, dark hair, freckles",
      "Oilskin coat",
      "Broad, shaved head",
      "A gold tooth",
      "Silver ring",
      "A scar over the left brow",
      "Wide shot: Elias waits at the top of the stairs.",
      "The archive at dawn, dust in the light.",
      "Wide shot of the archive, at night.",
      "The Ledger",
      "Second",
      // The overview's shot prompts (projectShot).
      ...[SHOT1, SHOT2, SHOT3, "5c4", "5c5", "5c6"].map((id) => `Prompt of ${id.slice(-3)}`),
    ];
  })();

  /** Accessible names and alt texts, which visibleText() leaves out. */
  const attributeText = (html: string) =>
    [...html.matchAll(/ (?:aria-label|alt|title|placeholder)="([^"]*)"/g)].map((match) => visibleText(match[1])).join(" \n ");

  function renderZh(testCase: RenderCase): string {
    const html = withHooks(testCase.hooks?.(), () => renderHtml(zhElement(testCase.element()), "zh-CN"));
    return testCase.strip ? removeMarked(html, testCase.strip) : html;
  }

  it.each(COMPONENT_CASES)("$name", (testCase) => {
    const html = renderZh(testCase);
    const text = visibleText(html);
    // A form without scenes renders nothing at all.
    if (html !== "") expect(text, "renders Chinese").toMatch(CJK);
    expect(text, "names are quoted once").not.toContain("「「");
    expect(englishLeaks(text, ALLOWED), "English copy in the text").toEqual([]);
    expect(englishLeaks(attributeText(html), ALLOWED), "English copy in accessible names").toEqual([]);
    const heading = /<h2[^>]*>([\s\S]*?)<\/h2>/.exec(html);
    if (heading) expect(visibleText(heading[1]), "the section heading is Chinese").toMatch(CJK);
  });

  it.each(LOOK_CASES)("$name (R-15 looks)", (testCase) => {
    const html = withHooks(testCase.hooks?.(), () => renderHtml(testCase.element(ZH), "zh-CN"));
    const text = visibleText(html);
    const allowed = [
      ...ALLOWED,
      ...Object.values(MARA_LOOK),
      ...Object.values(JONAH_LOOK),
      ...["TIMEOUT", "REFUSED", "INTERRUPTED", "CREDITS_FAILED"].map((code) => describeLookFailure(code)),
    ];
    expect(text, "renders Chinese").toMatch(CJK);
    expect(text, "names are quoted once").not.toContain("「「");
    expect(englishLeaks(text, allowed), "English copy in the text").toEqual([]);
    expect(englishLeaks(attributeText(html), allowed), "English copy in accessible names").toEqual([]);
  });

  it("look helpers and the looks' toasts speak Chinese", async () => {
    const values: string[] = [];
    const add = (value: unknown) => {
      if (typeof value === "string") values.push(value);
      else if (value && typeof value === "object") Object.values(value).forEach(add);
    };
    const outputs = lookLabelsOutputs(ZH);
    add({ ...outputs, gate: { ...outputs.gate, blocked: null } });
    const failures = ["TIMEOUT", "REFUSED", "INTERRUPTED", "CREDITS_FAILED", "SOMETHING_ELSE"].map((code) => describeLookFailure(code));
    for (const value of values) {
      expect(value, "Chinese").toMatch(CJK);
      expect(englishLeaks(value, [...failures, "Mara", "Jonah"]), value).toEqual([]);
    }
    for (const [name, scenario] of LOOK_TOAST_CASES) {
      const { toasts } = await toastsOf(() => scenario("zh-CN"));
      expect(toasts.length, name).toBe(1);
      const [, message] = toasts[0];
      // The server's refusal stays as it arrives (phase 3 translates it); everything else is the dictionary's Chinese.
      if (message !== "The server's message.") expect(String(message), name).toMatch(CJK);
    }
  });

  it.each(LOCATION_CASES)("$name (R-15 locations)", (testCase) => {
    const html = withHooks(testCase.hooks?.(), () => renderHtml(testCase.element(ZH), "zh-CN"));
    const text = visibleText(html);
    const allowed = [
      ...ALLOWED,
      ...[ARCHIVE, QUAY].flatMap((location) => [location.name, location.description, location.dayNotes, location.nightNotes]),
      ...LOCATION_SCENES.flatMap((scene) => [scene.location, scene.earlier?.location ?? ""]),
      "Empty lot",
      "Only the green lamps, and rain on the windows.",
      "A cold stone room.",
      ...["TIMEOUT", "SAVE_FAILED", "CREDITS_FAILED"].map((code) => describeLocationFailure(code)),
    ].filter(Boolean);
    expect(text, "renders Chinese").toMatch(CJK);
    expect(text, "names are quoted once").not.toContain("「「");
    expect(englishLeaks(text, allowed), "English copy in the text").toEqual([]);
    expect(englishLeaks(attributeText(html), allowed), "English copy in accessible names").toEqual([]);
  });

  it("location helpers and the locations' toasts speak Chinese", async () => {
    const values: string[] = [];
    const add = (value: unknown) => {
      if (typeof value === "string") values.push(value);
      else if (value && typeof value === "object") Object.values(value).forEach(add);
    };
    // Ids, location names (data) and a time of day the app doesn't know (shown as stored) aren't copy.
    const { moveTarget, mergeTargets, moveOptions, gate, looksBlockedReason, sceneDetail, ...outputs } = locationLabelsOutputs(ZH);
    expect(moveTarget).toEqual([LOC_A, null]);
    expect(mergeTargets).toEqual([{ value: LOC_B, label: "Harbor quay" }]);
    expect(moveOptions.noLocation.map((option) => option.value)).toEqual([LOC_A, LOC_B]);
    add(outputs);
    add({ ...gate, blocked: null });
    add({ ...looksBlockedReason, page: null });
    add([sceneDetail.current, sceneDetail.earlier]);
    add([moveOptions.underArchive.at(-1)?.label, moveOptions.unmapped.at(-1)?.label, moveOptions.noLocations.at(-1)?.label]);
    const failures = ["TIMEOUT", "REFUSED", "INVALID_OUTPUT", "SAVE_FAILED", "INTERRUPTED", "SOMETHING_ELSE"].map((code) => describeLocationFailure(code));
    for (const value of values) {
      expect(value, "Chinese").toMatch(CJK);
      expect(englishLeaks(value, [...failures, "Town archive", "The town archive", "Harbor quay"]), value).toEqual([]);
    }
    for (const [name, scenario] of LOCATION_TOAST_CASES) {
      const { toasts } = await toastsOf(async () => void (await scenario("zh-CN")));
      expect(toasts.length, name).toBe(1);
      const [, message] = toasts[0];
      // The server's refusal stays as it arrives (phase 3 translates it); everything else is the dictionary's Chinese.
      if (message !== "The server's message.") expect(String(message), name).toMatch(CJK);
    }
  });

  it("label helpers speak Chinese", () => {
    const strings: string[] = [];
    const add = (...values: unknown[]) => {
      for (const value of values) {
        if (typeof value === "string") strings.push(value);
        else if (Array.isArray(value)) add(...value);
        else if (value && typeof value === "object") add(...Object.values(value));
      }
    };
    const base = { name: "Mara", saved: { appearance: "Tall" }, dirty: false, job: null, generationsUsed: 0, balance: 100, cost: 10 };
    for (const status of JOB_STATUSES) {
      add(labels.jobStatusCopy(jobOf(status, { errorCode: "TIMEOUT" }), ZH)?.title);
      for (const kind of ["keyframe", "video_clip"] as const) {
        for (const sent of [null, SENT]) {
          const copy = shotLabels.shotJobStatusCopy(shotJobOf(kind, status, { submittedAt: sent }), kind, "kling", ZH);
          if (copy) add(copy.title, copy.noCancel, copy.tone === "progress" ? copy.description : null);
        }
        for (const live of [true, false]) add(projectLabels.shotJobOverview(projectShotJob(kind, status), kind, live, ZH)?.title);
      }
      const overview = projectLabels.characterJobOverview(projectCharacterJob(status), false, ZH);
      if (overview) add(overview.title, overview.detail);
    }
    add(
      labels.jobStatusCopy(jobOf("queued"), ZH)?.description,
      labels.jobStatusCopy(jobOf("running"), ZH)?.description,
      labels.cancelHint(ZH),
      labels.generateState({ ...base, saved: null }, ZH).reason,
      labels.generateState({ ...base, dirty: true }, ZH).reason,
      labels.generateState({ ...base, job: jobOf("running") }, ZH).reason,
      labels.generateState({ ...base, generationsUsed: MEDIA_LIMITS.regenerationsPerSubject }, ZH).reason,
      shotLabels.clipPriceSummary(ZH),
      shotLabels.shotCancelHint(ZH),
      shotLabels.audioLabel("native", ZH),
      shotLabels.audioLabel("off", ZH),
      shotLabels.audioInline("native", ZH),
      shotLabels.durationLabel(5, ZH),
      shotLabels.measuredDuration(5_040, ZH),
      shotLabels.sceneNumberLabel(2, ZH),
      shotLabels.shotTitle(2, ZH),
      shotLabels.noCancelCopy("kling", ZH),
      shotLabels.noCancelCopy("simulated", ZH),
      shotLabels.sceneCast(["Mara Quinn", "Elias Venn", "Juno Park"], castMedia(), ZH).map((member) => member.reason),
      shotLabels.sceneCast(["Mara Quinn"], null, ZH).map((member) => member.reason),
      shotLabels.shotScenes(sampleEpisodeScript(3), castMedia(), ZH).map((scene) => scene.label),
      shotLabels.keyframeGenerateState({ dirty: true, missingReferences: [], job: null, used: 0, balance: 100, cost: 10 }, ZH).reason,
      shotLabels.keyframeGenerateState({ dirty: false, missingReferences: ["Mara", "Jonah"], job: null, used: 0, balance: 100, cost: 10 }, ZH).reason,
      shotLabels.keyframeGenerateState({ dirty: false, missingReferences: [], job: shotJobOf("keyframe", "queued"), used: 0, balance: 100, cost: 10 }, ZH)
        .reason,
      shotLabels.keyframeGenerateState({ dirty: false, missingReferences: [], job: null, used: MEDIA_LIMITS.regenerationsPerSubject, balance: 100, cost: 10 }, ZH)
        .reason,
      ...(
        [
          { dirty: true, keyframeApproved: true, job: null, used: 0, cost: 100 },
          { dirty: false, keyframeApproved: false, job: null, used: 0, cost: 100 },
          { dirty: false, keyframeApproved: true, job: shotJobOf("video_clip", "queued"), used: 0, cost: 100 },
          { dirty: false, keyframeApproved: true, job: null, used: MEDIA_LIMITS.regenerationsPerSubject, cost: 100 },
          { dirty: false, keyframeApproved: true, job: null, used: 0, cost: null },
        ] as const
      ).map((input) => shotLabels.clipGenerateState({ ...input, balance: 1000 }, ZH).reason),
      projectLabels.readOnlyCopy(ZH),
      projectLabels.shotsReadOnlyCopy(ZH),
      projectLabels.cancelHintCopy(ZH),
      FAILURE_CODES.flatMap((code) => [true, false].map((refunded) => projectLabels.refundNote(code, refunded, ZH))),
      [null, 3].flatMap((versionNumber) => [true, false].map((current) => projectLabels.shotGroupLabel({ episodeNumber: 4, versionNumber, current }, ZH))),
      projectLabels.shotTitles([1, 1, 3].map((sceneNumber) => ({ shot: { sceneNumber } })), ZH),
      projectLabels.totalsList({ characters: 3, locations: 0, referencesApproved: 1, shots: 12, clipsReady: 2, jobsRunning: 2, jobsFailed: 4, jobsRefunded: 3 }, ZH).map(
        (item) => item.label,
      ),
      projectLabels.limitNotes({ limited: { stories: true, characters: true, locations: false, shots: true, details: true }, bounds: { storyScan: 50, stories: 5, characters: 40, locations: 40, shots: 60 } }, ZH),
    );
    expect(strings.length).toBeGreaterThan(100);
    for (const value of strings) {
      expect(value, "Chinese").toMatch(CJK);
      expect(englishLeaks(value, ALLOWED), value).toEqual([]);
    }
    // Names stay as they are; lists use Chinese separators.
    expect(shotLabels.listNames(["Mara", "Jonah", "Wynn"], ZH)).toBe("Mara、Jonah和Wynn");
    expect(labels.quotedName("Mara", ZH)).toBe("「Mara」");
    expect(labels.creditsLabel(1_000, ZH)).toBe("1,000 积分");
    // The prompt a shot starts from is the script's text, in whatever language it is written.
    expect(shotLabels.shotScenes(sampleEpisodeScript(1), null, ZH)[0].promptDraft).toBe(shotLabels.shotPromptDraft(sampleEpisodeScript(1).scenes[0]));
  });

  it("toasts and the client's own messages are Chinese", async () => {
    const mountZh = (element: ReactElement) => {
      mocks.actionFns = [];
      mocks.buttons = [];
      renderHtml(zhElement(element), "zh-CN");
      return { save: mocks.actionFns[0], buttons: [...mocks.buttons] };
    };
    const media = ZH.m.media;
    const cases: [() => Promise<unknown> | void, [string, unknown][]][] = [
      [
        () => {
          vi.mocked(actions.saveCharacterProfileAction).mockRejectedValueOnce(dropped());
          return mountZh(cardEl(mara())).save({ status: "idle" }, new FormData());
        },
        [["error", media.references.saveConnectionError]],
      ],
      [
        () => {
          vi.mocked(actions.saveCharacterProfileAction).mockResolvedValueOnce({ status: "success", saved: savedProfile });
          return mountZh(cardEl(mara())).save({ status: "idle" }, new FormData());
        },
        [["success", media.references.saved]],
      ],
      [
        () => {
          vi.mocked(actions.startCharacterReferenceAction).mockRejectedValueOnce(dropped());
          click(mountZh(cardEl(mara())).buttons, (props) => props["data-card-focus"] === "generate");
        },
        [["error", media.shared.startConnectionError]],
      ],
      [
        () => {
          vi.mocked(actions.updateShotAction).mockResolvedValueOnce({ status: "success", saved: savedShot });
          return mountZh(shotCardEl(shotEntry())).save({ status: "idle" }, new FormData());
        },
        [["success", media.shotCard.saved]],
      ],
      [
        () => {
          vi.mocked(actions.removeShotAction).mockRejectedValueOnce(dropped());
          click(mountZh(shotCardEl(shotEntry())).buttons, (props) => props["data-shot-focus"] === "remove");
        },
        [["error", media.shared.connectionError]],
      ],
      [
        () => {
          vi.mocked(actions.createShotAction).mockResolvedValueOnce({ status: "success", created: { shotId: SHOT1, sceneNumber: 1 } });
          return mountZh(addShotEl()).save({ status: "idle" }, new FormData());
        },
        [["success", media.addShot.added]],
      ],
      [
        () => {
          vi.mocked(actions.createShotAction).mockRejectedValueOnce(dropped());
          return mountZh(addShotEl()).save({ status: "idle" }, new FormData());
        },
        [["error", media.addShot.connectionError]],
      ],
      [
        () => {
          vi.mocked(actions.cancelMediaJobAction).mockResolvedValueOnce({ status: "ok", message: "Generation cancelled. Its refund is shown below." });
          click(
            mountZh(createElement(ProjectMediaCancel, { jobId: JOB, label: "of a reference image of Mara", focusId: "x" })).buttons,
            (props) => typeof props.onClick === "function",
          );
        },
        [["success", media.project.cancelled]],
      ],
    ];
    for (const [scenario, expected] of cases) {
      const { toasts } = await toastsOf(scenario);
      expect(toasts).toEqual(expected);
      for (const [, message] of toasts) expect(String(message)).toMatch(CJK);
    }
  });
});
