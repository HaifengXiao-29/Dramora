import { cloneElement, createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "./support/i18n-golden";

/*
 * Golden English renders of the Drama Analyzer (review item R-14, phase 2):
 * its pages, components and label helpers, captured from the code BEFORE the
 * phase 2 migration (fingerprints "en-app/analyzer/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff) and never regenerated during it. Every case
 * renders with the same mocks, so a difference is a change in the English copy
 * or markup. The case arrays are reused by the zh-CN block (mocks.locale).
 *
 * States a server render can't reach on its own (a submitted form, "Load
 * more", the processing poll running out) are driven through a small hook
 * runtime (drive(), below): the client component is called as a function with
 * its hooks kept between two calls, its own handlers run in between, and the
 * second call's tree is rendered like any other. Only the hooks those
 * components call are emulated; everything they render is rendered by React.
 */

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
  /** Set only while drive() runs a client component outside React (see below). */
  runtime: null as HookRuntime | null,
  /** The client strings a driven component reads through the i18n context. */
  i18nValue: null as (() => unknown) | null,
  /**
   * The app's strings a driven component reads through useAppI18n() (lib/i18n/app-client.tsx):
   * set only by the zh-CN block (the provider's value there); otherwise the context's default, English.
   */
  appI18nValue: null as (() => unknown) | null,
  getAnalysis: vi.fn(),
  readAnalysis: vi.fn(),
  listAnalyses: vi.fn(),
  getProjects: vi.fn(),
  getProject: vi.fn(),
  getCreditSummary: vi.fn(),
  getCreditTopUpPath: vi.fn(),
  settleUnfinished: vi.fn(),
  isAIConfigured: vi.fn(() => true),
  analyzeDrama: vi.fn(),
  loadMoreAnalyses: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() },
}));

/**
 * React with a switchable hook runtime: outside drive() every hook is React's
 * own; inside it, the hooks of the component being driven keep their state in
 * `mocks.runtime` (slots in call order), effects run only when asked, and
 * transitions / form actions are awaited by drive().
 */
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const real = actual as unknown as Record<string, (...args: unknown[]) => unknown>;
  type Slot = { value: unknown };

  const slot = (rt: HookRuntime, init: () => unknown): Slot => {
    const index = rt.cursor++;
    if (index === rt.slots.length) rt.slots.push({ value: init() });
    return rt.slots[index];
  };
  const isContext = (value: unknown): value is { _currentValue: unknown } =>
    typeof value === "object" && value !== null && "_currentValue" in value && "Provider" in value;
  const readContext = (context: { _currentValue: unknown }) => {
    const fallback = context._currentValue;
    const isI18n = typeof fallback === "object" && fallback !== null && "locale" in fallback && "messages" in fallback;
    const isAppI18n = typeof fallback === "object" && fallback !== null && "locale" in fallback && "m" in fallback;
    if (isAppI18n && mocks.appI18nValue) return mocks.appI18nValue();
    return isI18n && mocks.i18nValue ? mocks.i18nValue() : fallback;
  };
  const effect = (rt: HookRuntime, run: unknown) => {
    const mounted = slot(rt, () => false);
    if (rt.runEffects && !mounted.value) {
      mounted.value = true;
      rt.effects.push(run as () => unknown);
    }
  };
  const setter = (state: Slot) => (next: unknown) => {
    state.value = typeof next === "function" ? (next as (current: unknown) => unknown)(state.value) : next;
  };

  const emulated: Record<string, (rt: HookRuntime, ...args: unknown[]) => unknown> = {
    useState: (rt, initial) => {
      const state = slot(rt, () => (typeof initial === "function" ? (initial as () => unknown)() : initial));
      return [state.value, setter(state)];
    },
    useReducer: (rt, reducer, initialArg, init) => {
      const state = slot(rt, () => (typeof init === "function" ? (init as (arg: unknown) => unknown)(initialArg) : initialArg));
      return [state.value, (action: unknown) => (state.value = (reducer as (s: unknown, a: unknown) => unknown)(state.value, action))];
    },
    useRef: (rt, initial) => slot(rt, () => ({ current: initial })).value,
    useEffect: effect,
    useLayoutEffect: effect,
    useInsertionEffect: effect,
    useTransition: (rt) => [
      rt.transitionPending,
      (callback: unknown) => {
        const result = (callback as () => unknown)();
        if (result instanceof Promise) rt.pending.push(result);
      },
    ],
    useActionState: (rt, action, initial) => {
      const state = slot(rt, () => initial);
      const dispatch = (payload: unknown) => {
        const run = (action as (previous: unknown, payload: unknown) => unknown)(state.value, payload);
        rt.pending.push(Promise.resolve(run).then((next) => (state.value = next)));
      };
      return [state.value, dispatch, rt.actionPending];
    },
    useOptimistic: (_rt, passthrough) => [passthrough, () => undefined],
    useMemo: (_rt, factory) => (factory as () => unknown)(),
    useCallback: (_rt, callback) => callback,
    useId: (rt) => `«r${rt.ids++}»`,
    useContext: (_rt, context) => readContext(context as { _currentValue: unknown }),
    use: (_rt, usable) => {
      if (isContext(usable)) return readContext(usable);
      throw new Error("drive() can't suspend on a promise");
    },
    useSyncExternalStore: (_rt, _subscribe, getSnapshot, getServerSnapshot) =>
      ((getServerSnapshot ?? getSnapshot) as () => unknown)(),
    useDeferredValue: (_rt, value) => value,
    useImperativeHandle: () => undefined,
    useDebugValue: () => undefined,
  };
  const hooks = Object.fromEntries(
    Object.entries(emulated).map(([name, emulate]) => [
      name,
      (...args: unknown[]) => (mocks.runtime ? emulate(mocks.runtime, ...args) : real[name](...args)),
    ]),
  );
  const base = (actual as unknown as { default?: object }).default ?? actual;
  return { ...actual, ...hooks, default: { ...base, ...hooks } };
});

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/dashboard/analyzer",
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: mocks.toastError, success: mocks.toastSuccess, message: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: USER_ID, email: "writer@example.com" } })),
}));
vi.mock("@/lib/analyzer/actions", () => ({ analyzeDrama: mocks.analyzeDrama }));
vi.mock("@/lib/analyzer/history-actions", () => ({ loadMoreAnalyses: mocks.loadMoreAnalyses }));
vi.mock("@/lib/analyzer/service", () => ({
  getAnalyzerService: () => ({ settleUnfinished: mocks.settleUnfinished }),
}));
vi.mock("@/lib/ai/config", () => ({ isAIConfigured: mocks.isAIConfigured }));
vi.mock("@/lib/db/analyses", () => ({
  getAnalysis: mocks.getAnalysis,
  readAnalysis: mocks.readAnalysis,
  listAnalyses: mocks.listAnalyses,
}));
vi.mock("@/lib/db/projects", () => ({ getProjects: mocks.getProjects, getProject: mocks.getProject }));
vi.mock("@/lib/db/credits", () => ({ getCreditSummary: mocks.getCreditSummary }));
vi.mock("@/lib/billing/credit-path.server", () => ({ getCreditTopUpPath: mocks.getCreditTopUpPath }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// Radix Select mounts its options only when open: render every part inline so the option labels are captured.
vi.mock("@/components/ui/select", () => {
  type Props = { children?: ReactNode; [prop: string]: unknown };
  const part = (tag: string, attributes: (props: Props) => Record<string, unknown>) => {
    function SelectPart({ children, ...props }: Props) {
      return createElement(tag, attributes(props), children);
    }
    return SelectPart;
  };
  return {
    Select: part("div", ({ value, disabled }) => ({
      "data-mock": "select",
      "data-value": value,
      "data-disabled": disabled ? "true" : undefined,
    })),
    SelectTrigger: part("button", (props) => ({ type: "button", "data-mock": "select-trigger", ...props })),
    SelectValue: part("span", ({ placeholder }) => ({ "data-mock": "select-value", "data-placeholder": placeholder })),
    SelectContent: part("div", () => ({ role: "listbox" })),
    SelectGroup: part("div", () => ({ role: "group" })),
    SelectLabel: part("div", () => ({ "data-mock": "select-label" })),
    SelectItem: part("div", ({ value, disabled }) => ({
      role: "option",
      "data-value": value,
      "data-disabled": disabled ? "true" : undefined,
    })),
    SelectSeparator: () => null,
    SelectScrollUpButton: () => null,
    SelectScrollDownButton: () => null,
  };
});

import * as analysisLoadingModule from "@/app/(app)/dashboard/analyzer/[id]/loading";
import * as analysisNotFoundModule from "@/app/(app)/dashboard/analyzer/[id]/not-found";
import * as analysisPageModule from "@/app/(app)/dashboard/analyzer/[id]/page";
import * as analyzerLoadingModule from "@/app/(app)/dashboard/analyzer/loading";
import * as analyzerPageModule from "@/app/(app)/dashboard/analyzer/page";
import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { AnalysisReport, REPORT_SECTIONS, reportSections } from "@/components/analyzer/analysis-report";
import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { AnalyzerForm, type AnalyzerFormDefaults } from "@/components/analyzer/analyzer-form";
import {
  COMMERCIAL_ELEMENT_LABELS,
  EMOTION_DOT_CLASSES,
  EMOTION_LABELS,
  STATUS_LABELS,
  commercialElementLabels,
  creditOutcome,
  creditsLabel,
  emotionLabels,
  statusLabels,
} from "@/components/analyzer/labels";
import { ProcessingState } from "@/components/analyzer/processing-state";
import { SourceText } from "@/components/analyzer/source-text";
import type { DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { ANALYZER_ERROR_MESSAGES, describeFailure } from "@/lib/analyzer/errors";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { SOURCE_KINDS, sourceKindLabel } from "@/lib/config/analyzer";
import { CREDIT_COSTS } from "@/lib/config/credits";
import type { AnalysisDetail, AnalysisStatus, AnalysisSummary } from "@/lib/db/analyses";
import { ERROR_MESSAGES } from "@/lib/errors";
import { validationErrorState } from "@/lib/forms";
import { sourceKindDisplay } from "@/lib/i18n/app";
import { getAppI18n } from "@/lib/i18n/messages";
import { en } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";
import { analyzeFormSchema, type AnalyzeFormField } from "@/lib/validation/analyzer";

const AREA = "analyzer";

// ------------------------------------------------------------------ hook runtime

type HookRuntime = {
  slots: { value: unknown }[];
  cursor: number;
  ids: number;
  pending: Promise<unknown>[];
  effects: (() => unknown)[];
  runEffects: boolean;
  transitionPending: boolean;
  actionPending: boolean;
};

mocks.i18nValue = () => ({ locale: mocks.locale, messages: (mocks.locale === "en" ? en : zhCN).client });

type DriveOptions = {
  /** Run the first call's effects (with fake timers, so `interact` can advance them). */
  runEffects?: boolean;
  /** What useTransition / useActionState report as pending in the rendered call. */
  transitionPending?: boolean;
  actionPending?: boolean;
};

/**
 * Calls a client component twice with its hooks kept in between: `interact`
 * gets the first call's tree (to call its handlers), pending transitions and
 * form actions are awaited, and the second call's tree is returned for
 * rendering. Effects run only with `runEffects`, under fake timers.
 */
async function drive<P>(
  component: (props: P) => ReactNode,
  props: P,
  interact?: (tree: ReactElement) => unknown,
  options: DriveOptions = {},
): Promise<ReactElement> {
  const runtime: HookRuntime = {
    slots: [],
    cursor: 0,
    ids: 0,
    pending: [],
    effects: [],
    runEffects: options.runEffects ?? false,
    transitionPending: false,
    actionPending: false,
  };
  vi.stubGlobal("document", {
    visibilityState: "visible",
    getElementById: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("window", {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: Parameters<typeof clearTimeout>[0]) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: Parameters<typeof clearInterval>[0]) => clearInterval(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  if (options.runEffects) {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(GOLDEN_NOW);
  }
  mocks.runtime = runtime;
  try {
    const first = component(props) as ReactElement;
    for (const run of runtime.effects.splice(0)) run();
    await interact?.(first);
    while (runtime.pending.length > 0) await Promise.all(runtime.pending.splice(0));
    runtime.cursor = 0;
    runtime.ids = 0;
    runtime.runEffects = false;
    runtime.transitionPending = options.transitionPending ?? false;
    runtime.actionPending = options.actionPending ?? false;
    return component(props) as ReactElement;
  } finally {
    mocks.runtime = null;
    vi.unstubAllGlobals();
    if (options.runEffects) {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(GOLDEN_NOW);
    }
  }
}

type AnyElement = ReactElement<Record<string, unknown>>;

/** The first element in `node` (children only, depth first) that matches. */
function findElement(node: ReactNode, matches: (element: AnyElement) => boolean): AnyElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child as ReactNode, matches);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const element = node as AnyElement;
  if (matches(element)) return element;
  return findElement(element.props.children as ReactNode, matches);
}

function mustFind(node: ReactNode, matches: (element: AnyElement) => boolean, what: string): AnyElement {
  const found = findElement(node, matches);
  if (!found) throw new Error(`No ${what} in the rendered tree`);
  return found;
}

/** Submits the driven form the way a browser does: onSubmit, then (unless prevented) its action. */
async function submit(tree: ReactElement, values: AnalyzerFormDefaults) {
  const form = mustFind(tree, (element) => element.type === "form", "form");
  let prevented = false;
  (form.props.onSubmit as (event: unknown) => void)({ preventDefault: () => (prevented = true) });
  if (prevented) return;
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) formData.set(key, value);
  (form.props.action as (payload: FormData) => void)(formData);
}

/** Clicks the first element with an onClick handler (the history's "Load more"). */
function clickButton(tree: ReactElement) {
  const button = mustFind(tree, (element) => typeof element.props.onClick === "function", "clickable element");
  (button.props.onClick as () => void)();
}

// ------------------------------------------------------------------ fixtures

const USER_ID = "00000000-0000-4000-8000-000000000001";
const PROJECT_ID = "00000000-0000-4000-8000-0000000000aa";
const OTHER_PROJECT_ID = "00000000-0000-4000-8000-0000000000ab";
const DELETED_PROJECT_ID = "00000000-0000-4000-8000-0000000000ad";
const FAILED_ID = "00000000-0000-4000-8000-0000000000f1";
const FAILED_PENDING_ID = "00000000-0000-4000-8000-0000000000f2";
const COMPLETED_ID = "00000000-0000-4000-8000-0000000000c1";
const COMPLETED_PARTIAL_ID = "00000000-0000-4000-8000-0000000000c2";
const COMPLETED_SPARSE_ID = "00000000-0000-4000-8000-0000000000c3";
const UNREADABLE_ID = "00000000-0000-4000-8000-0000000000c4";
const ODD_INPUTS_ID = "00000000-0000-4000-8000-0000000000c5";
const PROCESSING_ID = "00000000-0000-4000-8000-0000000000b1";
const STALE_ID = "00000000-0000-4000-8000-0000000000b2";
const MISSING_ID = "00000000-0000-4000-8000-00000000dead";

const PROJECTS = [
  { id: PROJECT_ID, name: "Rain project" },
  { id: OTHER_PROJECT_ID, name: "Harbor Lights" },
];

/** A fictional short-drama transcript long enough to analyze (tests/support/drama-source.ts). */
const SAMPLE_SOURCE = `[0:00] Rain. A courier is pushed out of a black car onto the curb.
[0:03] VANCE: Sign it, and your father's debt disappears.
[0:08] NORA: A marriage contract? I don't even know you.
[0:15] She signs on the wet hood of the car.
[0:41] An office. Vance explains the debt again to his lawyer.
[1:12] The rear window lowers. The passenger is Theo, her ex-fiancé.
[1:18] THEO: Hello, Nora.`;

/** tests/support/fake-ai.ts sampleAnalysis(), plus a second emotional beat (the one emotion FULL_ANALYSIS lacks). */
const PARTIAL_ANALYSIS: DramaAnalysis = {
  overview: {
    title: "Signed in Rain",
    genre: "Romance / revenge",
    premise: "A courier signs a marriage contract to clear her father's debt, then learns who it was really for.",
    targetAudience: "Viewers of contract-marriage and revenge short dramas.",
    summary: "The analysis suggests the story relies on a forced deal in the first seconds and a reveal in the final shot.",
  },
  structure: {
    openingHook: "A forced deal in the first line: she is cornered before we learn her name.",
    setup: "Her father's debt and a stranger's offer.",
    incitingIncident: "She signs on the wet hood of the car.",
    centralConflict: "Her need to save her father against a contract she doesn't understand.",
    escalation: "The stranger's lawyer reveals the debt is larger than she was told.",
    midpoint: null,
    majorReversal: "The passenger is her ex-fiancé.",
    climax: null,
    ending: null,
    cliffhanger: "“Hello, Nora.”",
  },
  characters: [
    {
      name: "Nora",
      role: "Protagonist",
      goal: "Clear her father's debt",
      motivation: "Family loyalty",
      conflict: "Trapped by a contract",
      relationships: "Signed to Vance; formerly engaged to Theo",
      arc: "From cornered to suspicious",
    },
  ],
  retention: {
    openingMechanism: "A likely retention mechanism is the unanswered question of why the stranger chose her.",
    curiosityGaps: ["Who is the contract really for?"],
    emotionalPeaks: ["The signature in the rain"],
    conflictEscalation: ["The debt grows"],
    reveals: ["Theo in the back seat"],
    reversals: ["The ex-fiancé returns"],
    cliffhangers: ["The window lowers"],
    episodeEndingHooks: ["“Hello, Nora.”"],
  },
  pacing: {
    summary: "Fast open, slower middle, accelerating ending.",
    sceneDensity: "Three scenes in under two minutes.",
    informationDensity: "High in the opening.",
    conflictFrequency: "Conflict in every scene.",
    emotionalProgression: "Sympathy, curiosity, anger, anticipation.",
    slowSections: ["The office scene"],
    weakSections: ["The office scene repeats the opening's information"],
  },
  commercialElements: [{ element: "high_concept", observation: "A contract marriage under duress." }],
  emotionalBeats: [
    { moment: "The signature", emotion: "sympathy" },
    { moment: "The lawyer admits the debt is paid", emotion: "relief" },
  ],
  reusablePatterns: ["Open on a forced choice before introducing the character."],
  weaknesses: ["The middle scene repeats exposition."],
  limitations: ["The excerpt ends before the climax."],
};

/** Every section filled: every structure beat, every commercial element, ten emotional beats. */
const FULL_ANALYSIS: DramaAnalysis = {
  overview: {
    title: "Signed in Rain",
    genre: "Romance & revenge",
    premise: "A courier signs a marriage contract to clear her father's debt, then learns who it was really for.",
    targetAudience: "Viewers of contract-marriage and revenge short dramas, mostly on mobile.",
    summary:
      "The analysis suggests the story relies on a forced deal in the first seconds, a debt that keeps growing and a reveal in the final shot that reframes the contract.",
  },
  structure: {
    openingHook: "A forced deal in the first line: she is cornered before we learn her name.",
    setup: "Her father's debt and a stranger's offer.",
    incitingIncident: "She signs on the wet hood of the car.",
    centralConflict: "Her need to save her father against a contract she doesn't understand.",
    escalation: "The stranger's lawyer reveals the debt is larger than she was told.",
    midpoint: "She finds her own name in the lawyer's files, dated a year before the deal.",
    majorReversal: "The passenger is her ex-fiancé.",
    climax: "She tears up the contract in front of both men.",
    ending: "She walks into the rain without either of them.",
    cliffhanger: "“Hello, Nora.”",
  },
  characters: [
    {
      name: "Nora",
      role: "Protagonist, a courier",
      goal: "Clear her father's debt",
      motivation: "Family loyalty",
      conflict: "Trapped by a contract",
      relationships: "Signed to Vance; formerly engaged to Theo",
      arc: "From cornered to suspicious",
    },
    {
      name: "Vance",
      role: "The stranger with the contract",
      goal: "Get Nora's signature tonight",
      motivation: "A promise he won't explain",
      conflict: "Needs her trust but can't tell her why",
      relationships: "Contracted to Nora; owes Theo",
      arc: "From cold dealmaker to reluctant ally",
    },
    {
      name: "Theo",
      role: "Her ex-fiancé",
      goal: "Win her back on his terms",
      motivation: "Wounded pride",
      conflict: "Arrives too late to stop the deal",
      relationships: "Formerly engaged to Nora; holds Vance's debt",
      arc: "Not yet revealed",
    },
  ],
  retention: {
    openingMechanism: "A likely retention mechanism is the unanswered question of why the stranger chose her.",
    curiosityGaps: ["Who is the contract really for?", "Why does Vance know her father?"],
    emotionalPeaks: ["The signature in the rain", "Theo's face in the window"],
    conflictEscalation: ["The debt grows", "The lawyer's files"],
    reveals: ["Theo in the back seat", "Her name in the files"],
    reversals: ["The ex-fiancé returns"],
    cliffhangers: ["The window lowers"],
    episodeEndingHooks: ["“Hello, Nora.”", "A second contract on the seat"],
  },
  pacing: {
    summary: "Fast open, slower middle, accelerating ending.",
    sceneDensity: "Three scenes in under two minutes.",
    informationDensity: "High in the opening, thinner in the office.",
    conflictFrequency: "Conflict in every scene.",
    emotionalProgression: "Sympathy, curiosity, anger, anticipation.",
    slowSections: ["The office scene", "The second explanation of the debt"],
    weakSections: ["The office scene repeats the opening's information"],
  },
  commercialElements: [
    { element: "high_concept", observation: "A contract marriage under duress." },
    { element: "emotional_trigger", observation: "A daughter paying for her father's mistakes." },
    { element: "wish_fulfillment", observation: "A stranger offers to make the debt disappear." },
    { element: "revenge", observation: "Theo's return hints at a score to settle." },
    { element: "romance_tension", observation: "Two men, one signature." },
    { element: "status_reversal", observation: "The courier becomes the one holding the contract." },
    { element: "secret", observation: "Why Vance chose her stays hidden." },
    { element: "misunderstanding", observation: "She believes the debt is her father's alone." },
    { element: "family_conflict", observation: "Her father kept the debt from her." },
    { element: "cliffhanger_potential", observation: "Every scene ends on an unanswered question." },
  ],
  emotionalBeats: [
    { moment: "Why is she in the rain?", emotion: "curiosity" },
    { moment: "A marriage contract", emotion: "surprise" },
    { moment: "Vance's threat", emotion: "anger" },
    { moment: "The signature", emotion: "sympathy" },
    { moment: "The lawyer's call", emotion: "anticipation" },
    { moment: "She reads the clause aloud", emotion: "satisfaction" },
    { moment: "The car follows her", emotion: "tension" },
    { moment: "Her name in the files", emotion: "fear" },
    { moment: "Her father is safe", emotion: "joy" },
    { moment: "The ring she kept", emotion: "sadness" },
  ],
  reusablePatterns: [
    "Open on a forced choice before introducing the character.",
    "Let a minor character repeat the stakes, then raise them.",
    "End on a face, not a line.",
  ],
  weaknesses: ["The middle scene repeats exposition.", "Vance's motive is withheld for too long."],
  limitations: ["The excerpt ends before the climax.", "Character names are inferred from the transcript."],
};

/** The smallest valid analysis: optional beats missing, every list empty. */
const SPARSE_ANALYSIS: DramaAnalysis = {
  overview: {
    title: "Untitled excerpt",
    genre: "Drama",
    premise: "A woman is offered a deal she can't refuse.",
    targetAudience: "General short-drama viewers.",
    summary: "The excerpt is too short to show more than the opening.",
  },
  structure: {
    openingHook: "A stranger's offer in the rain.",
    setup: "Not enough context.",
    incitingIncident: "The offer itself.",
    centralConflict: "Whether to accept.",
    escalation: "None shown.",
    midpoint: null,
    majorReversal: null,
    climax: null,
    ending: null,
    cliffhanger: null,
  },
  characters: [
    {
      name: "The woman",
      role: "Protagonist",
      goal: "Unknown",
      motivation: "Unknown",
      conflict: "The offer",
      relationships: "None shown",
      arc: "Not shown",
    },
  ],
  retention: {
    openingMechanism: "The offer is the only hook.",
    curiosityGaps: [],
    emotionalPeaks: [],
    conflictEscalation: [],
    reveals: [],
    reversals: [],
    cliffhangers: [],
    episodeEndingHooks: [],
  },
  pacing: {
    summary: "Too short to judge.",
    sceneDensity: "One scene.",
    informationDensity: "Low.",
    conflictFrequency: "Once.",
    emotionalProgression: "Flat.",
    slowSections: [],
    weakSections: [],
  },
  commercialElements: [],
  emotionalBeats: [],
  reusablePatterns: [],
  weaknesses: [],
  limitations: [],
};

/** tests/analyzer-pages.test.ts analysis(), with times around GOLDEN_NOW. */
function analysis(id: string, status: AnalysisStatus, extra: Partial<AnalysisDetail> = {}): AnalysisDetail {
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
    sourceText: "INT. OFFICE — NIGHT. The source text of the original analysis.",
    errorCode: status === "failed" ? "PROVIDER_ERROR" : null,
    completedAt: status === "completed" ? "2026-10-01T10:01:00Z" : null,
    updatedAt: "2026-10-01T10:01:00Z",
    analysis: null,
    ...extra,
  };
}

const ANALYSES: Record<string, AnalysisDetail> = {
  [FAILED_ID]: analysis(FAILED_ID, "failed", {
    title: "The Heiress Returns",
    sourceKind: "synopsis",
    genre: null,
    errorCode: "REFUSED",
  }),
  [FAILED_PENDING_ID]: analysis(FAILED_PENDING_ID, "failed", { creditsRefunded: false, errorCode: "TIMEOUT" }),
  [COMPLETED_ID]: analysis(COMPLETED_ID, "completed", { sourceText: SAMPLE_SOURCE, analysis: FULL_ANALYSIS }),
  [COMPLETED_PARTIAL_ID]: analysis(COMPLETED_PARTIAL_ID, "completed", {
    projectId: DELETED_PROJECT_ID,
    sourceKind: "script",
    genre: "revenge",
    sourceText: SAMPLE_SOURCE,
    analysis: PARTIAL_ANALYSIS,
  }),
  [COMPLETED_SPARSE_ID]: analysis(COMPLETED_SPARSE_ID, "completed", {
    title: "Untitled excerpt",
    projectId: null,
    sourceKind: "other",
    genre: null,
    creditsCharged: 1,
    analysis: SPARSE_ANALYSIS,
  }),
  [UNREADABLE_ID]: analysis(UNREADABLE_ID, "completed", { analysis: null }),
  // Inputs the analyzer no longer offers: a retired source kind and genre (prefilled as "other" / none).
  [ODD_INPUTS_ID]: analysis(ODD_INPUTS_ID, "completed", { sourceKind: "video", genre: "western", analysis: PARTIAL_ANALYSIS }),
  // Still running (not stale), so the page doesn't try to settle it.
  [PROCESSING_ID]: analysis(PROCESSING_ID, "processing", { updatedAt: "2026-10-13T11:59:00Z", createdAt: "2026-10-13T11:58:30Z" }),
  // Processing for longer than an analysis can run: the page settles it.
  [STALE_ID]: analysis(STALE_ID, "processing", { updatedAt: "2026-10-13T11:40:00Z", createdAt: "2026-10-13T11:39:00Z" }),
};

/** STALE_ID once the page settled it (failed as interrupted, refunded). */
const STALE_SETTLED = analysis(STALE_ID, "failed", {
  createdAt: "2026-10-13T11:39:00Z",
  updatedAt: "2026-10-13T12:00:00Z",
  errorCode: "INTERRUPTED",
});

function summary(detail: AnalysisDetail, extra: Partial<AnalysisSummary> = {}): AnalysisSummary {
  const { id, title, projectId, sourceKind, genre, sourcePreview, sourceChars, status, creditsCharged, creditsRefunded, createdAt } =
    detail;
  return { id, title, projectId, sourceKind, genre, sourcePreview, sourceChars, status, creditsCharged, creditsRefunded, createdAt, ...extra };
}

/** One row per case the history shows: every status, refund state, project and source kind. */
const HISTORY_ITEMS: AnalysisSummary[] = [
  summary(ANALYSES[PROCESSING_ID], { projectId: null, sourceKind: "script", sourcePreview: "[0:00] Rain. A courier is pushed out of a black car onto the curb." }),
  summary(ANALYSES[COMPLETED_ID], { sourcePreview: "[0:00] Rain. A courier is pushed out of a black car onto the curb. [0:03] VANCE: Sign it, and your father's debt disappears." }),
  summary(ANALYSES[FAILED_ID], { projectId: OTHER_PROJECT_ID, sourcePreview: "An heiress returns to the family that sold her." }),
  summary(ANALYSES[FAILED_PENDING_ID], { projectId: DELETED_PROJECT_ID, sourceKind: "other", sourcePreview: "" }),
  summary(ANALYSES[COMPLETED_SPARSE_ID], { sourceKind: "video", createdAt: "2026-09-28T08:15:00Z" }),
];
const MORE_ITEMS: AnalysisSummary[] = [
  summary(ANALYSES[COMPLETED_PARTIAL_ID], { createdAt: "2026-09-20T17:45:00Z", sourcePreview: "Episode 2 picks up in the office." }),
  summary(ANALYSES[UNREADABLE_ID], { createdAt: "2026-09-12T09:00:00Z", sourcePreview: "INT. OFFICE — NIGHT." }),
];
const PROJECT_NAMES: Record<string, string> = Object.fromEntries(PROJECTS.map((project) => [project.id, project.name]));
const CURSOR = "2026-09-28T08:15:00Z|00000000-0000-4000-8000-0000000000c3";

const TOP_UP_PATHS: [string, CreditTopUpPath][] = [
  ["upgrade", { kind: "upgrade" }],
  ["manage", { kind: "manage" }],
  ["renewal", { kind: "renewal", planId: "studio", on: "2026-11-01T00:00:00Z" }],
  ["renewal-no-date", { kind: "renewal", planId: "studio", on: null }],
  ["unavailable", { kind: "unavailable" }],
];

const EMPTY_DEFAULTS: AnalyzerFormDefaults = { projectId: "", title: "", sourceKind: "script", genre: "", sourceText: "" };
const FILLED_DEFAULTS: AnalyzerFormDefaults = {
  projectId: PROJECT_ID,
  title: "Signed in Rain, episodes 1–3",
  sourceKind: "transcript",
  genre: "romance",
  sourceText: SAMPLE_SOURCE,
};
/** 30,005 characters: five over the limit. */
const OVER_LIMIT_TEXT = `${"Rain on the window. ".repeat(1500)}Nora.`;
/** 150 characters: 50 short of the minimum. */
const SHORT_TEXT = "NORA: A marriage contract? I don't even know you. VANCE: Sign it, and your father's debt disappears. She signs on the wet hood of the car in the rain.";

type FormProps = Parameters<typeof AnalyzerForm>[0];
function formProps(extra: Partial<FormProps> = {}): FormProps {
  return {
    projects: PROJECTS,
    defaults: EMPTY_DEFAULTS,
    cost: CREDIT_COSTS.ANALYZE_DRAMA,
    balance: 100,
    creditPath: { kind: "upgrade" },
    available: true,
    ...extra,
  };
}

/** A server validation answer, with the validation's own messages. */
function serverValidation(input: Record<AnalyzeFormField, string>) {
  const parsed = analyzeFormSchema.safeParse(input);
  if (parsed.success) throw new Error("expected a validation error");
  return validationErrorState<AnalyzeFormField>(parsed.error, input);
}

type HistoryProps = Parameters<typeof AnalysisHistory>[0];
const HISTORY_WITH_CURSOR: HistoryProps = {
  initialPage: { items: HISTORY_ITEMS, nextCursor: CURSOR },
  projectNames: PROJECT_NAMES,
};

// ------------------------------------------------------------------ page helpers

const AnalyzerPage = analyzerPageModule.default;
const AnalysisPage = analysisPageModule.default;
const PARENT = Promise.resolve({ title: null, openGraph: { images: [] } });

async function analyzerPage(searchParams: Record<string, string | string[]> = {}): Promise<ReactElement> {
  const props = { params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) };
  return (await AnalyzerPage(props as Parameters<typeof AnalyzerPage>[0])) as ReactElement;
}

function idProps(id: string) {
  return { params: Promise.resolve({ id }), searchParams: Promise.resolve({}) };
}

async function analysisPage(id: string): Promise<ReactElement> {
  return (await AnalysisPage(idProps(id) as Parameters<typeof AnalysisPage>[0])) as ReactElement;
}

type MetadataModule = {
  default?: unknown;
  metadata?: unknown;
  generateMetadata?: (props: never, parent: never) => unknown;
};

/** A module's metadata, static or generated (the migration may turn one into the other). */
async function resolveMetadata(mod: MetadataModule, props: unknown = { params: Promise.resolve({}), searchParams: Promise.resolve({}) }) {
  if (typeof mod.generateMetadata === "function") return (await mod.generateMetadata(props as never, PARENT as never)) ?? null;
  return mod.metadata ?? null;
}

// ------------------------------------------------------------------ cases

type ElementCase = [name: string, render: () => ReactElement | Promise<ReactElement>];

const PAGE_CASES: ElementCase[] = [
  // The analyzer: form, "What you'll get" and history.
  [
    "analyzer-page-empty.html",
    () => {
      mocks.getProjects.mockResolvedValue([]);
      return analyzerPage();
    },
  ],
  [
    "analyzer-page-populated.html",
    () => {
      mocks.listAnalyses.mockResolvedValue({ items: HISTORY_ITEMS, nextCursor: CURSOR });
      return analyzerPage();
    },
  ],
  [
    "analyzer-page-ai-unavailable.html",
    () => {
      mocks.isAIConfigured.mockReturnValue(false);
      mocks.listAnalyses.mockResolvedValue({ items: HISTORY_ITEMS, nextCursor: null });
      return analyzerPage();
    },
  ],
  [
    "analyzer-page-low-balance.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 4, lifetimeCredits: 100 });
      return analyzerPage();
    },
  ],
  [
    "analyzer-page-balance-unavailable.html",
    () => {
      mocks.getCreditSummary.mockResolvedValue({ status: "unavailable" });
      return analyzerPage();
    },
  ],
  ["analyzer-page-project-preselected.html", () => analyzerPage({ project: PROJECT_ID })],
  ["analyzer-page-retry.html", () => analyzerPage({ retry: FAILED_ID })],
  ["analyzer-page-rerun.html", () => analyzerPage({ rerun: COMPLETED_ID })],
  [
    "analyzer-page-rerun-project-gone.html",
    () => {
      mocks.getProjects.mockResolvedValue([]);
      return analyzerPage({ rerun: COMPLETED_ID });
    },
  ],
  ["analyzer-page-rerun-retired-inputs.html", () => analyzerPage({ rerun: ODD_INPUTS_ID })],
  [
    "analyzer-page-history-error.html",
    () => {
      mocks.listAnalyses.mockRejectedValue(new Error("db down"));
      return analyzerPage();
    },
  ],
  ["analyzer-loading.html", () => createElement(analyzerLoadingModule.default)],

  // One analysis.
  ["analysis-page-processing.html", () => analysisPage(PROCESSING_ID)],
  [
    "analysis-page-processing-stale-settled.html",
    () => {
      mocks.readAnalysis.mockImplementation(async (id: string) => (id === STALE_ID ? STALE_SETTLED : (ANALYSES[id] ?? null)));
      return analysisPage(STALE_ID);
    },
  ],
  [
    "analysis-page-processing-stale-unsettled.html",
    () => {
      mocks.settleUnfinished.mockRejectedValue(new Error("db down"));
      return analysisPage(STALE_ID);
    },
  ],
  ["analysis-page-completed.html", () => analysisPage(COMPLETED_ID)],
  ["analysis-page-completed-partial-project-deleted.html", () => analysisPage(COMPLETED_PARTIAL_ID)],
  ["analysis-page-completed-sparse-no-project.html", () => analysisPage(COMPLETED_SPARSE_ID)],
  ["analysis-page-completed-unreadable.html", () => analysisPage(UNREADABLE_ID)],
  ["analysis-page-completed-retired-inputs.html", () => analysisPage(ODD_INPUTS_ID)],
  ["analysis-page-failed-refunded.html", () => analysisPage(FAILED_ID)],
  ["analysis-page-failed-refund-pending.html", () => analysisPage(FAILED_PENDING_ID)],
  ["analysis-loading.html", () => createElement(analysisLoadingModule.default)],
  ["analysis-not-found.html", () => createElement(analysisNotFoundModule.default)],
];

const METADATA_CASES: [key: string, resolve: () => Promise<unknown>][] = [
  ["dashboard/analyzer", () => resolveMetadata(analyzerPageModule)],
  ["dashboard/analyzer/loading", () => resolveMetadata(analyzerLoadingModule)],
  ["dashboard/analyzer/[id]:completed", () => resolveMetadata(analysisPageModule, idProps(COMPLETED_ID))],
  ["dashboard/analyzer/[id]:failed", () => resolveMetadata(analysisPageModule, idProps(FAILED_ID))],
  ["dashboard/analyzer/[id]:missing", () => resolveMetadata(analysisPageModule, idProps(MISSING_ID))],
  [
    "dashboard/analyzer/[id]:read-error",
    () => {
      mocks.getAnalysis.mockRejectedValue(new Error("db down"));
      return resolveMetadata(analysisPageModule, idProps(COMPLETED_ID));
    },
  ],
  ["dashboard/analyzer/[id]/loading", () => resolveMetadata(analysisLoadingModule)],
  ["dashboard/analyzer/[id]/not-found", () => resolveMetadata(analysisNotFoundModule)],
];

const COMPONENT_CASES: ElementCase[] = [
  // Status badge.
  ...(["processing", "completed", "failed"] as const).map(
    (status): ElementCase => [`status-badge-${status}.html`, () => createElement(AnalysisStatusBadge, { status })],
  ),

  // Source text (each kind, an unknown one, thousands separator).
  ...[...SOURCE_KINDS.map((kind) => kind.value), "video"].map(
    (sourceKind): ElementCase => [
      `source-text-${sourceKind}.html`,
      () => createElement(SourceText, { text: SAMPLE_SOURCE, sourceKind }),
    ],
  ),
  ["source-text-long.html", () => createElement(SourceText, { text: "Rain. ".repeat(250), sourceKind: "script" })],

  // Report.
  ["report-full.html", () => createElement(AnalysisReport, { analysis: FULL_ANALYSIS })],
  ["report-partial.html", () => createElement(AnalysisReport, { analysis: PARTIAL_ANALYSIS })],
  ["report-sparse.html", () => createElement(AnalysisReport, { analysis: SPARSE_ANALYSIS })],

  // Processing state: while polling, after the poll ran out, and while checking again.
  ["processing-state.html", () => createElement(ProcessingState)],
  [
    "processing-state-exhausted.html",
    () => drive(ProcessingState, {}, () => vi.advanceTimersByTime(10 * 60_000), { runEffects: true }),
  ],
  [
    "processing-state-checking.html",
    () =>
      drive(ProcessingState, {}, () => vi.advanceTimersByTime(10 * 60_000), { runEffects: true, transitionPending: true }),
  ],

  // History.
  [
    "history-empty.html",
    () => createElement(AnalysisHistory, { initialPage: { items: [], nextCursor: null }, projectNames: {} }),
  ],
  [
    "history-one-page.html",
    () => createElement(AnalysisHistory, { initialPage: { items: HISTORY_ITEMS, nextCursor: null }, projectNames: PROJECT_NAMES }),
  ],
  ["history-with-more.html", () => createElement(AnalysisHistory, HISTORY_WITH_CURSOR)],
  [
    "history-project-filter.html",
    () =>
      createElement(AnalysisHistory, {
        initialPage: { items: HISTORY_ITEMS.filter((item) => item.projectId === PROJECT_ID), nextCursor: CURSOR },
        projectNames: PROJECT_NAMES,
        projectId: PROJECT_ID,
      }),
  ],
  ["history-loading-more.html", () => drive(AnalysisHistory, HISTORY_WITH_CURSOR, undefined, { transitionPending: true })],
  [
    "history-loaded-one-end.html",
    () => {
      mocks.loadMoreAnalyses.mockResolvedValue({ status: "ok", page: { items: MORE_ITEMS.slice(0, 1), nextCursor: null } });
      return drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
    },
  ],
  [
    "history-loaded-many-more.html",
    () => {
      mocks.loadMoreAnalyses.mockResolvedValue({ status: "ok", page: { items: MORE_ITEMS, nextCursor: `${CURSOR}9` } });
      return drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
    },
  ],
  [
    "history-loaded-none.html",
    () => {
      mocks.loadMoreAnalyses.mockResolvedValue({ status: "ok", page: { items: HISTORY_ITEMS.slice(-1), nextCursor: null } });
      return drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
    },
  ],
  [
    "history-load-failed.html",
    () => {
      mocks.loadMoreAnalyses.mockRejectedValue(new Error("network"));
      return drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
    },
  ],

  // Form: availability, projects, balance, top-up paths, prefilled text and its counter.
  ["form-default.html", () => createElement(AnalyzerForm, formProps())],
  ["form-no-projects.html", () => createElement(AnalyzerForm, formProps({ projects: [] }))],
  ["form-ai-unavailable.html", () => createElement(AnalyzerForm, formProps({ available: false }))],
  ["form-ai-unavailable-low-balance.html", () => createElement(AnalyzerForm, formProps({ available: false, balance: 0 }))],
  ["form-balance-unavailable.html", () => createElement(AnalyzerForm, formProps({ balance: null }))],
  ["form-balance-exact.html", () => createElement(AnalyzerForm, formProps({ balance: CREDIT_COSTS.ANALYZE_DRAMA }))],
  ["form-balance-large.html", () => createElement(AnalyzerForm, formProps({ balance: 12_500 }))],
  ["form-balance-one.html", () => createElement(AnalyzerForm, formProps({ balance: 1 }))],
  ...TOP_UP_PATHS.map(
    ([name, creditPath]): ElementCase => [
      `form-insufficient-${name}.html`,
      () => createElement(AnalyzerForm, formProps({ balance: 0, creditPath })),
    ],
  ),
  ["form-prefilled.html", () => createElement(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }))],
  [
    "form-short-text.html",
    () => createElement(AnalyzerForm, formProps({ defaults: { ...FILLED_DEFAULTS, sourceText: SHORT_TEXT } })),
  ],

  // Form: submitting.
  [
    "form-pending.html",
    () => drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), undefined, { actionPending: true }),
  ],
  [
    "form-local-errors-empty.html",
    () => drive(AnalyzerForm, formProps(), (tree) => submit(tree, EMPTY_DEFAULTS)),
  ],
  [
    "form-local-errors-too-long.html",
    () => {
      const defaults = { ...FILLED_DEFAULTS, sourceText: OVER_LIMIT_TEXT };
      return drive(AnalyzerForm, formProps({ defaults }), (tree) => submit(tree, defaults));
    },
  ],
  [
    "form-connection-error.html",
    () => {
      mocks.analyzeDrama.mockRejectedValue(new TypeError("Failed to fetch"));
      return drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS));
    },
  ],
  [
    "form-server-field-errors.html",
    () => {
      mocks.analyzeDrama.mockResolvedValue(
        serverValidation({
          requestId: "00000000-0000-4000-8000-0000000000e1",
          projectId: "not-a-project",
          title: "",
          sourceKind: "script",
          genre: "",
          sourceText: "Too short.",
        }),
      );
      return drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS));
    },
  ],
  [
    "form-server-request-id-error.html",
    () => {
      const state = serverValidation({ ...FILLED_DEFAULTS, requestId: "stale" });
      mocks.analyzeDrama.mockResolvedValue({ ...state, message: state.fieldErrors?.requestId?.[0], retryable: true });
      return drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS));
    },
  ],
  [
    "form-server-message.html",
    () => {
      mocks.analyzeDrama.mockResolvedValue({
        status: "error",
        message: ANALYZER_ERROR_MESSAGES.ANALYSIS_FAILED,
        values: FILLED_DEFAULTS,
        retryable: true,
      });
      return drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS));
    },
  ],
  [
    "form-pending-after-error.html",
    () => {
      mocks.analyzeDrama.mockResolvedValue({ status: "error", message: ANALYZER_ERROR_MESSAGES.ANALYZER_BUSY, retryable: true });
      return drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS), {
        actionPending: true,
      });
    },
  ],
];

const AMOUNTS = [0, 1, 10, 1_000, 12_500];

const JSON_CASES: [name: string, value: () => unknown | Promise<unknown>][] = [
  [
    "labels.json",
    () => ({
      STATUS_LABELS,
      COMMERCIAL_ELEMENT_LABELS,
      EMOTION_LABELS,
      EMOTION_DOT_CLASSES,
      creditsLabel: Object.fromEntries(AMOUNTS.map((amount) => [amount, creditsLabel(amount)])),
      creditOutcome: Object.fromEntries(
        (["processing", "completed", "failed"] as const).flatMap((status) =>
          [false, true].flatMap((creditsRefunded) =>
            AMOUNTS.map((creditsCharged) => [
              `${status}|${creditsRefunded ? "refunded" : "not refunded"}|${creditsCharged}`,
              creditOutcome({ status, creditsCharged, creditsRefunded }),
            ]),
          ),
        ),
      ),
    }),
  ],
  ["report-sections.json", () => REPORT_SECTIONS],
  [
    // Copy from lib/ that the analyzer's pages and components show.
    "related-copy.json",
    () => ({
      SOURCE_KINDS,
      sourceKindLabel: Object.fromEntries(
        [...SOURCE_KINDS.map((kind) => kind.value), "video", ""].map((value) => [value, sourceKindLabel(value)]),
      ),
      describeFailure: Object.fromEntries(
        [
          "TIMEOUT",
          "RATE_LIMITED",
          "UNAVAILABLE",
          "REFUSED",
          "OUTPUT_TOO_LONG",
          "INVALID_OUTPUT",
          "REQUEST_REJECTED",
          "NOT_CONFIGURED",
          "CREDITS_FAILED",
          "SAVE_FAILED",
          "INTERRUPTED",
          "INTERNAL",
          "PROVIDER_ERROR",
          "null",
        ].map((code) => [code, describeFailure(code === "null" ? null : code)]),
      ),
      ANALYZER_ERROR_MESSAGES,
    }),
  ],
  [
    // What "Load more" says through toasts when it can't load the next page.
    "history-toasts.json",
    async () => {
      mocks.loadMoreAnalyses.mockRejectedValueOnce(new Error("network"));
      await drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
      mocks.loadMoreAnalyses.mockResolvedValueOnce({ status: "error", message: ERROR_MESSAGES.DATABASE });
      await drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
      return { error: mocks.toastError.mock.calls, success: mocks.toastSuccess.mock.calls };
    },
  ],
];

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
  mocks.isAIConfigured.mockReturnValue(true);
  mocks.getAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
  mocks.readAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
  mocks.listAnalyses.mockResolvedValue({ items: [], nextCursor: null });
  mocks.getProjects.mockResolvedValue(PROJECTS);
  mocks.getProject.mockImplementation(async (id: string) => PROJECTS.find((project) => project.id === id) ?? null);
  mocks.getCreditSummary.mockResolvedValue({ status: "ready", balance: 100, lifetimeCredits: 100 });
  mocks.getCreditTopUpPath.mockResolvedValue({ kind: "upgrade" } satisfies CreditTopUpPath);
  mocks.settleUnfinished.mockReset().mockResolvedValue(undefined);
  mocks.analyzeDrama.mockReset().mockResolvedValue({ status: "idle" });
  mocks.loadMoreAnalyses.mockReset().mockResolvedValue({ status: "ok", page: { items: [], nextCursor: null } });
});

// ------------------------------------------------------------------ tests

describe("analyzer English renders are unchanged by the phase 2 migration", () => {
  it.each(PAGE_CASES)("page %s", async (name, render) => {
    golden(AREA, name, renderHtml(await render(), mocks.locale));
  });

  it("metadata", async () => {
    const entries: [string, unknown][] = [];
    for (const [key, resolve] of METADATA_CASES) {
      mocks.getAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
      entries.push([key, await resolve()]);
    }
    golden(AREA, "metadata.json", json(Object.fromEntries(entries)));
  });

  it.each(COMPONENT_CASES)("component %s", async (name, render) => {
    golden(AREA, name, renderHtml(await render(), mocks.locale));
  });

  it.each(JSON_CASES)("copy %s", async (name, value) => {
    golden(AREA, name, json(await value()));
  });
});

describe("the golden harness", () => {
  it("an unknown analysis is a 404, not a page", async () => {
    await expect(analysisPage(MISSING_ID)).rejects.toThrow();
  });

  it("drive() reaches the states it claims (not a silent first render)", async () => {
    const exhausted = renderHtml(
      await drive(ProcessingState, {}, () => vi.advanceTimersByTime(10 * 60_000), { runEffects: true }),
    );
    expect(exhausted).not.toBe(renderHtml(createElement(ProcessingState)));
    expect(mocks.router.refresh).toHaveBeenCalled();

    mocks.loadMoreAnalyses.mockResolvedValue({ status: "ok", page: { items: MORE_ITEMS, nextCursor: null } });
    const loaded = renderHtml(await drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton));
    expect(mocks.loadMoreAnalyses).toHaveBeenCalledWith(CURSOR, undefined);
    for (const item of MORE_ITEMS) expect(loaded).toContain(`/dashboard/analyzer/${item.id}`);

    mocks.analyzeDrama.mockResolvedValue({ status: "error", message: "server said no" });
    const answered = renderHtml(
      await drive(AnalyzerForm, formProps({ defaults: FILLED_DEFAULTS }), (tree) => submit(tree, FILLED_DEFAULTS)),
    );
    expect(mocks.analyzeDrama).toHaveBeenCalledTimes(1);
    expect(answered).toContain("server said no");
    // The runtime is off again: a plain render uses React's own hooks.
    expect(mocks.runtime).toBeNull();
    expect(renderHtml(createElement(Fragment, null, createElement(AnalyzerForm, formProps())))).not.toContain("server said no");
  });
});

// ------------------------------------------------------------------ Chinese

/** Every string in the given values (nested objects and arrays), whitespace collapsed like visibleText(). */
function strings(...values: unknown[]): string[] {
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") found.push(value.replace(/\s+/g, " ").trim());
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  values.forEach(walk);
  return found.filter(Boolean);
}

/** The fixtures' own text — titles, AI output, pasted source, project names: data, English on purpose. */
const DATA = strings(PROJECTS, ANALYSES, STALE_SETTLED, HISTORY_ITEMS, MORE_ITEMS, FILLED_DEFAULTS, SHORT_TEXT, OVER_LIMIT_TEXT);
/** Analysis titles: the detail pages' h1 (data). */
const DATA_TITLES = strings(Object.values(ANALYSES).map((detail) => detail.title));
const CJK = /[㐀-鿿]/;

/**
 * What the server says, still English until phase 3: the failure reasons a
 * failed analysis shows (lib/analyzer/errors.ts) and every answer the mocked
 * actions gave during the case (messages, field errors).
 */
async function serverCopy(): Promise<string[]> {
  const answers = await Promise.allSettled(
    [...mocks.analyzeDrama.mock.results, ...mocks.loadMoreAnalyses.mock.results].map((result) => result.value),
  );
  return [
    ...strings([...Object.values(ANALYSES), STALE_SETTLED].map((detail) => describeFailure(detail.errorCode))),
    ...strings(answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []))),
  ];
}

/** The text attributes a reader (or a screen reader) gets: accessible names, placeholders, titles. */
function attributeText(html: string): string {
  return [...html.matchAll(/ (?:aria-label|placeholder|title|alt)="([^"]*)"/g)].map((match) => match[1]).join(" | ");
}

/** English app copy in a Chinese render, outside the fixtures' data and the server's (phase 3) messages. */
async function leaks(html: string): Promise<string[]> {
  const allowed = [...DATA, ...(await serverCopy())];
  return [...englishLeaks(visibleText(html), allowed), ...englishLeaks(visibleText(attributeText(html)), allowed)];
}

/** The page's main heading: its h1, or — on an analysis's page, headed by the analysis's own title (data) — its first h2. */
function mainHeading(html: string): string | null {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  if (!h1) return null;
  const text = visibleText(h1[1]);
  if (!DATA_TITLES.includes(text)) return text;
  const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(html);
  return h2 ? visibleText(h2[1]) : null;
}

/** Server components take the page's strings as a prop (client components read the provider). */
const SERVER_COMPONENTS: unknown[] = [AnalysisReport, SourceText, AnalysisStatusBadge];

describe("zh-CN", () => {
  const zh = getAppI18n("zh-CN");
  /** A case's element as its page renders it in Chinese: a server component gets the page's `i18n`. */
  const asPage = (element: ReactElement) =>
    SERVER_COMPONENTS.includes(element.type) ? cloneElement(element as ReactElement<{ i18n?: unknown }>, { i18n: zh }) : element;

  beforeAll(() => {
    mocks.appI18nValue = () => getAppI18n(mocks.locale);
  });
  // After the outer beforeEach, which resets the locale to English.
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
    mocks.appI18nValue = null;
  });

  it.each(PAGE_CASES)("page %s", async (name, render) => {
    const html = renderHtml(await render(), "zh-CN");
    expect(await leaks(html)).toEqual([]);
    // The loading skeletons (the shell's) have no heading.
    if (name.includes("loading")) return;
    const heading = mainHeading(html);
    expect(heading, `${name} has a main heading`).not.toBeNull();
    expect(heading, `${name}'s main heading is Chinese`).toMatch(CJK);
  });

  it("metadata", async () => {
    const titles: Record<string, unknown> = {};
    for (const [key, resolve] of METADATA_CASES) {
      mocks.getAnalysis.mockImplementation(async (id: string) => ANALYSES[id] ?? null);
      titles[key] = ((await resolve()) as { title?: unknown } | null)?.title ?? null;
    }
    expect(titles).toEqual({
      "dashboard/analyzer": zh.m.analyzer.page.title,
      "dashboard/analyzer/loading": null,
      // An analysis's title is its own (data).
      "dashboard/analyzer/[id]:completed": ANALYSES[COMPLETED_ID].title,
      "dashboard/analyzer/[id]:failed": ANALYSES[FAILED_ID].title,
      "dashboard/analyzer/[id]:missing": zh.m.analyzer.notFound.title,
      "dashboard/analyzer/[id]:read-error": zh.m.analyzer.notFound.title,
      "dashboard/analyzer/[id]/loading": null,
      "dashboard/analyzer/[id]/not-found": null,
    });
    expect(zh.m.analyzer.page.title).toMatch(CJK);
    expect(zh.m.analyzer.notFound.title).toMatch(CJK);
  });

  it.each(COMPONENT_CASES)("component %s", async (_name, render) => {
    const html = renderHtml(asPage(await render()), "zh-CN");
    expect(await leaks(html)).toEqual([]);
    expect(visibleText(html)).toMatch(CJK);
  });

  it("label helpers", async () => {
    const outcomes = (["processing", "completed", "failed"] as const).flatMap((status) =>
      [false, true].flatMap((creditsRefunded) =>
        AMOUNTS.map((creditsCharged) => creditOutcome({ status, creditsCharged, creditsRefunded }, zh)),
      ),
    );
    const labels = [
      ...Object.values(statusLabels(zh)),
      ...Object.values(commercialElementLabels(zh)),
      ...Object.values(emotionLabels(zh)),
      ...AMOUNTS.map((amount) => creditsLabel(amount, zh)),
      ...outcomes.flatMap((outcome) => [outcome.label, outcome.description]),
      ...reportSections(zh).map((section) => section.label),
      ...SOURCE_KINDS.map((kind) => sourceKindDisplay(kind.value, zh)),
      sourceKindDisplay("video", zh),
    ];
    for (const label of labels) expect(label).toMatch(CJK);
    expect(englishLeaks(labels.join(" | "))).toEqual([]);
    // Same keys, same order, same tones as the English.
    expect(Object.keys(statusLabels(zh))).toEqual(Object.keys(STATUS_LABELS));
    expect(Object.keys(commercialElementLabels(zh))).toEqual(Object.keys(COMMERCIAL_ELEMENT_LABELS));
    expect(Object.keys(emotionLabels(zh))).toEqual(Object.keys(EMOTION_LABELS));
    expect(reportSections(zh).map((section) => section.id)).toEqual(REPORT_SECTIONS.map((section) => section.id));
    expect(outcomes.map((outcome) => outcome.tone)).toEqual(
      outcomes.map((_, index) => {
        const status = (["processing", "completed", "failed"] as const)[Math.floor(index / (2 * AMOUNTS.length))];
        const refunded = Math.floor(index / AMOUNTS.length) % 2 === 1;
        return status === "failed" ? (refunded ? "muted" : "warning") : "default";
      }),
    );
    expect(creditsLabel(1_000, zh)).toBe("1,000 积分");
  });

  it("history toasts", async () => {
    mocks.loadMoreAnalyses.mockRejectedValueOnce(new Error("network"));
    await drive(AnalysisHistory, HISTORY_WITH_CURSOR, clickButton);
    expect(mocks.toastError.mock.calls).toEqual([[zh.m.analyzer.history.loadFailed]]);
    expect(zh.m.analyzer.history.loadFailed).toMatch(CJK);
  });
});
