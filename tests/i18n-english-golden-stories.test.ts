import { cloneElement, createElement, Fragment, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { EpisodeOutline, StoryBible, StoryCharacter, StoryContent } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { StoryOperation } from "@/lib/config/stories";
import type { EpisodeSummary } from "@/lib/db/episodes";
import type { CharacterMedia } from "@/lib/db/media";
import type { Project } from "@/lib/db/projects";
import type { StoryDetail, StoryPage as StoryListPage, StorySummary, StoryVersionDetail, StoryVersionSummary } from "@/lib/db/stories";
import type { FormState } from "@/lib/forms";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { describeStoryFailure } from "@/lib/stories/errors";
import { describeLocationFailure, describeLookFailure } from "@/lib/visual-bible/errors";
import { groupLocationScenes, summarizeLocationScenes } from "@/lib/visual-bible/locations";
import type { FailedLookRun, LocationScene, LookDraft, StoryLocation, StoryLocations, StoryLookDrafts } from "@/lib/visual-bible/types";
import { sampleCharacter, sampleEpisodeOutline, sampleStoryBible } from "@/tests/support/fake-ai";

import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "./support/i18n-golden";

/*
 * Golden English renders of the Story Generator (review item R-14, phase 2):
 * the stories list, "New story" and story pages in every state, their
 * loading and not-found pages, metadata, every component of
 * components/stories and the copy its label helpers return. Captured from
 * the code BEFORE the phase 2 migration (fingerprints "en-app/stories/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff)
 * and never regenerated during it (tests/support/i18n-golden.ts).
 *
 * Overlays render inline through the pass-through dialog and select mocks
 * below, so dialog titles, descriptions, forms and select options are part
 * of the HTML. States that only follow a submission or a timer come from the
 * hook stubs: useActionState answers a queued state, useTransition a pending
 * flag, and useState takes queued initial values (each entry names the
 * initial value it replaces — the stub throws when a component asks for a
 * different one, i.e. its hook order changed; then fix the queue, never the
 * goldens). Messages that exist only in event handlers (toasts, connection
 * errors, "Load more" announcements) are captured by calling the handlers
 * the components hand to React. Keep these mocks as they are: the
 * migration's comparison runs with the same ones.
 */

const AREA = "stories";

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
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
  getAvailability: vi.fn(),
  settleMedia: vi.fn(),
  getMediaService: vi.fn(),
  listStoryCharacterMedia: vi.fn(),
  createStoryAction: vi.fn(),
  generateStoryAction: vi.fn(),
  updateStoryBriefAction: vi.fn(),
  restoreStoryVersionAction: vi.fn(),
  loadMoreStories: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() },
  /** Every toast shown, in order: [kind, message]. */
  toasts: [] as [string, unknown][],
  /** Queued answers for the next useActionState calls (none: the real hook). */
  actionStates: [] as { state: unknown; pending: boolean }[],
  /** Every action handed to useActionState, in render order. */
  actions: [] as ((previous: never, formData: FormData) => Promise<unknown>)[],
  /** What useTransition answers as "pending". */
  transitionPending: false,
  /** Work started through a startTransition, to await. */
  transitions: [] as Promise<unknown>[],
  /** Queued initial values for the next useState calls: `initial` is the one the component asks for. */
  stateOverrides: [] as { initial: unknown; value: unknown }[],
  /** Every value handed to a useState setter. */
  stateUpdates: [] as unknown[],
  /** Props of every Button rendered (their click handlers). */
  buttons: [] as Record<string, unknown>[],
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { isDeepStrictEqual } = await import("node:util");
  return {
    ...actual,
    useActionState: ((action: (previous: never, formData: FormData) => Promise<unknown>, initial: unknown, permalink?: string) => {
      mocks.actions.push(action);
      const override = mocks.actionStates.shift();
      if (override) return [override.state, () => undefined, override.pending];
      return actual.useActionState(action as never, initial as never, permalink);
    }) as unknown as typeof actual.useActionState,
    useTransition: (() => [
      mocks.transitionPending,
      (callback: () => unknown) => {
        mocks.transitions.push(Promise.resolve().then(callback));
      },
    ]) as unknown as typeof actual.useTransition,
    useState: ((initial: unknown) => {
      let start = initial;
      const override = mocks.stateOverrides[0];
      if (override) {
        const asked = typeof initial === "function" ? (initial as () => unknown)() : initial;
        if (!isDeepStrictEqual(asked, override.initial)) {
          throw new Error(
            `useState stub: expected a component to ask for ${JSON.stringify(override.initial)}, got ${JSON.stringify(asked)} — the hook order changed; update the queue (never the goldens).`,
          );
        }
        mocks.stateOverrides.shift();
        start = override.value;
      }
      const [value, setValue] = actual.useState(start);
      return [
        value,
        (next: unknown) => {
          mocks.stateUpdates.push(next);
          setValue(next as never);
        },
      ];
    }) as unknown as typeof actual.useState,
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => mocks.router,
  usePathname: () => "/dashboard/stories",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT", url });
  },
  unstable_rethrow: (error: unknown) => {
    if ((error as { digest?: string } | null)?.digest === "NEXT_REDIRECT") throw error;
  },
}));
vi.mock("sonner", () => ({
  toast: {
    success: (message: unknown) => mocks.toasts.push(["success", message]),
    error: (message: unknown) => mocks.toasts.push(["error", message]),
    info: (message: unknown) => mocks.toasts.push(["info", message]),
    warning: (message: unknown) => mocks.toasts.push(["warning", message]),
    message: (message: unknown) => mocks.toasts.push(["message", message]),
  },
}));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: "00000000-0000-4000-8000-000000000001", email: "writer@example.com" } })),
}));
vi.mock("@/lib/stories/actions", () => ({
  createStoryAction: mocks.createStoryAction,
  generateStoryAction: mocks.generateStoryAction,
  updateStoryBriefAction: mocks.updateStoryBriefAction,
  restoreStoryVersionAction: mocks.restoreStoryVersionAction,
  loadMoreStories: mocks.loadMoreStories,
}));
vi.mock("@/lib/stories/service", () => ({ getStoryService: () => ({ settleUnfinished: mocks.settleUnfinished }) }));
vi.mock("@/lib/media/service", () => ({ getMediaService: mocks.getMediaService }));
vi.mock("@/lib/db/media", () => ({ listStoryCharacterMedia: mocks.listStoryCharacterMedia, listStoryLocationMedia: async () => new Map() }));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
  refreshMediaAction: vi.fn(),
}));
vi.mock("@/lib/ai/config", () => ({ isAIConfigured: mocks.isAIConfigured }));
// R-15: the cast's drafted looks, read where the references are (none unless a case says otherwise; reset below).
const looks = vi.hoisted(() => {
  const none = () => ({ drafts: {}, skipped: {}, processing: null, lastFailure: null });
  return {
    none,
    getStoryLookDrafts: vi.fn(async (): Promise<unknown> => none()),
    draftCastLooksAction: vi.fn(),
    redraftCharacterLookAction: vi.fn(),
  };
});
// R-15 phase 2: the story's locations, read with the references (none unless a case says otherwise; reset below).
const places = vi.hoisted(() => {
  const none = () => ({
    locations: [],
    noLocation: [],
    notMapped: [],
    summary: { scenes: 0, mapped: 0, carried: 0, noLocation: 0, outdated: 0, notMapped: 0, unmapped: 0 },
    processing: null,
    lastFailure: null,
  });
  return {
    none,
    getStoryLocations: vi.fn(async (): Promise<unknown> => none()),
    extractLocationsAction: vi.fn(),
    createLocationAction: vi.fn(),
    updateLocationAction: vi.fn(),
    moveSceneAction: vi.fn(),
    mergeLocationsAction: vi.fn(),
    removeLocationAction: vi.fn(),
  };
});
vi.mock("@/lib/db/visual-bible", () => ({ getStoryLookDrafts: looks.getStoryLookDrafts, getStoryLocations: places.getStoryLocations }));
vi.mock("@/lib/visual-bible/actions", () => ({
  draftCastLooksAction: looks.draftCastLooksAction,
  redraftCharacterLookAction: looks.redraftCharacterLookAction,
  extractLocationsAction: places.extractLocationsAction,
  createLocationAction: places.createLocationAction,
  updateLocationAction: places.updateLocationAction,
  moveSceneAction: places.moveSceneAction,
  mergeLocationsAction: places.mergeLocationsAction,
  removeLocationAction: places.removeLocationAction,
}));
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
// Request ids are only made when submitting; fixed so nothing random can reach a render.
vi.mock("@/components/stories/request-id", () => ({ newRequestId: () => "00000000-0000-4000-8000-000000000999" }));
// The real button, with its props recorded (their click handlers run the toasts below).
vi.mock("@/components/ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/button")>();
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      mocks.buttons.push(props as Record<string, unknown>);
      return actual.Button(props);
    },
  };
});
// Dialog contents rendered inline: the real content only mounts when opened.
vi.mock("@/components/ui/dialog", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const tag = (name: string, slot: string) => {
    const Tag = ({ children, className }: { children?: ReactNode; className?: string }) =>
      createElement(name, { "data-slot": slot, className }, children);
    Tag.displayName = slot;
    return Tag;
  };
  return {
    Dialog: passThrough,
    DialogTrigger: passThrough,
    DialogClose: passThrough,
    DialogPortal: passThrough,
    DialogOverlay: () => null,
    DialogContent: tag("div", "dialog-content"),
    DialogHeader: tag("div", "dialog-header"),
    DialogFooter: tag("div", "dialog-footer"),
    DialogTitle: tag("h2", "dialog-title"),
    DialogDescription: tag("p", "dialog-description"),
  };
});
// Select options rendered inline (with the selected value): the real list only mounts when opened.
vi.mock("@/components/ui/select", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  return {
    Select: ({ children, value, disabled }: { children?: ReactNode; value?: string; disabled?: boolean }) =>
      createElement("div", { "data-slot": "select", "data-value": value, "data-disabled": disabled ? "" : undefined }, children),
    SelectTrigger: ({
      children,
      id,
      className,
      "aria-invalid": invalid,
      "aria-describedby": describedBy,
    }: {
      children?: ReactNode;
      id?: string;
      className?: string;
      "aria-invalid"?: boolean;
      "aria-describedby"?: string;
    }) =>
      createElement(
        "button",
        { type: "button", role: "combobox", id, className, "aria-invalid": invalid, "aria-describedby": describedBy },
        children,
      ),
    SelectValue: () => null,
    SelectContent: ({ children }: { children?: ReactNode }) => createElement("div", { role: "listbox" }, children),
    SelectItem: ({ children, value }: { children?: ReactNode; value: string }) =>
      createElement("div", { role: "option", "data-value": value }, children),
    SelectGroup: passThrough,
    SelectLabel: passThrough,
    SelectSeparator: () => null,
    SelectScrollUpButton: () => null,
    SelectScrollDownButton: () => null,
  };
});

import StoryNotFound, * as storyNotFoundModule from "@/app/(app)/dashboard/stories/[id]/not-found";
import StoryLoading, * as storyLoadingModule from "@/app/(app)/dashboard/stories/[id]/loading";
import StoryPage, * as storyPageModule from "@/app/(app)/dashboard/stories/[id]/page";
import StoriesLoading, * as storiesLoadingModule from "@/app/(app)/dashboard/stories/loading";
import NewStoryLoading, * as newStoryLoadingModule from "@/app/(app)/dashboard/stories/new/loading";
import NewStoryPage, * as newStoryPageModule from "@/app/(app)/dashboard/stories/new/page";
import StoriesPage, * as storiesPageModule from "@/app/(app)/dashboard/stories/page";
import {
  BRIEF_FIELD_ORDER,
  EMPTY_BRIEF,
  briefFieldId,
  briefValues,
  checkBrief,
  withCurrentOption,
  type StoryBriefValues,
} from "@/components/stories/brief-values";
import { EditBriefDialog } from "@/components/stories/edit-brief-dialog";
import { EpisodeScriptList, scriptsOutsideOutline, type ListedEpisodeScript } from "@/components/stories/episode-script-list";
import { FailedGeneration } from "@/components/stories/failed-generation";
import { GenerateDialog, InsufficientCreditsAlert, StoryGenerationProvider } from "@/components/stories/generate-dialog";
import { GenerationProcessing } from "@/components/stories/generation-processing";
import {
  CHARACTER_ROLE_LABELS,
  OPERATION_NOUNS,
  characterRoleLabel,
  creditsLabel,
  generatingLabel,
  operationNouns,
  generationCreditOutcome,
  outlineGenerationDescription,
  retryCopy,
  storyGenerationDescription,
  storyStateLabel,
  versionChangeLabel,
  type StoryState,
} from "@/components/stories/labels";
import { NewStoryForm } from "@/components/stories/new-story-form";
import { RestoreVersionButton } from "@/components/stories/restore-version-button";
import { StoryBriefCard } from "@/components/stories/story-brief-card";
import { StoryBriefFields } from "@/components/stories/story-brief-fields";
import { STORY_SECTIONS, StoryContentView, storySections } from "@/components/stories/story-content";
import { StoryList } from "@/components/stories/story-list";
import { StoryStatusBadge } from "@/components/stories/story-status-badge";
import { VersionHistory } from "@/components/stories/version-history";

// ------------------------------------------------------------------ fixtures (tests/story-pages.test.ts)

const STORY_ID = "00000000-0000-4000-8000-0000000000a1";
const V1 = "00000000-0000-4000-8000-0000000000b1";
const V2 = "00000000-0000-4000-8000-0000000000b2";
const V3 = "00000000-0000-4000-8000-0000000000b3";
const FAILED = "00000000-0000-4000-8000-0000000000f1";
const RUNNING = "00000000-0000-4000-8000-0000000000e1";
const UPDATED = "2026-10-05T10:00:00.000Z";
const NAMES = ["Mara Quinn", "Elias Venn", "Juno Park"];
const ERROR_CODES = [
  "REFUSED",
  "OUTPUT_TOO_LONG",
  "INVALID_OUTPUT",
  "TIMEOUT",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "NOT_CONFIGURED",
  "INTERRUPTED",
  "SOMETHING_ELSE",
  null,
];

const UPGRADE: CreditTopUpPath = { kind: "upgrade" };
const CREDIT_PATHS: [string, CreditTopUpPath][] = [
  ["upgrade", UPGRADE],
  ["manage", { kind: "manage" }],
  ["renewal-date", { kind: "renewal", planId: "studio", on: "2026-11-01T00:00:00.000Z" }],
  ["renewal-next", { kind: "renewal", planId: "studio", on: null }],
  ["unavailable", { kind: "unavailable" }],
];

const PROJECT: Project = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "Harbor Lights",
  description: null,
  genre: "mystery",
  status: "in_progress",
  createdAt: "2026-09-20T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
};
const PROJECT_2: Project = { ...PROJECT, id: "00000000-0000-4000-8000-0000000000c2", name: "Night Market", genre: null };

function analysis(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    projectId: null,
    sourceKind: "pasted",
    genre: "revenge",
    sourcePreview: "A disowned heiress returns",
    sourceChars: 2400,
    status: "completed",
    creditsCharged: 10,
    creditsRefunded: false,
    createdAt: "2026-09-28T10:00:00.000Z",
    ...extra,
  };
}
const ANALYSIS = analysis("00000000-0000-4000-8000-0000000000d1", "Revenge of the Heiress", { projectId: PROJECT.id });
const ANALYSIS_2 = analysis("00000000-0000-4000-8000-0000000000d2", "The CEO's Secret Twin", { genre: "romance" });

function story(extra: Partial<StoryDetail> = {}): StoryDetail {
  return {
    id: STORY_ID,
    title: "The Lighthouse Ledger",
    premisePreview: "Mara returns home",
    genre: "mystery",
    platform: "tiktok",
    episodeCount: 3,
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

const FULL_BRIEF = {
  tone: "Tense, bittersweet",
  targetAudience: "Women 25–40 who love family secrets",
  platform: "youtube_shorts",
  episodeLengthSeconds: 120,
} satisfies Partial<StoryDetail>;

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
    creditsCharged: 15,
    creditsRefunded: false,
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
    completedAt: "2026-10-02T10:00:00.000Z",
    ...extra,
  };
}

/** A failed attempt after the story's last change (still unresolved). */
function failure(kind: StoryOperation, target: number | null, extra: Partial<StoryVersionSummary> = {}): StoryVersionSummary {
  return version(FAILED, {
    kind,
    target,
    versionNumber: null,
    baseVersionId: V1,
    status: "failed",
    errorCode: "TIMEOUT",
    direction: "Faster pacing.",
    creditsCharged: kind === "outline" ? 20 : kind === "story" ? 15 : 5,
    creditsRefunded: true,
    createdAt: "2026-10-06T09:59:00.000Z",
    updatedAt: "2026-10-06T10:00:00.000Z",
    completedAt: null,
    ...extra,
  });
}

/** A generation still running. */
function running(kind: StoryOperation, target: number | null, extra: Partial<StoryVersionSummary> = {}): StoryVersionSummary {
  return version(RUNNING, {
    kind,
    target,
    versionNumber: null,
    baseVersionId: V1,
    status: "processing",
    direction: "Raise the stakes.",
    creditsCharged: kind === "outline" ? 20 : kind === "story" ? 15 : 5,
    createdAt: "2026-10-13T11:59:00.000Z",
    updatedAt: "2026-10-13T11:59:00.000Z",
    completedAt: null,
    ...extra,
  });
}

const EXTRA_CAST = [
  ["Theo Marsh", "love_interest"],
  ["Ivy Venn", "rival"],
  ["Ruth Quinn", "family"],
  ["Captain Hale", "mentor"],
  ["The Ferryman", "other"],
] as const;

/** Every section and list filled, one character of every role. */
function fullBible(): StoryBible {
  const bible = sampleStoryBible();
  const extra: StoryCharacter[] = EXTRA_CAST.map(([name, role], index) => ({
    ...sampleCharacter(name),
    role,
    relationships: index === EXTRA_CAST.length - 1 ? [] : [{ name: "Mara Quinn", relationship: `${name} has known Mara since school.` }],
  }));
  return {
    ...bible,
    characters: [...bible.characters, ...extra],
    world: {
      ...bible.world,
      rules: [...bible.world.rules, "The light must burn every night of the season."],
      context: "The cannery closed last winter; half the town works for Elias now.",
    },
    arc: {
      ...bible.arc,
      turningPoints: [...bible.arc.turningPoints, "The auction date moves up a week."],
      unresolvedThreads: [...bible.arc.unresolvedThreads, "What did Juno's mother know?"],
    },
  };
}

/** Every optional part empty: no relationships, rules, context or unresolved threads. */
function sparseBible(): StoryBible {
  const bible = sampleStoryBible();
  return {
    ...bible,
    characters: bible.characters.map((character) => ({ ...character, relationships: [] })),
    world: { ...bible.world, rules: [], context: null },
    arc: { ...bible.arc, unresolvedThreads: [] },
  };
}

/** Episode 2 has a turning point, episode 3 no reveal and no major events. */
function fullOutline(count: number): EpisodeOutline {
  return {
    episodes: sampleEpisodeOutline(count).episodes.map((episode) =>
      episode.number === 2
        ? { ...episode, turningPoint: "Juno's seal is on the forged page." }
        : episode.number === 3
          ? { ...episode, reveal: null, majorEvents: [] }
          : episode,
    ),
  };
}

const withOutline = (count = 3): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });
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

const draft = (extra: Partial<StoryDetail> = {}) => story({ currentVersionId: null, hasVersion: false, ...extra });

function mediaEntry(name: string, extra: Partial<CharacterMedia> = {}): CharacterMedia {
  return {
    profile: {
      id: "00000000-0000-4000-8000-0000000000c9",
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

const MEDIA_GEMINI = { available: true, imageProvider: "gemini", video: { available: false, reason: "no_video_access" } };
const MEDIA_SIMULATED = { available: true, imageProvider: "simulated", video: { available: true, provider: "simulated" } };

function summary(index: number, extra: Partial<StorySummary> = {}): StorySummary {
  return {
    id: `00000000-0000-4000-8000-0000000003${String(index).padStart(2, "0")}`,
    title: `Story ${index}`,
    premisePreview: "A ferry captain finds a stowaway who knows how the crossing ends.",
    genre: "thriller",
    platform: "tiktok",
    episodeCount: 10,
    projectId: null,
    hasVersion: true,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-10-06T10:00:00.000Z",
    ...extra,
  };
}

const STORY_ITEMS: StorySummary[] = [
  summary(1, { title: "The Lighthouse Ledger", projectId: PROJECT.id, genre: "mystery" }),
  summary(2, { title: "Contract Bride", projectId: "00000000-0000-4000-8000-0000000000cf", genre: "romance", platform: "short_drama_app" }),
  summary(3, { title: "Untitled draft", hasVersion: false, genre: null, platform: null, episodeCount: 1, premisePreview: "" }),
  summary(4, { title: "Night Shift", platform: "instagram_reels", episodeCount: 20, genre: "other" }),
];

const BRIEF: StoryBriefValues = {
  ...EMPTY_BRIEF,
  title: "The Last Ferry",
  premise: "A ferry captain finds a stowaway who knows how the crossing ends.",
  genre: "thriller",
  platform: "tiktok",
  tone: "Tense",
  targetAudience: "Thriller fans",
};
const PROJECT_OPTIONS = [
  { id: PROJECT.id, label: PROJECT.name },
  { id: PROJECT_2.id, label: PROJECT_2.name },
];
const ANALYSIS_OPTIONS = [
  { id: ANALYSIS.id, label: ANALYSIS.title },
  { id: ANALYSIS_2.id, label: ANALYSIS_2.title },
];
const SERVER_FIELD_ERRORS = {
  title: ["Give the story a working title."],
  premise: ["Describe the idea in at least 20 characters."],
  genre: ["Pick a genre from the list."],
  platform: ["Pick a platform from the list."],
  tone: ["Keep the tone under 80 characters."],
  targetAudience: ["Keep the audience under 200 characters."],
  episodeCount: ["Choose between 3 and 20 episodes."],
  episodeLengthSeconds: ["Choose an episode length from the list."],
  projectId: ["That project isn't available."],
  sourceAnalysisId: ["That analysis isn't available."],
};
const IDLE: FormState = { status: "idle" };

// ------------------------------------------------------------------ rendering

/** React's useId tokens, numbered by first appearance (they follow the tree's shape, not its copy). */
function stableIds(markup: string): string {
  const seen = new Map<string, string>();
  return markup.replace(/_R_[0-9A-Za-z]+_|«[^»]+»/g, (id) => {
    if (!seen.has(id)) seen.set(id, `_R_id${seen.size + 1}_`);
    return seen.get(id) as string;
  });
}

const html = (element: ReactElement) => stableIds(renderHtml(element));

const renderStoryPage = async (searchParams: Record<string, string> = {}) =>
  (await StoryPage({ params: Promise.resolve({ id: STORY_ID }), searchParams: Promise.resolve(searchParams) } as never)) as ReactElement;
const renderNewStoryPage = async (searchParams: Record<string, string> = {}) =>
  (await NewStoryPage({ params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) } as never)) as ReactElement;
const renderStoriesPage = async () => (await StoriesPage()) as ReactElement;

type ProviderProps = Omit<ComponentProps<typeof StoryGenerationProvider>, "children">;

/** The story page's generation context around `children`. */
function inProvider(children: ReactNode, options: Partial<ProviderProps> = {}): ReactElement {
  const props: ProviderProps = {
    storyId: STORY_ID,
    baseVersionId: V1,
    balance: 100,
    blockedReason: null,
    creditPath: UPGRADE,
    episodeCount: 10,
    ...options,
  };
  return createElement(StoryGenerationProvider, props as ComponentProps<typeof StoryGenerationProvider>, children);
}

/**
 * The provider's state after a submission: `activeKey` ran (or runs, when
 * pending) from the dialog `openKey`, which is still open; `result` is its answer.
 */
function providerState({
  pending,
  openKey = null,
  activeKey = null,
  direction = "",
  result = null,
}: {
  pending: boolean;
  openKey?: string | null;
  activeKey?: string | null;
  direction?: string;
  result?: { key: string; state: FormState } | null;
}) {
  mocks.actionStates.push({ state: IDLE, pending });
  mocks.stateOverrides.push(
    { initial: null, value: openKey },
    { initial: null, value: activeKey },
    { initial: 0, value: activeKey ? GOLDEN_NOW.getTime() : 0 },
    { initial: { key: "", direction: "" }, value: { key: openKey ?? "", direction } },
    { initial: null, value: result },
  );
}

const storyDialog = (extra: Partial<ComponentProps<typeof GenerateDialog>> = {}) =>
  createElement(GenerateDialog, {
    operation: "story",
    cost: 15,
    title: "Regenerate the whole story?",
    description: storyGenerationDescription({ regenerate: true, hasOutline: true }),
    triggerLabel: "Regenerate story",
    confirmLabel: "Regenerate story",
    directionPlaceholder: "e.g. Make it darker and move the setting to Seoul",
    ...extra,
  });

const characterDialog = (extra: Partial<ComponentProps<typeof GenerateDialog>> = {}) =>
  createElement(GenerateDialog, {
    operation: "character",
    target: 0,
    cost: 5,
    title: "Regenerate Mara Quinn?",
    description: "Rewrites this character to fit the rest of the story.",
    triggerLabel: "Regenerate",
    triggerContext: "Mara Quinn",
    confirmLabel: "Regenerate character",
    variant: "ghost",
    size: "sm",
    ...extra,
  });

function failedGeneration(
  version: StoryVersionSummary,
  { hasOutline = true, episodeCount = 10, retryCost = 15 as number | null, names = NAMES } = {},
  provider: Partial<ProviderProps> = {},
) {
  return inProvider(
    createElement(FailedGeneration, { version, characterNames: names, hasOutline, episodeCount, retryCost }),
    provider,
  );
}

function newStoryForm(extra: Partial<ComponentProps<typeof NewStoryForm>> = {}) {
  return createElement(NewStoryForm, {
    projects: [],
    analyses: [],
    defaults: BRIEF,
    balance: 100,
    available: true,
    creditPath: UPGRADE,
    cancelHref: "/dashboard/stories",
    ...extra,
  });
}

const editBriefDialog = () =>
  createElement(EditBriefDialog, {
    storyId: STORY_ID,
    defaults: BRIEF,
    projects: PROJECT_OPTIONS,
    analyses: ANALYSIS_OPTIONS,
  });

const briefFields = (values: StoryBriefValues, extra: Partial<ComponentProps<typeof StoryBriefFields>> = {}) =>
  createElement(StoryBriefFields, {
    idPrefix: "new-story",
    values,
    onChange: () => undefined,
    errors: {},
    disabled: false,
    projects: PROJECT_OPTIONS,
    analyses: ANALYSIS_OPTIONS,
    ...extra,
  });

const contentView = (content: StoryContent, extra: Partial<ComponentProps<typeof StoryContentView>> = {}) =>
  inProvider(
    createElement(StoryContentView, {
      storyId: STORY_ID,
      content,
      editable: true,
      episodeCount: content.outline?.episodes.length ?? 10,
      meta: "Version 2 · current · Oct 2, 2026, 10:00 AM UTC",
      ...extra,
    }),
  );

const storyList = (page: StoryListPage, projectNames: Record<string, string> = { [PROJECT.id]: PROJECT.name }) =>
  createElement(StoryList, { initialPage: page, projectNames });

const scripts = (reason: ComponentProps<typeof EpisodeScriptList>["reason"], list: ListedEpisodeScript[]) =>
  createElement(EpisodeScriptList, { storyId: STORY_ID, scripts: list, reason });

const LISTED_SCRIPTS: ListedEpisodeScript[] = [
  { episodeNumber: 2, title: "Episode 2: The Ledger Turns", hasScript: true, processing: false, updatedAt: "2026-10-04T10:00:00.000Z" },
  { episodeNumber: 5, title: null, hasScript: false, processing: true, updatedAt: "2026-10-04T11:30:00.000Z" },
  { episodeNumber: 12, title: null, hasScript: true, processing: true, updatedAt: "2026-10-05T08:15:00.000Z" },
];

// ------------------------------------------------------------------ cases

type Case = [name: string, build: () => ReactElement | Promise<ReactElement>];

const PAGE_CASES: Case[] = [
  // The stories list.
  ["stories-page-empty.html", renderStoriesPage],
  [
    "stories-page-list.html",
    () => {
      mocks.getProjects.mockResolvedValue([PROJECT]);
      mocks.listStories.mockResolvedValue({ items: STORY_ITEMS, nextCursor: null });
      return renderStoriesPage();
    },
  ],
  [
    "stories-page-list-more.html",
    () => {
      mocks.getProjects.mockResolvedValue([PROJECT]);
      mocks.listStories.mockResolvedValue({ items: STORY_ITEMS, nextCursor: "cursor-1" });
      return renderStoriesPage();
    },
  ],
  [
    "stories-page-load-failed.html",
    () => {
      mocks.listStories.mockRejectedValue(new Error("db down"));
      return renderStoriesPage();
    },
  ],

  // "New story".
  ["new-story-page.html", () => renderNewStoryPage()],
  [
    "new-story-page-options.html",
    () => {
      mocks.getProjects.mockResolvedValue([PROJECT, PROJECT_2]);
      mocks.listAnalyses.mockResolvedValue({ items: [ANALYSIS, ANALYSIS_2], nextCursor: null });
      return renderNewStoryPage();
    },
  ],
  [
    "new-story-page-with-analysis.html",
    () => {
      mocks.getProjects.mockResolvedValue([PROJECT]);
      mocks.getAnalysis.mockResolvedValue(ANALYSIS);
      return renderNewStoryPage({ analysis: ANALYSIS.id });
    },
  ],
  [
    "new-story-page-with-project.html",
    () => {
      mocks.getProjects.mockResolvedValue([PROJECT, PROJECT_2]);
      return renderNewStoryPage({ project: PROJECT_2.id });
    },
  ],
  [
    "new-story-page-low-balance.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
      return renderNewStoryPage();
    },
  ],
  [
    "new-story-page-low-balance-unavailable.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      return renderNewStoryPage();
    },
  ],
  [
    "new-story-page-balance-unavailable.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "unavailable" });
      return renderNewStoryPage();
    },
  ],
  [
    "new-story-page-ai-unavailable.html",
    () => {
      mocks.isAIConfigured.mockReturnValue(false);
      return renderNewStoryPage();
    },
  ],

  // A story: draft, generating, generated.
  [
    "story-page-draft.html",
    () => {
      seed({ detail: draft(), versions: [], contents: {} });
      return renderStoryPage();
    },
  ],
  [
    "story-page-draft-ai-unavailable.html",
    () => {
      seed({ detail: draft(), versions: [], contents: {} });
      mocks.isAIConfigured.mockReturnValue(false);
      return renderStoryPage();
    },
  ],
  [
    "story-page-draft-low-balance.html",
    () => {
      seed({ detail: draft(), versions: [], contents: {} });
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
      return renderStoryPage();
    },
  ],
  [
    "story-page-draft-balance-unavailable.html",
    () => {
      seed({ detail: draft(), versions: [], contents: {} });
      mocks.getCreditSummary.mockResolvedValue({ status: "unavailable" });
      return renderStoryPage();
    },
  ],
  [
    "story-page-draft-full-brief.html",
    () => {
      seed({
        detail: draft({ ...FULL_BRIEF, projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id }),
        versions: [],
        contents: {},
      });
      mocks.getProjects.mockResolvedValue([PROJECT, PROJECT_2]);
      mocks.getAnalysis.mockResolvedValue(ANALYSIS);
      mocks.listAnalyses.mockResolvedValue({ items: [ANALYSIS, ANALYSIS_2], nextCursor: null });
      return renderStoryPage();
    },
  ],
  [
    // The brief's project and inspiration aren't readable any more: the selects keep them under fallback labels.
    "story-page-brief-fallback-options.html",
    () => {
      seed({ detail: story({ projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id }) });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generating-first-story.html",
    () => {
      seed({ detail: draft(), versions: [running("story", null, { baseVersionId: null })], contents: {} });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generating-story.html",
    () => {
      seed({ versions: [running("story", null), version(V1)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generating-outline.html",
    () => {
      seed({ versions: [running("outline", null), version(V1)], contents: { [V1]: bibleOnly() } });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generating-character.html",
    () => {
      seed({ versions: [running("character", 1), version(V1)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generating-outline-entry.html",
    () => {
      seed({ versions: [running("episode", 4), version(V1)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generated-bible-only.html",
    () => {
      seed({ contents: { [V1]: bibleOnly() } });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generated-outline.html",
    () => {
      // Ten episodes, as in tests/story-pages.test.ts.
      seed({
        detail: story({ episodeCount: 10 }),
        contents: { [V1]: withOutline(10) },
        episodes: [episode(2), episode(4, { currentVersionId: null, processing: true }), episode(7, { currentVersionId: null })],
      });
      return renderStoryPage();
    },
  ],
  [
    "story-page-generated-full.html",
    () => {
      seed({
        detail: story({ ...FULL_BRIEF, projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id }),
        versions: [
          version(V3, { kind: "character", target: 3, versionNumber: 3, baseVersionId: V2, direction: "Make him kinder." }),
          version(V2, { kind: "outline", versionNumber: 2, baseVersionId: V1, creditsCharged: 20 }),
          version(V1),
        ],
        contents: { [V3]: { bible: fullBible(), outline: fullOutline(4) } },
        episodes: [episode(1), episode(3, { currentVersionId: null, processing: true })],
      });
      mocks.readStory.mockResolvedValue(
        story({ ...FULL_BRIEF, episodeCount: 4, projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id, currentVersionId: V3 }),
      );
      mocks.getProjects.mockResolvedValue([PROJECT, PROJECT_2]);
      mocks.getAnalysis.mockResolvedValue(ANALYSIS);
      mocks.listAnalyses.mockResolvedValue({ items: [ANALYSIS], nextCursor: null });
      return renderStoryPage();
    },
  ],
  [
    "story-page-outline-mismatch.html",
    () => {
      seed({ detail: story({ episodeCount: 5 }), contents: { [V1]: withOutline(3) } });
      return renderStoryPage();
    },
  ],
  [
    "story-page-low-balance.html",
    () => {
      seed();
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 10, lifetimeCredits: 100 });
      return renderStoryPage();
    },
  ],
  [
    "story-page-balance-unavailable.html",
    () => {
      seed();
      mocks.getCreditSummary.mockResolvedValue({ status: "unavailable" });
      return renderStoryPage();
    },
  ],
  [
    "story-page-ai-unavailable.html",
    () => {
      seed();
      mocks.isAIConfigured.mockReturnValue(false);
      return renderStoryPage();
    },
  ],

  // Episode scripts the outline doesn't reach.
  [
    "story-page-scripts-no-outline.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1, { kind: "outline" })],
        contents: { [V1]: withOutline(), [V2]: bibleOnly() },
        episodes: [episode(3), episode(1), episode(5, { currentVersionId: null, processing: true })],
      });
      return renderStoryPage();
    },
  ],
  [
    "story-page-scripts-one-kept.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1, { kind: "outline" })],
        contents: { [V1]: withOutline(), [V2]: bibleOnly() },
        episodes: [episode(3)],
      });
      return renderStoryPage();
    },
  ],
  [
    "story-page-scripts-not-in-outline.html",
    () => {
      seed({ contents: { [V1]: withOutline(3) }, episodes: [episode(2), episode(12)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-scripts-read-only.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1, { kind: "outline" })],
        contents: { [V1]: withOutline(), [V2]: bibleOnly() },
        episodes: [episode(3)],
      });
      return renderStoryPage({ version: V1 });
    },
  ],
  [
    "story-page-unreadable-version.html",
    () => {
      seed({ contents: { [V1]: null }, episodes: [episode(2)] });
      return renderStoryPage();
    },
  ],

  // Failed generations.
  ...(
    [
      ["story", null],
      ["outline", null],
      ["character", 1],
      ["episode", 2],
    ] as [StoryOperation, number | null][]
  ).map(
    ([kind, target]): Case => [
      `story-page-failed-${kind}.html`,
      () => {
        seed({ versions: [failure(kind, target), version(V1)], contents: { [V1]: kind === "outline" ? bibleOnly() : withOutline() } });
        return renderStoryPage();
      },
    ],
  ),
  [
    "story-page-failed-first-story.html",
    () => {
      seed({ detail: draft(), versions: [failure("story", null, { baseVersionId: null, direction: null })], contents: {} });
      return renderStoryPage();
    },
  ],
  [
    "story-page-failed-refund-pending.html",
    () => {
      seed({ versions: [failure("outline", null, { creditsRefunded: false, errorCode: "UNAVAILABLE" }), version(V1)], contents: { [V1]: bibleOnly() } });
      return renderStoryPage();
    },
  ],
  [
    "story-page-failed-not-retryable.html",
    () => {
      seed({ versions: [failure("character", 99, { errorCode: "REFUSED" }), version(V1)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-failed-ai-unavailable.html",
    () => {
      seed({ versions: [failure("outline", null), version(V1)], contents: { [V1]: bibleOnly() } });
      mocks.isAIConfigured.mockReturnValue(false);
      return renderStoryPage();
    },
  ],
  [
    "story-page-failed-resolved.html",
    () => {
      seed({
        detail: story({ updatedAt: "2026-10-07T10:00:00.000Z" }),
        versions: [failure("character", 1), version(V1)],
      });
      return renderStoryPage();
    },
  ],

  // Earlier versions.
  [
    "story-page-viewing-earlier-version.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { kind: "outline", versionNumber: 2, baseVersionId: V1 }), version(V1)],
        contents: { [V1]: withOutline(), [V2]: withOutline() },
      });
      return renderStoryPage({ version: V1 });
    },
  ],
  [
    "story-page-viewing-earlier-version-while-generating.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [running("character", 0, { baseVersionId: V2 }), version(V2, { kind: "outline", versionNumber: 2, baseVersionId: V1 }), version(V1)],
        contents: { [V1]: bibleOnly(), [V2]: withOutline() },
      });
      return renderStoryPage({ version: V1 });
    },
  ],
  [
    "story-page-viewing-failed-retry-hidden.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [failure("outline", null, { baseVersionId: V2 }), version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
        contents: { [V1]: bibleOnly(), [V2]: bibleOnly() },
      });
      return renderStoryPage({ version: V1 });
    },
  ],
  [
    // The current version can't be read: the earlier one is shown without "the current version is …".
    "story-page-viewing-current-unreadable.html",
    () => {
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
        contents: { [V1]: withOutline() },
      });
      mocks.readStoryVersion.mockImplementation(async (_storyId: string, id: string) =>
        id === V1 ? { ...version(V1), content: withOutline() } : null,
      );
      return renderStoryPage({ version: V1 });
    },
  ],
  [
    "story-page-version-missing.html",
    () => {
      seed();
      return renderStoryPage({ version: "00000000-0000-4000-8000-0000000000ee" });
    },
  ],

  // Character references (invite-only media; the media area owns the section's own goldens).
  [
    "story-page-media-gemini.html",
    () => {
      mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
      seed({ contents: { [V1]: withOutline(3) }, episodes: [episode(12)] });
      return renderStoryPage();
    },
  ],
  [
    "story-page-media-simulated.html",
    () => {
      mocks.getAvailability.mockResolvedValue(MEDIA_SIMULATED);
      seed();
      return renderStoryPage();
    },
  ],
  [
    "story-page-media-departed-profile.html",
    () => {
      mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
      const renamed = withOutline();
      renamed.bible.characters[0] = { ...renamed.bible.characters[0], name: "Captain Rhee" };
      seed({
        detail: story({ currentVersionId: V2 }),
        versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
        contents: { [V1]: withOutline(), [V2]: renamed },
      });
      mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
      return renderStoryPage();
    },
  ],
  [
    "story-page-media-unreadable.html",
    () => {
      mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
      mocks.listStoryCharacterMedia.mockRejectedValue(new Error("db down"));
      seed();
      return renderStoryPage();
    },
  ],
  [
    "story-page-media-low-balance.html",
    () => {
      mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 3, lifetimeCredits: 100 });
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
      seed();
      return renderStoryPage();
    },
  ],
  [
    "story-page-media-unavailable.html",
    () => {
      mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
      seed();
      return renderStoryPage();
    },
  ],

  // Loading and not-found pages.
  ["stories-loading.html", () => createElement(StoriesLoading)],
  ["new-story-loading.html", () => createElement(NewStoryLoading)],
  ["story-loading.html", () => createElement(StoryLoading)],
  ["story-not-found.html", () => createElement(StoryNotFound)],
];

// ------------------------------------------------------------------ R-15: the cast's drafted looks (new keys)

const LOOK_RUN = "00000000-0000-4000-8000-0000000007b1";
const LOOKS = {
  "Mara Quinn": {
    appearance: "Early thirties, wind-burned cheeks, a salt-stiff dark braid, ink-stained fingers.",
    wardrobe: "A faded navy oilskin over a cable-knit sweater, rubber boots.",
    consistentTraits: "Her mother's brass lighthouse key on a cord; a navy scarf.",
  },
  "Elias Venn": {
    appearance: "Late forties, silver at the temples, clean-shaven, very still.",
    wardrobe: "A charcoal three-piece suit and polished oxfords.",
    consistentTraits: "A signet ring he turns when he lies.",
  },
} as const;

function lookDraft(name: keyof typeof LOOKS, extra: Partial<LookDraft> = {}): LookDraft {
  return {
    nameKey: name.toLowerCase(),
    name,
    look: { ...LOOKS[name] },
    runId: LOOK_RUN,
    kind: "cast_looks",
    storyVersionId: V1,
    completedAt: "2026-10-12T09:00:00.000Z",
    fromCurrentStoryVersion: true,
    ...extra,
  };
}

function lookFailure(extra: Partial<FailedLookRun> = {}): FailedLookRun {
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

const lookDrafts = (extra: Partial<StoryLookDrafts> = {}): StoryLookDrafts => ({ drafts: {}, skipped: {}, processing: null, lastFailure: null, ...extra });

/** The story page with media available and these drafted looks (the cases' English data is in LOOK_FIXTURE_TEXT). */
function looksPage(drafts: StoryLookDrafts | null, setup: () => void = () => seed()) {
  mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
  setup();
  looks.getStoryLookDrafts.mockImplementation(async () => drafts);
  return renderStoryPage();
}

const LOOK_PAGE_CASES: Case[] = [
  [
    // Mara has a saved description (older than the draft): "Replace" / "Use"; Elias's draft read an earlier story version; Juno is a minor.
    "story-page-media-looks-suggestions.html",
    () => {
      mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
      return looksPage(
        lookDrafts({
          drafts: {
            "mara quinn": lookDraft("Mara Quinn"),
            "elias venn": lookDraft("Elias Venn", { kind: "character_look", storyVersionId: V2, fromCurrentStoryVersion: false }),
          },
          skipped: { "juno park": { nameKey: "juno park", name: "Juno Park", runId: LOOK_RUN, storyVersionId: V1, fromCurrentStoryVersion: true } },
        }),
      );
    },
  ],
  [
    // Mara's draft is older than her saved description (folded away); Elias's redraft failed, its refund pending.
    "story-page-media-looks-redraft-failed.html",
    () => {
      mocks.listStoryCharacterMedia.mockResolvedValue([mediaEntry("Mara Quinn")]);
      return looksPage(
        lookDrafts({
          drafts: { "mara quinn": lookDraft("Mara Quinn", { completedAt: "2026-10-01T09:00:00.000Z" }) },
          lastFailure: lookFailure({ kind: "character_look", targetNameKey: "elias venn", creditsCharged: 3, refunded: false }),
        }),
      );
    },
  ],
  ["story-page-media-looks-cast-failed.html", () => looksPage(lookDrafts({ lastFailure: lookFailure({ errorCode: "REFUSED" }) }))],
  [
    // Started in another tab (or before a reload): the section polls and nothing else can start.
    "story-page-media-looks-processing.html",
    () =>
      looksPage(
        lookDrafts({
          processing: { runId: LOOK_RUN, kind: "character_look", targetNameKey: "elias venn", startedAt: "2026-10-13T11:59:00.000Z" },
        }),
      ),
  ],
  [
    "story-page-media-looks-ai-unavailable.html",
    () => {
      mocks.isAIConfigured.mockReturnValue(false);
      return looksPage(lookDrafts());
    },
  ],
  [
    "story-page-media-looks-story-running.html",
    () => looksPage(lookDrafts(), () => seed({ versions: [running("character", 1), version(V1)] })),
  ],
  [
    "story-page-media-looks-low-balance.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 5, lifetimeCredits: 100 });
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      return looksPage(lookDrafts());
    },
  ],
  ["story-page-media-looks-unreadable.html", () => looksPage(null)],
];

/** The looks cases' own English: data (drafted looks, names) and the server's failure lines (phase 3). */
const LOOK_FIXTURE_TEXT = [
  ...strings(LOOKS),
  ...["TIMEOUT", "REFUSED"].map((code) => describeLookFailure(code)),
];

// ------------------------------------------------------------------ R-15 phase 2: the story's locations (new keys)

const LOC_RUN = "00000000-0000-4000-8000-0000000008b1";
const LAMP_ROOM = "00000000-0000-4000-8000-0000000008a1";
const HARBOR_OFFICE = "00000000-0000-4000-8000-0000000008a2";
const KITCHEN = "00000000-0000-4000-8000-0000000008a3";
const EP1 = { episodeId: "00000000-0000-4000-8000-000000000101", episodeNumber: 1, episodeVersionId: "00000000-0000-4000-8000-000000000801" };
const EP2 = { episodeId: "00000000-0000-4000-8000-000000000102", episodeNumber: 2, episodeVersionId: "00000000-0000-4000-8000-000000000802" };

function storyLocation(id: string, name: string, extra: Partial<StoryLocation> = {}): StoryLocation {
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

const LOCATIONS_FIXTURE = {
  lampRoom: storyLocation(LAMP_ROOM, "Lighthouse lamp room", {
    description: "A round iron room at the top of a 1920s lighthouse: brass lamp housing, salt-streaked glass, a narrow catwalk outside.",
    dayNotes: "Flat grey sea light through the glass.",
    nightNotes: "The lamp sweeps the room every few seconds.",
    revision: 3,
  }),
  harborOffice: storyLocation(HARBOR_OFFICE, "Harbor office", { origin: "user" }),
  kitchen: storyLocation(KITCHEN, "Quinn family kitchen", { description: "A narrow cottage kitchen with a cast-iron stove." }),
};

function locationScene(
  episode: typeof EP1,
  sceneNumber: number,
  location: string,
  timeOfDay: string,
  status: LocationScene["status"],
  locationId: string | null = null,
  earlier: LocationScene["earlier"] = null,
): LocationScene {
  return { ...episode, sceneNumber, location, timeOfDay, status, locationId, earlier };
}

/** Every state a scene can be in: mapped, carried, "No location", based on an earlier script, not mapped. */
const POPULATED_SCENES: LocationScene[] = [
  locationScene(EP1, 1, "Lighthouse — lamp room", "day", "mapped", LAMP_ROOM),
  locationScene(EP1, 2, "Harbor office", "night", "carried", HARBOR_OFFICE),
  locationScene(EP1, 3, "Quinn kitchen", "dawn", "no_location"),
  locationScene(EP2, 1, "Lamp room, lighthouse top", "night", "outdated", LAMP_ROOM, {
    episodeVersionId: "00000000-0000-4000-8000-000000000892",
    location: "Lighthouse — lamp room",
    timeOfDay: "night",
  }),
  locationScene(EP2, 2, "Fish market", "day", "not_mapped"),
];

function storyLocations(locations: StoryLocation[], scenes: LocationScene[], extra: Partial<StoryLocations> = {}): StoryLocations {
  return { ...groupLocationScenes(locations, scenes), summary: summarizeLocationScenes(scenes), processing: null, lastFailure: null, ...extra };
}

const populatedLocations = (extra: Partial<StoryLocations> = {}) =>
  storyLocations([LOCATIONS_FIXTURE.lampRoom, LOCATIONS_FIXTURE.harborOffice, LOCATIONS_FIXTURE.kitchen], POPULATED_SCENES, extra);

/** Before the first extraction: three scenes, no location yet. */
const firstRunLocations = () =>
  storyLocations(
    [],
    [
      locationScene(EP1, 1, "Lighthouse — lamp room", "day", "not_mapped"),
      locationScene(EP1, 2, "Harbor office", "night", "not_mapped"),
      locationScene(EP2, 1, "Lamp room, lighthouse top", "night", "not_mapped"),
    ],
  );

function locationFailure(extra: Partial<FailedLookRun> = {}): FailedLookRun {
  return {
    runId: "00000000-0000-4000-8000-0000000008f1",
    kind: "locations",
    targetNameKey: null,
    errorCode: "INVALID_OUTPUT",
    creditsCharged: 10,
    refunded: false,
    at: "2026-10-12T10:00:00.000Z",
    ...extra,
  };
}

/** The story page with media available and these locations (the cases' English data is in LOCATION_FIXTURE_TEXT). */
function locationsPage(data: StoryLocations | null, setup: () => void = () => seed()) {
  mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
  setup();
  places.getStoryLocations.mockImplementation(async () => data);
  return renderStoryPage();
}

const LOCATION_PAGE_CASES: Case[] = [
  ["story-page-media-locations-first-run.html", () => locationsPage(firstRunLocations())],
  ["story-page-media-locations-populated.html", () => locationsPage(populatedLocations())],
  [
    "story-page-media-locations-all-mapped.html",
    () =>
      locationsPage(
        storyLocations(
          [LOCATIONS_FIXTURE.lampRoom],
          [locationScene(EP1, 1, "Lighthouse — lamp room", "day", "mapped", LAMP_ROOM), locationScene(EP1, 2, "Lighthouse — lamp room", "night", "carried", LAMP_ROOM)],
        ),
      ),
  ],
  [
    // Started in another tab (or before a reload): the subsection polls, and the cast's drafts wait too.
    "story-page-media-locations-processing.html",
    () => locationsPage(populatedLocations({ processing: { runId: LOC_RUN, kind: "locations", startedAt: "2026-10-13T11:59:00.000Z" } })),
  ],
  [
    // The cast's looks are being drafted: the extraction waits (one visual-bible run per story).
    "story-page-media-locations-looks-processing.html",
    () => {
      const processing = { runId: LOOK_RUN, kind: "cast_looks" as const, startedAt: "2026-10-13T11:59:00.000Z" };
      looks.getStoryLookDrafts.mockImplementation(async () => lookDrafts({ processing: { ...processing, targetNameKey: null } }));
      return locationsPage(storyLocations([], firstRunLocations().notMapped, { processing }));
    },
  ],
  ["story-page-media-locations-failed.html", () => locationsPage(populatedLocations({ lastFailure: locationFailure() }))],
  [
    "story-page-media-locations-low-balance.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 5, lifetimeCredits: 100 });
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      return locationsPage(firstRunLocations());
    },
  ],
  [
    "story-page-media-locations-ai-unavailable.html",
    () => {
      mocks.isAIConfigured.mockReturnValue(false);
      return locationsPage(firstRunLocations());
    },
  ],
  ["story-page-media-locations-unreadable.html", () => locationsPage(null)],
];

/** The locations cases' own English: data (locations, the scripts' places) and the server's failure line (phase 3). */
const LOCATION_FIXTURE_TEXT = [
  ...strings(LOCATIONS_FIXTURE),
  ...strings(POPULATED_SCENES.map((scene) => [scene.location, scene.earlier?.location ?? ""])),
  describeLocationFailure("INVALID_OUTPUT"),
];

const STORY_STATES: [string, StoryState][] = [
  ["draft", { kind: "draft" }],
  ["generating", { kind: "generating" }],
  ["generated-v3", { kind: "generated", versionNumber: 3 }],
  ["generated", { kind: "generated", versionNumber: null }],
];

const HISTORY_MIXED: StoryVersionSummary[] = [
  running("episode", 4, { baseVersionId: V3, createdAt: "2026-10-08T10:00:00.000Z" }),
  failure("character", 1, { direction: "Make the rival sympathetic.", createdAt: "2026-10-07T10:00:00.000Z" }),
  failure("outline", null, { errorCode: "UNAVAILABLE", creditsRefunded: false, direction: null, id: "00000000-0000-4000-8000-0000000000f2" }),
  failure("story", null, { errorCode: "REFUSED", baseVersionId: null, creditsCharged: 1, creditsRefunded: false, id: "00000000-0000-4000-8000-0000000000f3" }),
  version("00000000-0000-4000-8000-0000000000b7", { kind: "episode", target: null, versionNumber: 7, baseVersionId: V3, creditsCharged: 5 }),
  version("00000000-0000-4000-8000-0000000000b6", { kind: "character", target: null, versionNumber: 6, baseVersionId: V3, creditsCharged: 5 }),
  version("00000000-0000-4000-8000-0000000000b5", { kind: "character", target: 7, versionNumber: 5, baseVersionId: V3, creditsCharged: 5 }),
  version("00000000-0000-4000-8000-0000000000b4", { kind: "story", versionNumber: 4, baseVersionId: V3, direction: "Darker." }),
  version(V3, { kind: "character", target: 0, versionNumber: 3, baseVersionId: V2, creditsCharged: 5 }),
  version(V2, { kind: "outline", versionNumber: 2, baseVersionId: V1, creditsCharged: 20 }),
  version(V1, { creditsCharged: 0 }),
];

const history = (versions: StoryVersionSummary[], currentVersionId: string | null = V2, shownVersionId: string | null = V1) =>
  createElement(VersionHistory, { storyId: STORY_ID, versions, currentVersionId, shownVersionId, characterNames: NAMES });

const COMPONENT_CASES: Case[] = [
  ...STORY_STATES.map(([name, state]): Case => [`status-badge-${name}.html`, () => createElement(StoryStatusBadge, { state })]),

  [
    "brief-card-full.html",
    () =>
      createElement(StoryBriefCard, {
        story: story({ ...FULL_BRIEF, projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id }),
        project: { id: PROJECT.id, name: PROJECT.name },
        inspiration: { id: ANALYSIS.id, title: ANALYSIS.title },
      }),
  ],
  [
    "brief-card-minimal.html",
    () =>
      createElement(StoryBriefCard, {
        story: story({ genre: null, platform: null, episodeCount: 20, episodeLengthSeconds: 60 }),
        project: null,
        inspiration: null,
      }),
  ],
  [
    "brief-card-unknown-length.html",
    () => createElement(StoryBriefCard, { story: story({ episodeLengthSeconds: 300, platform: "other", genre: "sci_fi" }), project: null, inspiration: null }),
  ],

  ["story-list-empty.html", () => storyList({ items: [], nextCursor: null })],
  ["story-list.html", () => storyList({ items: STORY_ITEMS, nextCursor: null })],
  ["story-list-more.html", () => storyList({ items: STORY_ITEMS, nextCursor: "cursor-1" })],
  [
    "story-list-loading-more.html",
    () => {
      mocks.transitionPending = true;
      return storyList({ items: STORY_ITEMS, nextCursor: "cursor-1" });
    },
  ],
  [
    "story-list-everything-loaded.html",
    () => {
      // After "Load more" reached the end: no cursor any more.
      mocks.stateOverrides.push({ initial: STORY_ITEMS, value: STORY_ITEMS }, { initial: "cursor-1", value: null });
      return storyList({ items: STORY_ITEMS, nextCursor: "cursor-1" });
    },
  ],

  ["version-history-empty.html", () => history([], null, null)],
  ["version-history-mixed.html", () => history(HISTORY_MIXED)],
  ["version-history-current-shown.html", () => history(HISTORY_MIXED, V2, V2)],
  [
    "version-history-error-codes.html",
    () =>
      history(
        ERROR_CODES.map((errorCode, index) =>
          failure("story", null, { id: `00000000-0000-4000-8000-0000000004${String(index).padStart(2, "0")}`, errorCode, direction: null }),
        ),
        null,
        null,
      ),
  ],
  [
    "version-history-limit.html",
    () =>
      history(
        Array.from({ length: 30 }, (_, index) =>
          version(`00000000-0000-4000-8000-0000000005${String(index).padStart(2, "0")}`, {
            kind: "character",
            target: index % 3,
            versionNumber: 30 - index,
            baseVersionId: V1,
            creditsCharged: 5,
          }),
        ),
        "00000000-0000-4000-8000-000000000500",
        "00000000-0000-4000-8000-000000000500",
      ),
  ],

  ["failed-generation-story-first.html", () => failedGeneration(failure("story", null, { baseVersionId: null }), { hasOutline: false })],
  ["failed-generation-story-regenerate.html", () => failedGeneration(failure("story", null), { hasOutline: true })],
  ["failed-generation-story-regenerate-no-outline.html", () => failedGeneration(failure("story", null), { hasOutline: false })],
  ["failed-generation-outline-new.html", () => failedGeneration(failure("outline", null), { hasOutline: false, retryCost: 20 })],
  [
    "failed-generation-outline-replace.html",
    () => failedGeneration(failure("outline", null, { direction: null }), { hasOutline: true, episodeCount: 12, retryCost: 40 }, { episodeCount: 12 }),
  ],
  ["failed-generation-character.html", () => failedGeneration(failure("character", 1), { retryCost: 5 })],
  ["failed-generation-character-unnamed.html", () => failedGeneration(failure("character", 5), { retryCost: 5 })],
  ["failed-generation-character-no-target.html", () => failedGeneration(failure("character", null), { retryCost: 5 })],
  ["failed-generation-outline-entry.html", () => failedGeneration(failure("episode", 4), { retryCost: 5 })],
  ["failed-generation-outline-entry-no-target.html", () => failedGeneration(failure("episode", null), { retryCost: 5 })],
  ["failed-generation-not-retryable.html", () => failedGeneration(failure("episode", 4), { retryCost: null })],
  ["failed-generation-refund-pending.html", () => failedGeneration(failure("outline", null, { creditsRefunded: false }), { retryCost: 20 })],
  ["failed-generation-refund-pending-one-credit.html", () => failedGeneration(failure("story", null, { creditsRefunded: false, creditsCharged: 1 }), { retryCost: null })],
  [
    "failed-generation-blocked.html",
    () => failedGeneration(failure("story", null), {}, { blockedReason: "A generation is already running for this story. Wait for it to finish, then try again." }),
  ],
  ["failed-generation-insufficient.html", () => failedGeneration(failure("story", null), {}, { balance: 2 })],
  [
    "failed-generation-error-codes.html",
    () =>
      inProvider(
        createElement(
          Fragment,
          null,
          ...ERROR_CODES.map((errorCode) =>
            createElement(FailedGeneration, {
              key: String(errorCode),
              version: failure("story", null, { errorCode }),
              characterNames: NAMES,
              hasOutline: true,
              episodeCount: 10,
              retryCost: null,
            }),
          ),
        ),
      ),
  ],

  ["generate-dialog.html", () => inProvider(storyDialog())],
  ["generate-dialog-character.html", () => inProvider(characterDialog())],
  ["generate-dialog-default-placeholder.html", () => inProvider(storyDialog({ directionPlaceholder: undefined, variant: "default" }))],
  [
    "generate-dialog-retry.html",
    () => inProvider(storyDialog({ instance: "retry", fresh: true, icon: "retry", triggerLabel: "Try again", initialDirection: "Faster pacing." })),
  ],
  ["generate-dialog-balance-one.html", () => inProvider(characterDialog(), { balance: 1 })],
  ["generate-dialog-balance-exact.html", () => inProvider(characterDialog(), { balance: 5 })],
  ["generate-dialog-balance-unavailable.html", () => inProvider(storyDialog(), { balance: null })],
  ...CREDIT_PATHS.map(
    ([name, creditPath]): Case => [`generate-dialog-insufficient-${name}.html`, () => inProvider(storyDialog(), { balance: 4, creditPath })],
  ),
  [
    "generate-dialog-blocked.html",
    () =>
      inProvider(storyDialog(), {
        blockedReason:
          "The Story Generator isn't available here: no AI provider is configured in this environment. Nothing will be charged.",
      }),
  ],
  [
    "generate-dialog-other-running.html",
    () => {
      providerState({ pending: true, activeKey: "outline:" });
      return inProvider(storyDialog());
    },
  ],
  [
    "generate-dialog-running.html",
    () => {
      providerState({ pending: true, openKey: "story:", activeKey: "story:", direction: "Make it darker." });
      return inProvider(storyDialog());
    },
  ],
  [
    "generate-dialog-running-elapsed.html",
    () => {
      providerState({ pending: true, openKey: "story:", activeKey: "story:" });
      // Elapsed's clock, 75 seconds after the submission.
      mocks.stateOverrides.push({ initial: GOLDEN_NOW.getTime(), value: GOLDEN_NOW.getTime() + 75_000 });
      return inProvider(storyDialog());
    },
  ],
  [
    "generate-dialog-running-character.html",
    () => {
      providerState({ pending: true, openKey: "character:0", activeKey: "character:0" });
      return inProvider(characterDialog());
    },
  ],
  [
    "generate-dialog-error.html",
    () => {
      providerState({
        pending: false,
        openKey: "story:",
        activeKey: "story:",
        direction: "x".repeat(501),
        result: {
          key: "story:",
          state: { status: "error", message: "Check the direction and try again.", fieldErrors: { direction: ["Keep the direction under 500 characters."] } },
        },
      });
      return inProvider(storyDialog());
    },
  ],
  [
    "generate-dialog-error-message.html",
    () => {
      providerState({
        pending: false,
        openKey: "character:0",
        activeKey: "character:0",
        result: { key: "character:0", state: { status: "error", message: "The generation took too long and was stopped. You weren't charged." } },
      });
      return inProvider(characterDialog());
    },
  ],
  ...CREDIT_PATHS.map(
    ([name, creditPath]): Case => [
      `insufficient-credits-${name}.html`,
      () => createElement(InsufficientCreditsAlert, { id: "x-blocked", cost: 20, balance: 4, creditPath }),
    ],
  ),
  ["insufficient-credits-one.html", () => createElement(InsufficientCreditsAlert, { id: "x-blocked", cost: 1, balance: 0, creditPath: UPGRADE })],

  ["generation-processing.html", () => createElement(GenerationProcessing, { label: "Writing the story" })],
  [
    "generation-processing-exhausted.html",
    () => {
      mocks.stateOverrides.push({ initial: false, value: true });
      return createElement(GenerationProcessing, { label: "Writing the story" });
    },
  ],
  [
    "generation-processing-checking.html",
    () => {
      mocks.stateOverrides.push({ initial: false, value: true });
      mocks.transitionPending = true;
      return createElement(GenerationProcessing, { label: "Writing the story" });
    },
  ],

  ["restore-version-button.html", () => createElement(RestoreVersionButton, { storyId: STORY_ID, versionId: V1, versionNumber: 1 })],
  [
    "restore-version-button-disabled.html",
    () =>
      createElement(RestoreVersionButton, {
        storyId: STORY_ID,
        versionId: V1,
        versionNumber: 1,
        disabledReason: "A generation is already running for this story. Wait for it to finish, then try again.",
      }),
  ],
  [
    "restore-version-button-pending.html",
    () => {
      mocks.transitionPending = true;
      return createElement(RestoreVersionButton, { storyId: STORY_ID, versionId: V1, versionNumber: 1 });
    },
  ],

  ["episode-scripts-no-outline.html", () => scripts("no-outline", LISTED_SCRIPTS)],
  ["episode-scripts-not-in-outline.html", () => scripts("not-in-outline", LISTED_SCRIPTS.slice(2))],
  ["episode-scripts-read-only.html", () => scripts("read-only", LISTED_SCRIPTS)],
  ["episode-scripts-unreadable.html", () => scripts("unreadable", LISTED_SCRIPTS)],
  ["episode-scripts-empty.html", () => scripts("no-outline", [])],

  [
    "story-content-full.html",
    () =>
      contentView(
        { bible: fullBible(), outline: fullOutline(4) },
        { episodeScripts: { 2: { hasScript: true, processing: false }, 3: { hasScript: true, processing: true }, 4: { hasScript: false, processing: true } } },
      ),
  ],
  [
    "story-content-full-read-only.html",
    () =>
      contentView(
        { bible: fullBible(), outline: fullOutline(4) },
        { editable: false, meta: "Version 1 (read-only)", episodeScripts: { 2: { hasScript: true, processing: false } } },
      ),
  ],
  ["story-content-outline-mismatch.html", () => contentView({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(3) }, { episodeCount: 12 })],
  ["story-content-sparse.html", () => contentView({ bible: sparseBible(), outline: fullOutline(3) })],
  ["story-content-no-outline.html", () => contentView({ bible: sampleStoryBible(), outline: null })],
  ["story-content-no-outline-one-script.html", () => contentView({ bible: sampleStoryBible(), outline: null }, { scriptsListedSeparately: 1 })],
  ["story-content-no-outline-scripts.html", () => contentView({ bible: sampleStoryBible(), outline: null }, { scriptsListedSeparately: 3, episodeCount: 8 })],
  [
    "story-content-no-outline-read-only.html",
    () => contentView({ bible: sampleStoryBible(), outline: null }, { editable: false, scriptsListedSeparately: 2, meta: "Version 1 (read-only)" }),
  ],

  ["brief-fields.html", () => briefFields(BRIEF)],
  ["brief-fields-empty-options.html", () => briefFields(EMPTY_BRIEF, { projects: [], analyses: [] })],
  ["brief-fields-errors.html", () => briefFields(EMPTY_BRIEF, { errors: SERVER_FIELD_ERRORS, idPrefix: "edit-brief-00000000" })],
  ["brief-fields-disabled.html", () => briefFields(BRIEF, { disabled: true })],
  ["brief-fields-premise-short.html", () => briefFields({ ...BRIEF, premise: "  A ferry captain  " })],
  ["brief-fields-premise-over.html", () => briefFields({ ...BRIEF, premise: "a".repeat(4_321) })],
  ["brief-fields-premise-limit.html", () => briefFields({ ...BRIEF, premise: "b".repeat(4_000) })],

  ["new-story-form.html", () => newStoryForm()],
  ["new-story-form-options.html", () => newStoryForm({ projects: PROJECT_OPTIONS, analyses: ANALYSIS_OPTIONS })],
  ["new-story-form-twenty-episodes.html", () => newStoryForm({ defaults: { ...BRIEF, episodeCount: "20", episodeLengthSeconds: "180" } })],
  ["new-story-form-insufficient.html", () => newStoryForm({ balance: 4 })],
  ["new-story-form-insufficient-unavailable.html", () => newStoryForm({ balance: 4, creditPath: { kind: "unavailable" } })],
  ["new-story-form-balance-one.html", () => newStoryForm({ balance: 1 })],
  ["new-story-form-balance-unavailable.html", () => newStoryForm({ balance: null })],
  ["new-story-form-ai-unavailable.html", () => newStoryForm({ available: false })],
  ["new-story-form-ai-unavailable-low-balance.html", () => newStoryForm({ available: false, balance: 0 })],
  [
    "new-story-form-pending-generate.html",
    () => {
      mocks.actionStates.push({ state: IDLE, pending: true });
      return newStoryForm();
    },
  ],
  [
    "new-story-form-pending-save.html",
    () => {
      mocks.actionStates.push({ state: IDLE, pending: true });
      return newStoryForm({ balance: 4 });
    },
  ],
  [
    "new-story-form-error-message.html",
    () => {
      mocks.actionStates.push({ state: { status: "error", message: "We couldn't save your story. Please try again." }, pending: false });
      return newStoryForm();
    },
  ],
  [
    "new-story-form-field-errors.html",
    () => {
      mocks.actionStates.push({ state: { status: "error", fieldErrors: SERVER_FIELD_ERRORS }, pending: false });
      return newStoryForm({ defaults: EMPTY_BRIEF });
    },
  ],
  [
    "new-story-form-local-errors.html",
    () => {
      mocks.actionStates.push({ state: { status: "error", fieldErrors: checkBrief({ ...EMPTY_BRIEF, premise: "short" }) }, pending: false });
      return newStoryForm({ defaults: { ...EMPTY_BRIEF, premise: "short" } });
    },
  ],

  ["edit-brief-dialog.html", editBriefDialog],
  [
    "edit-brief-dialog-error-message.html",
    () => {
      mocks.actionStates.push({ state: { status: "error", message: "We couldn't save your brief. Please try again." }, pending: false });
      return editBriefDialog();
    },
  ],
  [
    "edit-brief-dialog-field-errors.html",
    () => {
      mocks.actionStates.push({ state: { status: "error", fieldErrors: SERVER_FIELD_ERRORS }, pending: false });
      return editBriefDialog();
    },
  ],
  [
    "edit-brief-dialog-pending.html",
    () => {
      mocks.actionStates.push({ state: IDLE, pending: true });
      return editBriefDialog();
    },
  ],
  [
    "edit-brief-dialog-episodes-changed.html",
    () => {
      // The dialog's open flag, then the form's values with a new episode count.
      mocks.stateOverrides.push({ initial: false, value: false }, { initial: BRIEF, value: { ...BRIEF, episodeCount: "12" } });
      return editBriefDialog();
    },
  ],
];

// ------------------------------------------------------------------ label outputs

type VersionLike = Pick<StoryVersionSummary, "kind" | "target" | "baseVersionId">;

const LABEL_VERSIONS: [string, VersionLike][] = [
  ["story original", { kind: "story", target: null, baseVersionId: null }],
  ["story regenerated", { kind: "story", target: null, baseVersionId: V1 }],
  ["outline", { kind: "outline", target: null, baseVersionId: V1 }],
  ["outline first", { kind: "outline", target: null, baseVersionId: null }],
  ["character 0", { kind: "character", target: 0, baseVersionId: V1 }],
  ["character 1", { kind: "character", target: 1, baseVersionId: V1 }],
  ["character out of range", { kind: "character", target: 7, baseVersionId: V1 }],
  ["character no target", { kind: "character", target: null, baseVersionId: V1 }],
  ["episode 4", { kind: "episode", target: 4, baseVersionId: V1 }],
  ["episode 1", { kind: "episode", target: 1, baseVersionId: V1 }],
  ["episode no target", { kind: "episode", target: null, baseVersionId: V1 }],
];

const RETRY_CONTEXTS = [
  { hasOutline: false, episodeCount: 10 },
  { hasOutline: true, episodeCount: 12 },
  { hasOutline: true, episodeCount: 3 },
  { hasOutline: false, episodeCount: 20 },
];

function labelOutputs() {
  const credits = [0, 1, 2, 5, 15, 20, 1_000, 12_345];
  const outcomes: Record<string, unknown> = {};
  for (const status of ["completed", "processing", "failed"] as const) {
    for (const creditsRefunded of [false, true]) {
      for (const creditsCharged of [0, 1, 15, 1_000]) {
        outcomes[`${status} refunded=${creditsRefunded} charged=${creditsCharged}`] = generationCreditOutcome({ status, creditsCharged, creditsRefunded });
      }
    }
  }
  return {
    CHARACTER_ROLE_LABELS,
    OPERATION_NOUNS,
    STORY_SECTIONS,
    creditsLabel: Object.fromEntries(credits.map((amount) => [amount, creditsLabel(amount)])),
    storyStateLabel: Object.fromEntries(STORY_STATES.map(([name, state]) => [name, storyStateLabel(state)])),
    versionChangeLabel: Object.fromEntries(
      LABEL_VERSIONS.map(([name, v]) => [name, { withNames: versionChangeLabel(v, NAMES), withoutNames: versionChangeLabel(v) }]),
    ),
    generatingLabel: Object.fromEntries(
      LABEL_VERSIONS.map(([name, v]) => [name, { withNames: generatingLabel(v, NAMES), withoutNames: generatingLabel(v) }]),
    ),
    storyGenerationDescription: {
      first: storyGenerationDescription({ regenerate: false, hasOutline: false }),
      "first (hasOutline)": storyGenerationDescription({ regenerate: false, hasOutline: true }),
      regenerate: storyGenerationDescription({ regenerate: true, hasOutline: false }),
      "regenerate with outline": storyGenerationDescription({ regenerate: true, hasOutline: true }),
    },
    outlineGenerationDescription: Object.fromEntries(
      [1, 3, 10, 20].flatMap((episodeCount) =>
        [false, true].map((hasOutline) => [
          `${episodeCount} episodes hasOutline=${hasOutline}`,
          outlineGenerationDescription({ hasOutline, episodeCount }),
        ]),
      ),
    ),
    retryCopy: Object.fromEntries(
      LABEL_VERSIONS.flatMap(([name, v]) =>
        RETRY_CONTEXTS.map((context) => [
          `${name} · hasOutline=${context.hasOutline} episodes=${context.episodeCount}`,
          { withNames: retryCopy(v, NAMES, context), withoutNames: retryCopy(v, [], context) },
        ]),
      ),
    ),
    generationCreditOutcome: outcomes,
  };
}

function briefOutputs() {
  const premise = (length: number) => "p".repeat(length);
  return {
    EMPTY_BRIEF,
    BRIEF_FIELD_ORDER,
    briefValues: {
      full: briefValues(story({ ...FULL_BRIEF, projectId: PROJECT.id, sourceAnalysisId: ANALYSIS.id })),
      minimal: briefValues(story({ genre: null, platform: null })),
    },
    briefFieldId: Object.fromEntries(
      BRIEF_FIELD_ORDER.map((field) => [field, [briefFieldId("new-story", field), briefFieldId("edit-brief-00000000", field)]]),
    ),
    checkBrief: {
      valid: checkBrief(BRIEF),
      empty: checkBrief(EMPTY_BRIEF),
      "whitespace title": checkBrief({ ...BRIEF, title: "   " }),
      "premise 19": checkBrief({ ...BRIEF, premise: premise(19) }),
      "premise 20": checkBrief({ ...BRIEF, premise: premise(20) }),
      "premise padded": checkBrief({ ...BRIEF, premise: `   ${premise(19)}   ` }),
      "premise 4000": checkBrief({ ...BRIEF, premise: premise(4_000) }),
      "premise 4001": checkBrief({ ...BRIEF, premise: premise(4_001) }),
      "both 4001": checkBrief({ ...BRIEF, title: "", premise: premise(4_001) }),
    },
    withCurrentOption: {
      "no current": withCurrentOption(PROJECT_OPTIONS, null, "Current project"),
      "current listed": withCurrentOption(PROJECT_OPTIONS, PROJECT.id, "Current project"),
      "current missing": withCurrentOption(PROJECT_OPTIONS, "00000000-0000-4000-8000-0000000000cf", "Current project"),
      "current missing, empty list": withCurrentOption([], ANALYSIS.id, "Current inspiration"),
    },
  };
}

function scriptListOutputs() {
  const listed = [
    { episodeNumber: 12, hasScript: true, processing: false, updatedAt: "t" },
    { episodeNumber: 2, hasScript: true, processing: false, updatedAt: "t" },
    { episodeNumber: 5, hasScript: false, processing: true, updatedAt: "t" },
    { episodeNumber: 7, hasScript: false, processing: false, updatedAt: "t" },
  ];
  const titles = new Map([
    [2, "The Deed"],
    [5, "Low Tide"],
  ]);
  return {
    "not-in-outline": scriptsOutsideOutline(listed, { readable: true, outlineTitles: titles, editable: true }),
    "no-outline": scriptsOutsideOutline(listed, { readable: true, outlineTitles: null, editable: true }),
    "read-only": scriptsOutsideOutline(listed, { readable: true, outlineTitles: titles, editable: false }),
    unreadable: scriptsOutsideOutline(listed, { readable: false, outlineTitles: null, editable: true }),
  };
}

// ------------------------------------------------------------------ metadata

type MetadataModule = { default?: unknown; metadata?: unknown; generateMetadata?: (props: never, parent: never) => unknown };

/** A page's or layout's metadata, static or generated (the migration may turn one into the other). */
async function resolveMetadata(mod: MetadataModule, props: unknown = {}): Promise<unknown> {
  if (typeof mod.generateMetadata === "function") {
    return (await mod.generateMetadata(props as never, Promise.resolve({}) as never)) ?? null;
  }
  return mod.metadata ?? null;
}

const storyProps = { params: Promise.resolve({ id: STORY_ID }), searchParams: Promise.resolve({}) };

const METADATA_CASES: [string, () => Promise<unknown>][] = [
  ["stories", () => resolveMetadata(storiesPageModule)],
  ["stories/loading", () => resolveMetadata(storiesLoadingModule)],
  ["stories/new", () => resolveMetadata(newStoryPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) })],
  ["stories/new/loading", () => resolveMetadata(newStoryLoadingModule)],
  [
    "stories/[id]",
    () => {
      mocks.getStory.mockResolvedValue(story());
      return resolveMetadata(storyPageModule, storyProps);
    },
  ],
  [
    "stories/[id] (not found)",
    () => {
      mocks.getStory.mockResolvedValue(null);
      return resolveMetadata(storyPageModule, storyProps);
    },
  ],
  [
    "stories/[id] (unreadable)",
    () => {
      mocks.getStory.mockRejectedValue(new Error("db down"));
      return resolveMetadata(storyPageModule, storyProps);
    },
  ],
  ["stories/[id]/loading", () => resolveMetadata(storyLoadingModule)],
  ["stories/[id]/not-found", () => resolveMetadata(storyNotFoundModule)],
];

// ------------------------------------------------------------------ handlers

function briefFormData(values: StoryBriefValues = BRIEF, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [field, value] of Object.entries({ ...values, ...extra })) data.set(field, value);
  return data;
}

function generateFormData(operation: StoryOperation, target = ""): FormData {
  const data = new FormData();
  data.set("storyId", STORY_ID);
  data.set("baseVersionId", V1);
  data.set("operation", operation);
  data.set("target", target);
  data.set("shownEpisodeCount", "10");
  data.set("direction", "");
  return data;
}

/** Runs `step` and returns what it answered plus the toasts it showed. */
async function observe(step: () => Promise<unknown>) {
  mocks.toasts = [];
  mocks.stateUpdates = [];
  mocks.transitions = [];
  const answer = await step();
  await Promise.all(mocks.transitions);
  const announcements = mocks.stateUpdates.filter((value): value is string => typeof value === "string" && value.includes(" "));
  return { answer: answer ?? null, toasts: mocks.toasts, ...(announcements.length ? { announcements } : {}) };
}

/** The click handler of the only button with one in the last render. */
function clickHandler(): () => void {
  const handlers = mocks.buttons.map((props) => props.onClick).filter((handler) => typeof handler === "function");
  expect(handlers).toHaveLength(1);
  return handlers[0] as () => void;
}

async function handlerOutputs() {
  const out: Record<string, unknown> = {};

  renderHtml(newStoryForm());
  const create = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
  out["NewStoryForm: connection lost"] = await observe(() => {
    mocks.createStoryAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    return create(IDLE, briefFormData(BRIEF, { intent: "generate" }));
  });

  mocks.actions = [];
  renderHtml(editBriefDialog());
  const save = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
  out["EditBriefDialog: connection lost"] = await observe(() => {
    mocks.updateStoryBriefAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    return save(IDLE, briefFormData(BRIEF, { storyId: STORY_ID }));
  });
  out["EditBriefDialog: saved"] = await observe(() => {
    mocks.updateStoryBriefAction.mockResolvedValueOnce({ status: "success" });
    return save(IDLE, briefFormData(BRIEF, { storyId: STORY_ID }));
  });

  mocks.actions = [];
  renderHtml(inProvider(storyDialog()));
  const generate = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
  out["StoryGenerationProvider: connection lost (dialog closed)"] = await observe(() => {
    mocks.generateStoryAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    return generate(IDLE, generateFormData("story"));
  });
  out["StoryGenerationProvider: generated (dialog closed)"] = await observe(() => {
    mocks.generateStoryAction.mockResolvedValueOnce({ status: "success" });
    return generate(IDLE, generateFormData("story"));
  });
  out["StoryGenerationProvider: failed without a message (dialog closed)"] = await observe(() => {
    mocks.generateStoryAction.mockResolvedValueOnce({ status: "error" });
    return generate(IDLE, generateFormData("character", "1"));
  });

  mocks.buttons = [];
  renderHtml(createElement(RestoreVersionButton, { storyId: STORY_ID, versionId: V2, versionNumber: 2 }));
  const restore = clickHandler();
  out["RestoreVersionButton: connection lost"] = await observe(async () => {
    mocks.restoreStoryVersionAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    restore();
  });
  out["RestoreVersionButton: restored"] = await observe(async () => {
    mocks.restoreStoryVersionAction.mockResolvedValueOnce({ status: "ok" });
    restore();
  });

  mocks.buttons = [];
  renderHtml(storyList({ items: STORY_ITEMS.slice(0, 2), nextCursor: "cursor-1" }));
  const loadMore = clickHandler();
  out["StoryList: connection lost"] = await observe(async () => {
    mocks.loadMoreStories.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    loadMore();
  });
  out["StoryList: loaded two"] = await observe(async () => {
    mocks.loadMoreStories.mockResolvedValueOnce({ status: "ok", page: { items: STORY_ITEMS.slice(2), nextCursor: null } });
    loadMore();
  });
  out["StoryList: loaded one"] = await observe(async () => {
    mocks.loadMoreStories.mockResolvedValueOnce({ status: "ok", page: { items: STORY_ITEMS.slice(3), nextCursor: "cursor-2" } });
    loadMore();
  });
  out["StoryList: nothing new"] = await observe(async () => {
    mocks.loadMoreStories.mockResolvedValueOnce({ status: "ok", page: { items: STORY_ITEMS.slice(0, 1), nextCursor: null } });
    loadMore();
  });

  return out;
}

// ------------------------------------------------------------------ setup

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.locale = "en";
  mocks.toasts = [];
  mocks.actionStates = [];
  mocks.actions = [];
  mocks.transitionPending = false;
  mocks.transitions = [];
  mocks.stateOverrides = [];
  mocks.stateUpdates = [];
  mocks.buttons = [];
  mocks.isAIConfigured.mockReturnValue(true);
  mocks.getAnalysis.mockResolvedValue(null);
  mocks.listAnalyses.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getProjects.mockResolvedValue([]);
  mocks.listStories.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 100, lifetimeCredits: 100 });
  mocks.getCreditTopUpPath.mockResolvedValue(UPGRADE);
  mocks.settleUnfinished.mockResolvedValue(undefined);
  // Media is invite-only: unavailable unless a case says otherwise.
  mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
  mocks.settleMedia.mockResolvedValue(undefined);
  mocks.getMediaService.mockImplementation(() => ({ getAvailability: mocks.getAvailability, settleUnfinished: mocks.settleMedia }));
  mocks.listStoryCharacterMedia.mockResolvedValue([]);
  seed();
});

// R-15: no drafted looks unless a case says otherwise (a case's own answer never leaks into the next one).
beforeEach(() => {
  looks.getStoryLookDrafts.mockReset();
  looks.getStoryLookDrafts.mockImplementation(async () => looks.none());
});

// R-15 phase 2: no locations unless a case says otherwise.
beforeEach(() => {
  places.getStoryLocations.mockReset();
  places.getStoryLocations.mockImplementation(async () => places.none());
});

/** Every queued hook answer was used: the render reached the state its golden names. */
function expectQueuesUsed() {
  expect(mocks.stateOverrides, "unused useState overrides").toEqual([]);
  expect(mocks.actionStates, "unused useActionState answers").toEqual([]);
}

// ------------------------------------------------------------------ English goldens

describe("Story Generator English renders are unchanged by the phase 2 migration", () => {
  it.each(PAGE_CASES)("page %s", async (name, build) => {
    golden(AREA, name, html(await build()));
    expectQueuesUsed();
  });

  it("the story page 404s for a story that isn't there", async () => {
    mocks.readStory.mockResolvedValue(null);
    await expect(renderStoryPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each(COMPONENT_CASES)("component %s", async (name, build) => {
    golden(AREA, name, html(await build()));
    expectQueuesUsed();
  });

  it("metadata", async () => {
    const out: Record<string, unknown> = {};
    for (const [name, resolve] of METADATA_CASES) out[name] = await resolve();
    golden(AREA, "metadata.json", json(out));
  });

  it("label helpers", () => golden(AREA, "labels.json", json(labelOutputs())));
  it("brief values", () => golden(AREA, "brief-values.json", json(briefOutputs())));
  it("scripts outside the outline", () => golden(AREA, "episode-script-list.json", json(scriptListOutputs())));
  it("messages shown by event handlers (toasts, connection errors, announcements)", async () => {
    golden(AREA, "client-messages.json", json(await handlerOutputs()));
  });
});

describe("the cast's drafted looks on the story page (R-15; new renders)", () => {
  it.each(LOOK_PAGE_CASES)("page %s", async (name, build) => {
    golden(AREA, name, html(await build()));
    expectQueuesUsed();
  });

  it("reads them with the references only: the current version's cast, media available", async () => {
    await looksPage(lookDrafts());
    // With the characters the current bible makes minors (lib/visual-bible/minors.ts): none in the sample bible.
    expect(looks.getStoryLookDrafts).toHaveBeenCalledWith(STORY_ID, V1, new Map());

    looks.getStoryLookDrafts.mockClear();
    mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
    seed();
    const unavailable = visibleText(html(await renderStoryPage()));
    expect(looks.getStoryLookDrafts).not.toHaveBeenCalled();
    expect(unavailable).not.toContain(EN.m.media.looks.intro);

    mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: withOutline() },
    });
    await renderStoryPage({ version: V1 });
    expect(looks.getStoryLookDrafts).not.toHaveBeenCalled();
  });
});

describe("the story's locations on the story page (R-15 phase 2; new renders)", () => {
  it.each(LOCATION_PAGE_CASES)("page %s", async (name, build) => {
    golden(AREA, name, html(await build()));
    expectQueuesUsed();
  });

  it("reads them with the references only: the current version's outline, media available", async () => {
    seed({ contents: { [V1]: withOutline(3) } });
    await locationsPage(populatedLocations(), () => seed({ contents: { [V1]: withOutline(3) } }));
    expect(places.getStoryLocations).toHaveBeenCalledWith(STORY_ID, [1, 2, 3]);

    places.getStoryLocations.mockClear();
    mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
    seed();
    const unavailable = visibleText(html(await renderStoryPage()));
    expect(places.getStoryLocations).not.toHaveBeenCalled();
    expect(unavailable).not.toContain(EN.m.media.locations.title);
    expect(unavailable).not.toContain(EN.m.media.references.sectionTitle);

    mocks.getAvailability.mockResolvedValue(MEDIA_GEMINI);
    seed({
      detail: story({ currentVersionId: V2 }),
      versions: [version(V2, { versionNumber: 2, baseVersionId: V1 }), version(V1)],
      contents: { [V1]: withOutline(), [V2]: withOutline() },
    });
    await renderStoryPage({ version: V1 });
    expect(places.getStoryLocations).not.toHaveBeenCalled();
  });

  it("covers every case once (unique golden names, none shared with the cases above)", () => {
    const names = LOCATION_PAGE_CASES.map(([name]) => name);
    const earlier = new Set([...PAGE_CASES, ...LOOK_PAGE_CASES, ...COMPONENT_CASES].map(([name]) => name));
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => earlier.has(name))).toEqual([]);
  });
});

describe("request ids carry no copy", () => {
  it("are v4 UUIDs, with or without crypto.randomUUID", async () => {
    const { newRequestId } = await vi.importActual<typeof import("@/components/stories/request-id")>("@/components/stories/request-id");
    expect(newRequestId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(0xab) });
    try {
      expect(newRequestId()).toBe("abababab-abab-4bab-abab-abababababab");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the hook stubs", () => {
  it("number React's ids by first appearance", () => {
    expect(stableIds('<a id="_R_abc_" for="_R_abc_"></a><b id="character-_R_x1_"></b>')).toBe(
      '<a id="_R_id1_" for="_R_id1_"></a><b id="character-_R_id2_"></b>',
    );
  });

  it("refuse an override the component didn't ask for", () => {
    mocks.stateOverrides.push({ initial: "something else", value: true });
    expect(() => renderHtml(createElement(GenerationProcessing, { label: "Writing the story" }))).toThrow(/hook order changed/);
    mocks.stateOverrides = [];
  });
});

// ------------------------------------------------------------------ zh-CN

/*
 * The same cases in Chinese (review item R-14, phase 2): no English app copy
 * (lib/i18n/messages/en/app) may show in a Chinese render, and every page's
 * main heading is Chinese. The fixtures' own English (titles, AI output,
 * names, directions) is data and stays; so do the server's messages, which
 * phase 3 translates. Server components get the page's `i18n` from their
 * caller, so the component cases hand it to them (`inChinese`), and copy the
 * cases pass as props in place of a page (dialog titles, blocked reasons) is
 * passed in Chinese, as the page would.
 */

const ZH = getAppI18n("zh-CN");
const EN = getAppI18n("en");
const CJK = /[㐀-鿿]/;

/** Every string in a value. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/** English → Chinese, leaf by leaf, for two values of the same shape. */
function pairs(enValue: unknown, zhValue: unknown, out = new Map<string, string>()): Map<string, string> {
  if (typeof enValue === "string" && typeof zhValue === "string") {
    if (!out.has(enValue)) out.set(enValue, zhValue);
  } else if (enValue && typeof enValue === "object" && zhValue && typeof zhValue === "object") {
    for (const [key, child] of Object.entries(enValue)) pairs(child, (zhValue as Record<string, unknown>)[key], out);
  }
  return out;
}

/** The copy the cases write into props, as a Chinese page passes it. */
const ZH_INPUTS = pairs(EN.m.stories, ZH.m.stories);
pairs(storyGenerationDescription({ regenerate: true, hasOutline: true }), storyGenerationDescription({ regenerate: true, hasOutline: true }, ZH), ZH_INPUTS);
pairs(
  { name: t(EN.m.stories.content.characters.regenerateTitle, { name: "Mara Quinn" }), meta: "Version 1 (read-only)" },
  { name: t(ZH.m.stories.content.characters.regenerateTitle, { name: "Mara Quinn" }), meta: t(ZH.m.stories.storyPage.metaReadOnly, { number: 1 }) },
  ZH_INPUTS,
);
ZH_INPUTS.set(
  "Version 2 · current · Oct 2, 2026, 10:00 AM UTC",
  `${t(ZH.m.stories.storyPage.metaCurrent, { number: 2 })} · ${formatDateTime("2026-10-02T10:00:00.000Z", "zh-CN")}`,
);
// checkBrief's messages (the local-errors case), and the server's equal ones.
pairs(checkBrief({ ...EMPTY_BRIEF, premise: "short" }), checkBrief({ ...EMPTY_BRIEF, premise: "short" }, ZH), ZH_INPUTS);

const toChinese = (value: unknown): unknown =>
  typeof value === "string"
    ? (ZH_INPUTS.get(value) ?? value)
    : Array.isArray(value)
      ? value.map(toChinese)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toChinese(child)]))
        : value;

/** Server components: they render copy from the `i18n` their caller passes. */
const SERVER_COMPONENTS = new Set<unknown>([
  StoryBriefCard,
  VersionHistory,
  FailedGeneration,
  EpisodeScriptList,
  StoryContentView,
  StoryStatusBadge,
]);
const COPY_PROPS = ["title", "description", "triggerLabel", "confirmLabel", "directionPlaceholder", "blockedReason", "disabledReason", "label", "meta"];

/** A component case's tree as a Chinese page renders it. */
function inChinese(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(inChinese);
  if (!isValidElement(node)) return node;
  const props = node.props as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const name of COPY_PROPS) if (typeof props[name] === "string") next[name] = toChinese(props[name]);
  if (props.errors) next.errors = toChinese(props.errors);
  if (SERVER_COMPONENTS.has(node.type)) next.i18n = ZH;
  if (props.children !== undefined) next.children = inChinese(props.children as ReactNode);
  return cloneElement(node, next);
}

/** Answers queued for useActionState, with their copy in Chinese. */
function actionStatesInChinese() {
  mocks.actionStates = mocks.actionStates.map((entry) => {
    const state = entry.state as { fieldErrors?: unknown };
    return state.fieldErrors ? { ...entry, state: { ...state, fieldErrors: toChinese(state.fieldErrors) } } : entry;
  });
}

const FAILURE_MESSAGES = ERROR_CODES.map((code) => describeStoryFailure(code));

/** The fixtures' English: data (titles, AI output, names, directions) and the server's messages (phase 3). */
const FIXTURE_TEXT = [
  ...strings([sampleStoryBible(), fullBible(), sparseBible(), sampleEpisodeOutline(20), fullOutline(4)]),
  ...strings([STORY_ITEMS, PROJECT, PROJECT_2, ANALYSIS, ANALYSIS_2, BRIEF, FULL_BRIEF, story(), LISTED_SCRIPTS, HISTORY_MIXED]),
  ...strings([NAMES, EXTRA_CAST, mediaEntry("Mara Quinn"), "Captain Rhee", "Faster pacing.", "Raise the stakes.", "Make him kinder.", "Make it darker."]),
  ...strings(SERVER_FIELD_ERRORS),
  ...FAILURE_MESSAGES,
  "Check the direction and try again.",
  "Keep the direction under 500 characters.",
  "The generation took too long and was stopped. You weren't charged.",
  "We couldn't save your story. Please try again.",
  "We couldn't save your brief. Please try again.",
];

const zhHtml = (element: ReactNode) => stableIds(renderHtml(element as ReactElement, "zh-CN"));

/** The text of the first <tag> whose text isn't fixture data. */
function headingText(markup: string, tag: string): string | null {
  for (const match of markup.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))) {
    const text = visibleText(match[1]);
    if (text && !FIXTURE_TEXT.includes(text)) return text;
  }
  return null;
}

function expectChinese(markup: string, { page = false } = {}) {
  const text = visibleText(markup);
  expect(englishLeaks(text, FIXTURE_TEXT), "English app copy in the Chinese render").toEqual([]);
  if (page) {
    // The page's main heading: its <h1>, or (when that is the story's own title) its first section heading.
    const heading = headingText(markup, "h1") ?? headingText(markup, "h2") ?? text;
    expect(heading, "main heading").toMatch(CJK);
  } else if (text) {
    expect(text).toMatch(CJK);
  }
}

describe("zh-CN", () => {
  beforeAll(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });

  it.each(PAGE_CASES)("page %s", async (name, build) => {
    const element = await build();
    actionStatesInChinese();
    expectChinese(zhHtml(element), { page: true });
    expectQueuesUsed();
  });

  it.each(COMPONENT_CASES)("component %s", async (name, build) => {
    const element = await build();
    actionStatesInChinese();
    expectChinese(zhHtml(inChinese(element)));
    expectQueuesUsed();
  });

  it.each(LOOK_PAGE_CASES)("page %s (R-15 looks)", async (name, build) => {
    const markup = zhHtml(await build());
    const text = visibleText(markup);
    expect(englishLeaks(text, [...FIXTURE_TEXT, ...LOOK_FIXTURE_TEXT]), "English app copy in the Chinese render").toEqual([]);
    const attributes = [...markup.matchAll(/ (?:aria-label|alt|title|placeholder)="([^"]*)"/g)].map((match) => visibleText(match[1])).join(" \n ");
    expect(englishLeaks(attributes, [...FIXTURE_TEXT, ...LOOK_FIXTURE_TEXT]), "English app copy in accessible names").toEqual([]);
    // The section's AI row speaks Chinese (unless the drafts couldn't be read: then its notice does).
    expect(text).toContain(name.endsWith("unreadable.html") ? ZH.m.media.looks.unreadable : ZH.m.media.looks.intro);
    expectQueuesUsed();
  });

  it.each(LOCATION_PAGE_CASES)("page %s (R-15 locations)", async (name, build) => {
    const markup = zhHtml(await build());
    const text = visibleText(markup);
    const fixtures = [...FIXTURE_TEXT, ...LOCATION_FIXTURE_TEXT];
    expect(englishLeaks(text, fixtures), "English app copy in the Chinese render").toEqual([]);
    const attributes = [...markup.matchAll(/ (?:aria-label|alt|title|placeholder)="([^"]*)"/g)].map((match) => visibleText(match[1])).join(" \n ");
    expect(englishLeaks(attributes, fixtures), "English app copy in accessible names").toEqual([]);
    // The section's heading and the Locations subsection speak Chinese (unless the locations couldn't be read: then its notice does).
    expect(text).toContain(ZH.m.media.references.sectionTitle);
    expect(text).toContain(name.endsWith("unreadable.html") ? ZH.m.media.locations.unreadable : ZH.m.media.locations.description);
    expectQueuesUsed();
  });

  it("metadata", async () => {
    for (const [name, resolve] of METADATA_CASES) {
      const title = ((await resolve()) as { title?: unknown } | null)?.title;
      if (typeof title !== "string" || FIXTURE_TEXT.includes(title)) continue;
      expect(title, name).toMatch(CJK);
      expect(englishLeaks(title), name).toEqual([]);
    }
  });

  it("label helpers", () => {
    const versions = LABEL_VERSIONS.map(([, version]) => version);
    const outputs = [
      ...(["protagonist", "antagonist", "love_interest", "ally", "rival", "family", "mentor", "other"] as const).map((role) =>
        characterRoleLabel(role, ZH),
      ),
      ...strings(operationNouns(ZH)),
      ...storySections(ZH).map((section) => section.label),
      ...[0, 1, 15, 1_000].map((amount) => creditsLabel(amount, ZH)),
      ...STORY_STATES.map(([, state]) => storyStateLabel(state, ZH)),
      ...versions.flatMap((version) => [versionChangeLabel(version, NAMES, ZH), versionChangeLabel(version, [], ZH)]),
      ...versions.flatMap((version) => [generatingLabel(version, NAMES, ZH), generatingLabel(version, [], ZH)]),
      ...[false, true].flatMap((regenerate) =>
        [false, true].map((hasOutline) => storyGenerationDescription({ regenerate, hasOutline }, ZH)),
      ),
      ...[1, 10, 20].flatMap((episodeCount) =>
        [false, true].map((hasOutline) => outlineGenerationDescription({ hasOutline, episodeCount }, ZH)),
      ),
      ...versions.flatMap((version) =>
        RETRY_CONTEXTS.flatMap((context) => [...strings(retryCopy(version, NAMES, context, ZH)), ...strings(retryCopy(version, [], context, ZH))]),
      ),
      ...(["completed", "processing", "failed"] as const).flatMap((status) =>
        [false, true].flatMap((creditsRefunded) => {
          const { label, description } = generationCreditOutcome({ status, creditsCharged: 15, creditsRefunded }, ZH);
          return [label, description];
        }),
      ),
      ...strings(checkBrief(EMPTY_BRIEF, ZH)),
      ...strings(checkBrief({ ...BRIEF, premise: "p".repeat(4_001) }, ZH)),
    ];
    for (const output of outputs) {
      expect(output).toMatch(CJK);
      expect(englishLeaks(output, NAMES), output).toEqual([]);
    }
  });

  it("messages shown by event handlers (toasts, connection errors, announcements)", async () => {
    const messages: unknown[] = [];
    const collect = async (step: () => Promise<unknown>) => {
      const { answer, toasts, ...rest } = await observe(step);
      messages.push((answer as { message?: string } | null)?.message ?? null, ...toasts.map(([, message]) => message), ...strings(rest));
    };

    renderHtml(newStoryForm(), "zh-CN");
    const create = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
    await collect(() => {
      mocks.createStoryAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      return create(IDLE, briefFormData(BRIEF, { intent: "generate" }));
    });

    mocks.actions = [];
    renderHtml(editBriefDialog(), "zh-CN");
    const save = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
    await collect(() => {
      mocks.updateStoryBriefAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      return save(IDLE, briefFormData(BRIEF, { storyId: STORY_ID }));
    });
    await collect(() => {
      mocks.updateStoryBriefAction.mockResolvedValueOnce({ status: "success" });
      return save(IDLE, briefFormData(BRIEF, { storyId: STORY_ID }));
    });

    mocks.actions = [];
    renderHtml(inProvider(storyDialog()), "zh-CN");
    const generate = mocks.actions.at(-1) as (previous: FormState, formData: FormData) => Promise<FormState>;
    await collect(() => {
      mocks.generateStoryAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      return generate(IDLE, generateFormData("story"));
    });
    await collect(() => {
      mocks.generateStoryAction.mockResolvedValueOnce({ status: "success" });
      return generate(IDLE, generateFormData("story"));
    });
    await collect(() => {
      mocks.generateStoryAction.mockResolvedValueOnce({ status: "error" });
      return generate(IDLE, generateFormData("character", "1"));
    });

    mocks.buttons = [];
    renderHtml(createElement(RestoreVersionButton, { storyId: STORY_ID, versionId: V2, versionNumber: 2 }), "zh-CN");
    const restore = clickHandler();
    await collect(async () => {
      mocks.restoreStoryVersionAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      restore();
    });
    await collect(async () => {
      mocks.restoreStoryVersionAction.mockResolvedValueOnce({ status: "ok" });
      restore();
    });

    mocks.buttons = [];
    renderHtml(storyList({ items: STORY_ITEMS.slice(0, 2), nextCursor: "cursor-1" }), "zh-CN");
    const loadMore = clickHandler();
    await collect(async () => {
      mocks.loadMoreStories.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      loadMore();
    });
    await collect(async () => {
      mocks.loadMoreStories.mockResolvedValueOnce({ status: "ok", page: { items: STORY_ITEMS.slice(2), nextCursor: null } });
      loadMore();
    });
    await collect(async () => {
      mocks.loadMoreStories.mockResolvedValueOnce({ status: "ok", page: { items: STORY_ITEMS.slice(0, 1), nextCursor: null } });
      loadMore();
    });

    const shown = messages.filter((message): message is string => typeof message === "string");
    // Two connection errors, three toasts after saving or generating, two after restoring, two from "Load more", two announcements.
    expect(shown.length).toBeGreaterThanOrEqual(10);
    for (const message of shown) {
      expect(message).toMatch(CJK);
      expect(englishLeaks(message), message).toEqual([]);
    }
  });
});
