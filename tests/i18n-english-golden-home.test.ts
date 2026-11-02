import { BookOpen, Coins, FolderKanban, Plus, ScanSearch } from "lucide-react";
import { cloneElement, createElement, type ReactElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { BillingState } from "@/lib/db/billing";
import type { CreditSummary } from "@/lib/db/credits";
import type { AnalysisPage, AnalysisSummary } from "@/lib/db/analyses";
import type { EpisodeSummary } from "@/lib/db/episodes";
import type {
  CharacterMediaJob,
  ProjectMediaCharacter,
  ProjectMediaOverview,
  ProjectMediaShot,
  ProjectMediaShotGroup,
  ShotJob,
} from "@/lib/db/media";
import type { Profile } from "@/lib/db/profiles";
import type { Project } from "@/lib/db/projects";
import type { StoryPage, StorySummary } from "@/lib/db/stories";
import type { Locale } from "@/lib/i18n/config";
import type { MediaAvailability } from "@/lib/media/service";
import type { OnboardingFacts } from "@/lib/onboarding";
import type { ProjectFormState } from "@/lib/projects/actions";

import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "./support/i18n-golden";

/*
 * Golden English renders of the "home" area (review item R-14, phase 2): the
 * dashboard home, the projects pages and their components, the onboarding
 * guide and the project copy helpers. Captured from the code BEFORE the
 * phase 2 migration (fingerprints "en-app/home/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff) and
 * never regenerated during it: the migration must render English
 * byte-identically.
 *
 * Overlays (tabs, dialogs, alert dialogs, selects) are replaced by
 * pass-through elements so their content is in the HTML (every tab panel,
 * every dialog's title, description and buttons, every select option). Keep
 * these mocks unchanged: the comparison runs with them.
 *
 * Every case is a function in one of the *_CASES arrays, so a later zh-CN
 * block can run the same cases with mocks.locale = "zh-CN".
 */

type FormHookState = { state: unknown; pending: boolean; actions: ((...args: never[]) => unknown)[] };

const mocks = vi.hoisted(() => ({
  locale: "en" as Locale,
  user: { id: "", email: "" } as { id: string; email?: string },
  profile: null as Profile | null,
  projectCount: 0,
  projects: [] as Project[],
  project: null as Project | null,
  projectError: null as Error | null,
  credits: { status: "unavailable" } as CreditSummary,
  billing: null as BillingState | null,
  creditPath: { kind: "upgrade" } as CreditTopUpPath,
  analyses: null as AnalysisPage | Error | null,
  stories: null as StoryPage | Error | null,
  onboarding: null as OnboardingFacts | Error | null,
  episodes: new Map() as Map<string, EpisodeSummary[]> | Error,
  availability: { available: false, reason: "disabled" } as MediaAvailability | Error,
  mediaServiceError: null as Error | null,
  mediaOverview: null as ProjectMediaOverview | Error | null,
  /** useActionState: the actions passed to it, and a state / pending flag to render instead of the initial one. */
  form: { state: null, pending: false, actions: [] } as FormHookState,
  /** useSyncExternalStore: read this browser's snapshot instead of the server's (what renders after hydration). */
  browserSnapshot: false,
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
  /** Resolves a mocked read, or throws the Error it was given. */
  settle: async <T>(value: T | Error): Promise<T> => {
    if (value instanceof Error) throw value;
    return value;
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/request", () => ({
  getRequestLocale: async () => mocks.locale,
  getCookieLocale: async () => null,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: (action: (...args: never[]) => unknown, initialState: unknown, permalink?: string) => {
      mocks.form.actions.push(action);
      const [state, dispatch, pending] = actual.useActionState(action as never, initialState as never, permalink);
      return [mocks.form.state ?? state, dispatch, mocks.form.pending || pending];
    },
    useSyncExternalStore: <T>(subscribe: (onChange: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T) =>
      mocks.browserSnapshot ? getSnapshot() : actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot),
  };
});
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ user: mocks.user }) }));
vi.mock("@/lib/db/profiles", () => ({ getCurrentProfile: async () => mocks.profile }));
vi.mock("@/lib/db/projects", () => ({
  countProjects: async () => mocks.projectCount,
  getProjects: async (options?: { limit?: number }) => mocks.projects.slice(0, options?.limit ?? mocks.projects.length),
  getProject: async (id: string) => {
    if (mocks.projectError) throw mocks.projectError;
    return mocks.project?.id === id ? mocks.project : null;
  },
}));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: async () => mocks.credits }));
vi.mock("@/lib/db/billing", () => ({ getBillingState: async () => mocks.billing }));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: async () => mocks.creditPath }));
vi.mock("@/lib/db/analyses", () => ({ listAnalyses: async () => mocks.settle(mocks.analyses) }));
vi.mock("@/lib/db/stories", () => ({ listStories: async () => mocks.settle(mocks.stories) }));
vi.mock("@/lib/db/onboarding", () => ({ getOnboardingFacts: async () => mocks.settle(mocks.onboarding) }));
vi.mock("@/lib/db/episodes", () => ({ listEpisodesForStories: async () => mocks.settle(mocks.episodes) }));
vi.mock("@/lib/db/media", () => ({ listProjectMedia: async () => mocks.settle(mocks.mediaOverview) }));
vi.mock("@/lib/media/service", () => ({
  getMediaService: () => {
    if (mocks.mediaServiceError) throw mocks.mediaServiceError;
    return { getAvailability: async () => mocks.settle(mocks.availability) };
  },
}));
vi.mock("@/lib/media/actions", () => ({ cancelMediaJobAction: vi.fn() }));
vi.mock("@/lib/projects/actions", () => ({
  createProjectAction: vi.fn(),
  updateProjectAction: vi.fn(),
  deleteProjectAction: vi.fn(),
}));
vi.mock("@/lib/analyzer/history-actions", () => ({ loadMoreAnalyses: vi.fn() }));

// Overlays render their content inline (Radix only mounts it once opened, or only the active tab's).
type SlotProps = { children?: ReactNode; asChild?: boolean; className?: string };
vi.mock("@/components/ui/tabs", async () => {
  const { createElement: h } = await import("react");
  return {
    Tabs: ({ children, defaultValue, className }: SlotProps & { defaultValue?: string }) =>
      h("div", { "data-slot": "tabs", "data-default-value": defaultValue, className }, children),
    TabsList: ({ children, className }: SlotProps) => h("div", { "data-slot": "tabs-list", role: "tablist", className }, children),
    TabsTrigger: ({ children, value }: SlotProps & { value: string }) =>
      h("button", { "data-slot": "tabs-trigger", role: "tab", type: "button", "data-value": value }, children),
    TabsContent: ({ children, value, className }: SlotProps & { value: string }) =>
      h("div", { "data-slot": "tabs-content", role: "tabpanel", "data-value": value, className }, children),
  };
});
vi.mock("@/components/ui/dialog", async () => {
  const { createElement: h } = await import("react");
  const slot =
    (name: string, tag = "div") =>
    ({ children, asChild, className }: SlotProps) =>
      h(asChild ? "span" : tag, { "data-slot": name, className: asChild ? undefined : className }, children);
  return {
    Dialog: ({ children }: SlotProps) => h("div", { "data-slot": "dialog" }, children),
    DialogTrigger: slot("dialog-trigger"),
    DialogPortal: slot("dialog-portal"),
    DialogOverlay: slot("dialog-overlay"),
    DialogClose: slot("dialog-close", "button"),
    DialogContent: slot("dialog-content"),
    DialogHeader: slot("dialog-header"),
    DialogFooter: slot("dialog-footer"),
    DialogTitle: slot("dialog-title", "h2"),
    DialogDescription: slot("dialog-description", "p"),
  };
});
vi.mock("@/components/ui/alert-dialog", async () => {
  const { createElement: h } = await import("react");
  const slot =
    (name: string, tag = "div") =>
    ({ children, asChild, className }: SlotProps) =>
      h(asChild ? "span" : tag, { "data-slot": name, className: asChild ? undefined : className }, children);
  const button =
    (name: string) =>
    ({ children, disabled }: SlotProps & { disabled?: boolean }) =>
      h("button", { "data-slot": name, type: "button", disabled }, children);
  return {
    AlertDialog: slot("alert-dialog"),
    AlertDialogTrigger: slot("alert-dialog-trigger"),
    AlertDialogPortal: slot("alert-dialog-portal"),
    AlertDialogOverlay: slot("alert-dialog-overlay"),
    AlertDialogContent: slot("alert-dialog-content"),
    AlertDialogHeader: slot("alert-dialog-header"),
    AlertDialogFooter: slot("alert-dialog-footer"),
    AlertDialogMedia: slot("alert-dialog-media"),
    AlertDialogTitle: slot("alert-dialog-title", "h2"),
    AlertDialogDescription: slot("alert-dialog-description", "p"),
    AlertDialogAction: button("alert-dialog-action"),
    AlertDialogCancel: button("alert-dialog-cancel"),
  };
});
vi.mock("@/components/ui/select", async () => {
  const { createElement: h } = await import("react");
  const slot =
    (name: string) =>
    ({ children }: SlotProps) =>
      h("div", { "data-slot": name }, children);
  return {
    Select: ({ children, value }: SlotProps & { value?: string }) => h("div", { "data-slot": "select", "data-value": value }, children),
    SelectTrigger: ({ children, id, className, ...aria }: SlotProps & { id?: string; "aria-invalid"?: boolean; "aria-describedby"?: string }) =>
      h(
        "button",
        {
          "data-slot": "select-trigger",
          type: "button",
          role: "combobox",
          id,
          className,
          "aria-invalid": aria["aria-invalid"],
          "aria-describedby": aria["aria-describedby"],
        },
        children,
      ),
    SelectValue: ({ placeholder }: { placeholder?: string }) => h("span", { "data-slot": "select-value" }, placeholder),
    SelectContent: ({ children }: SlotProps) => h("div", { "data-slot": "select-content", role: "listbox" }, children),
    SelectItem: ({ children, value }: SlotProps & { value: string }) =>
      h("div", { "data-slot": "select-item", role: "option", "data-value": value }, children),
    SelectGroup: slot("select-group"),
    SelectLabel: slot("select-label"),
    SelectSeparator: () => null,
    SelectScrollUpButton: () => null,
    SelectScrollDownButton: () => null,
  };
});

import * as DashboardModule from "@/app/(app)/dashboard/page";
import * as ProjectLoadingModule from "@/app/(app)/dashboard/projects/[id]/loading";
import * as ProjectNotFoundModule from "@/app/(app)/dashboard/projects/[id]/not-found";
import * as ProjectModule from "@/app/(app)/dashboard/projects/[id]/page";
import * as ProjectsLoadingModule from "@/app/(app)/dashboard/projects/loading";
import * as NewProjectLoadingModule from "@/app/(app)/dashboard/projects/new/loading";
import * as NewProjectModule from "@/app/(app)/dashboard/projects/new/page";
import * as ProjectsModule from "@/app/(app)/dashboard/projects/page";
import { ActionCard } from "@/components/dashboard/action-card";
import {
  CHEAPEST_AI_RUN_COST,
  analysisCostLabel,
  cannotAffordAnyAIRun,
  creditCostsSentence,
  episodeCostLabel,
  storyCostLabel,
} from "@/components/dashboard/credit-costs";
import { EmptyState } from "@/components/dashboard/empty-state";
import { OnboardingGuide } from "@/components/dashboard/onboarding-guide";
import {
  HideGuideButton,
  OnboardingVisibility,
  ShowGuideButton,
  UNDO_TOAST_DURATION_MS,
  hideGuide,
  showGuide,
} from "@/components/dashboard/onboarding-visibility";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { deleteProjectDescription } from "@/components/projects/delete-copy";
import { DeleteProjectDialog } from "@/components/projects/delete-project-dialog";
import { EditProjectDialog } from "@/components/projects/edit-project-dialog";
import { ProjectCard, projectFormDefaults } from "@/components/projects/project-card";
import { ProjectForm } from "@/components/projects/project-form";
import { ProjectStatusBadge } from "@/components/projects/project-status-badge";
import { Button } from "@/components/ui/button";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { getAppI18n } from "@/lib/i18n/messages";
import { deriveOnboarding } from "@/lib/onboarding";
import {
  GENRE_VALUES,
  PROJECT_GENRES,
  PROJECT_LIMITS,
  PROJECT_STATUSES,
  STATUS_VALUES,
  genreLabel,
  statusLabel,
  type ProjectStatus,
} from "@/lib/projects/constants";

const AREA = "home";

/* ------------------------------------------------------------------ fixtures */

const USER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";
const STORY_DRAFT = "11111111-1111-4111-8111-111111111111";
const STORY_GENERATED = "22222222-2222-4222-8222-222222222222";
const STORY_OUTLINED = "33333333-3333-4333-8333-333333333333";

/** Timestamps relative to GOLDEN_NOW (2026-10-13T12:00:00Z), one per relative-date branch. */
const AT = {
  justNow: "2026-10-13T11:59:40.000Z",
  minuteAgo: "2026-10-13T11:59:00.000Z",
  minutesAgo: "2026-10-13T11:35:00.000Z",
  hourAgo: "2026-10-13T11:00:00.000Z",
  hoursAgo: "2026-10-13T07:00:00.000Z",
  yesterday: "2026-10-12T09:00:00.000Z",
  daysAgo: "2026-10-09T09:00:00.000Z",
  old: "2026-09-28T10:00:00.000Z",
  future: "2026-10-20T10:00:00.000Z",
} as const;

const PROFILE: Profile = {
  id: USER_ID,
  email: "writer@example.com",
  displayName: "Mara",
  avatarUrl: null,
  locale: null,
  createdAt: "2026-01-02T00:00:00Z",
};

function project(id: string, extra: Partial<Project> = {}): Project {
  return {
    id,
    name: "Rain project",
    description: null,
    genre: "romance",
    status: "in_progress",
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: AT.hoursAgo,
    ...extra,
  };
}

const FULL_PROJECT = project(PROJECT_ID, {
  description: "A bride discovers her wedding was forged.\nShe has ten episodes to prove it.",
});
const EMPTY_PROJECT = project(PROJECT_ID, { name: "Untitled drama", genre: null, status: "draft", updatedAt: AT.justNow });

/** One project per status, genre and age, newest first. */
const PROJECT_LIST: Project[] = [
  project("00000000-0000-4000-8000-0000000000a1", {
    name: "The Forged Wedding",
    description: "A bride discovers her wedding was forged.",
    genre: "revenge",
    status: "in_progress",
    updatedAt: AT.justNow,
  }),
  project("00000000-0000-4000-8000-0000000000a2", { name: "Night Shift", genre: null, status: "draft", updatedAt: AT.minuteAgo }),
  project("00000000-0000-4000-8000-0000000000a3", {
    name: "Second Chances",
    description: "Two exes inherit the same bakery.",
    genre: "sci_fi",
    status: "completed",
    updatedAt: AT.minutesAgo,
  }),
  project("00000000-0000-4000-8000-0000000000a4", { name: "Old Ledger", genre: "noir", status: "archived", updatedAt: AT.hourAgo }),
  project("00000000-0000-4000-8000-0000000000a5", { name: "Harbor Lights", genre: "mystery", status: "draft", updatedAt: AT.yesterday }),
  project("00000000-0000-4000-8000-0000000000a6", { name: "The Heir", genre: "family", status: "in_progress", updatedAt: AT.daysAgo }),
  project("00000000-0000-4000-8000-0000000000a7", { name: "Last Summer", genre: "comedy", status: "completed", updatedAt: AT.old }),
];

function story(id: string, hasVersion: boolean, extra: Partial<StorySummary> = {}): StorySummary {
  return {
    id,
    title: `Story ${id.slice(-2)}`,
    premisePreview: "A premise.",
    genre: null,
    platform: null,
    episodeCount: 10,
    projectId: PROJECT_ID,
    hasVersion,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-01T10:00:00Z",
    ...extra,
  };
}

const storyId = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

const STORY_LIST: StorySummary[] = [
  story(storyId(1), false, { title: "Brief only", premisePreview: "", genre: null, episodeCount: 1, updatedAt: AT.justNow }),
  story(storyId(2), true, { title: "The Forged Wedding", genre: "romance", episodeCount: 20, updatedAt: AT.hoursAgo }),
  story(storyId(3), true, { title: "Old Ledger", genre: "noir", premisePreview: "A clerk finds a ledger.", updatedAt: AT.old }),
];

function analysis(id: string, status: AnalysisSummary["status"], extra: Partial<AnalysisSummary> = {}): AnalysisSummary {
  return {
    id,
    title: "Signed in Rain",
    projectId: PROJECT_ID,
    sourceKind: "transcript",
    genre: "romance",
    sourcePreview: "INT. OFFICE",
    sourceChars: 600,
    status,
    creditsCharged: CREDIT_COSTS.ANALYZE_DRAMA,
    creditsRefunded: status === "failed",
    createdAt: "2026-10-01T10:00:00Z",
    ...extra,
  };
}

const ANALYSIS_LIST: AnalysisSummary[] = [
  analysis("00000000-0000-4000-8000-0000000000b1", "processing", { title: "Running now", sourceKind: "script", createdAt: AT.justNow }),
  analysis("00000000-0000-4000-8000-0000000000c1", "completed", { title: "Signed in Rain", sourceKind: "transcript", createdAt: AT.hoursAgo }),
  analysis("00000000-0000-4000-8000-0000000000f1", "failed", { title: "Refunded run", sourceKind: "synopsis", createdAt: AT.yesterday }),
  analysis("00000000-0000-4000-8000-0000000000f2", "failed", {
    title: "Refund pending",
    sourceKind: "other",
    creditsRefunded: false,
    sourcePreview: "",
    createdAt: AT.daysAgo,
  }),
  analysis("00000000-0000-4000-8000-0000000000c2", "completed", { title: "Unknown kind", sourceKind: "podcast", projectId: null, createdAt: AT.old }),
];

const page = <T>(items: T[], nextCursor: string | null = null) => ({ items, nextCursor });
const ready = (balance: number): CreditSummary => ({ status: "ready", balance, lifetimeCredits: 100 });
const billingFor = (plan: BillingState["effectivePlanId"], extra: Partial<BillingState> = {}): BillingState => ({
  subscription: null,
  effectivePlanId: plan,
  subscribedPlanId: plan === "free" ? null : plan,
  unknownPlan: false,
  available: true,
  ...extra,
});

const NEW_USER: OnboardingFacts = {
  hasProject: false,
  hasAnalysis: false,
  draftStoryId: null,
  generatedStoryId: null,
  outlinedStoryId: null,
  hasEpisodeScript: false,
};
const MID_WAY: OnboardingFacts = { ...NEW_USER, hasProject: true, generatedStoryId: STORY_GENERATED };
const COMPLETE: OnboardingFacts = {
  hasProject: true,
  hasAnalysis: true,
  draftStoryId: null,
  generatedStoryId: STORY_GENERATED,
  outlinedStoryId: STORY_GENERATED,
  hasEpisodeScript: true,
};

function episode(storyIdValue: string, episodeNumber: number, extra: Partial<EpisodeSummary> = {}): EpisodeSummary {
  return {
    id: `00000000-0000-4000-8000-0000000003${storyIdValue.slice(-1)}${episodeNumber}`,
    storyId: storyIdValue,
    episodeNumber,
    currentVersionId: "00000000-0000-4000-8000-000000000400",
    processing: false,
    updatedAt: AT.hoursAgo,
    ...extra,
  };
}

/* Media (copied from tests/project-page.test.ts and tests/media-project-overview.test.ts). */

const UNAVAILABLE: MediaAvailability = { available: false, reason: "disabled" };
const AVAILABLE: MediaAvailability = { available: true, imageProvider: "gemini", video: { available: true, provider: "kling" } };
const AVAILABLE_NO_VIDEO: MediaAvailability = {
  available: true,
  imageProvider: "gemini",
  video: { available: false, reason: "no_video_access" },
};

function mediaOverview(withMedia: boolean): ProjectMediaOverview {
  return {
    stories: withMedia
      ? [
          {
            id: "00000000-0000-4000-8000-0000000000b1",
            title: "The Ledger",
            characters: [
              {
                id: "00000000-0000-4000-8000-0000000000c1",
                storyId: "00000000-0000-4000-8000-0000000000b1",
                displayName: "Mara",
                approvedReference: null,
                referenceCount: 1,
                latestJob: null,
              },
            ],
            locations: [],
            shotGroups: [],
          },
        ]
      : [],
    totals: { characters: withMedia ? 1 : 0, locations: 0, referencesApproved: 0, shots: 0, clipsReady: 0, jobsRunning: 0, jobsFailed: 0, jobsRefunded: 0 },
    limited: { stories: false, characters: false, locations: false, shots: false, details: false },
    bounds: { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 },
  };
}

const MEDIA_STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const JONAH = "00000000-0000-4000-8000-0000000000c2";
const MEDIA_VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT_A = "00000000-0000-4000-8000-0000000005a1";
const SHOT_B = "00000000-0000-4000-8000-0000000005b2";

function characterJob(status: CharacterMediaJob["status"], extra: Partial<CharacterMediaJob> = {}): CharacterMediaJob {
  return {
    id: "00000000-0000-4000-8000-0000000008a1",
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

function mediaCharacter(id: string, name: string, extra: Partial<ProjectMediaCharacter> = {}): ProjectMediaCharacter {
  return { id, storyId: MEDIA_STORY, displayName: name, approvedReference: null, referenceCount: 0, latestJob: null, ...extra };
}

function shotEntry(id: string, scene: number, extra: Partial<ProjectMediaShot> = {}, shot: Partial<ProjectMediaShot["shot"]> = {}): ProjectMediaShot {
  return {
    shot: {
      id,
      storyId: MEDIA_STORY,
      episodeId: "00000000-0000-4000-8000-0000000000e1",
      episodeVersionId: MEDIA_VERSION,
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

function shotGroup(shots: ProjectMediaShot[]): ProjectMediaShotGroup {
  return { episodeId: "00000000-0000-4000-8000-0000000000e1", episodeNumber: 2, episodeVersionId: MEDIA_VERSION, versionNumber: 3, current: true, shots };
}

/** A project with references and shots in progress (no job that read-only mode could cancel). */
const POPULATED_MEDIA: ProjectMediaOverview = {
  stories: [
    {
      id: MEDIA_STORY,
      title: "The Ledger",
      characters: [
        mediaCharacter(MARA, "Mara", {
          approvedReference: {
            id: "00000000-0000-4000-8000-0000000000a1",
            characterId: MARA,
            jobId: null,
            mime: "image/jpeg",
            width: 768,
            height: 1376,
            createdAt: "2026-10-11T10:00:00.000Z",
          },
          referenceCount: 3,
        }),
        mediaCharacter(JONAH, "Jonah", { latestJob: characterJob("running", { characterId: JONAH }) }),
      ],
      locations: [],
      shotGroups: [
        shotGroup([
          shotEntry(SHOT_A, 1, {
            selectedTake: {
              id: "00000000-0000-4000-8000-0000000007a1",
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
            approvedKeyframe: {
              id: "00000000-0000-4000-8000-0000000006a1",
              shotId: SHOT_A,
              jobId: null,
              mime: "image/jpeg",
              width: 768,
              height: 1376,
              createdAt: "2026-10-11T10:00:00.000Z",
            },
            clipJob: shotJob("video_clip", "provider_processing", { submittedAt: "2026-10-11T10:01:00.000Z" }),
          }),
          shotEntry(SHOT_B, 1, {}, { durationSeconds: 8, audioMode: "off" }),
        ]),
      ],
    },
  ],
  totals: { characters: 2, locations: 0, referencesApproved: 1, shots: 2, clipsReady: 1, jobsRunning: 2, jobsFailed: 1, jobsRefunded: 1 },
  limited: { stories: false, characters: false, locations: false, shots: false, details: false },
  bounds: { storyScan: 100, stories: 10, characters: 100, locations: 100, shots: 100 },
};

/** Puts every mocked read back to a new user's defaults (the locale is the block's). */
function reset() {
  mocks.user = { id: USER_ID, email: "writer@example.com" };
  mocks.profile = PROFILE;
  mocks.projectCount = 0;
  mocks.projects = [];
  mocks.project = FULL_PROJECT;
  mocks.projectError = null;
  mocks.credits = ready(100);
  mocks.billing = billingFor("free");
  mocks.creditPath = { kind: "upgrade" };
  mocks.analyses = page<AnalysisSummary>([]);
  mocks.stories = page<StorySummary>([]);
  mocks.onboarding = NEW_USER;
  mocks.episodes = new Map();
  mocks.availability = UNAVAILABLE;
  mocks.mediaServiceError = null;
  mocks.mediaOverview = mediaOverview(false);
  mocks.form = { state: null, pending: false, actions: [] };
  mocks.browserSnapshot = false;
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
}

/* ------------------------------------------------------------------ pages */

type Case = [name: string, render: () => Promise<ReactElement> | ReactElement];

/** A populated dashboard: projects, analyses and stories, the guide half done. */
function populatedDashboard() {
  mocks.projectCount = PROJECT_LIST.length;
  mocks.projects = PROJECT_LIST;
  mocks.credits = ready(1250);
  mocks.billing = billingFor("creator");
  mocks.analyses = page(ANALYSIS_LIST);
  mocks.stories = page(STORY_LIST);
  mocks.onboarding = MID_WAY;
}

const dashboard = async (setup: () => void = () => undefined) => {
  setup();
  return (await DashboardModule.default()) as ReactElement;
};

const DASHBOARD_CASES: Case[] = [
  ["dashboard-new-user.html", () => dashboard()],
  ["dashboard-populated.html", () => dashboard(populatedDashboard)],
  [
    "dashboard-onboarding-complete.html",
    () =>
      dashboard(() => {
        populatedDashboard();
        mocks.onboarding = COMPLETE;
      }),
  ],
  [
    "dashboard-onboarding-draft-brief.html",
    () =>
      dashboard(() => {
        mocks.onboarding = { ...NEW_USER, hasProject: true, hasAnalysis: true, draftStoryId: STORY_DRAFT };
      }),
  ],
  [
    "dashboard-onboarding-outlined.html",
    () =>
      dashboard(() => {
        mocks.onboarding = { ...MID_WAY, outlinedStoryId: STORY_OUTLINED };
      }),
  ],
  [
    "dashboard-onboarding-unavailable.html",
    () =>
      dashboard(() => {
        mocks.onboarding = new Error("db down");
      }),
  ],
  [
    "dashboard-low-balance-upgrade.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(CHEAPEST_AI_RUN_COST - 1);
      }),
  ],
  [
    "dashboard-low-balance-manage.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(0);
        mocks.creditPath = { kind: "manage" };
      }),
  ],
  [
    "dashboard-low-balance-renewal-date.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(3);
        mocks.billing = billingFor("studio");
        mocks.creditPath = { kind: "renewal", planId: "studio", on: "2026-11-01T00:00:00Z" };
      }),
  ],
  [
    "dashboard-low-balance-renewal-no-date.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(1);
        mocks.billing = billingFor("pro");
        mocks.creditPath = { kind: "renewal", planId: "pro", on: null };
      }),
  ],
  [
    "dashboard-low-balance-unavailable.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(0);
        mocks.creditPath = { kind: "unavailable" };
      }),
  ],
  [
    "dashboard-balance-cheapest-run.html",
    () =>
      dashboard(() => {
        mocks.credits = ready(CHEAPEST_AI_RUN_COST);
      }),
  ],
  [
    "dashboard-credits-unavailable.html",
    () =>
      dashboard(() => {
        mocks.credits = { status: "unavailable" };
      }),
  ],
  [
    "dashboard-billing-unavailable.html",
    () =>
      dashboard(() => {
        mocks.billing = billingFor("free", { available: false });
      }),
  ],
  [
    "dashboard-unknown-plan.html",
    () =>
      dashboard(() => {
        mocks.billing = billingFor("free", { unknownPlan: true });
      }),
  ],
  [
    "dashboard-paid-plan.html",
    () =>
      dashboard(() => {
        mocks.billing = billingFor("studio");
        mocks.credits = ready(12_345);
      }),
  ],
  [
    "dashboard-lists-unavailable.html",
    () =>
      dashboard(() => {
        populatedDashboard();
        mocks.analyses = new Error("db down");
        mocks.stories = new Error("db down");
      }),
  ],
  [
    "dashboard-no-display-name.html",
    () =>
      dashboard(() => {
        mocks.profile = { ...PROFILE, displayName: null };
      }),
  ],
  [
    "dashboard-no-name.html",
    () =>
      dashboard(() => {
        mocks.profile = null;
        mocks.user = { id: USER_ID };
      }),
  ],
];

const projectPage = async (setup: () => void, tab?: string | string[]) => {
  setup();
  return (await ProjectModule.default({
    params: Promise.resolve({ id: PROJECT_ID }),
    searchParams: Promise.resolve(tab === undefined ? {} : { tab }),
  } as Parameters<typeof ProjectModule.default>[0])) as ReactElement;
};

/** Analyses, drafts and generated stories with scripts (one being rewritten, one without a script). */
function populatedProject() {
  mocks.project = FULL_PROJECT;
  mocks.analyses = page(ANALYSIS_LIST.slice(0, 3));
  mocks.stories = page(STORY_LIST);
  mocks.episodes = new Map([
    [
      storyId(2),
      [
        episode(storyId(2), 1, { updatedAt: AT.minutesAgo }),
        episode(storyId(2), 2, { processing: true, updatedAt: AT.justNow }),
        episode(storyId(2), 3, { currentVersionId: null, updatedAt: AT.old }),
      ],
    ],
    [storyId(3), []],
  ]);
}

/** Twelve generated stories with a script each: more than the Episodes tab lists. */
function manyGeneratedStories() {
  const stories = Array.from({ length: 12 }, (_, index) =>
    story(storyId(index + 10), true, { title: `Generated story ${index + 1}`, updatedAt: AT.daysAgo }),
  );
  mocks.stories = page(stories);
  mocks.episodes = new Map(stories.map((item) => [item.id, [episode(item.id, 1, { updatedAt: AT.yesterday })]]));
}

const PROJECT_CASES: Case[] = [
  [
    "project-empty.html",
    () =>
      projectPage(() => {
        mocks.project = EMPTY_PROJECT;
      }),
  ],
  ["project-populated.html", () => projectPage(populatedProject)],
  ["project-populated-tab-analyses.html", () => projectPage(populatedProject, "analyses")],
  ["project-populated-tab-stories.html", () => projectPage(populatedProject, "stories")],
  ["project-populated-tab-story-alias.html", () => projectPage(populatedProject, "story")],
  ["project-populated-tab-episodes.html", () => projectPage(populatedProject, "episodes")],
  ["project-populated-tab-unknown.html", () => projectPage(populatedProject, "settings")],
  ["project-populated-tab-repeated.html", () => projectPage(populatedProject, ["stories", "episodes"])],
  [
    "project-status-completed.html",
    () =>
      projectPage(() => {
        mocks.project = project(PROJECT_ID, { name: "Finished drama", genre: "noir", status: "completed", updatedAt: AT.yesterday });
      }),
  ],
  [
    "project-status-archived.html",
    () =>
      projectPage(() => {
        mocks.project = project(PROJECT_ID, { name: "Shelved drama", genre: "historical", status: "archived", updatedAt: AT.old });
      }),
  ],
  [
    "project-analyses-more.html",
    () =>
      projectPage(() => {
        mocks.analyses = page(ANALYSIS_LIST, "cursor-1");
      }, "analyses"),
  ],
  [
    "project-drafts-only.html",
    () =>
      projectPage(() => {
        mocks.stories = page([story(storyId(1), false, { title: "First brief" }), story(storyId(4), false, { title: "Second brief", premisePreview: "" })]);
      }, "stories"),
  ],
  [
    "project-generated-no-scripts.html",
    () =>
      projectPage(() => {
        mocks.stories = page([story(storyId(1), false), story(storyId(2), true, { title: "The Forged Wedding" })]);
        mocks.episodes = new Map([[storyId(2), [episode(storyId(2), 1, { currentVersionId: null })]]]);
      }, "episodes"),
  ],
  [
    "project-stories-more.html",
    () =>
      projectPage(() => {
        populatedProject();
        mocks.stories = page(STORY_LIST, "cursor-1");
      }, "episodes"),
  ],
  ["project-many-generated-stories.html", () => projectPage(manyGeneratedStories, "episodes")],
  [
    "project-lists-unavailable.html",
    () =>
      projectPage(() => {
        mocks.analyses = new Error("db down");
        mocks.stories = new Error("db down");
      }),
  ],
  [
    "project-episodes-unavailable.html",
    () =>
      projectPage(() => {
        populatedProject();
        mocks.episodes = new Error("db down");
      }, "episodes"),
  ],
  // The Media tab (M11 P1.4): hidden, live, shots read-only, read-only.
  ["project-media-hidden.html", () => projectPage(() => undefined, "media")],
  [
    "project-media-available-empty.html",
    () =>
      projectPage(() => {
        mocks.availability = AVAILABLE;
      }, "media"),
  ],
  [
    "project-media-available-populated.html",
    () =>
      projectPage(() => {
        mocks.availability = AVAILABLE;
        mocks.mediaOverview = POPULATED_MEDIA;
      }, "media"),
  ],
  [
    "project-media-shots-read-only.html",
    () =>
      projectPage(() => {
        mocks.availability = AVAILABLE_NO_VIDEO;
        mocks.mediaOverview = POPULATED_MEDIA;
      }, "media"),
  ],
  [
    "project-media-read-only.html",
    () =>
      projectPage(() => {
        mocks.mediaOverview = mediaOverview(true);
      }, "media"),
  ],
  [
    "project-media-read-only-populated.html",
    () =>
      projectPage(() => {
        mocks.availability = { available: false, reason: "no_access" };
        mocks.mediaOverview = POPULATED_MEDIA;
      }, "media"),
  ],
  [
    "project-media-overview-unavailable.html",
    () =>
      projectPage(() => {
        mocks.availability = AVAILABLE;
        mocks.mediaOverview = new Error("db down");
      }, "media"),
  ],
  [
    "project-media-overview-unavailable-hidden.html",
    () =>
      projectPage(() => {
        mocks.mediaOverview = new Error("db down");
      }, "media"),
  ],
  [
    "project-media-service-error.html",
    () =>
      projectPage(() => {
        mocks.mediaServiceError = new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
      }, "media"),
  ],
  [
    "project-media-service-error-with-media.html",
    () =>
      projectPage(() => {
        mocks.mediaServiceError = new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
        mocks.mediaOverview = mediaOverview(true);
      }, "media"),
  ],
];

const projectsPage = async (setup: () => void) => {
  setup();
  return (await ProjectsModule.default()) as ReactElement;
};

const OTHER_PAGE_CASES: Case[] = [
  ["projects-empty.html", () => projectsPage(() => undefined)],
  [
    "projects-one.html",
    () =>
      projectsPage(() => {
        mocks.projects = [FULL_PROJECT];
      }),
  ],
  [
    "projects-many.html",
    () =>
      projectsPage(() => {
        mocks.projects = PROJECT_LIST;
      }),
  ],
  ["project-new.html", async () => (await NewProjectModule.default()) as ReactElement],
  ["project-not-found.html", () => createElement(ProjectNotFoundModule.default)],
  ["projects-loading.html", () => createElement(ProjectsLoadingModule.default)],
  ["project-loading.html", () => createElement(ProjectLoadingModule.default)],
  ["project-new-loading.html", () => createElement(NewProjectLoadingModule.default)],
];

/* ------------------------------------------------------------------ metadata */

type MetadataModule = { default?: unknown; metadata?: unknown; generateMetadata?: (props: never, parent: never) => unknown };

const PARENT = Promise.resolve({});

/** A page's or layout's metadata, static or generated (the migration may turn one into the other). */
async function resolveMetadata(mod: MetadataModule, props: unknown = { params: Promise.resolve({}), searchParams: Promise.resolve({}) }) {
  if (typeof mod.generateMetadata === "function") return (await mod.generateMetadata(props as never, PARENT as never)) ?? null;
  return mod.metadata ?? null;
}

const projectProps = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

async function metadataGolden(): Promise<Record<string, unknown>> {
  const entries: [string, () => Promise<unknown>][] = [
    ["dashboard", () => resolveMetadata(DashboardModule)],
    ["projects", () => resolveMetadata(ProjectsModule)],
    ["projects/loading", () => resolveMetadata(ProjectsLoadingModule)],
    ["projects/new", () => resolveMetadata(NewProjectModule)],
    ["projects/new/loading", () => resolveMetadata(NewProjectLoadingModule)],
    [
      "projects/[id]",
      () => {
        mocks.project = FULL_PROJECT;
        return resolveMetadata(ProjectModule, projectProps(PROJECT_ID));
      },
    ],
    ["projects/[id] (not the user's)", () => resolveMetadata(ProjectModule, projectProps("00000000-0000-4000-8000-0000000000ff"))],
    [
      "projects/[id] (lookup failed)",
      () => {
        mocks.projectError = new Error("db down");
        return resolveMetadata(ProjectModule, projectProps(PROJECT_ID));
      },
    ],
    ["projects/[id]/loading", () => resolveMetadata(ProjectLoadingModule)],
    ["projects/[id]/not-found", () => resolveMetadata(ProjectNotFoundModule)],
  ];
  const out: Record<string, unknown> = {};
  for (const [key, read] of entries) {
    reset();
    out[key] = JSON.parse(JSON.stringify((await read()) ?? null));
  }
  return out;
}

/* ------------------------------------------------------------------ components */

const noopAction = vi.fn(async () => ({ status: "idle" as const }));
const formAction = vi.fn(async (): Promise<ProjectFormState> => ({ status: "idle" }));

const FORM_ERROR: ProjectFormState = {
  status: "error",
  message: "Please fix the highlighted fields.",
  fieldErrors: {
    name: ["Enter a project name."],
    description: ["Description must be at most 2000 characters."],
    genre: ["Choose a genre from the list."],
    status: ["Choose a valid status."],
  },
  values: { name: "", description: "Too long", genre: "noir", status: "draft" },
};
const FORM_FAILED: ProjectFormState = { status: "error", message: "Something went wrong. Please try again." };
const FORM_SUCCESS: ProjectFormState = { status: "success", message: "Project updated." };

const EDIT_DEFAULTS = projectFormDefaults(FULL_PROJECT);

const projectForm = (props: Partial<Parameters<typeof ProjectForm>[0]> = {}) =>
  createElement(ProjectForm, {
    action: formAction,
    submitLabel: "Create project",
    pendingLabel: "Creating…",
    footer: createElement(Button, { variant: "outline" }, "Cancel"),
    ...props,
  });

const editForm = (props: Partial<Parameters<typeof ProjectForm>[0]> = {}) =>
  projectForm({ defaults: EDIT_DEFAULTS, showStatus: true, submitLabel: "Save changes", pendingLabel: "Saving…", ...props });

const editDialog = (variant?: "button" | "icon") => createElement(EditProjectDialog, { action: formAction, defaults: EDIT_DEFAULTS, variant });
const deleteDialog = (projectName: string, variant?: "button" | "icon") =>
  createElement(DeleteProjectDialog, { action: noopAction, projectName, variant });

/** Renders with useActionState answering this state and/or pending flag (what the form shows after a submit). */
const withForm =
  ({ state = null, pending = false }: { state?: ProjectFormState | null; pending?: boolean }, render: () => ReactElement) =>
  () => {
    mocks.form.state = state;
    mocks.form.pending = pending;
    return render();
  };

const guide = (facts: OnboardingFacts, balance: number | null = 120) =>
  createElement(OnboardingGuide, { onboarding: deriveOnboarding(facts), balance });

const GUIDE_STORAGE_KEY = "dashboard.getting-started.hidden";

/** A browser whose storage holds `values`, with a focusable main region, guide heading and restore button. */
function stubBrowser(values: Record<string, string> = {}) {
  const store = new Map(Object.entries(values));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, String(value)),
      removeItem: (key: string) => void store.delete(key),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("document", { getElementById: () => ({ focus: () => undefined }) });
}

const COMPONENT_CASES: Case[] = [
  // ActionCard
  [
    "action-card.html",
    () => createElement(ActionCard, { href: "/dashboard/analyzer", title: "Analyze a drama", description: "Break down a drama.", icon: ScanSearch }),
  ],
  [
    "action-card-primary.html",
    () =>
      createElement(ActionCard, {
        href: "/dashboard/projects/new",
        title: "Create a project",
        description: "Start a new short-drama production.",
        icon: Plus,
        primary: true,
      }),
  ],
  [
    "action-card-coming-soon.html",
    () =>
      createElement(ActionCard, {
        href: "/dashboard/coming-soon",
        title: "Generate a video",
        description: "Not released yet.",
        icon: BookOpen,
        comingSoon: true,
      }),
  ],
  // EmptyState
  [
    "empty-state.html",
    () => createElement(EmptyState, { icon: FolderKanban, title: "No projects yet", description: "Create your first short-drama project to get started." }),
  ],
  [
    "empty-state-h1-action.html",
    () =>
      createElement(EmptyState, {
        icon: FolderKanban,
        title: "Project not found",
        description: "It may have been deleted.",
        headingLevel: "h1",
        className: "py-20",
        action: createElement(Button, null, "Back"),
      }),
  ],
  [
    "empty-state-h3.html",
    () => createElement(EmptyState, { icon: ScanSearch, title: "No analyses yet", description: "Paste a script.", headingLevel: "h3" }),
  ],
  // PageHeader
  ["page-header-title.html", () => createElement(PageHeader, { title: "Projects" })],
  [
    "page-header-full.html",
    () =>
      createElement(PageHeader, {
        title: "Welcome back, Mara",
        description: createElement("span", null, "Turn your next idea into a short-drama series."),
        actions: createElement(Button, null, "New project"),
      }),
  ],
  // StatCard
  ["stat-card.html", () => createElement(StatCard, { label: "Projects", value: 3, icon: FolderKanban })],
  [
    "stat-card-footer.html",
    () => createElement(StatCard, { label: "Credits", value: "Unavailable", icon: Coins, footer: createElement("a", { href: "/dashboard/credits" }, "View usage") }),
  ],
  // ProjectStatusBadge
  ...STATUS_VALUES.map((status): Case => [`project-status-badge-${status}.html`, () => createElement(ProjectStatusBadge, { status })]),
  // ProjectCard
  ["project-card-full.html", () => createElement(ProjectCard, { project: PROJECT_LIST[0] })],
  ["project-card-minimal.html", () => createElement(ProjectCard, { project: PROJECT_LIST[1] })],
  ["project-card-unknown-genre.html", () => createElement(ProjectCard, { project: PROJECT_LIST[3] })],
  ["project-card-old.html", () => createElement(ProjectCard, { project: PROJECT_LIST[6] })],
  // ProjectForm
  ["project-form-create.html", () => projectForm()],
  ["project-form-create-pending.html", withForm({ pending: true }, () => projectForm())],
  ["project-form-create-error.html", withForm({ state: FORM_ERROR }, () => projectForm())],
  ["project-form-edit.html", () => editForm()],
  ["project-form-edit-no-genre.html", () => editForm({ defaults: projectFormDefaults(EMPTY_PROJECT) })],
  ["project-form-edit-pending.html", withForm({ pending: true }, () => editForm())],
  ["project-form-edit-error.html", withForm({ state: FORM_ERROR }, () => editForm())],
  ["project-form-edit-failed.html", withForm({ state: FORM_FAILED }, () => editForm())],
  ["project-form-edit-success.html", withForm({ state: FORM_SUCCESS }, () => editForm())],
  // EditProjectDialog
  ["edit-project-dialog.html", () => editDialog()],
  ["edit-project-dialog-icon.html", () => editDialog("icon")],
  ["edit-project-dialog-pending.html", withForm({ pending: true }, () => editDialog())],
  ["edit-project-dialog-error.html", withForm({ state: FORM_ERROR }, () => editDialog())],
  // DeleteProjectDialog
  ["delete-project-dialog.html", () => deleteDialog("Rain project")],
  ["delete-project-dialog-icon.html", () => deleteDialog("<b>Rain</b> & co", "icon")],
  ["delete-project-dialog-pending.html", withForm({ pending: true }, () => deleteDialog("Rain project"))],
  ["delete-project-dialog-error.html", withForm({ state: FORM_FAILED }, () => deleteDialog("Rain project"))],
  // OnboardingGuide: each next step, link variant and balance.
  ["onboarding-guide-new-user.html", () => guide(NEW_USER, 100)],
  ["onboarding-guide-project-only.html", () => guide({ ...NEW_USER, hasProject: true })],
  ["onboarding-guide-draft-brief.html", () => guide({ ...NEW_USER, hasProject: true, draftStoryId: STORY_DRAFT })],
  ["onboarding-guide-generated.html", () => guide({ ...MID_WAY, draftStoryId: STORY_DRAFT })],
  [
    "onboarding-guide-outlined.html",
    () => guide({ ...MID_WAY, hasAnalysis: true, outlinedStoryId: STORY_OUTLINED }),
  ],
  ["onboarding-guide-outlined-only.html", () => guide({ ...NEW_USER, hasProject: true, outlinedStoryId: STORY_OUTLINED })],
  ["onboarding-guide-episode-without-project.html", () => guide({ ...NEW_USER, hasEpisodeScript: true })],
  ["onboarding-guide-balance-unknown.html", () => guide(MID_WAY, null)],
  ["onboarding-guide-balance-zero.html", () => guide(MID_WAY, 0)],
  ["onboarding-guide-balance-one.html", () => guide(MID_WAY, 1)],
  ["onboarding-guide-balance-large.html", () => guide(MID_WAY, 12_345)],
  ["onboarding-guide-complete.html", () => guide(COMPLETE)],
  // OnboardingVisibility: the server HTML, and a browser that hid the guide.
  ["onboarding-visibility-server.html", () => createElement(OnboardingVisibility, null, createElement("p", null, "GUIDE"))],
  [
    "onboarding-visibility-hidden.html",
    () => {
      stubBrowser({ [GUIDE_STORAGE_KEY]: "1" });
      mocks.browserSnapshot = true;
      return createElement(OnboardingVisibility, null, createElement("p", null, "GUIDE"));
    },
  ],
  ["hide-guide-button.html", () => createElement(HideGuideButton)],
  ["show-guide-button.html", () => createElement(ShowGuideButton)],
];

/* ------------------------------------------------------------------ functions and copy */

const keyOf = (facts: OnboardingFacts) =>
  Object.entries(facts)
    .filter(([, value]) => value)
    .map(([key]) => key)
    .join("+") || "nothing";

/** Every combination of the six facts (distinct story ids, so each link says which story it opens). */
const ONBOARDING_FACT_COMBINATIONS: OnboardingFacts[] = Array.from({ length: 64 }, (_, mask) => ({
  hasProject: Boolean(mask & 1),
  hasAnalysis: Boolean(mask & 2),
  draftStoryId: mask & 4 ? STORY_DRAFT : null,
  generatedStoryId: mask & 8 ? STORY_GENERATED : null,
  outlinedStoryId: mask & 16 ? STORY_OUTLINED : null,
  hasEpisodeScript: Boolean(mask & 32),
}));

const onboardingGolden = () => Object.fromEntries(ONBOARDING_FACT_COMBINATIONS.map((facts) => [keyOf(facts), deriveOnboarding(facts)]));

const PROJECT_NAMES = ["Rain project", "“Quoted” & <b>bold</b>", "", "A very long name ".repeat(6).trim()];

function labelsGolden(): Record<string, unknown> {
  return {
    creditCostsSentence: creditCostsSentence(),
    CHEAPEST_AI_RUN_COST,
    cannotAffordAnyAIRun: Object.fromEntries(
      [0, 1, CHEAPEST_AI_RUN_COST - 1, CHEAPEST_AI_RUN_COST, CHEAPEST_AI_RUN_COST + 1, 1000].map((balance) => [balance, cannotAffordAnyAIRun(balance)]),
    ),
    deleteProjectDescription: PROJECT_NAMES.map((name) => deleteProjectDescription(name)),
    projectFormDefaults: [FULL_PROJECT, EMPTY_PROJECT, ...PROJECT_LIST].map((item) => projectFormDefaults(item)),
    PROJECT_GENRES,
    PROJECT_STATUSES,
    GENRE_VALUES,
    STATUS_VALUES,
    PROJECT_LIMITS,
    genreLabel: Object.fromEntries(
      [...GENRE_VALUES, "noir", ""].map((value) => [value === "" ? "(empty)" : value, genreLabel(value)]).concat([["(null)", genreLabel(null)]]),
    ),
    statusLabel: Object.fromEntries([...STATUS_VALUES, "active"].map((value) => [value, statusLabel(value as ProjectStatus)])),
  };
}

const toastCalls = () =>
  Object.fromEntries(
    Object.entries(mocks.toast)
      .filter(([, fn]) => fn.mock.calls.length > 0)
      .map(([method, fn]) => [method, JSON.parse(JSON.stringify(fn.mock.calls))]),
  );

type Submit = (...args: unknown[]) => Promise<unknown>;

/** Renders a form component, then runs the action it gave useActionState with the action result given. */
async function submitWith(element: ReactElement): Promise<Record<string, unknown>> {
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  mocks.form.actions = [];
  renderHtml(element);
  const submit = mocks.form.actions[0] as unknown as Submit | undefined;
  if (!submit) throw new Error("No action reached useActionState");
  await submit({ status: "idle" }, new FormData());
  return toastCalls();
}

/** What the toasts say (only reachable by clicking or submitting). */
async function toastsGolden(): Promise<Record<string, unknown>> {
  const deleteWith = (result: ProjectFormState) =>
    submitWith(createElement(DeleteProjectDialog, { action: async () => result, projectName: "Rain project" }));
  const editWith = (result: ProjectFormState) =>
    submitWith(createElement(EditProjectDialog, { action: async () => result, defaults: EDIT_DEFAULTS }));

  stubBrowser();
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  hideGuide();
  const hidden = toastCalls();
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  showGuide();
  const shown = toastCalls();
  vi.unstubAllGlobals();

  return {
    UNDO_TOAST_DURATION_MS,
    hideGuide: hidden,
    showGuide: shown,
    deleteProject: {
      errorWithoutMessage: await deleteWith({ status: "error" }),
      errorWithMessage: await deleteWith({ status: "error", message: "Something went wrong. Please try again." }),
      idle: await deleteWith({ status: "idle" }),
    },
    editProject: {
      successWithoutMessage: await editWith({ status: "success" }),
      successWithMessage: await editWith({ status: "success", message: "Changes saved." }),
      error: await editWith({ status: "error", message: "Please fix the highlighted fields." }),
    },
  };
}

/* ------------------------------------------------------------------ the English goldens */

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  mocks.locale = "en";
  reset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("home: English renders are unchanged by the phase 2 migration", () => {
  it.each(DASHBOARD_CASES)("dashboard %s", async (name, render) => golden(AREA, name, renderHtml(await render())));
  it.each(PROJECT_CASES)("project page %s", async (name, render) => golden(AREA, name, renderHtml(await render())));
  it.each(OTHER_PAGE_CASES)("page %s", async (name, render) => golden(AREA, name, renderHtml(await render())));
  it.each(COMPONENT_CASES)("component %s", async (name, render) => golden(AREA, name, renderHtml(await render())));

  it("metadata", async () => golden(AREA, "metadata.json", json(await metadataGolden())));
  it("onboarding steps for every combination of facts", () => golden(AREA, "onboarding.json", json(onboardingGolden())));
  it("labels and copy helpers", () => golden(AREA, "labels.json", json(labelsGolden())));
  it("toasts", async () => golden(AREA, "toasts.json", json(await toastsGolden())));
});

/* ------------------------------------------------------------------ the Chinese renders */

/*
 * zh-CN: the same cases with mocks.locale = "zh-CN" and the Chinese
 * providers. No English app copy (lib/i18n/messages/en/app) may be left in
 * what a reader sees; the fixtures' own English (names, titles, AI output)
 * and the server's messages (phase 3) are data.
 */

const CJK = /[㐀-鿿]/;
const ZH = getAppI18n("zh-CN");

/** The fixtures' text: names, titles, descriptions, premises and prompts (shown as stored). */
const FIXTURE_DATA: string[] = [
  PROFILE.displayName ?? "",
  "writer",
  ...[FULL_PROJECT, EMPTY_PROJECT, ...PROJECT_LIST].flatMap((item) => [item.name, item.description ?? ""]),
  ...(FULL_PROJECT.description ?? "").split("\n"),
  "Finished drama",
  "Shelved drama",
  ...STORY_LIST.flatMap((item) => [item.title, item.premisePreview]),
  ...[1, 2, 3, 4].map((n) => `Story ${String(n).padStart(2, "0")}`),
  ...Array.from({ length: 12 }, (_, index) => `Generated story ${index + 1}`),
  "First brief",
  "Second brief",
  "A premise.",
  ...ANALYSIS_LIST.flatMap((item) => [item.title, item.sourcePreview]),
  ...POPULATED_MEDIA.stories.flatMap((item) => [
    item.title,
    ...item.characters.map((character) => character.displayName),
    ...item.shotGroups.flatMap((group) => group.shots.map((entry) => entry.shot.prompt)),
  ]),
  // Unknown stored values are shown as stored.
  "noir",
].filter(Boolean);

/** The project form's states come from the server action (its messages are phase 3). */
const FORM_DATA = [FORM_ERROR, FORM_FAILED, FORM_SUCCESS].flatMap((state) => [
  state.message ?? "",
  ...Object.values(state.fieldErrors ?? {}).flat(),
  ...Object.values(state.values ?? {}),
]);

/** Each component case's own English props (what a page passes in its language). */
function componentData(name: string): string[] {
  if (name.startsWith("action-card")) {
    return ["Analyze a drama", "Break down a drama.", "Create a project", "Start a new short-drama production.", "Generate a video", "Not released yet."];
  }
  if (name.startsWith("empty-state")) {
    return [
      "No projects yet",
      "Create your first short-drama project to get started.",
      "Project not found",
      "It may have been deleted.",
      "Back",
      "No analyses yet",
      "Paste a script.",
    ];
  }
  if (name.startsWith("page-header")) return ["Projects", "Welcome back, Mara", "Turn your next idea into a short-drama series.", "New project"];
  if (name.startsWith("stat-card")) return ["Projects", "Credits", "Unavailable", "View usage"];
  // The form's labels and footer come from the page (the test passes English ones).
  if (name.startsWith("project-form")) return ["Create project", "Creating…", "Save changes", "Saving…", "Cancel", ...FORM_DATA];
  if (name.startsWith("edit-project-dialog") || name.startsWith("delete-project-dialog")) return ["<b>Rain</b> & co", ...FORM_DATA];
  if (name.startsWith("onboarding-visibility")) return ["GUIDE"];
  return [];
}

/** The guide cases' facts and balance (as in COMPONENT_CASES; checked below): the Chinese steps come from the same facts. */
const GUIDE_INPUTS: Readonly<Record<string, [OnboardingFacts, number | null]>> = {
  "onboarding-guide-new-user.html": [NEW_USER, 100],
  "onboarding-guide-project-only.html": [{ ...NEW_USER, hasProject: true }, 120],
  "onboarding-guide-draft-brief.html": [{ ...NEW_USER, hasProject: true, draftStoryId: STORY_DRAFT }, 120],
  "onboarding-guide-generated.html": [{ ...MID_WAY, draftStoryId: STORY_DRAFT }, 120],
  "onboarding-guide-outlined.html": [{ ...MID_WAY, hasAnalysis: true, outlinedStoryId: STORY_OUTLINED }, 120],
  "onboarding-guide-outlined-only.html": [{ ...NEW_USER, hasProject: true, outlinedStoryId: STORY_OUTLINED }, 120],
  "onboarding-guide-episode-without-project.html": [{ ...NEW_USER, hasEpisodeScript: true }, 120],
  "onboarding-guide-balance-unknown.html": [MID_WAY, null],
  "onboarding-guide-balance-zero.html": [MID_WAY, 0],
  "onboarding-guide-balance-one.html": [MID_WAY, 1],
  "onboarding-guide-balance-large.html": [MID_WAY, 12_345],
  "onboarding-guide-complete.html": [COMPLETE, 120],
};

/**
 * A component case in Chinese: server components take the page's strings as
 * a prop (client ones read the provider and ignore it); the guide's steps are
 * derived again in Chinese.
 */
function localize(name: string, element: ReactElement): ReactElement {
  const guide = GUIDE_INPUTS[name];
  if (guide) {
    const [facts, balance] = guide;
    return createElement(OnboardingGuide, { onboarding: deriveOnboarding(facts, ZH), balance, i18n: ZH });
  }
  return cloneElement(element, { i18n: ZH } as never);
}

/** The first <h1>'s text, if the render has one. */
function mainHeading(html: string): string | null {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  return match ? visibleText(match[1]) : null;
}

/** The text of the project page's tab strip. */
function tabList(html: string): string {
  const match = /<div data-slot="tabs-list"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  return match ? visibleText(match[1]) : "";
}

/** submitWith (above), rendered in Chinese. */
async function submitWithZh(element: ReactElement): Promise<Record<string, unknown>> {
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  mocks.form.actions = [];
  renderHtml(element, "zh-CN");
  const submit = mocks.form.actions[0] as unknown as Submit | undefined;
  if (!submit) throw new Error("No action reached useActionState");
  await submit({ status: "idle" }, new FormData());
  return toastCalls();
}

describe("zh-CN", () => {
  beforeAll(() => {
    mocks.locale = "zh-CN";
  });
  // The file's beforeEach puts the request language back to English before every test.
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });

  it.each(DASHBOARD_CASES)("dashboard %s has no English copy", async (name, render) => {
    const html = renderHtml(await render(), "zh-CN");
    expect(englishLeaks(visibleText(html), FIXTURE_DATA), name).toEqual([]);
    expect(mainHeading(html), `${name} main heading`).toMatch(CJK);
  });

  it.each(PROJECT_CASES)("project page %s has no English copy", async (name, render) => {
    const html = renderHtml(await render(), "zh-CN");
    expect(englishLeaks(visibleText(html), FIXTURE_DATA), name).toEqual([]);
    // The main heading is the project's name (data): the tabs say the page is Chinese.
    expect(tabList(html), `${name} tabs`).toMatch(CJK);
  });

  it.each(OTHER_PAGE_CASES)("page %s has no English copy", async (name, render) => {
    const html = renderHtml(await render(), "zh-CN");
    expect(englishLeaks(visibleText(html), FIXTURE_DATA), name).toEqual([]);
    // Loading states have no heading, only their screen-reader text.
    expect(mainHeading(html) ?? visibleText(html), `${name} main heading`).toMatch(CJK);
  });

  it.each(COMPONENT_CASES)("component %s has no English copy", async (name, render) => {
    const html = renderHtml(localize(name, await render()), "zh-CN");
    expect(englishLeaks(visibleText(html), [...FIXTURE_DATA, ...componentData(name)]), name).toEqual([]);
  });

  it("renders the guide cases from the same facts as the English ones", () => {
    const guides = COMPONENT_CASES.filter(([name]) => name.startsWith("onboarding-guide-"));
    expect(guides.map(([name]) => name).sort()).toEqual(Object.keys(GUIDE_INPUTS).sort());
    for (const [name, render] of guides) {
      const [facts, balance] = GUIDE_INPUTS[name];
      expect((render() as ReactElement<{ onboarding: unknown; balance: unknown }>).props, name).toEqual({
        onboarding: deriveOnboarding(facts),
        balance,
      });
    }
  });

  it("speaks Chinese in the page titles", async () => {
    const titles = await metadataGolden();
    expect(titles).toEqual({
      dashboard: null,
      projects: { title: "项目" },
      "projects/loading": null,
      "projects/new": { title: "新建项目" },
      "projects/new/loading": null,
      "projects/[id]": { title: FULL_PROJECT.name },
      "projects/[id] (not the user's)": { title: "找不到这个项目" },
      "projects/[id] (lookup failed)": { title: "找不到这个项目" },
      "projects/[id]/loading": null,
      "projects/[id]/not-found": null,
    });
  });

  it("derives every onboarding step in Chinese", () => {
    for (const facts of ONBOARDING_FACT_COMBINATIONS) {
      const onboarding = deriveOnboarding(facts, ZH);
      const english = deriveOnboarding(facts);
      // Same steps, links and progress; only the copy differs.
      expect(onboarding.steps.map(({ id, done, optional, href }) => ({ id, done, optional, href })), keyOf(facts)).toEqual(
        english.steps.map(({ id, done, optional, href }) => ({ id, done, optional, href })),
      );
      expect({ ...onboarding, steps: null }).toEqual({ ...english, steps: null });
      for (const step of onboarding.steps) {
        for (const text of [step.title, step.description, step.actionLabel]) {
          expect(text, `${keyOf(facts)} ${step.id}`).toMatch(CJK);
          expect(englishLeaks(text), `${keyOf(facts)} ${step.id}`).toEqual([]);
        }
      }
    }
  });

  it("says what things cost in Chinese, from the credit config", () => {
    expect(creditCostsSentence(ZH)).toBe("拆解一次 10 积分，生成故事 15 积分，分集大纲每 10 集 20 积分，分集剧本每集 10 积分。");
    expect(analysisCostLabel(ZH)).toBe("每次拆解 10 积分");
    expect(storyCostLabel(ZH)).toBe("每个故事 15 积分，每 10 集分集大纲 20 积分");
    expect(episodeCostLabel(ZH)).toBe("每集分集剧本 10 积分，重新生成一场 3 积分");
    // English is the pre-migration copy.
    expect(analysisCostLabel()).toBe("10 credits per analysis");
    expect(storyCostLabel()).toBe("15 credits per story, 20 per 10-episode outline");
    expect(episodeCostLabel()).toBe("10 credits per episode script, 3 to regenerate one scene");
  });

  it("says what deleting a project keeps in Chinese, with the name as written", () => {
    for (const name of PROJECT_NAMES) {
      const text = deleteProjectDescription(name, ZH);
      expect(text).toBe(`「${name}」将被删除。它的拆解报告、故事和分集剧本会保留在你的账号中，只是不再属于任何项目。此操作无法撤销。`);
      expect(englishLeaks(text, [name])).toEqual([]);
    }
  });

  it("shows genres and statuses in Chinese in the project form, keeping the submitted values", () => {
    const html = renderHtml(editForm(), "zh-CN");
    for (const value of GENRE_VALUES) expect(html).toContain(`data-value="${value}">${ZH.m.labels.genres[value]}</div>`);
    for (const value of STATUS_VALUES) expect(html).toContain(`data-value="${value}">${ZH.m.labels.projectStatuses[value]}</div>`);
    expect(html).toContain('name="genre" value="romance"');
    expect(html).toContain('name="status" value="in_progress"');
  });

  it("toasts in Chinese", async () => {
    stubBrowser();
    for (const fn of Object.values(mocks.toast)) fn.mockClear();
    hideGuide(ZH);
    expect(toastCalls()).toEqual({
      success: [
        [
          "已隐藏入门指南。",
          { id: "getting-started-hidden", duration: UNDO_TOAST_DURATION_MS, closeButton: true, action: { label: "撤销" } },
        ],
      ],
    });
    vi.unstubAllGlobals();

    const deleteWith = (result: ProjectFormState) =>
      submitWithZh(createElement(DeleteProjectDialog, { action: async () => result, projectName: "Rain project" }));
    const editWith = (result: ProjectFormState) =>
      submitWithZh(createElement(EditProjectDialog, { action: async () => result, defaults: EDIT_DEFAULTS }));
    expect(await deleteWith({ status: "error" })).toEqual({ error: [["无法删除项目。"]] });
    expect(await editWith({ status: "success" })).toEqual({ success: [["项目已更新。"]] });
    // The server's own messages are shown as they arrive (phase 3).
    expect(await deleteWith({ status: "error", message: "Something went wrong. Please try again." })).toEqual({
      error: [["Something went wrong. Please try again."]],
    });
  });
});
