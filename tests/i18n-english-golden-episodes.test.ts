import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { EpisodeScript, Scene } from "@/lib/ai/schemas/episode";
import type { EpisodeOutline } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { EpisodeVersionKind } from "@/lib/config/episodes";
import type { EpisodeSummary, EpisodeVersionDetail, EpisodeVersionSummary } from "@/lib/db/episodes";
import type { CharacterMedia, ShotMedia } from "@/lib/db/media";
import type { StoryDetail } from "@/lib/db/stories";
import { sampleEpisodeOutline, sampleEpisodeScript, sampleScene, sampleStoryBible } from "@/tests/support/fake-ai";
import { englishLeaks, golden, GOLDEN_NOW, json, renderHtml, visibleText } from "@/tests/support/i18n-golden";

/*
 * Golden English renders of the Episode Generator's workspace (review item
 * R-14, phase 2): the episode page in every state, its loading and not-found
 * pages, every component of components/episodes in each variant that changes
 * its copy, the label/copy helpers and the plain-text screenplay
 * (renderScreenplay is stored and exported — it must never change). Captured
 * from the code BEFORE the phase 2 migration
 * (fingerprints "en-app/episodes/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff) and never regenerated during it.
 *
 * Overlays render inline (dialog, alert dialog and tabs are pass-through
 * mocks), and the states a browser session reaches — a change running, an
 * answer from the server, the editor open, a long wait — come from small,
 * shape-matched overrides of React's hooks (see the "react" mock), so they can
 * be rendered on the server too. Keep these mocks as they are: the
 * migration's comparison runs with the same ones.
 */

const AREA = "episodes";

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
  params: {} as Record<string, string | undefined>,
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
  generateEpisodeAction: vi.fn(),
  saveEpisodeEditAction: vi.fn(),
  restoreEpisodeVersionAction: vi.fn(),
  router: { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  /** One-shot useState overrides: the next useState whose initial value matches starts at `value`. */
  stateOverrides: [] as { match: (initial: unknown) => boolean; value: unknown }[],
  /** One-shot useActionState results for the next calls ({ state, pending }; omitted fields stay React's). */
  actionResults: [] as { state?: unknown; pending?: boolean }[],
  /** Every action handed to useActionState, in render order (to run one as a submission would). */
  actions: [] as ((previous: never, formData: FormData) => Promise<unknown>)[],
  /** useTransition reports a pending transition. */
  transitionPending: false,
  /** Transitions started (they run here; server rendering can't start them). */
  transitions: [] as Promise<unknown>[],
  /** Effects run during the render (server rendering never runs them). */
  runEffects: false,
  /** Fields merged into the episode generation context (a change running, a server answer, a draft direction). */
  generation: null as Record<string, unknown> | null,
  /** Props of every Button rendered (to click one). */
  buttons: [] as Record<string, unknown>[],
  toasts: [] as { kind: "success" | "error"; message: unknown }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const isGenerationContext = (value: unknown) =>
    value !== null && typeof value === "object" && "formAction" in value && "openDialog" in value && "markSubmitted" in value;
  return {
    ...actual,
    useState: ((initial: unknown) => {
      const resolved = typeof initial === "function" ? (initial as () => unknown)() : initial;
      const at = mocks.stateOverrides.findIndex((override) => override.match(resolved));
      if (at === -1) return actual.useState(() => resolved);
      const [override] = mocks.stateOverrides.splice(at, 1);
      return actual.useState(() => override.value);
    }) as typeof actual.useState,
    useActionState: ((action: (previous: never, formData: FormData) => Promise<unknown>, initial: unknown, permalink?: string) => {
      const [state, dispatch, pending] = actual.useActionState(action as never, initial as never, permalink);
      mocks.actions.push(action);
      const result = mocks.actionResults.shift();
      if (!result) return [state, dispatch, pending];
      return ["state" in result ? result.state : state, dispatch, result.pending ?? pending];
    }) as unknown as typeof actual.useActionState,
    useTransition: (() => {
      const [pending] = actual.useTransition();
      return [
        pending || mocks.transitionPending,
        (callback: () => unknown) => {
          mocks.transitions.push(Promise.resolve().then(callback));
        },
      ];
    }) as typeof actual.useTransition,
    useEffect: ((effect: () => unknown, deps?: unknown[]) => {
      actual.useEffect(effect as never, deps);
      if (mocks.runEffects) effect();
    }) as typeof actual.useEffect,
    use: ((usable: unknown) => {
      const value = actual.use(usable as never) as unknown;
      return mocks.generation && isGenerationContext(value) ? { ...(value as object), ...mocks.generation } : value;
    }) as typeof actual.use,
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => mocks.router,
  usePathname: () => "/dashboard/stories/00000000-0000-4000-8000-0000000000a1/episodes/1",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => mocks.params,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  unstable_rethrow: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: {
    success: (message: unknown) => {
      mocks.toasts.push({ kind: "success", message });
    },
    error: (message: unknown) => {
      mocks.toasts.push({ kind: "error", message });
    },
  },
}));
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
// Overlays and inactive tabs render inline: their content only mounts when opened in a browser.
vi.mock("@/components/ui/dialog", async () => {
  const { createElement: h, Fragment } = await import("react");
  type Props = { children?: ReactNode; className?: string };
  const pass = ({ children }: Props) => h(Fragment, null, children);
  const tag =
    (name: string, slot: string, extra: Record<string, string> = {}) =>
    ({ children, className }: Props) =>
      h(name, { "data-slot": slot, className, ...extra }, children);
  return {
    Dialog: pass,
    DialogTrigger: pass,
    DialogPortal: pass,
    DialogClose: pass,
    DialogOverlay: () => null,
    DialogContent: tag("div", "dialog-content", { role: "dialog" }),
    DialogHeader: tag("div", "dialog-header"),
    DialogFooter: tag("div", "dialog-footer"),
    DialogTitle: tag("h2", "dialog-title"),
    DialogDescription: tag("p", "dialog-description"),
  };
});
vi.mock("@/components/ui/alert-dialog", async () => {
  const { createElement: h, Fragment } = await import("react");
  type Props = { children?: ReactNode; className?: string };
  const pass = ({ children }: Props) => h(Fragment, null, children);
  const tag =
    (name: string, slot: string, extra: Record<string, string> = {}) =>
    ({ children, className }: Props) =>
      h(name, { "data-slot": slot, className, ...extra }, children);
  return {
    AlertDialog: pass,
    AlertDialogTrigger: pass,
    AlertDialogPortal: pass,
    AlertDialogOverlay: () => null,
    AlertDialogContent: tag("div", "alert-dialog-content", { role: "alertdialog" }),
    AlertDialogHeader: tag("div", "alert-dialog-header"),
    AlertDialogFooter: tag("div", "alert-dialog-footer"),
    AlertDialogMedia: tag("div", "alert-dialog-media"),
    AlertDialogTitle: tag("h2", "alert-dialog-title"),
    AlertDialogDescription: tag("p", "alert-dialog-description"),
    AlertDialogAction: tag("button", "alert-dialog-action", { type: "button" }),
    AlertDialogCancel: tag("button", "alert-dialog-cancel", { type: "button" }),
  };
});
vi.mock("@/components/ui/tabs", async () => {
  const { createElement: h } = await import("react");
  type Props = { children?: ReactNode; className?: string; value?: string; "aria-label"?: string };
  return {
    Tabs: ({ children, className }: Props) => h("div", { "data-slot": "tabs", className }, children),
    TabsList: ({ children, className, "aria-label": label }: Props) =>
      h("div", { "data-slot": "tabs-list", role: "tablist", "aria-label": label, className }, children),
    TabsTrigger: ({ children, className, value }: Props) =>
      h("button", { "data-slot": "tabs-trigger", type: "button", role: "tab", "data-value": value, className }, children),
    TabsContent: ({ children, className, value }: Props) =>
      h("div", { "data-slot": "tabs-content", role: "tabpanel", "data-value": value, className }, children),
  };
});
vi.mock("@/components/stories/request-id", () => ({ newRequestId: () => "00000000-0000-4000-8000-00000000f001" }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: "00000000-0000-4000-8000-000000000001", email: "writer@example.com" } })),
}));
vi.mock("@/lib/episodes/actions", () => ({
  generateEpisodeAction: mocks.generateEpisodeAction,
  saveEpisodeEditAction: mocks.saveEpisodeEditAction,
  restoreEpisodeVersionAction: mocks.restoreEpisodeVersionAction,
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

import * as loadingModule from "@/app/(app)/dashboard/stories/[id]/episodes/[number]/loading";
import * as notFoundModule from "@/app/(app)/dashboard/stories/[id]/episodes/[number]/not-found";
import * as pageModule from "@/app/(app)/dashboard/stories/[id]/episodes/[number]/page";
import { EmptyScript } from "@/components/episodes/empty-script";
import { EpisodeProcessing } from "@/components/episodes/episode-processing";
import { EpisodeScriptView } from "@/components/episodes/episode-script-view";
import { EpisodeStatusBadge } from "@/components/episodes/episode-status-badge";
import { EpisodeVersionHistory } from "@/components/episodes/episode-version-history";
import { FailedChange } from "@/components/episodes/failed-change";
import { EpisodeGenerationProvider, GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import {
  creditsLabel,
  EPISODE_INCLUDES,
  episodeCreditOutcome,
  episodeDialogCopy,
  episodeIncludes,
  episodePath,
  episodeStateLabel,
  episodeVersionLabel,
  episodeWorkingLabel,
  NO_DIALOGUE_REASON,
  noDialogueReason,
  sceneDialogCopy,
  scriptFileName,
  TEXT_EDITS_WARNING,
  textEditsWarning,
  type ChangeDialogCopy,
  type EpisodeState,
} from "@/components/episodes/labels";
import { OutlineBriefCard } from "@/components/episodes/outline-brief-card";
import { ProductionBreakdown } from "@/components/episodes/production-breakdown";
import { RestoreEpisodeVersionButton } from "@/components/episodes/restore-episode-version-button";
import { failedChangeRetry } from "@/components/episodes/retry";
import { ScreenplayText } from "@/components/episodes/screenplay-text";
import { ScriptEditor } from "@/components/episodes/script-editor";
import { CopyTextButton, DownloadTextButton } from "@/components/episodes/script-export-buttons";
import { episodeOperationCost, TIMES_OF_DAY, timeOfDayLabel } from "@/lib/config/episodes";
import { describeEpisodeFailure, EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { generateEpisodeSchema, saveEpisodeEditSchema } from "@/lib/validation/episode";

const EpisodePage = pageModule.default;
const EpisodeLoading = loadingModule.default;
const EpisodeNotFound = notFoundModule.default;

// ------------------------------------------------------------------ fixtures

const USER_ID = "00000000-0000-4000-8000-000000000001";
const STORY_ID = "00000000-0000-4000-8000-0000000000a1";
const STORY_VERSION = "00000000-0000-4000-8000-0000000000a9";
const OLD_STORY_VERSION = "00000000-0000-4000-8000-0000000000a8";
const EPISODE_ID = "00000000-0000-4000-8000-0000000000e1";
/** Version ids …b1, …b2, … */
const V = (n: number) => `00000000-0000-4000-8000-0000000000${(0xb0 + n).toString(16)}`;
const MISSING_VERSION = "00000000-0000-4000-8000-0000000000ff";
const EPISODE_UPDATED_AT = "2026-10-09T10:00:00.000Z";
/** After the episode's last update: a failure the user still needs to hear about. */
const UNRESOLVED_AT = "2026-10-10T10:00:00.000Z";
/** Before it: something changed on the episode since the failure. */
const RESOLVED_AT = "2026-10-08T10:00:00.000Z";
const COSTS = {
  episode: episodeOperationCost("episode"),
  scene: episodeOperationCost("scene"),
  dialogue: episodeOperationCost("dialogue"),
};
const UPGRADE: CreditTopUpPath = { kind: "upgrade" };
const CREDIT_PATHS: [string, CreditTopUpPath][] = [
  ["upgrade", UPGRADE],
  ["manage", { kind: "manage" }],
  ["renewal", { kind: "renewal", planId: "studio", on: "2026-11-01T00:00:00Z" }],
  ["renewal-no-date", { kind: "renewal", planId: "pro", on: null }],
  ["unavailable", { kind: "unavailable" }],
];
const AVAILABLE = { available: true, imageProvider: "gemini", video: { available: true, provider: "kling" } } as const;
const SIMULATED = { available: true, imageProvider: "simulated", video: { available: true, provider: "simulated" } } as const;

/** Version n's timestamps: hours after Oct 1, 2026 08:00 UTC (all before the episode's update). */
const at = (n: number) => new Date(Date.UTC(2026, 9, 1, 8 + n)).toISOString();

function story(overrides: Partial<StoryDetail> = {}): StoryDetail {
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
    ...overrides,
  };
}

function version(id: string, versionNumber: number | null, extra: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  const n = versionNumber ?? 20;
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
    createdAt: at(n),
    updatedAt: at(n),
    completedAt: at(n),
    ...extra,
  };
}

/** A failed attempt (never a version number), finished after the episode's last update unless told otherwise. */
function failed(id: string, kind: EpisodeVersionKind, extra: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  return version(id, null, {
    kind,
    target: kind === "scene" || kind === "dialogue" ? 2 : null,
    baseVersionId: V(1),
    status: "failed",
    errorCode: "TIMEOUT",
    direction: "Make her answers shorter and colder.",
    creditsCharged: kind === "episode" ? 10 : kind === "edit" ? 0 : 3,
    creditsRefunded: true,
    createdAt: UNRESOLVED_AT,
    updatedAt: UNRESOLVED_AT,
    completedAt: UNRESOLVED_AT,
    ...extra,
  });
}

/** A change still running (no version number, not completed). */
function processing(id: string, kind: EpisodeVersionKind, extra: Partial<EpisodeVersionSummary> = {}): EpisodeVersionSummary {
  return version(id, null, {
    kind,
    target: kind === "scene" || kind === "dialogue" ? 2 : null,
    baseVersionId: V(1),
    status: "processing",
    creditsCharged: kind === "episode" ? 10 : 3,
    createdAt: UNRESOLVED_AT,
    updatedAt: UNRESOLVED_AT,
    completedAt: null,
    ...extra,
  });
}

function episodeRow(episodeNumber: number, currentVersionId: string | null): EpisodeSummary {
  return {
    id: EPISODE_ID,
    storyId: STORY_ID,
    episodeNumber,
    currentVersionId,
    processing: false,
    updatedAt: EPISODE_UPDATED_AT,
  };
}

/** Scene 2 without dialogue (action only). */
function scriptWithSilentScene(): EpisodeScript {
  const script = sampleEpisodeScript(3);
  script.scenes[1].lines = [{ kind: "action", character: null, text: "Silence. The tide comes in.", direction: null }];
  return script;
}

/** Every time of day, scenes with and without transition, hook and dialogue, lines with and without direction. */
function fullScript(): EpisodeScript {
  const scene = (number: number, overrides: Partial<Scene>): Scene => ({ ...sampleScene(number), ...overrides });
  return {
    title: "The Ledger Turns",
    objective: "Mara proves the deed was signed after her mother's death.",
    openingHook: "A door slams on the lighthouse stairs.",
    scenes: [
      scene(1, { timeOfDay: "night", transition: "Cut to", sceneHook: "A light flickers on at the top of the stairs." }),
      scene(2, {
        location: "Town archive",
        timeOfDay: "day",
        characters: ["Juno Park"],
        summary: "Juno searches the notary archive alone.",
        lines: [
          { kind: "action", character: null, text: "Juno pulls a box from the top shelf. Dust everywhere.", direction: null },
          { kind: "action", character: null, text: "She finds the seal register — one page torn out.", direction: null },
        ],
        transition: null,
        sceneHook: null,
      }),
      scene(3, {
        location: "Harbour café",
        timeOfDay: "dawn",
        characters: ["Mara Quinn", "Juno Park", "Elias Venn"],
        summary: "Elias offers Mara a job that would bury the case.",
        lines: [
          { kind: "dialogue", character: "Elias Venn", text: "Come and work for me. Leave the past where it is.", direction: "warm, too warm" },
          { kind: "action", character: null, text: "Juno freezes behind the counter.", direction: null },
          { kind: "dialogue", character: "Mara Quinn", text: "The past is the only thing you can't buy.", direction: null },
          { kind: "dialogue", character: "Juno Park", text: "Mara — the register.", direction: "whispering" },
        ],
        transition: "Smash cut to",
        sceneHook: "Elias sees the register in Juno's hands.",
      }),
      scene(4, {
        location: "Lighthouse lamp room",
        timeOfDay: "dusk",
        characters: ["Mara Quinn"],
        summary: "Mara reads her mother's last logbook entry.",
        lines: [
          { kind: "action", character: null, text: "The lamp turns. Light sweeps the page.", direction: null },
          { kind: "dialogue", character: "Mara Quinn", text: "\"I never signed.\" She never signed.", direction: "reading, then to herself" },
        ],
        transition: "Fade out",
        sceneHook: null,
      }),
      scene(5, {
        location: "Lighthouse stairwell",
        timeOfDay: "continuous",
        characters: ["Mara Quinn", "Elias Venn"],
        summary: "Elias is waiting on the stairs.",
        lines: [
          { kind: "dialogue", character: "Elias Venn", text: "Your mother asked me to sell it.", direction: "quietly" },
          { kind: "dialogue", character: "Mara Quinn", text: "Then show me where she wrote that.", direction: null },
        ],
        transition: null,
        sceneHook: "A second set of footsteps on the stairs below.",
      }),
    ],
    endingCliffhanger: "Someone has been reading Mara's notes.",
  };
}

/** A user's edit of the screenplay text: every kind of line ScreenplayText formats, plus lines it shows as written. */
const EDITED_TEXT = [
  "EPISODE 1 — THE LEDGER TURNS",
  "",
  "Objective: Mara proves the deed was signed after her mother's death.",
  "",
  "Opening hook: A door slams on the lighthouse stairs.",
  "",
  "SCENE 1 — LIGHTHOUSE STAIRWELL — NIGHT",
  "Characters: Mara Quinn, Elias Venn",
  "[VISUAL] Handheld close-up on Mara's hands turning the ledger page.",
  "[AUDIO] Low foghorn under a ticking clock.",
  "",
  "[ACTION] Fog presses against the cracked window.",
  "MARA QUINN (quiet, certain):",
  "You signed it after she died.",
  "And you knew I'd find out.",
  "ELIAS VENN:",
  "Paper remembers what people forget.",
  "",
  "[HOOK] A light flickers on at the top of the stairs.",
  "",
  "CUT TO",
  "",
  "Mara's note to herself: check the seal register.",
  "  An indented line the user typed.",
  "",
  "INTERCUT:",
  "",
  "ENDING CLIFFHANGER: Someone has been reading Mara's notes.",
].join("\n");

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

function shotMedia(): ShotMedia {
  return {
    shot: {
      id: "00000000-0000-4000-8000-0000000005a1",
      storyId: STORY_ID,
      episodeId: EPISODE_ID,
      episodeVersionId: V(1),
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
}

type Seed = {
  storyOverrides?: Partial<StoryDetail>;
  /** The story's current outline (null: none yet). */
  outline?: EpisodeOutline | null;
  /** The episode row: false = no row yet. */
  episode?: boolean;
  episodeNumber?: number;
  /** Newest first. */
  versions?: EpisodeVersionSummary[];
  current?: string | null;
  scripts?: Record<string, EpisodeScript | null>;
  /** Stored screenplay text per version (null/absent: rendered from the package). */
  texts?: Record<string, string | null>;
};

/** Sets up the story, its outline and the episode's versions (newest first) with their scripts. */
function seed({
  storyOverrides = {},
  outline = sampleEpisodeOutline(10),
  episode = true,
  episodeNumber = 1,
  versions = [version(V(1), 1)],
  current = V(1),
  scripts = { [V(1)]: sampleEpisodeScript(3) },
  texts = {},
}: Seed = {}) {
  const storyRow = story(storyOverrides);
  mocks.readStory.mockResolvedValue(storyRow);
  mocks.readStoryVersion.mockResolvedValue({
    id: storyRow.currentVersionId ?? STORY_VERSION,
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
    content: { bible: sampleStoryBible(), outline },
  });
  mocks.readEpisode.mockResolvedValue(episode ? episodeRow(episodeNumber, current) : null);
  mocks.listEpisodeVersions.mockResolvedValue(versions);
  mocks.readEpisodeVersion.mockImplementation(async (_episodeId: string, id: string): Promise<EpisodeVersionDetail | null> => {
    const row = versions.find((candidate) => candidate.id === id);
    if (!row) return null;
    const completed = row.status === "completed";
    return { ...row, script: completed ? (scripts[id] ?? null) : null, scriptText: completed ? (texts[id] ?? null) : null };
  });
}

const parent = Promise.resolve({}) as never;
const pageProps = (number: string, searchParams: Record<string, string> = {}) =>
  ({ params: Promise.resolve({ id: STORY_ID, number }), searchParams: Promise.resolve(searchParams) }) as never;

async function page(number = "1", searchParams: Record<string, string> = {}): Promise<ReactElement> {
  return (await EpisodePage(pageProps(number, searchParams))) as ReactElement;
}

function balance(value: number | null) {
  mocks.getCreditSummary.mockResolvedValue(value === null ? { status: "unavailable" } : { status: "ready", balance: value, lifetimeCredits: 500 });
}

/** The provider, with its children passed as createElement's children argument. */
const Provider = EpisodeGenerationProvider as (
  props: Omit<Parameters<typeof EpisodeGenerationProvider>[0], "children"> & { children?: ReactNode },
) => ReturnType<typeof EpisodeGenerationProvider>;

type ProviderOptions = { balance?: number | null; blockedReason?: string | null; creditPath?: CreditTopUpPath };

/** Episode 3's generation provider around `child` (the dialogs need it). */
function inProvider(child: ReactNode, options: ProviderOptions = {}): ReactElement {
  return createElement(
    Provider,
    {
      storyId: STORY_ID,
      episodeNumber: 3,
      baseVersionId: V(1),
      balance: options.balance === undefined ? 100 : options.balance,
      creditPath: options.creditPath ?? UPGRADE,
      blockedReason: options.blockedReason ?? null,
    },
    child,
  );
}

/** Text content of a React node (to find a button by its label). */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: unknown }).children);
  return "";
}

function clickable(label: string): () => unknown {
  const props = mocks.buttons.find((candidate) => textOf(candidate.children).includes(label));
  expect(props, label).toBeDefined();
  return props?.onClick as () => unknown;
}

const RUNNING_REASON = "A script change is already running for this episode. Wait for it to finish, then try again.";
const AI_REASON = "No AI provider is configured in this environment. Nothing will be charged.";

// --------------------------------------------------------------- page cases

type Case = [name: string, build: () => Promise<ReactElement> | ReactElement];

const PAGE_CASES: Case[] = [
  // No script yet.
  [
    "page-no-episode-row.html",
    () => {
      seed({ episode: false, versions: [], current: null, scripts: {} });
      return page();
    },
  ],
  [
    "page-empty.html",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      return page();
    },
  ],
  ...CREDIT_PATHS.map(
    ([name, path]): Case => [
      `page-empty-low-balance-${name}.html`,
      () => {
        seed({ versions: [], current: null, scripts: {} });
        balance(4);
        mocks.getCreditTopUpPath.mockResolvedValue(path);
        return page();
      },
    ],
  ),
  [
    "page-empty-one-credit.html",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      balance(1);
      return page();
    },
  ],
  [
    "page-empty-zero-credits.html",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      balance(0);
      return page();
    },
  ],
  [
    "page-empty-balance-unavailable.html",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      balance(null);
      return page();
    },
  ],
  [
    "page-empty-ai-unavailable.html",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      mocks.isAIConfigured.mockReturnValue(false);
      return page();
    },
  ],
  // A change running.
  [
    "page-writing-first-script.html",
    () => {
      seed({ versions: [processing(V(9), "episode", { baseVersionId: null })], current: null, scripts: {} });
      return page();
    },
  ],
  [
    "page-writing-rewrite.html",
    () => {
      seed({ versions: [processing(V(9), "episode", { direction: "Open on the slap." }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-writing-scene.html",
    () => {
      seed({ versions: [processing(V(9), "scene"), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-writing-dialogue.html",
    () => {
      seed({ versions: [processing(V(9), "dialogue", { target: 3 }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-writing-left-outline.html",
    () => {
      // An episode that left the outline stays reachable while a change of it runs.
      seed({ episodeNumber: 12, versions: [processing(V(9), "scene"), version(V(1), 1)] });
      return page("12");
    },
  ],
  // A script.
  [
    "page-ready-latest.html",
    () => {
      seed();
      return page();
    },
  ],
  [
    "page-ready-middle-episode.html",
    () => {
      seed({ episodeNumber: 2 });
      return page("2");
    },
  ],
  [
    "page-ready-last-episode.html",
    () => {
      seed({ episodeNumber: 10 });
      return page("10");
    },
  ],
  [
    "page-ready-only-episode.html",
    () => {
      seed({ outline: sampleEpisodeOutline(1) });
      return page();
    },
  ],
  [
    "page-ready-full-script.html",
    () => {
      seed({ scripts: { [V(1)]: fullScript() } });
      return page();
    },
  ],
  [
    "page-ready-full-history.html",
    () => {
      const versions = [
        version(V(7), 6, { baseVersionId: V(6), direction: "Give the rival the last word." }),
        failed(V(8), "edit", { baseVersionId: V(6), errorCode: "SAVE_FAILED", direction: null, createdAt: at(7), updatedAt: at(7), completedAt: at(7) }),
        version(V(6), 5, { kind: "edit", baseVersionId: V(5), creditsCharged: 0 }),
        version(V(5), 4, { kind: "dialogue", target: 3, baseVersionId: V(4), creditsCharged: 3 }),
        failed(V(9), "scene", { target: 1, createdAt: at(4), updatedAt: at(4), completedAt: at(4), creditsRefunded: false }),
        version(V(4), 3, { kind: "scene", target: 2, baseVersionId: V(3), creditsCharged: 3, direction: "Quieter and colder." }),
        version(V(3), 2, { baseVersionId: V(1) }),
        failed(V(10), "dialogue", { errorCode: "REFUSED", createdAt: at(1), updatedAt: at(1), completedAt: at(1) }),
        version(V(1), 1),
      ];
      seed({ versions, current: V(7), scripts: { [V(7)]: fullScript() } });
      return page();
    },
  ],
  [
    "page-ready-stored-text.html",
    () => {
      seed({ texts: { [V(1)]: renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 1 }) } });
      return page();
    },
  ],
  [
    "page-ready-low-balance-2.html",
    () => {
      seed();
      balance(2);
      return page();
    },
  ],
  [
    "page-ready-low-balance-5-unavailable.html",
    () => {
      seed();
      balance(5);
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      return page();
    },
  ],
  [
    "page-ready-one-credit.html",
    () => {
      seed();
      balance(1);
      return page();
    },
  ],
  [
    "page-ready-balance-unavailable.html",
    () => {
      seed();
      balance(null);
      return page();
    },
  ],
  [
    "page-ready-ai-unavailable.html",
    () => {
      seed();
      mocks.isAIConfigured.mockReturnValue(false);
      return page();
    },
  ],
  [
    "page-story-changed.html",
    () => {
      seed({ versions: [version(V(1), 1, { storyVersionId: OLD_STORY_VERSION })] });
      return page();
    },
  ],
  [
    "page-unreadable-version.html",
    () => {
      seed({ scripts: { [V(1)]: null } });
      return page();
    },
  ],
  [
    "page-left-outline.html",
    () => {
      seed({ episodeNumber: 12 });
      return page("12");
    },
  ],
  [
    "page-no-outline.html",
    () => {
      seed({ outline: null });
      return page();
    },
  ],
  [
    "page-history-limit.html",
    () => {
      const versions = Array.from({ length: 30 }, (_, index) => version(V(30 - index), 30 - index, index === 29 ? {} : { kind: "scene", target: 1, baseVersionId: V(29 - index), creditsCharged: 3 }));
      seed({ versions, current: V(30), scripts: { [V(30)]: sampleEpisodeScript(3) } });
      return page();
    },
  ],
  // Earlier versions.
  [
    "page-viewing-older.html",
    () => {
      seed({
        versions: [version(V(2), 2, { kind: "scene", target: 2, baseVersionId: V(1), creditsCharged: 3 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(2) },
      });
      return page("1", { version: V(1) });
    },
  ],
  [
    "page-viewing-older-while-running.html",
    () => {
      seed({
        versions: [processing(V(9), "dialogue", { baseVersionId: V(2) }), version(V(2), 2, { baseVersionId: V(1) }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(2) },
      });
      return page("1", { version: V(1) });
    },
  ],
  [
    "page-viewing-older-edit.html",
    () => {
      seed({
        versions: [version(V(3), 3, { baseVersionId: V(2) }), version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1)],
        current: V(3),
        scripts: { [V(3)]: sampleEpisodeScript(3), [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(3) },
        texts: { [V(2)]: EDITED_TEXT },
      });
      return page("1", { version: V(2) });
    },
  ],
  [
    "page-viewing-current-id.html",
    () => {
      seed();
      return page("1", { version: V(1) });
    },
  ],
  [
    "page-version-missing.html",
    () => {
      seed();
      return page("1", { version: MISSING_VERSION });
    },
  ],
  [
    "page-version-not-completed.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { completedAt: RESOLVED_AT, updatedAt: RESOLVED_AT, createdAt: RESOLVED_AT }), version(V(1), 1)] });
      return page("1", { version: V(9) });
    },
  ],
  // Edits.
  [
    "page-edited.html",
    () => {
      seed({
        versions: [version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(3) },
        texts: { [V(2)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  [
    "page-edited-chain.html",
    () => {
      seed({
        versions: [
          version(V(3), 3, { kind: "edit", baseVersionId: V(2), creditsCharged: 0 }),
          version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }),
          version(V(1), 1),
        ],
        current: V(3),
        scripts: { [V(3)]: sampleEpisodeScript(3) },
        texts: { [V(3)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  [
    "page-edited-ancestor-missing.html",
    () => {
      seed({
        versions: [version(V(3), 3, { kind: "edit", baseVersionId: V(2), creditsCharged: 0 })],
        current: V(3),
        scripts: { [V(3)]: sampleEpisodeScript(3) },
        texts: { [V(3)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  [
    "page-edited-no-package.html",
    () => {
      seed({
        versions: [version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: null },
        texts: { [V(2)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  [
    "page-edited-story-changed.html",
    () => {
      seed({
        versions: [version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1, { storyVersionId: OLD_STORY_VERSION })],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3) },
        texts: { [V(2)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  // Failed changes: every operation, refunded and refund pending.
  [
    "page-failed-first-script-refunded.html",
    () => {
      seed({ versions: [failed(V(9), "episode", { baseVersionId: null, direction: null })], current: null, scripts: {} });
      return page();
    },
  ],
  [
    "page-failed-first-script-refund-pending.html",
    () => {
      seed({ versions: [failed(V(9), "episode", { baseVersionId: null, errorCode: "INTERRUPTED", creditsRefunded: false })], current: null, scripts: {} });
      return page();
    },
  ],
  [
    "page-failed-rewrite-refunded.html",
    () => {
      seed({ versions: [failed(V(9), "episode", { errorCode: "REFUSED" }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-rewrite-refund-pending.html",
    () => {
      seed({ versions: [failed(V(9), "episode", { errorCode: "INVALID_OUTPUT", creditsRefunded: false }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-scene-refunded.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { errorCode: "UNAVAILABLE" }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-scene-refund-pending.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { errorCode: "INTERNAL", creditsRefunded: false }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-dialogue-refunded.html",
    () => {
      seed({ versions: [failed(V(9), "dialogue", { errorCode: "RATE_LIMITED" }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-dialogue-refund-pending.html",
    () => {
      seed({ versions: [failed(V(9), "dialogue", { errorCode: null, creditsRefunded: false, direction: null }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-not-charged.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { errorCode: "OUTPUT_TOO_LONG", creditsCharged: 0, creditsRefunded: false }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-dialogue-no-dialogue.html",
    () => {
      seed({ versions: [failed(V(9), "dialogue"), version(V(1), 1)], scripts: { [V(1)]: scriptWithSilentScene() } });
      return page();
    },
  ],
  [
    "page-failed-scene-target-missing.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { target: 7 }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-scene-target-null.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { target: null }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-scene-on-edit.html",
    () => {
      seed({
        versions: [failed(V(9), "scene", { baseVersionId: V(2) }), version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3) },
        texts: { [V(2)]: EDITED_TEXT },
      });
      return page();
    },
  ],
  [
    "page-failed-ai-unavailable.html",
    () => {
      seed({ versions: [failed(V(9), "scene"), version(V(1), 1)] });
      mocks.isAIConfigured.mockReturnValue(false);
      return page();
    },
  ],
  // Every way to more credits is covered by FailedChange's own cases below; the page passes its path through.
  ...CREDIT_PATHS.filter(([name]) => name === "upgrade" || name === "renewal").map(
    ([name, path]): Case => [
      `page-failed-low-balance-${name}.html`,
      () => {
        seed({ versions: [failed(V(9), "dialogue"), version(V(1), 1)] });
        balance(2);
        mocks.getCreditTopUpPath.mockResolvedValue(path);
        return page();
      },
    ],
  ),
  [
    "page-failed-balance-unavailable.html",
    () => {
      seed({ versions: [failed(V(9), "scene"), version(V(1), 1)] });
      balance(null);
      return page();
    },
  ],
  [
    "page-failed-while-viewing.html",
    () => {
      seed({
        versions: [failed(V(9), "scene", { baseVersionId: V(2) }), version(V(2), 2, { baseVersionId: V(1) }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(2) },
      });
      return page("1", { version: V(1) });
    },
  ],
  [
    "page-failed-rewrite-left-outline.html",
    () => {
      seed({ episodeNumber: 12, versions: [failed(V(9), "episode"), version(V(1), 1)] });
      return page("12");
    },
  ],
  [
    "page-failed-rewrite-no-outline.html",
    () => {
      seed({ outline: null, versions: [failed(V(9), "episode"), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-resolved.html",
    () => {
      seed({ versions: [failed(V(9), "scene", { createdAt: RESOLVED_AT, updatedAt: RESOLVED_AT, completedAt: RESOLVED_AT }), version(V(1), 1)] });
      return page();
    },
  ],
  [
    "page-failed-edit-latest.html",
    () => {
      seed({ versions: [failed(V(9), "edit", { errorCode: "SAVE_FAILED", direction: null }), version(V(1), 1)] });
      return page();
    },
  ],
  // Video shots (media and clips available to the user; tests/episode-pages.test.ts).
  [
    "page-media-no-access.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
      return page();
    },
  ],
  [
    "page-media-no-video-access.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue({ available: true, imageProvider: "gemini", video: { available: false, reason: "no_video_access" } });
      return page();
    },
  ],
  [
    "page-media-video-shots.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      return page();
    },
  ],
  [
    "page-media-simulated.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue(SIMULATED);
      return page();
    },
  ],
  [
    "page-media-edit-pinned.html",
    () => {
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      seed({
        versions: [
          version(V(3), 3, { kind: "edit", baseVersionId: V(2), creditsCharged: 0 }),
          version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }),
          version(V(1), 1),
        ],
        current: V(3),
        scripts: { [V(3)]: sampleEpisodeScript(3), [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(4) },
      });
      return page();
    },
  ],
  [
    "page-media-edit-no-generated.html",
    () => {
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      seed({ versions: [version(V(3), 3, { kind: "edit", baseVersionId: V(2), creditsCharged: 0 })], current: V(3), scripts: { [V(3)]: sampleEpisodeScript(3) } });
      return page();
    },
  ],
  [
    "page-media-viewing-older.html",
    () => {
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      seed({
        versions: [version(V(2), 2, { kind: "scene", baseVersionId: V(1), target: 2, creditsCharged: 3 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: sampleEpisodeScript(2) },
      });
      return page("1", { version: V(1) });
    },
  ],
  [
    "page-media-no-script.html",
    () => {
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      seed({ versions: [], current: null, scripts: {} });
      return page();
    },
  ],
  [
    "page-media-shots-failed.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      mocks.listVersionShots.mockRejectedValue(new Error("db down"));
      return page();
    },
  ],
  [
    "page-media-characters-failed.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      mocks.listStoryCharacterMedia.mockRejectedValue(new Error("db down"));
      return page();
    },
  ],
  [
    "page-media-pin-script-unreadable.html",
    () => {
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      seed({
        versions: [version(V(2), 2, { kind: "edit", baseVersionId: V(1), creditsCharged: 0 }), version(V(1), 1)],
        current: V(2),
        scripts: { [V(2)]: sampleEpisodeScript(3), [V(1)]: null },
      });
      return page();
    },
  ],
  [
    "page-media-service-unavailable.html",
    () => {
      seed();
      mocks.getMediaService.mockImplementation(() => {
        throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
      });
      return page();
    },
  ],
  [
    "page-media-shot-low-balance.html",
    () => {
      seed();
      mocks.getAvailability.mockResolvedValue(AVAILABLE);
      balance(3);
      mocks.getCreditTopUpPath.mockResolvedValue({ kind: "unavailable" });
      mocks.listVersionShots.mockResolvedValue([shotMedia()]);
      return page();
    },
  ],
];

// ---------------------------------------------------------- metadata cases

type MetadataModule = { default?: unknown; metadata?: unknown; generateMetadata?: (props: never, parent: never) => unknown };

/** A module's metadata: generateMetadata(props, parent) when it has one (the migration may add it), else its static metadata. */
async function resolveMetadata(mod: MetadataModule, props: unknown = {}): Promise<unknown> {
  if (typeof mod.generateMetadata === "function") return await mod.generateMetadata(props as never, parent);
  return mod.metadata ?? null;
}

const METADATA_CASES: [name: string, resolve: () => Promise<unknown>][] = [
  [
    "page:script-title",
    () => {
      seed();
      return resolveMetadata(pageModule, pageProps("1"));
    },
  ],
  [
    "page:outline-title",
    () => {
      seed({ versions: [], current: null, scripts: {} });
      return resolveMetadata(pageModule, pageProps("1"));
    },
  ],
  [
    "page:no-title",
    () => {
      seed({ episodeNumber: 12, versions: [processing(V(9), "episode", { baseVersionId: null })], current: null, scripts: {} });
      return resolveMetadata(pageModule, pageProps("12"));
    },
  ],
  [
    "page:story-missing",
    () => {
      seed();
      mocks.readStory.mockResolvedValue(null);
      return resolveMetadata(pageModule, pageProps("1"));
    },
  ],
  [
    "page:read-failed",
    () => {
      seed();
      mocks.readStory.mockRejectedValue(new Error("db down"));
      return resolveMetadata(pageModule, pageProps("1"));
    },
  ],
  ["page:number-padded", () => resolveMetadata(pageModule, pageProps("01"))],
  ["page:number-text", () => resolveMetadata(pageModule, pageProps("abc"))],
  ["page:number-too-high", () => resolveMetadata(pageModule, pageProps("21"))],
  ["loading", () => resolveMetadata(loadingModule)],
  ["not-found", () => resolveMetadata(notFoundModule)],
];

// --------------------------------------------------------- component cases

const failedVersion = (kind: EpisodeVersionKind, extra: Partial<EpisodeVersionSummary> = {}) =>
  failed("8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d", kind, extra);

type FailedChangeProps = Parameters<typeof FailedChange>[0];

function failedChange(props: Partial<FailedChangeProps> = {}, options: ProviderOptions = {}): ReactElement {
  return inProvider(
    createElement(FailedChange, {
      version: failedVersion("scene"),
      hasScript: true,
      episodeNumber: 3,
      retry: { cost: 3, disabledReason: null, warning: null },
      balance: options.balance === undefined ? 100 : options.balance,
      creditPath: options.creditPath ?? UPGRADE,
      blockedReason: options.blockedReason ?? null,
      ...props,
    }),
    options,
  );
}

type ScriptViewProps = Parameters<typeof EpisodeScriptView>[0];

function scriptView(props: Partial<ScriptViewProps> = {}, options: ProviderOptions = {}): ReactElement {
  const script = props.script === undefined ? sampleEpisodeScript(3) : props.script;
  return inProvider(
    createElement(EpisodeScriptView, {
      storyId: STORY_ID,
      storyTitle: "The Lighthouse Ledger",
      episodeNumber: 3,
      version: { id: V(1), versionNumber: 1, kind: "episode" },
      script,
      scriptText: script ? renderScreenplay(script, { episodeNumber: 3 }) : EDITED_TEXT,
      breakdownFromVersion: null,
      mode: "current",
      meta: "Version 1 · Written by AI · current",
      balance: options.balance === undefined ? 100 : options.balance,
      creditPath: options.creditPath ?? UPGRADE,
      costs: COSTS,
      blockedReason: options.blockedReason ?? null,
      rewriteDisabledReason: null,
      changeRunning: false,
      ...props,
    }),
    options,
  );
}

type DialogProps = Parameters<typeof GenerateEpisodeDialog>[0];

function dialog(props: Partial<DialogProps> = {}, options: ProviderOptions = {}): ReactElement {
  return inProvider(
    createElement(GenerateEpisodeDialog, {
      operation: "episode",
      cost: COSTS.episode,
      ...episodeDialogCopy(3, true),
      triggerLabel: "Rewrite episode",
      ...props,
    }),
    options,
  );
}

const sceneDialog = (props: Partial<DialogProps> = {}, options: ProviderOptions = {}) =>
  dialog({ operation: "scene", target: 2, cost: COSTS.scene, ...sceneDialogCopy("scene", 2), triggerLabel: "Regenerate", triggerContext: "scene 2", variant: "ghost", size: "sm", ...props }, options);

function breakdown(script: EpisodeScript, props: { editable?: boolean; sceneWarning?: ReactNode } = {}, options: ProviderOptions = {}): ReactElement {
  return inProvider(
    createElement(ProductionBreakdown, {
      script,
      editable: props.editable ?? true,
      sceneCost: COSTS.scene,
      dialogueCost: COSTS.dialogue,
      sceneWarning: props.sceneWarning ?? null,
    }),
    options,
  );
}

function emptyScript(props: Partial<Parameters<typeof EmptyScript>[0]> = {}): ReactElement {
  const value = props.balance === undefined ? 100 : props.balance;
  return inProvider(
    createElement(EmptyScript, { episodeNumber: 3, cost: COSTS.episode, balance: value, creditPath: UPGRADE, blockedReason: null, ...props }),
    { balance: value, creditPath: props.creditPath },
  );
}

function editor(initialText: string): ReactElement {
  return createElement(ScriptEditor, { storyId: STORY_ID, episodeNumber: 3, baseVersionId: V(1), initialText, onClose: () => undefined });
}

const history = (versions: EpisodeVersionSummary[], currentVersionId: string | null, shownVersionId: string | null) =>
  createElement(EpisodeVersionHistory, { storyId: STORY_ID, episodeNumber: 3, versions, currentVersionId, shownVersionId });

const restore = (disabledReason?: string | null) =>
  createElement(RestoreEpisodeVersionButton, { storyId: STORY_ID, episodeNumber: 3, versionId: V(1), versionNumber: 1, disabledReason });

/** Every kind of row the history shows. */
function fullHistory(): EpisodeVersionSummary[] {
  return [
    processing(V(12), "dialogue", { target: 4, direction: "Sharper." }),
    failed(V(11), "edit", { errorCode: "SAVE_FAILED", direction: null }),
    failed(V(10), "episode", { errorCode: "REFUSED", creditsRefunded: false }),
    failed(V(9), "scene", { target: null, errorCode: "INTERRUPTED", creditsCharged: 0, creditsRefunded: false, direction: null }),
    version(V(8), 7, { kind: "edit", baseVersionId: V(7), creditsCharged: 0 }),
    version(V(7), 6, { kind: "dialogue", target: null, baseVersionId: V(6), creditsCharged: 3 }),
    version(V(6), 5, { kind: "dialogue", target: 2, baseVersionId: V(5), creditsCharged: 3, direction: "Make her answers shorter and colder." }),
    version(V(5), 4, { kind: "scene", target: null, baseVersionId: V(4), creditsCharged: 3 }),
    version(V(4), 3, { kind: "scene", target: 4, baseVersionId: V(3), creditsCharged: 3 }),
    version(V(3), 2, { baseVersionId: V(1), creditsCharged: 0 }),
    version(V(2), null, { baseVersionId: V(1) }),
    version(V(1), 1),
  ];
}

const COMPONENT_CASES: Case[] = [
  // Loading and not-found pages.
  ["loading.html", () => createElement(EpisodeLoading)],
  [
    "not-found-with-story.html",
    () => {
      mocks.params = { id: STORY_ID, number: "99" };
      return createElement(EpisodeNotFound);
    },
  ],
  [
    "not-found-without-story.html",
    () => {
      mocks.params = {};
      return createElement(EpisodeNotFound);
    },
  ],
  // EmptyScript.
  ["empty-script.html", () => emptyScript()],
  ["empty-script-exact-balance.html", () => emptyScript({ balance: COSTS.episode })],
  ["empty-script-one-credit.html", () => emptyScript({ balance: 1 })],
  ["empty-script-balance-unavailable.html", () => emptyScript({ balance: null })],
  ...CREDIT_PATHS.map(([name, creditPath]): Case => [`empty-script-insufficient-${name}.html`, () => emptyScript({ balance: 4, creditPath })]),
  ["empty-script-blocked.html", () => emptyScript({ blockedReason: AI_REASON })],
  ["empty-script-blocked-and-insufficient.html", () => emptyScript({ balance: 2, blockedReason: EPISODE_ERROR_MESSAGES.OUTLINE_REQUIRED })],
  // EpisodeProcessing.
  ["episode-processing.html", () => createElement(EpisodeProcessing, { label: "Regenerating scene 2" })],
  [
    "episode-processing-exhausted.html",
    () => {
      mocks.stateOverrides.push({ match: (initial) => initial === false, value: true });
      return createElement(EpisodeProcessing, { label: "Writing the script" });
    },
  ],
  [
    "episode-processing-exhausted-checking.html",
    () => {
      mocks.stateOverrides.push({ match: (initial) => initial === false, value: true });
      mocks.transitionPending = true;
      return createElement(EpisodeProcessing, { label: "Writing the script" });
    },
  ],
  // EpisodeStatusBadge.
  ["episode-status-badge-empty.html", () => createElement(EpisodeStatusBadge, { state: { kind: "empty" } })],
  ["episode-status-badge-writing.html", () => createElement(EpisodeStatusBadge, { state: { kind: "writing" } })],
  ["episode-status-badge-ready.html", () => createElement(EpisodeStatusBadge, { state: { kind: "ready", versionNumber: 3 } })],
  ["episode-status-badge-ready-no-number.html", () => createElement(EpisodeStatusBadge, { state: { kind: "ready", versionNumber: null } })],
  // EpisodeVersionHistory.
  ["episode-version-history-empty.html", () => history([], null, null)],
  ["episode-version-history-full.html", () => history(fullHistory(), V(8), V(8))],
  ["episode-version-history-viewing.html", () => history(fullHistory(), V(8), V(4))],
  ["episode-version-history-no-current.html", () => history([failed(V(9), "episode", { baseVersionId: null })], null, null)],
  [
    "episode-version-history-limit.html",
    () => history(Array.from({ length: 30 }, (_, index) => version(V(30 - index), 30 - index)), V(30), V(30)),
  ],
  // FailedChange.
  ["failed-change-scene.html", () => failedChange()],
  ["failed-change-scene-refund-pending.html", () => failedChange({ version: failedVersion("scene", { creditsRefunded: false, errorCode: "INTERNAL" }) })],
  ["failed-change-dialogue.html", () => failedChange({ version: failedVersion("dialogue", { errorCode: "RATE_LIMITED" }) })],
  [
    "failed-change-dialogue-refund-pending.html",
    () => failedChange({ version: failedVersion("dialogue", { creditsRefunded: false, errorCode: "INVALID_OUTPUT", direction: null }) }),
  ],
  [
    "failed-change-episode-rewrite.html",
    () => failedChange({ version: failedVersion("episode", { errorCode: "REFUSED" }), retry: { cost: COSTS.episode, disabledReason: null, warning: null } }),
  ],
  [
    "failed-change-episode-first-script.html",
    () =>
      failedChange({
        version: failedVersion("episode", { baseVersionId: null, errorCode: "UNAVAILABLE", creditsRefunded: false }),
        hasScript: false,
        retry: { cost: COSTS.episode, disabledReason: null, warning: null },
      }),
  ],
  ["failed-change-not-charged.html", () => failedChange({ version: failedVersion("scene", { creditsCharged: 0, creditsRefunded: false }) })],
  ["failed-change-no-retry.html", () => failedChange({ retry: null })],
  ["failed-change-no-target.html", () => failedChange({ version: failedVersion("scene", { target: null }) })],
  ["failed-change-edit.html", () => failedChange({ version: failedVersion("edit", { errorCode: "SAVE_FAILED" }) })],
  ...CREDIT_PATHS.map(
    ([name, creditPath]): Case => [`failed-change-insufficient-${name}.html`, () => failedChange({}, { balance: 2, creditPath })],
  ),
  ["failed-change-insufficient-zero.html", () => failedChange({}, { balance: 0 })],
  ["failed-change-balance-unavailable.html", () => failedChange({}, { balance: null })],
  ["failed-change-blocked.html", () => failedChange({}, { blockedReason: AI_REASON })],
  [
    "failed-change-own-reason.html",
    () =>
      failedChange({
        version: failedVersion("dialogue"),
        retry: { cost: 3, disabledReason: NO_DIALOGUE_REASON, warning: TEXT_EDITS_WARNING },
      }),
  ],
  ["failed-change-warning.html", () => failedChange({ retry: { cost: 3, disabledReason: null, warning: TEXT_EDITS_WARNING } })],
  // GenerateEpisodeDialog (inside its provider).
  ["generate-dialog-rewrite.html", () => dialog()],
  [
    "generate-dialog-first-script.html",
    () => dialog({ ...episodeDialogCopy(3, false), triggerLabel: "Write script", variant: "default", className: "w-full sm:w-auto" }),
  ],
  ["generate-dialog-scene.html", () => sceneDialog({ warning: TEXT_EDITS_WARNING })],
  [
    "generate-dialog-dialogue.html",
    () => dialog({ operation: "dialogue", target: 2, cost: COSTS.dialogue, ...sceneDialogCopy("dialogue", 2), triggerLabel: "Regenerate dialogue", triggerContext: "in scene 2", variant: "ghost", size: "sm" }),
  ],
  [
    "generate-dialog-default-placeholder.html",
    () => dialog({ title: "Regenerate?", description: "Rewrites it.", includes: undefined, confirmLabel: "Regenerate", directionPlaceholder: undefined }),
  ],
  [
    "generate-dialog-retry.html",
    () =>
      sceneDialog({
        dialogKey: "retry:scene:2",
        initialDirection: "Make her answers shorter and colder.",
        triggerLabel: "Try again",
        triggerContext: "(regenerating scene 2)",
        describedBy: "retry-reason",
        variant: "outline",
        size: "default",
      }),
  ],
  ["generate-dialog-insufficient.html", () => dialog({}, { balance: 2 })],
  ...CREDIT_PATHS.filter(([name]) => name !== "upgrade").map(
    ([name, creditPath]): Case => [`generate-dialog-insufficient-${name}.html`, () => dialog({}, { balance: 2, creditPath })],
  ),
  ["generate-dialog-one-credit.html", () => dialog({}, { balance: 1 })],
  ["generate-dialog-balance-unavailable.html", () => dialog({}, { balance: null })],
  ["generate-dialog-blocked.html", () => dialog({}, { blockedReason: RUNNING_REASON })],
  ["generate-dialog-disabled-reason.html", () => dialog({ disabledReason: EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND })],
  [
    "generate-dialog-running.html",
    () => {
      mocks.generation = { pending: true, activeKey: "episode:", startedAt: GOLDEN_NOW.getTime(), direction: "Open on the slap." };
      return dialog();
    },
  ],
  [
    "generate-dialog-running-scene.html",
    () => {
      mocks.generation = { pending: true, activeKey: "scene:2", startedAt: GOLDEN_NOW.getTime() };
      return sceneDialog();
    },
  ],
  [
    "generate-dialog-other-running.html",
    () => {
      mocks.generation = { pending: true, activeKey: "scene:2", startedAt: GOLDEN_NOW.getTime() };
      return dialog();
    },
  ],
  [
    "generate-dialog-direction.html",
    () => {
      mocks.generation = { openKey: "episode:", direction: "Open on the slap, and give the rival the last word." };
      return dialog();
    },
  ],
  [
    "generate-dialog-error.html",
    () => {
      mocks.generation = { result: { key: "episode:", state: { status: "error", message: EPISODE_ERROR_MESSAGES.EPISODE_CHANGED } } };
      return dialog();
    },
  ],
  [
    "generate-dialog-error-direction.html",
    () => {
      const direction = generateEpisodeSchema.safeParse({ direction: "x".repeat(501) }).error?.issues.find((issue) => issue.path[0] === "direction")?.message;
      expect(direction).toBeTruthy();
      mocks.generation = {
        direction: "x".repeat(501),
        result: { key: "episode:", state: { status: "error", fieldErrors: { direction: [direction] } } },
      };
      return dialog();
    },
  ],
  [
    "generate-dialog-error-other-dialog.html",
    () => {
      mocks.generation = { result: { key: "scene:2", state: { status: "error", message: EPISODE_ERROR_MESSAGES.GENERATION_FAILED } } };
      return dialog();
    },
  ],
  // EpisodeScriptView.
  ["script-view-current.html", () => scriptView()],
  ["script-view-full-script.html", () => scriptView({ script: fullScript() })],
  ["script-view-unnumbered.html", () => scriptView({ version: { id: V(1), versionNumber: null, kind: "episode" } })],
  [
    "script-view-edit.html",
    () => scriptView({ version: { id: V(2), versionNumber: 2, kind: "edit" }, scriptText: EDITED_TEXT, breakdownFromVersion: 1 }),
  ],
  ["script-view-edit-unknown-base.html", () => scriptView({ version: { id: V(2), versionNumber: 2, kind: "edit" }, scriptText: EDITED_TEXT })],
  ["script-view-viewing.html", () => scriptView({ mode: "viewing", meta: "Version 1 · Written by AI (read-only)" })],
  [
    "script-view-viewing-edit.html",
    () => scriptView({ mode: "viewing", version: { id: V(2), versionNumber: 2, kind: "edit" }, scriptText: EDITED_TEXT, breakdownFromVersion: 1 }),
  ],
  ["script-view-no-package.html", () => scriptView({ script: null })],
  ["script-view-low-balance-2.html", () => scriptView({}, { balance: 2 })],
  ["script-view-low-balance-1.html", () => scriptView({}, { balance: 1, creditPath: { kind: "manage" } })],
  ["script-view-low-balance-0.html", () => scriptView({}, { balance: 0 })],
  ...CREDIT_PATHS.map(([name, creditPath]): Case => [`script-view-low-balance-5-${name}.html`, () => scriptView({}, { balance: 5, creditPath })]),
  ["script-view-low-balance-9.html", () => scriptView({}, { balance: 9 })],
  ["script-view-exact-balance.html", () => scriptView({}, { balance: COSTS.episode })],
  ["script-view-balance-unavailable.html", () => scriptView({}, { balance: null })],
  ["script-view-blocked.html", () => scriptView({ blockedReason: RUNNING_REASON }, { balance: 2, blockedReason: RUNNING_REASON })],
  ["script-view-rewrite-disabled.html", () => scriptView({ rewriteDisabledReason: EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND })],
  [
    "script-view-rewrite-disabled-and-blocked.html",
    () => scriptView({ rewriteDisabledReason: EPISODE_ERROR_MESSAGES.OUTLINE_REQUIRED, blockedReason: AI_REASON }, { blockedReason: AI_REASON }),
  ],
  ["script-view-change-running.html", () => scriptView({ changeRunning: true, blockedReason: RUNNING_REASON }, { blockedReason: RUNNING_REASON })],
  [
    "script-view-generation-pending.html",
    () => {
      mocks.generation = { pending: true, activeKey: "scene:1", startedAt: GOLDEN_NOW.getTime() };
      return scriptView();
    },
  ],
  [
    "script-view-editing.html",
    () => {
      mocks.stateOverrides.push({ match: (initial) => initial === false, value: true });
      return scriptView();
    },
  ],
  // OutlineBriefCard.
  [
    "outline-brief-card.html",
    () => createElement(OutlineBriefCard, { storyId: STORY_ID, episodeNumber: 3, episode: sampleEpisodeOutline(3).episodes[2] }),
  ],
  ["outline-brief-card-missing.html", () => createElement(OutlineBriefCard, { storyId: STORY_ID, episodeNumber: 12, episode: null })],
  // ProductionBreakdown.
  ["production-breakdown-full.html", () => breakdown(fullScript())],
  ["production-breakdown-read-only.html", () => breakdown(fullScript(), { editable: false })],
  ["production-breakdown-silent-scene.html", () => breakdown(scriptWithSilentScene())],
  ["production-breakdown-edit-warning.html", () => breakdown(sampleEpisodeScript(2), { sceneWarning: TEXT_EDITS_WARNING })],
  ["production-breakdown-insufficient.html", () => breakdown(sampleEpisodeScript(2), {}, { balance: 2 })],
  ["production-breakdown-blocked.html", () => breakdown(sampleEpisodeScript(2), {}, { blockedReason: AI_REASON })],
  // RestoreEpisodeVersionButton.
  ["restore-button.html", () => restore()],
  ["restore-button-disabled.html", () => restore(RUNNING_REASON)],
  [
    "restore-button-pending.html",
    () => {
      mocks.transitionPending = true;
      return restore();
    },
  ],
  // ScreenplayText.
  ["screenplay-text-generated.html", () => createElement(ScreenplayText, { text: renderScreenplay(fullScript(), { episodeNumber: 3 }) })],
  ["screenplay-text-edited.html", () => createElement(ScreenplayText, { text: EDITED_TEXT, className: "mt-2" })],
  // ScriptEditor.
  ["script-editor.html", () => editor(EDITED_TEXT)],
  [
    "script-editor-dirty.html",
    () => {
      mocks.stateOverrides.push({
        match: (initial) => initial !== null && typeof initial === "object" && "versionId" in initial && "text" in initial,
        value: { versionId: V(1), text: "EPISODE 3 — BEFORE THE EDIT" },
      });
      return editor(EDITED_TEXT);
    },
  ],
  ["script-editor-empty.html", () => editor("   ")],
  ["script-editor-over-limit.html", () => editor("A".repeat(40_250))],
  [
    "script-editor-saving.html",
    () => {
      mocks.actionResults.push({ pending: true });
      return editor(EDITED_TEXT);
    },
  ],
  [
    "script-editor-error.html",
    () => {
      mocks.actionResults.push({ state: { status: "error", message: EPISODE_ERROR_MESSAGES.EPISODE_CHANGED } });
      return editor(EDITED_TEXT);
    },
  ],
  [
    "script-editor-error-fallback.html",
    () => {
      mocks.actionResults.push({ state: { status: "error" } });
      return editor(EDITED_TEXT);
    },
  ],
  [
    "script-editor-error-field.html",
    () => {
      const message = saveEpisodeEditSchema.shape.scriptText.safeParse("   ").error?.issues[0]?.message;
      expect(message).toBeTruthy();
      mocks.actionResults.push({ state: { status: "error", message: EPISODE_ERROR_MESSAGES.SAVE_FAILED, fieldErrors: { scriptText: [message] } } });
      return editor("   ");
    },
  ],
  // Copy and download.
  ["copy-text-button.html", () => createElement(CopyTextButton, { text: EDITED_TEXT, label: "Copy script" })],
  [
    "copy-text-button-copied.html",
    () => {
      mocks.stateOverrides.push({ match: (initial) => initial === false, value: true });
      return createElement(CopyTextButton, { text: EDITED_TEXT, label: "Copy script", className: "w-full" });
    },
  ],
  [
    "download-text-button.html",
    () => createElement(DownloadTextButton, { text: "{}", fileName: "the-lighthouse-ledger-ep3-v1.json", mimeType: "application/json", label: "Download .json", className: "sm:shrink-0" }),
  ],
];

// ------------------------------------------------------------- text outputs

type VersionLike = Parameters<typeof episodeVersionLabel>[0];

const VERSION_LIKES: [string, VersionLike][] = [
  ["episode-first", { kind: "episode", target: null, baseVersionId: null }],
  ["episode-rewrite", { kind: "episode", target: null, baseVersionId: V(1) }],
  ["scene-1", { kind: "scene", target: 1, baseVersionId: V(1) }],
  ["scene-12", { kind: "scene", target: 12, baseVersionId: V(1) }],
  ["scene-no-target", { kind: "scene", target: null, baseVersionId: V(1) }],
  ["dialogue-2", { kind: "dialogue", target: 2, baseVersionId: V(1) }],
  ["dialogue-no-target", { kind: "dialogue", target: null, baseVersionId: V(1) }],
  ["edit", { kind: "edit", target: null, baseVersionId: V(1) }],
  ["edit-no-base", { kind: "edit", target: null, baseVersionId: null }],
];

const STATES: [string, EpisodeState][] = [
  ["empty", { kind: "empty" }],
  ["writing", { kind: "writing" }],
  ["ready-1", { kind: "ready", versionNumber: 1 }],
  ["ready-12", { kind: "ready", versionNumber: 12 }],
  ["ready-no-number", { kind: "ready", versionNumber: null }],
];

type OutcomeInput = Parameters<typeof episodeCreditOutcome>[0];

const OUTCOMES: [string, OutcomeInput][] = [
  ["failed-refunded", { kind: "scene", status: "failed", creditsCharged: 3, creditsRefunded: true }],
  ["failed-never-charged", { kind: "episode", status: "failed", creditsCharged: 0, creditsRefunded: false }],
  ["failed-refund-pending-3", { kind: "dialogue", status: "failed", creditsCharged: 3, creditsRefunded: false }],
  ["failed-refund-pending-1", { kind: "scene", status: "failed", creditsCharged: 1, creditsRefunded: false }],
  ["failed-edit", { kind: "edit", status: "failed", creditsCharged: 0, creditsRefunded: false }],
  ["edit-completed", { kind: "edit", status: "completed", creditsCharged: 0, creditsRefunded: false }],
  ["edit-processing", { kind: "edit", status: "processing", creditsCharged: 0, creditsRefunded: false }],
  ["completed-free", { kind: "episode", status: "completed", creditsCharged: 0, creditsRefunded: false }],
  ["processing-10", { kind: "episode", status: "processing", creditsCharged: 10, creditsRefunded: false }],
  ["processing-1", { kind: "scene", status: "processing", creditsCharged: 1, creditsRefunded: false }],
  ["processing-free", { kind: "scene", status: "processing", creditsCharged: 0, creditsRefunded: false }],
  ["completed-10", { kind: "episode", status: "completed", creditsCharged: 10, creditsRefunded: false }],
  ["completed-1", { kind: "dialogue", status: "completed", creditsCharged: 1, creditsRefunded: false }],
  ["completed-1500", { kind: "episode", status: "completed", creditsCharged: 1500, creditsRefunded: false }],
];

function labelOutputs() {
  const byName = <T, R>(entries: [string, T][], fn: (input: T) => R) => Object.fromEntries(entries.map(([name, input]) => [name, fn(input)]));
  return {
    creditsLabel: Object.fromEntries([0, 1, 2, 3, 10, 999, 1000, 12345].map((amount) => [amount, creditsLabel(amount)])),
    EPISODE_INCLUDES,
    NO_DIALOGUE_REASON,
    TEXT_EDITS_WARNING,
    episodeDialogCopy: {
      "1-no-script": episodeDialogCopy(1, false),
      "1-script": episodeDialogCopy(1, true),
      "12-no-script": episodeDialogCopy(12, false),
      "12-script": episodeDialogCopy(12, true),
    },
    sceneDialogCopy: {
      "scene-1": sceneDialogCopy("scene", 1),
      "scene-12": sceneDialogCopy("scene", 12),
      "dialogue-1": sceneDialogCopy("dialogue", 1),
      "dialogue-12": sceneDialogCopy("dialogue", 12),
    },
    episodeStateLabel: byName(STATES, episodeStateLabel),
    episodeVersionLabel: byName(VERSION_LIKES, episodeVersionLabel),
    episodeWorkingLabel: byName(VERSION_LIKES, episodeWorkingLabel),
    episodeCreditOutcome: byName(OUTCOMES, episodeCreditOutcome),
    episodePath: {
      current: episodePath(STORY_ID, 3),
      "current-null": episodePath(STORY_ID, 3, null),
      "current-empty": episodePath(STORY_ID, 3, ""),
      version: episodePath(STORY_ID, 3, V(1)),
      "version-encoded": episodePath(STORY_ID, 20, "a b&c/d?e"),
    },
    scriptFileName: {
      txt: scriptFileName("The Lighthouse Ledger", 3, 2, "txt"),
      json: scriptFileName("The Lighthouse Ledger", 3, 2, "json"),
      "no-version": scriptFileName("The Heiress Returns", 1, null, "txt"),
      "version-0": scriptFileName("The Heiress Returns", 1, 0, "txt"),
      accents: scriptFileName("Café Crème: L'Héritière!", 12, 5, "txt"),
      "non-latin": scriptFileName("灯塔账本", 4, 1, "json"),
      empty: scriptFileName("", 4, 1, "txt"),
      symbols: scriptFileName("--- !!! ---", 4, 1, "txt"),
      long: scriptFileName(`${"A very long story title ".repeat(5)}that keeps going`, 7, 9, "txt"),
    },
    TIMES_OF_DAY,
    timeOfDayLabel: Object.fromEntries([...TIMES_OF_DAY.map((time) => time.value), "golden hour", ""].map((value) => [value, timeOfDayLabel(value)])),
  };
}

/** A completed current version for failedChangeRetry. */
function detail(kind: EpisodeVersionKind, script: EpisodeScript | null): EpisodeVersionDetail {
  return { ...version(V(1), 1, { kind }), script, scriptText: null };
}

type RetryInput = Parameters<typeof failedChangeRetry>[0];

const RETRY_CASES: [string, RetryInput][] = [
  ["viewing", { failure: failed(V(9), "scene"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: true }],
  ["failed-edit", { failure: failed(V(9), "edit"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["episode", { failure: failed(V(9), "episode"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["episode-no-current", { failure: failed(V(9), "episode", { baseVersionId: null }), current: null, rewriteDisabledReason: null, viewing: false }],
  ["episode-on-edit", { failure: failed(V(9), "episode"), current: detail("edit", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  [
    "episode-left-outline",
    { failure: failed(V(9), "episode"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND, viewing: false },
  ],
  [
    "episode-no-outline",
    { failure: failed(V(9), "episode"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: EPISODE_ERROR_MESSAGES.OUTLINE_REQUIRED, viewing: false },
  ],
  ["scene-no-target", { failure: failed(V(9), "scene", { target: null }), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["scene-no-current", { failure: failed(V(9), "scene"), current: null, rewriteDisabledReason: null, viewing: false }],
  ["scene-missing", { failure: failed(V(9), "scene", { target: 9 }), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["scene-no-package", { failure: failed(V(9), "scene"), current: detail("episode", null), rewriteDisabledReason: null, viewing: false }],
  ["scene", { failure: failed(V(9), "scene"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND, viewing: false }],
  ["scene-on-edit", { failure: failed(V(9), "scene"), current: detail("edit", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["dialogue", { failure: failed(V(9), "dialogue"), current: detail("episode", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
  ["dialogue-no-dialogue", { failure: failed(V(9), "dialogue"), current: detail("episode", scriptWithSilentScene()), rewriteDisabledReason: null, viewing: false }],
  ["scene-silent", { failure: failed(V(9), "scene"), current: detail("episode", scriptWithSilentScene()), rewriteDisabledReason: null, viewing: false }],
  ["dialogue-on-edit", { failure: failed(V(9), "dialogue", { target: 3 }), current: detail("edit", sampleEpisodeScript(3)), rewriteDisabledReason: null, viewing: false }],
];

const SCREENPLAY_CASES: [string, () => string][] = [
  ["screenplay-full-ep3.txt", () => renderScreenplay(fullScript(), { episodeNumber: 3 })],
  ["screenplay-full-no-number.txt", () => renderScreenplay(fullScript())],
  ["screenplay-sample-ep1.txt", () => renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 1 })],
  ["screenplay-silent-scene-ep20.txt", () => renderScreenplay(scriptWithSilentScene(), { episodeNumber: 20 })],
];

// -------------------------------------------------------------------- setup

function resetMocks() {
  vi.clearAllMocks();
  mocks.params = { id: STORY_ID, number: "1" };
  mocks.stateOverrides = [];
  mocks.actionResults = [];
  mocks.actions = [];
  mocks.transitionPending = false;
  mocks.transitions = [];
  mocks.runEffects = false;
  mocks.generation = null;
  mocks.buttons = [];
  mocks.toasts = [];
  mocks.isAIConfigured.mockReturnValue(true);
  balance(500);
  mocks.getCreditTopUpPath.mockResolvedValue(UPGRADE);
  mocks.settleEpisodes.mockResolvedValue(undefined);
  // Media is invite-only: unavailable unless a case says otherwise.
  mocks.getAvailability.mockResolvedValue({ available: false, reason: "no_access" });
  mocks.settleMedia.mockResolvedValue(undefined);
  mocks.getMediaService.mockImplementation(() => ({ getAvailability: mocks.getAvailability, settleUnfinished: mocks.settleMedia }));
  mocks.listVersionShots.mockResolvedValue([] satisfies ShotMedia[]);
  mocks.listStoryCharacterMedia.mockResolvedValue([profile("Mara Quinn", true), profile("Elias Venn", false)]);
  seed();
}

/** Renders a case in the current locale and checks every hook override it asked for was used (the state really was rendered). */
async function renderCase(build: Case[1]): Promise<string> {
  const html = renderHtml(await build(), mocks.locale);
  expect(mocks.stateOverrides, "unused useState override").toHaveLength(0);
  expect(mocks.actionResults, "unused useActionState result").toHaveLength(0);
  return html;
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
beforeEach(resetMocks);

// -------------------------------------------------------------------- tests

describe("English renders of the episode workspace are unchanged by the i18n migration", () => {
  beforeEach(() => {
    mocks.locale = "en";
  });

  it.each(PAGE_CASES)("%s", async (name, build) => {
    golden(AREA, name, await renderCase(build));
  });

  it("metadata", async () => {
    const pages: Record<string, unknown> = {};
    for (const [name, resolve] of METADATA_CASES) {
      resetMocks();
      pages[name] = await resolve();
    }
    golden(AREA, "metadata.json", json(pages));
  });

  it.each(COMPONENT_CASES)("%s", async (name, build) => {
    golden(AREA, name, await renderCase(build));
  });

  it("labels", () => golden(AREA, "labels.json", json(labelOutputs())));

  it("failed-change retry plans", () => {
    golden(AREA, "retry.json", json(Object.fromEntries(RETRY_CASES.map(([name, input]) => [name, failedChangeRetry(input)]))));
  });

  it.each(SCREENPLAY_CASES)("%s", (name, build) => golden(AREA, name, `${build()}\n`));
});

describe("English messages of the workspace's actions are unchanged by the i18n migration", () => {
  beforeEach(() => {
    mocks.locale = "en";
  });

  /** Runs the action the last render handed to useActionState with `fields`, as a submission would. */
  async function submit(fields: Record<string, string>) {
    const action = mocks.actions[mocks.actions.length - 1];
    expect(action).toBeDefined();
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);
    return action({ status: "idle" } as never, formData);
  }

  it("script changes: the answers and toasts of the generation provider", async () => {
    const outcomes: Record<string, unknown> = {};
    const fields = { storyId: STORY_ID, episodeNumber: "3", baseVersionId: V(1), operation: "episode", target: "", direction: "" };
    const run = async (name: string, answer: () => void) => {
      mocks.toasts = [];
      mocks.actions = [];
      renderHtml(inProvider(null));
      answer();
      const state = await submit(fields);
      outcomes[name] = { state, toasts: mocks.toasts };
      return state;
    };

    const dropped = await run("connection-dropped", () => mocks.generateEpisodeAction.mockRejectedValueOnce(new Error("offline")));
    await run("success-without-message", () => mocks.generateEpisodeAction.mockResolvedValueOnce({ status: "success" }));
    await run("error-without-message", () => mocks.generateEpisodeAction.mockResolvedValueOnce({ status: "error" }));
    golden(AREA, "generation-outcomes.json", json(outcomes));

    // The dialog showing the dropped connection's answer.
    mocks.generation = { result: { key: "episode:", state: dropped } };
    golden(AREA, "generate-dialog-connection-dropped.html", await renderCase(() => dialog()));
  });

  it("script edits: the answers and toasts of the editor", async () => {
    const outcomes: Record<string, unknown> = {};
    const onClose = vi.fn();
    const run = async (name: string, answer: () => void) => {
      mocks.toasts = [];
      mocks.actions = [];
      onClose.mockClear();
      renderHtml(createElement(ScriptEditor, { storyId: STORY_ID, episodeNumber: 3, baseVersionId: V(1), initialText: EDITED_TEXT, onClose }));
      answer();
      const state = await submit({ storyId: STORY_ID, episodeNumber: "3", baseVersionId: V(1), scriptText: `${EDITED_TEXT}\nMore.` });
      outcomes[name] = { state, toasts: mocks.toasts, closed: onClose.mock.calls.length > 0 };
      return state;
    };

    const dropped = await run("connection-dropped", () => mocks.saveEpisodeEditAction.mockRejectedValueOnce(new Error("offline")));
    await run("success-without-message", () => mocks.saveEpisodeEditAction.mockResolvedValueOnce({ status: "success" }));
    golden(AREA, "editor-outcomes.json", json(outcomes));

    mocks.actionResults.push({ state: dropped });
    golden(AREA, "script-editor-connection-dropped.html", await renderCase(() => editor(EDITED_TEXT)));
  });

  it("leaving the editor with unsaved changes: the browser's confirmation", () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const prompts: unknown[] = [];
    const origin = "https://app.example";
    const here = `/dashboard/stories/${STORY_ID}/episodes/3`;
    class FakeElement {
      closest() {
        return new FakeAnchor();
      }
    }
    class FakeAnchor extends FakeElement {
      href = `${origin}/dashboard/stories/${STORY_ID}`;
      target = "";
      hasAttribute() {
        return false;
      }
    }
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLAnchorElement", FakeAnchor);
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        listeners[type] = listener;
      },
      removeEventListener: () => undefined,
      confirm: (message: unknown) => {
        prompts.push(message);
        return true;
      },
      location: { href: `${origin}${here}`, origin, pathname: here, search: "" },
    });
    try {
      // Unsaved changes (the text differs from the version the editor opened on), effects running.
      mocks.stateOverrides.push({
        match: (initial) => initial !== null && typeof initial === "object" && "versionId" in initial && "text" in initial,
        value: { versionId: V(1), text: "EPISODE 3 — BEFORE THE EDIT" },
      });
      mocks.runEffects = true;
      renderHtml(editor(EDITED_TEXT));
      mocks.runEffects = false;
      expect(listeners.click).toBeTypeOf("function");
      listeners.click({
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: new FakeElement(),
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(prompts).toHaveLength(1);
    golden(AREA, "editor-leave-prompt.json", json({ prompts }));
  });

  it("restoring a version and copying the script: their toasts", async () => {
    const outcomes: Record<string, unknown> = {};
    const restoreRun = async (name: string, answer: () => void) => {
      mocks.toasts = [];
      mocks.buttons = [];
      mocks.transitions = [];
      renderHtml(createElement(RestoreEpisodeVersionButton, { storyId: STORY_ID, episodeNumber: 3, versionId: V(2), versionNumber: 2 }));
      answer();
      clickable("Make current")();
      await Promise.all(mocks.transitions);
      outcomes[name] = { toasts: mocks.toasts, pushed: mocks.router.push.mock.calls.map((call) => call[0]) };
      mocks.router.push.mockClear();
    };
    await restoreRun("restore-connection-dropped", () => mocks.restoreEpisodeVersionAction.mockRejectedValueOnce(new Error("offline")));
    await restoreRun("restore-ok", () => mocks.restoreEpisodeVersionAction.mockResolvedValueOnce({ status: "ok" }));

    const copyRun = async (name: string, clipboard: { writeText: (text: string) => Promise<void> } | undefined) => {
      mocks.toasts = [];
      mocks.buttons = [];
      renderHtml(createElement(CopyTextButton, { text: EDITED_TEXT, label: "Copy script" }));
      const copy = clickable("Copy script");
      vi.stubGlobal("navigator", { clipboard });
      vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => undefined });
      try {
        await copy();
      } finally {
        vi.unstubAllGlobals();
      }
      outcomes[name] = { toasts: mocks.toasts };
    };
    await copyRun("copy-failed", undefined);
    await copyRun("copy-ok", { writeText: async () => undefined });

    golden(AREA, "toasts.json", json(outcomes));
  });
});

describe("the page reads as the user", () => {
  it("settles and reads for the session's user (sanity check of the fixtures)", async () => {
    mocks.getAvailability.mockResolvedValue(AVAILABLE);
    const html = renderHtml(await page());
    expect(html).toContain('id="episode-script-heading"');
    expect(html).toContain('id="video-shots-heading"');
    expect(mocks.settleEpisodes).toHaveBeenCalledWith(USER_ID);
    expect(mocks.settleMedia).toHaveBeenCalledWith(USER_ID);
  });
});

// ------------------------------------------------------------------ zh-CN

/*
 * The same cases in Chinese (review item R-14, phase 2): pages read the
 * request's language (mocks.locale), client components the app's strings
 * from renderHtml's providers, and the server components the page renders
 * (EmptyScript, FailedChange, …) get `i18n` as the page passes it. The
 * component cases hand some English copy in as props (dialog copy, trigger
 * labels, reasons): localize() swaps those for what the page passes in
 * Chinese. Fixture data (titles, the AI's script, directions) stays English
 * on purpose, and so do the server's own messages (EPISODE_ERROR_MESSAGES,
 * describeEpisodeFailure, validation: phase 3) — both are allowed below.
 */

describe("zh-CN", () => {
  const zh = getAppI18n("zh-CN");
  const zm = zh.m.episodes;
  const CJK = /[㐀-鿿]/;

  const working = (kind: EpisodeVersionKind, target: number | null, baseVersionId: string | null = V(1)) =>
    episodeWorkingLabel({ kind, target, baseVersionId }, zh);
  const copyPairs = (en: ChangeDialogCopy, zhCopy: ChangeDialogCopy): [string, string][] => [
    [en.title, zhCopy.title],
    [en.description, zhCopy.description],
    [en.confirmLabel, zhCopy.confirmLabel],
    [en.directionPlaceholder, zhCopy.directionPlaceholder],
    ...en.includes.map((item, index): [string, string] => [item, zhCopy.includes[index]]),
  ];

  /** English copy the component cases pass as props → what the page passes in Chinese. */
  const ZH_PROPS = new Map<string, string>([
    ...copyPairs(episodeDialogCopy(3, true), episodeDialogCopy(3, true, zh)),
    ...copyPairs(episodeDialogCopy(3, false), episodeDialogCopy(3, false, zh)),
    ...copyPairs(sceneDialogCopy("scene", 2), sceneDialogCopy("scene", 2, zh)),
    ...copyPairs(sceneDialogCopy("dialogue", 2), sceneDialogCopy("dialogue", 2, zh)),
    [NO_DIALOGUE_REASON, noDialogueReason(zh)],
    [TEXT_EDITS_WARNING, textEditsWarning(zh)],
    [RUNNING_REASON, zm.page.runningReason],
    [AI_REASON, zm.page.unavailableReason],
    ["Rewrite episode", zm.scriptView.rewrite],
    ["Write script", zm.emptyScript.trigger],
    ["Regenerate", zm.breakdown.regenerate],
    ["Regenerate dialogue", zm.breakdown.regenerateDialogue],
    ["scene 2", t(zm.breakdown.sceneContext, { number: 2 })],
    ["in scene 2", t(zm.breakdown.dialogueContext, { number: 2 })],
    ["Try again", zm.failedChange.trigger],
    ["(regenerating scene 2)", t(zm.failedChange.triggerContext, { change: working("scene", 2) })],
    ["Regenerating scene 2", working("scene", 2)],
    ["Writing the script", working("episode", null, null)],
    [
      "Version 1 · Written by AI · current",
      t(zm.page.meta.current, { number: 1, change: episodeVersionLabel({ kind: "episode", target: null, baseVersionId: null }, zh) }),
    ],
    [
      "Version 1 · Written by AI (read-only)",
      t(zm.page.meta.viewing, { number: 1, change: episodeVersionLabel({ kind: "episode", target: null, baseVersionId: null }, zh) }),
    ],
    ["Copy script", zm.scriptView.copy],
    ["Download .json", zm.scriptView.downloadJson],
    // The default-placeholder case's own copy.
    ["Regenerate?", "重新生成？"],
    ["Rewrites it.", "重写这一场。"],
  ]);

  /** Server components: the page passes them `i18n`. */
  const SERVER_COMPONENTS = new Set<unknown>([EmptyScript, FailedChange, EpisodeVersionHistory, OutlineBriefCard, EpisodeStatusBadge]);

  const swap = (value: unknown): unknown => {
    if (typeof value === "string") return ZH_PROPS.get(value) ?? value;
    if (Array.isArray(value)) return value.map(swap);
    if (isValidElement(value)) return localize(value);
    if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, typeof entry === "string" ? swap(entry) : entry]));
    }
    return value;
  };

  /** The case's element as the Chinese page would build it. */
  function localize(element: ReactElement): ReactElement {
    const props = element.props as Record<string, unknown>;
    const next: Record<string, unknown> = Object.fromEntries(Object.entries(props).map(([key, value]) => [key, swap(value)]));
    if (SERVER_COMPONENTS.has(element.type)) next.i18n = zh;
    return createElement(element.type, { ...next, key: element.key ?? undefined });
  }

  /** Every string in a fixture value. */
  const strings = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.flatMap(strings)
        : value !== null && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];

  /** The fixture's English data and the server's (phase 3) English messages: allowed in a Chinese render. */
  const DATA: string[] = (() => {
    const scripts = [sampleEpisodeScript(2), sampleEpisodeScript(3), sampleEpisodeScript(4), fullScript(), scriptWithSilentScene()];
    const screenplays = scripts.flatMap((script) => [1, 3, 12].map((episodeNumber) => renderScreenplay(script, { episodeNumber })));
    const direction = generateEpisodeSchema.safeParse({ direction: "x".repeat(501) }).error?.issues.map((issue) => issue.message) ?? [];
    const scriptText = saveEpisodeEditSchema.shape.scriptText.safeParse("   ").error?.issues.map((issue) => issue.message) ?? [];
    const codes = ["TIMEOUT", "RATE_LIMITED", "UNAVAILABLE", "REFUSED", "OUTPUT_TOO_LONG", "INVALID_OUTPUT", "INTERRUPTED", "INTERNAL", "SAVE_FAILED", null];
    return [
      ...strings(story()),
      ...strings(sampleEpisodeOutline(12)),
      ...strings(scripts),
      ...[...screenplays, EDITED_TEXT].flatMap((text) => text.split("\n").map((line) => line.trim())),
      ...strings(fullHistory()),
      "Make her answers shorter and colder.",
      "Open on the slap.",
      "Open on the slap, and give the rival the last word.",
      "Give the rival the last word.",
      "Quieter and colder.",
      ...strings(profile("Mara Quinn", true)),
      ...strings(profile("Elias Venn", false)),
      ...strings(shotMedia()),
      ...Object.values(EPISODE_ERROR_MESSAGES),
      ...codes.map(describeEpisodeFailure),
      ...direction,
      ...scriptText,
    ].filter((entry) => entry.trim() !== "");
  })();

  const leaks = (html: string) => englishLeaks(visibleText(html), DATA);

  /** The page's main heading's text (null when it has none). */
  const heading = (html: string) => {
    const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html);
    return match ? visibleText(match[1]) : null;
  };

  async function renderZh(build: Case[1], localizeCase: boolean): Promise<string> {
    const element = await build();
    const html = renderHtml(localizeCase ? localize(element) : element, "zh-CN");
    expect(mocks.stateOverrides, "unused useState override").toHaveLength(0);
    expect(mocks.actionResults, "unused useActionState result").toHaveLength(0);
    return html;
  }

  beforeAll(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });

  it.each(PAGE_CASES)("%s", async (_name, build) => {
    const html = await renderZh(build, false);
    expect(leaks(html)).toEqual([]);
    expect(heading(html)).toMatch(CJK);
  });

  it("metadata", async () => {
    for (const [name, resolve] of METADATA_CASES) {
      resetMocks();
      mocks.locale = "zh-CN";
      const metadata = (await resolve()) as { title?: string } | null;
      if (name.startsWith("page:")) expect(metadata?.title, name).toMatch(CJK);
      if (metadata?.title) expect(englishLeaks(metadata.title, DATA), name).toEqual([]);
    }
  });

  it.each(COMPONENT_CASES)("%s", async (name, build) => {
    const html = await renderZh(build, true);
    expect(leaks(html)).toEqual([]);
    // ScreenplayText shows only the stored script (data); everything else has Chinese copy.
    if (!name.startsWith("screenplay-text")) expect(visibleText(html), name).toMatch(CJK);
    if (name.startsWith("not-found")) expect(heading(html)).toMatch(CJK);
  });

  it("labels", () => {
    const outputs = {
      creditsLabel: [0, 1, 2, 1000].map((amount) => creditsLabel(amount, zh)),
      episodeIncludes: episodeIncludes(zh),
      noDialogueReason: noDialogueReason(zh),
      textEditsWarning: textEditsWarning(zh),
      episodeDialogCopy: [episodeDialogCopy(1, false, zh), episodeDialogCopy(12, true, zh)],
      sceneDialogCopy: [sceneDialogCopy("scene", 1, zh), sceneDialogCopy("dialogue", 12, zh)],
      episodeStateLabel: STATES.map(([, state]) => episodeStateLabel(state, zh)),
      episodeVersionLabel: VERSION_LIKES.map(([, version]) => episodeVersionLabel(version, zh)),
      episodeWorkingLabel: VERSION_LIKES.map(([, version]) => episodeWorkingLabel(version, zh)),
      episodeCreditOutcome: OUTCOMES.map(([, outcome]) => episodeCreditOutcome(outcome, zh)),
    };
    const values = strings(outputs).filter((value) => !["muted", "warning", "default"].includes(value));
    for (const value of values) expect(value).toMatch(CJK);
    expect(englishLeaks(values.join(" | "))).toEqual([]);
    // Data stays as it is: paths and download names don't follow the language.
    expect(episodePath(STORY_ID, 3, V(1))).toBe(`/dashboard/stories/${STORY_ID}/episodes/3?version=${encodeURIComponent(V(1))}`);
    expect(scriptFileName("灯塔账本", 4, 1, "json")).toBe("episode-ep4-v1.json");
  });

  it("failed-change retry plans", () => {
    for (const [name, input] of RETRY_CASES) {
      const plan = failedChangeRetry(input, zh);
      const english = failedChangeRetry(input);
      expect(plan === null, name).toBe(english === null);
      if (!plan || !english) continue;
      expect(plan.cost, name).toBe(english.cost);
      if (plan.warning) expect(plan.warning, name).toBe(textEditsWarning(zh));
      // The page's own reason in Chinese; the server's (phase 3) messages as they are.
      if (english.disabledReason === NO_DIALOGUE_REASON) expect(plan.disabledReason, name).toBe(noDialogueReason(zh));
      else expect(plan.disabledReason, name).toBe(english.disabledReason);
    }
  });

  it("the provider's, editor's and buttons' messages", async () => {
    const submit = async (fields: Record<string, string>) => {
      const action = mocks.actions[mocks.actions.length - 1];
      const formData = new FormData();
      for (const [key, value] of Object.entries(fields)) formData.set(key, value);
      return (await action({ status: "idle" } as never, formData)) as { message?: string };
    };

    // A script change whose answer never arrived, one that succeeded without a message.
    renderHtml(inProvider(null), "zh-CN");
    mocks.generateEpisodeAction.mockRejectedValueOnce(new Error("offline"));
    const fields = { storyId: STORY_ID, episodeNumber: "3", baseVersionId: V(1), operation: "episode", target: "", direction: "" };
    expect((await submit(fields)).message).toBe(zm.dialog.connectionError);
    expect(mocks.toasts.at(-1)?.message).toBe(zm.dialog.connectionError);
    mocks.generateEpisodeAction.mockResolvedValueOnce({ status: "success" });
    await submit(fields);
    expect(mocks.toasts.at(-1)).toEqual({ kind: "success", message: zm.dialog.success });

    // An edit whose answer never arrived, one that saved without a message.
    mocks.actions = [];
    renderHtml(createElement(ScriptEditor, { storyId: STORY_ID, episodeNumber: 3, baseVersionId: V(1), initialText: EDITED_TEXT, onClose: vi.fn() }), "zh-CN");
    const edit = { storyId: STORY_ID, episodeNumber: "3", baseVersionId: V(1), scriptText: `${EDITED_TEXT}\nMore.` };
    mocks.saveEpisodeEditAction.mockRejectedValueOnce(new Error("offline"));
    expect((await submit(edit)).message).toBe(zm.editor.connectionError);
    mocks.saveEpisodeEditAction.mockResolvedValueOnce({ status: "success" });
    await submit(edit);
    expect(mocks.toasts.at(-1)).toEqual({ kind: "success", message: zm.editor.saved });

    // Restoring a version.
    mocks.toasts = [];
    mocks.buttons = [];
    mocks.transitions = [];
    renderHtml(createElement(RestoreEpisodeVersionButton, { storyId: STORY_ID, episodeNumber: 3, versionId: V(2), versionNumber: 2 }), "zh-CN");
    mocks.restoreEpisodeVersionAction.mockRejectedValueOnce(new Error("offline"));
    clickable(zm.restore.makeCurrent)();
    await Promise.all(mocks.transitions);
    expect(mocks.toasts).toEqual([{ kind: "error", message: zm.restore.failed }]);
    mocks.toasts = [];
    mocks.transitions = [];
    mocks.restoreEpisodeVersionAction.mockResolvedValueOnce({ status: "ok" });
    clickable(zm.restore.makeCurrent)();
    await Promise.all(mocks.transitions);
    expect(mocks.toasts).toEqual([{ kind: "success", message: t(zm.restore.restored, { number: 2 }) }]);

    // Copying the script.
    for (const [clipboard, expected] of [
      [undefined, { kind: "error", message: zm.copy.failed }],
      [{ writeText: async () => undefined }, { kind: "success", message: zm.copy.copied }],
    ] as const) {
      mocks.toasts = [];
      mocks.buttons = [];
      renderHtml(createElement(CopyTextButton, { text: EDITED_TEXT, label: zm.scriptView.copy }), "zh-CN");
      const copy = clickable(zm.scriptView.copy);
      vi.stubGlobal("navigator", { clipboard });
      vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => undefined });
      try {
        await copy();
      } finally {
        vi.unstubAllGlobals();
      }
      expect(mocks.toasts).toEqual([expected]);
    }
  });
});
