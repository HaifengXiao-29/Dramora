import { createElement, Fragment, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LocationFields, LocationSnapshot } from "@/components/media/location-form";
import type { CharacterMedia } from "@/lib/db/media";
import type {
  FailedLookRun,
  LocationEditActionResult,
  LocationScene,
  StoryLocation,
  StoryLocations,
  StoryLookDrafts,
} from "@/lib/visual-bible/types";

/*
 * The story page's Locations (review item R-15, phase 2): the "Characters &
 * locations" section's second subsection — the paid extraction (its price
 * before running, its gates, the request id kept for a retry after a
 * dropped connection), the free location edits (one at a time from a tab,
 * with the revision the page showed), every current scene reachable with a
 * labelled "Move to…", and the coordination with the cast's AI drafts: one
 * visual-bible run per story, and a tab's server actions run one at a time.
 *
 * React is the real one, except that a test can make the Nth useTransition
 * of a render report a running transition (0 and 1: LocationRunProvider's
 * extraction and edits; 2: the cast's LookRunProvider). Dialogs and selects
 * render inline (their contents only mount when open in a browser). Server
 * rendering only; handlers run by calling them.
 */

const hooks = vi.hoisted(() => ({
  /** Which useTransition calls of a render report a running transition (by call order). */
  pending: new Set<number>(),
  calls: 0,
  transitions: [] as Promise<unknown>[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useTransition: () => {
      const index = hooks.calls;
      hooks.calls += 1;
      return [
        hooks.pending.has(index),
        (callback: () => unknown) => {
          hooks.transitions.push(Promise.resolve().then(callback));
        },
      ];
    },
  };
});

const spies = vi.hoisted(() => ({
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  extractLocationsAction: vi.fn(),
  createLocationAction: vi.fn(),
  updateLocationAction: vi.fn(),
  moveSceneAction: vi.fn(),
  mergeLocationsAction: vi.fn(),
  removeLocationAction: vi.fn(),
  ids: 0,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: spies.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: spies.toastSuccess, error: spies.toastError } }));
vi.mock("@/components/stories/request-id", () => ({
  newRequestId: () => `00000000-0000-4000-8000-${String(++spies.ids).padStart(12, "0")}`,
}));
vi.mock("@/lib/visual-bible/actions", () => ({
  draftCastLooksAction: vi.fn(),
  redraftCharacterLookAction: vi.fn(),
  extractLocationsAction: spies.extractLocationsAction,
  createLocationAction: spies.createLocationAction,
  updateLocationAction: spies.updateLocationAction,
  moveSceneAction: spies.moveSceneAction,
  mergeLocationsAction: spies.mergeLocationsAction,
  removeLocationAction: spies.removeLocationAction,
}));
vi.mock("@/lib/media/actions", () => ({
  saveCharacterProfileAction: vi.fn(),
  startCharacterReferenceAction: vi.fn(),
  approveReferenceAction: vi.fn(),
  clearReferenceAction: vi.fn(),
  cancelMediaJobAction: vi.fn(),
}));
// Dialog contents and select options inline (in a browser they mount only when opened).
vi.mock("@/components/ui/dialog", async () => {
  const react = await import("react");
  const passThrough = ({ children }: { children?: ReactNode }) => react.createElement(react.Fragment, null, children);
  const tag = (name: string, slot: string) => {
    const Tag = ({ children }: { children?: ReactNode }) => react.createElement(name, { "data-slot": slot }, children);
    Tag.displayName = slot;
    return Tag;
  };
  return {
    Dialog: passThrough,
    DialogTrigger: passThrough,
    DialogClose: passThrough,
    DialogContent: tag("div", "dialog-content"),
    DialogHeader: tag("div", "dialog-header"),
    DialogFooter: tag("div", "dialog-footer"),
    DialogTitle: tag("h2", "dialog-title"),
    DialogDescription: tag("p", "dialog-description"),
  };
});
vi.mock("@/components/ui/select", async () => {
  const react = await import("react");
  return {
    Select: ({ children, disabled }: { children?: ReactNode; disabled?: boolean }) =>
      react.createElement("div", { "data-slot": "select", "data-disabled": disabled ? "" : undefined }, children),
    SelectTrigger: ({ children, id, "aria-describedby": describedBy }: { children?: ReactNode; id?: string; "aria-describedby"?: string }) =>
      react.createElement("button", { type: "button", role: "combobox", id, "aria-describedby": describedBy }, children),
    SelectValue: ({ placeholder }: { placeholder?: string }) => react.createElement("span", null, placeholder),
    SelectContent: ({ children }: { children?: ReactNode }) => react.createElement("div", { role: "listbox" }, children),
    SelectItem: ({ children, value }: { children?: ReactNode; value: string }) =>
      react.createElement("div", { role: "option", "data-value": value }, children),
  };
});

const { CharacterReferences } = await import("@/components/media/character-references");
const labels = await import("@/components/media/location-labels");
const form = await import("@/components/media/location-form");
const { LocationRunProvider, useLocationRun } = await import("@/components/media/location-run");
const { LocationSection } = await import("@/components/media/location-section");
const { VISUAL_BIBLE_CREDIT_COSTS } = await import("@/lib/config/credits");
const { VISUAL_BIBLE_LOCATION_LIMITS } = await import("@/lib/config/visual-bible");
const { EN_APP } = await import("@/lib/i18n/app");
const { AppMessagesProvider } = await import("@/lib/i18n/app-client");
const { getAppI18n } = await import("@/lib/i18n/messages");
const { groupLocationScenes, summarizeLocationScenes } = await import("@/lib/visual-bible/locations");
const { describeLocationFailure } = await import("@/lib/visual-bible/errors");
const { englishLeaks, visibleText } = await import("@/tests/support/i18n-golden");

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const LOC_A = "00000000-0000-4000-8000-0000000008a1";
const LOC_B = "00000000-0000-4000-8000-0000000008a2";
const LOC_RUN = "00000000-0000-4000-8000-0000000008b1";
const EP1 = { episodeId: "00000000-0000-4000-8000-000000000101", episodeNumber: 1, episodeVersionId: "00000000-0000-4000-8000-000000000801" };
const EP2 = { episodeId: "00000000-0000-4000-8000-000000000102", episodeNumber: 2, episodeVersionId: "00000000-0000-4000-8000-000000000802" };
const EN = EN_APP.m.media.locations;
const ZH_APP = getAppI18n("zh-CN");
const ZH = ZH_APP.m.media.locations;
const COST = VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS;
const CAST = [
  { name: "Mara", role: "protagonist" as const },
  { name: "Jonah", role: "antagonist" as const },
];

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

const ARCHIVE = locationOf(LOC_A, "Town archive", { description: "A low stone reading room.", revision: 2 });
const QUAY = locationOf(LOC_B, "Harbor quay", { origin: "user" });

function sceneOf(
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

const SCENES: LocationScene[] = [
  sceneOf(EP1, 1, "Town archive", "day", "mapped", LOC_A),
  sceneOf(EP1, 2, "Harbor quay", "night", "carried", LOC_B),
  sceneOf(EP1, 3, "Lighthouse stairs", "dusk", "no_location"),
  sceneOf(EP2, 1, "The town archive", "night", "outdated", LOC_A, {
    episodeVersionId: "00000000-0000-4000-8000-000000000892",
    location: "Town archive (old)",
    timeOfDay: "day",
  }),
  sceneOf(EP2, 2, "Ferry deck", "dawn", "not_mapped"),
];

function dataOf(locations: StoryLocation[], scenes: LocationScene[], extra: Partial<StoryLocations> = {}): StoryLocations {
  return { ...groupLocationScenes(locations, scenes), summary: summarizeLocationScenes(scenes), processing: null, lastFailure: null, ...extra };
}

const populated = (extra: Partial<StoryLocations> = {}) => dataOf([ARCHIVE, QUAY], SCENES, extra);

const draftsOf = (extra: Partial<StoryLookDrafts> = {}): StoryLookDrafts => ({ drafts: {}, skipped: {}, processing: null, lastFailure: null, ...extra });

function failureOf(extra: Partial<FailedLookRun> = {}): FailedLookRun {
  return {
    runId: "00000000-0000-4000-8000-0000000008f1",
    kind: "locations",
    targetNameKey: null,
    errorCode: "TIMEOUT",
    creditsCharged: COST,
    refunded: true,
    at: "2026-10-12T10:00:00.000Z",
    ...extra,
  };
}

function profileOf(): CharacterMedia {
  return {
    profile: {
      id: MARA,
      storyId: STORY,
      nameKey: "mara",
      displayName: "Mara",
      linkedStoryVersionId: VERSION,
      appearance: "Tall, grey eyes",
      wardrobe: "",
      consistentTraits: "",
      approvedAssetId: null,
      profileRevision: 4,
      createdAt: "2026-10-10T10:00:00.000Z",
      updatedAt: "2026-10-10T10:00:00.000Z",
    },
    references: [],
    latestJob: null,
    generationsUsed: 0,
  };
}

type SectionProps = Parameters<typeof CharacterReferences>[0];

/** The section as the story page renders it, with looks and locations. */
function section(
  data: StoryLocations | null,
  extra: Partial<SectionProps> = {},
  options: { drafts?: StoryLookDrafts | null; blockedReason?: string | null } = {},
): ReactElement {
  return createElement(CharacterReferences, {
    storyId: STORY,
    characters: CAST,
    media: [profileOf()],
    imageProvider: "gemini",
    balance: 100,
    creditPath: { kind: "upgrade" },
    looks: {
      drafts: options.drafts === undefined ? draftsOf() : options.drafts,
      baseStoryVersionId: VERSION,
      costs: { cast: VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS, character: VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK },
      blockedReason: null,
    },
    locations: { data, baseStoryVersionId: VERSION, cost: COST, blockedReason: options.blockedReason ?? null },
    ...extra,
  });
}

/** Renders as the app's root layout does, without classes or icon drawings. */
function render(element: ReactElement, locale: "en" | "zh-CN" = "en"): string {
  hooks.calls = 0;
  const messages = locale === "en" ? EN_APP.m : ZH_APP.m;
  return renderToStaticMarkup(createElement(AppMessagesProvider, { locale, messages } as Parameters<typeof AppMessagesProvider>[0], element))
    .replace(/ class="[^"]*"/g, "")
    .replace(/(<svg\b[^>]*>)[\s\S]*?<\/svg>/g, "$1</svg>")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** The markup of the Locations subsection. */
function locationsPart(html: string): string {
  const start = html.indexOf('<section aria-labelledby="character-references-locations-heading"');
  expect(start, "Locations subsection").toBeGreaterThan(-1);
  return html.slice(start);
}

/** The markup of the Characters subsection. */
function charactersPart(html: string): string {
  const start = html.indexOf('<section aria-labelledby="character-references-cast-heading"');
  const end = html.indexOf('<section aria-labelledby="character-references-locations-heading"');
  expect(start, "Characters subsection").toBeGreaterThan(-1);
  return html.slice(start, end === -1 ? undefined : end);
}

/** The opening tags of every element of `tag` whose following content starts with `text`. */
function tagsWith(html: string, tag: string, text: string): string[] {
  const out: string[] = [];
  for (let at = html.indexOf(text); at !== -1; at = html.indexOf(text, at + 1)) {
    const open = html.lastIndexOf(`<${tag}`, at);
    if (open !== -1) out.push(html.slice(open, html.indexOf(">", open) + 1));
  }
  return out;
}

const isDisabled = (tag: string) => / disabled=""/.test(tag);

function mountRun(provider: Partial<Parameters<typeof LocationRunProvider>[0]> = {}) {
  const values: ReturnType<typeof useLocationRun>[] = [];
  function Probe() {
    values.push(useLocationRun());
    return null;
  }
  render(
    createElement(
      LocationRunProvider,
      {
        storyId: STORY,
        baseStoryVersionId: VERSION,
        balance: 100,
        creditPath: { kind: "upgrade" },
        cost: COST,
        blockedReason: null,
        processing: null,
        ...provider,
      } as Parameters<typeof LocationRunProvider>[0],
      createElement(Probe),
    ),
  );
  return values[0];
}

async function settle() {
  await Promise.all(hooks.transitions);
  hooks.transitions = [];
}

beforeEach(() => {
  vi.clearAllMocks();
  hooks.pending = new Set();
  hooks.transitions = [];
  spies.ids = 0;
});

// ---------------------------------------------------------------- labels

describe("location labels", () => {
  const summary = summarizeLocationScenes(SCENES);
  const gate = (input: Partial<Parameters<typeof labels.locationExtractGate>[0]> = {}) =>
    labels.locationExtractGate({ blockedReason: null, runningHere: false, processing: null, summary, locationCount: 2, balance: 100, cost: COST, ...input });

  it("names the button by whether the story has locations", () => {
    expect(labels.extractLabel(false)).toBe("Extract locations");
    expect(labels.extractLabel(true)).toBe("Extract again");
    expect(labels.extractDialogCopy(true)).toEqual({ title: EN.dialog.againTitle, confirm: EN.dialog.againConfirm });
    expect(labels.extractLabel(true, ZH_APP)).toBe("重新提取");
  });

  it("says why an extraction can't start — the page's reason, a draft here, a run elsewhere, then what the story lacks", () => {
    expect(gate()).toEqual({ reason: null, insufficient: false });
    expect(gate({ blockedReason: "No AI here.", runningHere: true, processing: "locations", balance: 0 })).toEqual({
      reason: "No AI here.",
      insufficient: false,
    });
    expect(gate({ runningHere: true, processing: "locations" }).reason).toBe(EN.gate.runningHere);
    expect(gate({ processing: "locations" }).reason).toBe(EN.gate.processing);
    // One visual-bible run per story: a look draft elsewhere blocks it too, worded for looks.
    expect(gate({ processing: "cast_looks" }).reason).toBe(EN.gate.looksProcessing);
    expect(gate({ processing: "character_look" }).reason).toBe(EN.gate.looksProcessing);
    expect(gate({ summary: summarizeLocationScenes([]) }).reason).toBe(EN.gate.noScenes);
    expect(gate({ summary: { ...summary, unmapped: 0, outdated: 0, notMapped: 0 } }).reason).toBe(EN.gate.allMapped);
    expect(gate({ locationCount: VISUAL_BIBLE_LOCATION_LIMITS.perStory }).reason).toBe(
      `This story has ${VISUAL_BIBLE_LOCATION_LIMITS.perStory} locations, the most allowed. Merge or remove some to extract again.`,
    );
    expect(gate({ locationCount: VISUAL_BIBLE_LOCATION_LIMITS.perStory - 1 }).reason).toBeNull();
  });

  it("says the balance is short only when nothing else blocks it, and never guesses an unknown balance", () => {
    expect(gate({ balance: COST - 1 })).toEqual({ reason: null, insufficient: true });
    expect(gate({ balance: COST })).toEqual({ reason: null, insufficient: false });
    expect(gate({ balance: null })).toEqual({ reason: null, insufficient: false });
    expect(gate({ balance: 0, processing: "locations" }).insufficient).toBe(false);
  });

  it("counts the scenes not mapped yet and those based on an earlier script", () => {
    expect(labels.locationSummaryLines(summary)).toEqual(["1 scene not mapped yet", "1 based on an earlier script"]);
    expect(labels.locationSummaryLines({ ...summary, notMapped: 3, outdated: 0, unmapped: 3 })).toEqual(["3 scenes not mapped yet"]);
    expect(labels.locationSummaryLines({ ...summary, notMapped: 0, outdated: 0, unmapped: 0 })).toEqual([EN.summary.allMapped]);
    expect(labels.locationSummaryLines(summarizeLocationScenes([]))).toEqual([EN.summary.noScenes]);
    expect(labels.locationSummaryLines(summary, ZH_APP)).toEqual(["1 场还没有对应场景", "1 场基于旧版剧本"]);
  });

  it("blocks the cast's drafts while locations are being extracted, after the page's own reason", () => {
    expect(labels.looksBlockedReason("Story running.", { extractingHere: true, locationsProcessing: true })).toBe("Story running.");
    expect(labels.looksBlockedReason(null, { extractingHere: true, locationsProcessing: false })).toBe(EN.busy.looks);
    expect(labels.looksBlockedReason(null, { extractingHere: false, locationsProcessing: true })).toBe(EN.busy.looks);
    expect(labels.looksBlockedReason(null, { extractingHere: false, locationsProcessing: false })).toBeNull();
  });

  it("names a scene by episode and scene, and shows an earlier script's text only when asked", () => {
    const outdated = SCENES[3];
    expect(labels.locationSceneLabel(outdated)).toBe("Episode 2 · Scene 1");
    expect(labels.locationSceneLabel(outdated, ZH_APP)).toBe("第 2 集 · 第 1 场");
    expect(labels.locationSceneDetail(outdated)).toBe("The town archive · Night");
    expect(labels.locationSceneDetail(outdated, EN_APP, true)).toBe("Town archive (old) · Day");
    expect(labels.locationSceneDetail(outdated, ZH_APP, true)).toBe("Town archive (old) · 日");
    expect(labels.locationSceneDetail({ ...outdated, timeOfDay: "golden_hour" })).toBe("The town archive · golden_hour");
  });

  it("offers every other location and No location, never the one the scene is under", () => {
    const choices = [
      { id: LOC_A, name: "Town archive" },
      { id: LOC_B, name: "Harbor quay" },
    ];
    expect(labels.moveOptions({ kind: "location", locationId: LOC_A }, choices)).toEqual([
      { value: LOC_B, label: "Harbor quay" },
      { value: labels.NO_LOCATION_VALUE, label: EN.scene.noLocation },
    ]);
    expect(labels.moveOptions({ kind: "none" }, choices).map((option) => option.value)).toEqual([LOC_A, LOC_B]);
    // No mapping of the current script: anywhere, the location an earlier script gave it included.
    expect(labels.moveOptions({ kind: "unmapped" }, choices).map((option) => option.value)).toEqual([LOC_A, LOC_B, labels.NO_LOCATION_VALUE]);
    expect(labels.moveTarget(labels.NO_LOCATION_VALUE)).toBeNull();
    expect(labels.moveTarget(LOC_A)).toBe(LOC_A);
    expect(labels.mergeTargets(LOC_A, choices)).toEqual([{ value: LOC_B, label: "Harbor quay" }]);
  });

  it("words a failed extraction's credits as its refund state says", () => {
    const failed = (extra: Partial<FailedLookRun>) => labels.locationFailureCopy(failureOf(extra));
    expect(failed({}).title).toBe(EN.failure.title);
    expect(failed({}).description).toBe(`${describeLocationFailure("TIMEOUT")} Not charged: the credits taken were refunded.`);
    expect(failed({ refunded: false }).description).toBe(
      `${describeLocationFailure("TIMEOUT")} A refund of ${COST} credits is pending and is retried automatically.`,
    );
    expect(failed({ creditsCharged: 0, errorCode: "CREDITS_FAILED" }).description).toBe(
      `${describeLocationFailure("CREDITS_FAILED")} You weren't charged.`,
    );
  });

  it("toasts what an extraction or an edit did", () => {
    const ok = { status: "ok" as const, outcome: "extracted" as const, replayed: false };
    expect(labels.extractOutcomeMessage({ ...ok, summary: null })).toBe(EN.outcome.extracted);
    expect(labels.extractOutcomeMessage({ ...ok, summary: { newLocations: 2, mappedScenes: 5, unplacedScenes: 1, keptScenes: 0 } })).toBe(
      `${EN.outcome.extracted} 1 scene couldn't be placed and is listed under Not mapped yet.`,
    );
    const edit = (outcome: Extract<LocationEditActionResult, { status: "ok" }>["outcome"], changed = true) =>
      labels.editOutcomeMessage({ status: "ok", outcome, changed });
    expect(edit("location_created")).toBe(EN.outcome.created);
    expect(edit("scene_moved")).toBe(EN.outcome.moved);
    expect(edit("locations_merged")).toBe(EN.outcome.merged);
    expect(edit("location_removed")).toBe(EN.outcome.removed);
    expect(edit("location_saved", false)).toBe(EN.outcome.unchanged);
  });
});

// ---------------------------------------------------------------- the form

describe("the location form", () => {
  const saved = (revision: number, extra: Partial<LocationFields> = {}): LocationSnapshot => ({
    revision,
    name: "Town archive",
    description: "A low stone room.",
    dayNotes: "",
    nightNotes: "",
    ...extra,
  });

  it("takes a newer saved location only while it has no unsaved edits, and ignores an older one", () => {
    const start = form.initialLocationForm(saved(2));
    expect(form.receiveSavedLocation(start, saved(1))).toBe(start);
    expect(form.receiveSavedLocation(start, saved(2))).toBe(start);
    expect(form.receiveSavedLocation(start, saved(3, { name: "Archive" })).base).toEqual(saved(3, { name: "Archive" }));

    const edited = form.editLocationField(start, "nightNotes", "Green lamps.");
    const received = form.receiveSavedLocation(edited, saved(3));
    expect(received.draft.nightNotes).toBe("Green lamps.");
    expect(received.seen).toBe(3);
    expect(form.locationChangedElsewhere(received, saved(3))).toBe(true);
    // Undone by hand: the newest saved location is taken.
    const undone = form.editLocationField(received, "nightNotes", "");
    expect(form.receiveSavedLocation(undone, saved(3, { dayNotes: "Bright." })).base.revision).toBe(3);
  });

  it("starts from what it saved: the next revision when the text changed, the same one otherwise", () => {
    const edited = form.editLocationField(form.initialLocationForm(saved(2)), "name", "Archive  ");
    const after = form.afterLocationSave(edited, edited.draft, true);
    expect(after.base.revision).toBe(3);
    expect(form.isLocationDirty(after)).toBe(false);
    // The page hasn't caught up yet (revision 2): ignored, no "changed elsewhere".
    expect(form.receiveSavedLocation(after, saved(2))).toBe(after);
    expect(form.locationChangedElsewhere(after, saved(2))).toBe(false);
    // It catches up with the text as the server saved it (trimmed): taken.
    expect(form.receiveSavedLocation(after, saved(3, { name: "Archive" })).draft.name).toBe("Archive");

    const unchanged = form.afterLocationSave(form.initialLocationForm(saved(2)), saved(2), false);
    expect(unchanged.base.revision).toBe(2);
  });
});

// ---------------------------------------------------------------- the run

describe("the extraction", () => {
  it("sends only its request id, the story and the version the page showed, then toasts and refreshes", async () => {
    spies.extractLocationsAction.mockResolvedValueOnce({ status: "ok", outcome: "extracted", replayed: false, summary: null });
    mountRun().extract();
    await settle();
    expect(spies.extractLocationsAction).toHaveBeenCalledWith({
      requestId: "00000000-0000-4000-8000-000000000001",
      storyId: STORY,
      baseStoryVersionId: VERSION,
    });
    expect(spies.toastSuccess).toHaveBeenCalledWith(EN.outcome.extracted);
    expect(spies.refresh).toHaveBeenCalled();
  });

  it("keeps the request id for a retry after a dropped connection, and takes a fresh one after an answer", async () => {
    const run = mountRun();
    spies.extractLocationsAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    run.extract();
    await settle();
    expect(spies.toastError).toHaveBeenCalledWith(EN.connectionError);

    spies.extractLocationsAction.mockResolvedValueOnce({ status: "error", code: "NOTHING_TO_EXTRACT", message: "The server's message.", retryable: false });
    run.extract();
    await settle();
    spies.extractLocationsAction.mockResolvedValueOnce({ status: "ok", outcome: "extracted", replayed: true, summary: null });
    run.extract();
    await settle();

    const ids = spies.extractLocationsAction.mock.calls.map(([input]) => (input as { requestId: string }).requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    // A refusal while the dialog was closed is still told.
    expect(spies.toastError).toHaveBeenCalledWith("The server's message.");
  });

  it("doesn't start a second extraction while one runs in this tab", async () => {
    hooks.pending = new Set([0]);
    const run = mountRun();
    expect(run.extracting).toBe(true);
    run.extract();
    await settle();
    expect(spies.extractLocationsAction).not.toHaveBeenCalled();
  });
});

describe("free location edits", () => {
  it("toast what changed and refresh the page, one key at a time", async () => {
    spies.moveSceneAction.mockResolvedValueOnce({ status: "ok", outcome: "scene_moved", changed: true });
    const result = await mountRun().edit("move:1", () => spies.moveSceneAction());
    expect(result).toEqual({ status: "ok", outcome: "scene_moved", changed: true });
    expect(spies.toastSuccess).toHaveBeenCalledWith(EN.outcome.moved);
    expect(spies.refresh).toHaveBeenCalled();
  });

  it("show the server's refusal and refresh (a stale page), or the connection's message, resolving null", async () => {
    spies.updateLocationAction.mockResolvedValueOnce({ status: "error", code: "LOCATION_CHANGED", message: "Changed.", retryable: false });
    expect((await mountRun().edit("save:a", () => spies.updateLocationAction()))?.status).toBe("error");
    expect(spies.toastError).toHaveBeenCalledWith("Changed.");
    expect(spies.refresh).toHaveBeenCalled();

    spies.updateLocationAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await mountRun().edit("save:a", () => spies.updateLocationAction(), EN.card.saveConnectionError)).toBeNull();
    expect(spies.toastError).toHaveBeenLastCalledWith(EN.card.saveConnectionError);
  });
});

// ---------------------------------------------------------------- the section

describe("the Characters & locations section", () => {
  it("has a heading and two subsections — Characters, then Locations — with unique ids", () => {
    const html = render(section(populated()));
    expect(html).toContain('<h2 id="character-references-heading">Characters & locations</h2>');
    expect(html).toContain('<h3 id="character-references-cast-heading">Characters</h3>');
    expect(html).toContain('<h3 id="character-references-locations-heading" tabindex="-1">Locations</h3>');
    expect(html.indexOf("character-references-cast-heading")).toBeLessThan(html.indexOf("character-references-locations-heading"));
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("without locations (a caller that passes none) has no Locations subsection and no extraction notice", () => {
    const html = render(createElement(CharacterReferences, { ...(section(null).props as SectionProps), locations: undefined }));
    expect(html).toContain("Characters & locations");
    expect(html).not.toContain("character-references-locations-heading");
    expect(html).not.toContain('role="status" aria-live="polite"></p>');
  });

  it("says when the locations couldn't be read, offering nothing, and keeps the cast", () => {
    const html = render(section(null));
    const part = locationsPart(html);
    expect(part).toContain(EN.unreadable);
    expect(part).not.toContain(EN.extract);
    expect(html).toContain(">Mara</h3>");
  });

  it("states the extraction's price on its button and in its dialog, with the scenes it would map", () => {
    const part = locationsPart(render(section(populated())));
    expect(part).toContain(`Extract again<span> · ${COST} credits</span>`);
    expect(part).toContain(`<h2 data-slot="dialog-title">${EN.dialog.againTitle}</h2>`);
    expect(part).toContain("<li>2 scenes have no location yet.</li>");
    expect(part).toContain(`Cost: <span>${COST} credits</span> · You have <span>100 credits</span>`);
    expect(part).toContain(`Extract again · ${COST} credits</button>`);
    expect(locationsPart(render(section(dataOf([], [SCENES[4]]))))).toContain(`Extract locations<span> · ${COST} credits</span>`);
  });

  it("ends the dialog with the server's top-up path when the balance is below the cost", () => {
    const part = locationsPart(render(section(populated(), { balance: COST - 1, creditPath: { kind: "unavailable" } })));
    expect(part).toContain("Not enough credits");
    expect(part).toContain(`This costs ${COST} credits and you have ${COST - 1} credits. More credits can't be added right now; your saved work stays available.`);
    const submit = tagsWith(part, "button", `Extract again · ${COST} credits</button>`).at(-1)!;
    expect(isDisabled(submit)).toBe(true);
  });

  it.each([
    ["no scripts", dataOf([], []), EN.gate.noScenes],
    ["every scene mapped", dataOf([ARCHIVE], [SCENES[0]]), EN.gate.allMapped],
    [
      "the location limit",
      dataOf(
        Array.from({ length: VISUAL_BIBLE_LOCATION_LIMITS.perStory }, (_, index) => locationOf(`00000000-0000-4000-8000-0000000009${String(index).padStart(2, "0")}`, `Place ${index}`)),
        [SCENES[4]],
      ),
      `This story has ${VISUAL_BIBLE_LOCATION_LIMITS.perStory} locations, the most allowed. Merge or remove some to extract again.`,
    ],
    ["an extraction elsewhere", populated({ processing: { runId: LOC_RUN, kind: "locations", startedAt: "2026-10-13T11:59:00.000Z" } }), EN.gate.processing],
    ["a look draft elsewhere", populated({ processing: { runId: LOC_RUN, kind: "cast_looks", startedAt: "2026-10-13T11:59:00.000Z" } }), EN.gate.looksProcessing],
  ])("disables the extraction with its reason: %s", (_name, data, reason) => {
    const part = locationsPart(render(section(data)));
    const trigger = tagsWith(part, "button", data.locations.length > 0 ? "Extract again<span>" : "Extract locations<span>")[0];
    expect(isDisabled(trigger)).toBe(true);
    expect(trigger).toContain('aria-describedby="location-extract-blocked"');
    expect(part).toContain(`<p id="location-extract-blocked">${reason}</p>`);
  });

  it("disables the extraction with the page's reason (no AI provider, a story running)", () => {
    const part = locationsPart(render(section(populated(), {}, { blockedReason: EN.gate.aiUnavailable })));
    expect(part).toContain(`<p id="location-extract-blocked">${EN.gate.aiUnavailable}</p>`);
  });

  it("lists every current scene once, linked to its episode, with a labelled Move to… select", () => {
    const part = locationsPart(render(section(populated())));
    for (const scene of SCENES) {
      const id = `location-move-${scene.episodeVersionId}-${scene.sceneNumber}`;
      expect(part.match(new RegExp(`<button type="button" role="combobox" id="${id}"`, "g")), id).toHaveLength(1);
      expect(part).toContain(`<label data-slot="label" for="${id}">Move Episode ${scene.episodeNumber} · Scene ${scene.sceneNumber} to</label>`);
    }
    expect(part).toContain(`<a href="/dashboard/stories/${STORY}/episodes/2">Episode 2 · Scene 2</a>`);
    // Every text field has its label.
    for (const match of part.matchAll(/<(?:input|textarea)[^>]* id="([^"]+)"/g)) expect(part, match[1]).toContain(`for="${match[1]}"`);
  });

  it("badges a carried scene and shows a scene based on an earlier script with that script's text, never as current", () => {
    const part = locationsPart(render(section(populated())));
    expect(part).toContain(`Episode 1 · Scene 2</a><span> · Harbor quay · Night</span></p><span data-slot="badge" data-variant="outline"><svg`);
    expect(part).toContain(EN.scene.carried);
    const earlier = part.slice(part.indexOf(EN.card.earlierTitle));
    expect(earlier).toContain("Episode 2 · Scene 1</a><span> · Town archive (old) · Day</span>");
    expect(earlier).toContain(EN.scene.outdated);
    // Its current mapping doesn't exist: it isn't among the archive's current scenes.
    const current = part.slice(part.indexOf('aria-label="Scenes at Town archive"'), part.indexOf(EN.card.earlierTitle));
    expect(current).not.toContain("Episode 2 · Scene 1");
  });

  it("lists not-mapped scenes plainly whatever their status says (their location may be gone), and No location without that choice", () => {
    // A scene whose location vanished between the reads: listed as not mapped by the read, shown plainly here.
    const dangling: StoryLocations = { ...populated(), notMapped: [...populated().notMapped, { ...SCENES[1], status: "carried", sceneNumber: 9 }] };
    const part = locationsPart(render(section(dangling)));
    const notMapped = part.slice(part.indexOf('id="locations-not-mapped-heading"'), part.indexOf('id="locations-no-location-heading"'));
    expect(notMapped).toContain("Episode 1 · Scene 9");
    expect(notMapped).not.toContain(EN.scene.carried);
    expect(notMapped).toContain(`data-value="${LOC_B}"`);
    const noLocation = part.slice(part.indexOf('id="locations-no-location-heading"'));
    expect(noLocation).toContain("Episode 1 · Scene 3");
    expect(noLocation).not.toContain(`data-value="${labels.NO_LOCATION_VALUE}"`);
  });

  it("confirms Merge into… and Remove in dialogs that say what happens to the scenes", () => {
    const part = locationsPart(render(section(populated())));
    expect(part).toContain(`<h2 data-slot="dialog-title">Merge Town archive into another location?</h2>`);
    expect(part).toContain(`<label data-slot="label" for="location-${LOC_A}-merge-target">Merge into</label>`);
    expect(part).toContain(`<h2 data-slot="dialog-title">Remove Town archive?</h2>`);
    expect(part).toContain(EN.card.removeDialog.description);
    // Their triggers name the location for screen readers, after the visible label.
    expect(part).toContain("Merge into…<span> (merge Town archive into another location)</span>");
    expect(part).toContain("Remove<span> Town archive</span>");
  });

  it("quotes the location's name once in the Chinese Merge and Remove dialogs", () => {
    const part = locationsPart(render(section(populated(), { i18n: ZH_APP }), "zh-CN"));
    expect(part).toContain(`<h2 data-slot="dialog-title">将「Town archive」合并到另一个场景？</h2>`);
    expect(part).toContain("它的场次会移到你选择的场景，「Town archive」会被删除。");
    expect(part).toContain(`<h2 data-slot="dialog-title">删除「Town archive」？</h2>`);
    expect(part).toContain("（将「Town archive」合并到另一个场景）");
    expect(part).not.toContain("「「");
  });

  it("disables Add location at the story's limit, saying why", () => {
    const many = Array.from({ length: VISUAL_BIBLE_LOCATION_LIMITS.perStory }, (_, index) =>
      locationOf(`00000000-0000-4000-8000-0000000009${String(index).padStart(2, "0")}`, `Place ${index}`),
    );
    const part = locationsPart(render(section(dataOf(many, []))));
    const add = tagsWith(part, "button", EN.add.submit).at(-1)!;
    expect(isDisabled(add)).toBe(true);
    expect(add).toContain('aria-describedby="location-add-limit"');
    expect(part).toContain(`<p id="location-add-limit">This story has ${VISUAL_BIBLE_LOCATION_LIMITS.perStory} locations, the most allowed. Merge or remove one to add another.</p>`);
  });

  it("shows how the last extraction ended, honestly, unless one is running", () => {
    expect(locationsPart(render(section(populated({ lastFailure: failureOf({ refunded: false }) }))))).toContain(
      `A refund of ${COST} credits is pending and is retried automatically.`,
    );
    const running = populated({ lastFailure: failureOf(), processing: { runId: LOC_RUN, kind: "locations", startedAt: "2026-10-13T11:59:00.000Z" } });
    expect(locationsPart(render(section(running)))).not.toContain(EN.failure.title);
  });
});

describe("one AI draft at a time: the cast and the locations", () => {
  const LOOK_PENDING = 2;
  const EXTRACTION_PENDING = 0;

  it("an extraction elsewhere: the cast's drafts wait with its reason, the Locations subsection says it runs", () => {
    const html = render(section(populated({ processing: { runId: LOC_RUN, kind: "locations", startedAt: "2026-10-13T11:59:00.000Z" } })));
    const cast = charactersPart(html);
    const draftAll = tagsWith(cast, "button", "Draft looks for all 2 characters")[0];
    expect(isDisabled(draftAll)).toBe(true);
    expect(cast).toContain(EN.busy.looks);
    // The looks' own notices don't claim a look is being drafted.
    expect(cast).not.toContain("Drafting a character's look");
    expect(locationsPart(html)).toContain(`<p>${EN.processing.title}</p>`);
  });

  it("a locations run the looks read reports is never shown as a look's run or failure", () => {
    const drafts = draftsOf({
      processing: { runId: LOC_RUN, kind: "locations", targetNameKey: null, startedAt: "2026-10-13T11:59:00.000Z" },
      lastFailure: failureOf(),
    });
    const cast = charactersPart(render(section(populated(), {}, { drafts })));
    expect(cast).not.toContain("Drafting a character's look");
    expect(cast).not.toContain("The last AI draft of a character's look didn't finish");
  });

  it("a look draft running in this tab: location changes wait with a reason, and the extraction too", () => {
    hooks.pending = new Set([LOOK_PENDING]);
    const part = locationsPart(render(section(populated())));
    expect(part).toContain(`<p id="location-busy">${EN.busy.here}</p>`);
    expect(part).toContain(`<p id="location-extract-blocked">${EN.gate.runningHere}</p>`);
    for (const label of [EN.card.save, `${EN.card.merge}<span>`, `${EN.card.remove}<span>`]) {
      const button = tagsWith(part, "button", label)[0];
      expect(isDisabled(button), label).toBe(true);
    }
    expect(part).toMatch(/<div data-slot="select" data-disabled=""><button type="button" role="combobox" id="location-move-[^"]+" aria-describedby="location-busy"/);
  });

  it("an extraction running in this tab: the cast says its buttons wait, its drafts are blocked, location changes wait", () => {
    hooks.pending = new Set([EXTRACTION_PENDING]);
    const html = render(section(populated()));
    const cast = charactersPart(html);
    expect(cast).toContain(`<p role="status" aria-live="polite">${EN.busy.cast}</p>`);
    expect(isDisabled(tagsWith(cast, "button", "Draft looks for all 2 characters")[0])).toBe(true);
    const part = locationsPart(html);
    expect(part).toContain(`<p>${EN.runningTitle}</p><p id="location-busy">${EN.busy.here}</p>`);
    expect(part).toContain(`${EN.extracting}</button>`);
    expect(isDisabled(tagsWith(part, "button", EN.card.save)[0])).toBe(true);
  });

  it("keeps the polite statuses in the accessibility tree when they're empty", () => {
    const cast = charactersPart(render(section(populated())));
    expect(cast).toContain('<p role="status" aria-live="polite"></p>');
    expect(locationsPart(render(section(populated())))).toContain('<div role="status" aria-live="polite"></div>');
  });
});

describe("in Chinese", () => {
  it("renders the section and its Locations without English copy", () => {
    const html = render(section(populated({ lastFailure: failureOf() }), { i18n: ZH_APP }), "zh-CN");
    const text = visibleText(html);
    expect(text).toContain("角色与场景");
    expect(text).toContain(ZH.title);
    expect(text).toContain(ZH.scene.carried);
    expect(text).toContain(ZH.scene.outdated);
    const fixtures = [
      "Mara",
      "Jonah",
      "Tall, grey eyes",
      ARCHIVE.name,
      ARCHIVE.description,
      QUAY.name,
      ...SCENES.flatMap((scene) => [scene.location, scene.earlier?.location ?? ""]).filter(Boolean),
      describeLocationFailure("TIMEOUT"),
    ];
    expect(englishLeaks(text, fixtures)).toEqual([]);
  });

  it("a section rendered on its own keeps working with LocationSection's own provider", () => {
    const html = render(
      createElement(
        LocationRunProvider,
        {
          storyId: STORY,
          baseStoryVersionId: VERSION,
          balance: 100,
          creditPath: { kind: "upgrade" },
          cost: COST,
          blockedReason: null,
          processing: null,
        } as Parameters<typeof LocationRunProvider>[0],
        createElement(Fragment, null, createElement(LocationSection, { data: populated(), poll: false })),
      ),
      "zh-CN",
    );
    expect(visibleText(html)).toContain(ZH.extractAgain);
  });
});
