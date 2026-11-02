import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The shot card's behaviour between renders, which a single server render
 * can't show by itself: the direction form taking a newer saved revision
 * (also once edits made meanwhile were undone by hand), and keyboard focus
 * leaving a card that a removal takes away. React is the real one, except
 * that the shot form's state can start where a browser session would have
 * left it, and transitions run here (server rendering can't start them), so
 * a captured click runs its action to the end.
 */

const hooks = vi.hoisted(() => ({
  /** The direction form's state as an earlier render left it (null: React's own initial state). */
  staleForm: null as unknown,
  transitions: [] as Promise<unknown>[],
  buttons: [] as Record<string, unknown>[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const isShotForm = (value: unknown) => value !== null && typeof value === "object" && "base" in value && "draft" in value && "seen" in value;
  return {
    ...actual,
    useState: (initial: unknown) =>
      actual.useState(() => {
        const value = typeof initial === "function" ? (initial as () => unknown)() : initial;
        return isShotForm(value) && hooks.staleForm !== null ? hooks.staleForm : value;
      }),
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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

const { VideoShots } = await import("@/components/media/video-shots");
const { initialShotForm, editShot, receiveShot } = await import("@/components/media/shot-form");
const { removeShotAction } = await import("@/lib/media/actions");
const { toast } = await import("sonner");
const { sampleEpisodeScript } = await import("@/tests/support/fake-ai");

type ShotsProps = Parameters<typeof VideoShots>[0];
type ShotMediaEntry = NonNullable<ShotsProps["shots"]>[number];

const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT1 = "00000000-0000-4000-8000-0000000005a1";
const SHOT2 = "00000000-0000-4000-8000-0000000005b2";

function shotEntry(shot: Partial<ShotMediaEntry["shot"]> = {}): ShotMediaEntry {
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
      revision: 1,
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
  };
}

function render(shots: ShotMediaEntry[], extra: Partial<ShotsProps> = {}): string {
  return renderToStaticMarkup(
    createElement(VideoShots, {
      ...extra,
      storyId: STORY,
      shown: { id: VERSION, versionNumber: 2, kind: "episode" },
      pin: { id: VERSION, versionNumber: 2 },
      script: sampleEpisodeScript(3),
      shots,
      characterMedia: [],
      imageProvider: "gemini",
      videoProvider: "kling",
      balance: 1000,
      creditPath: { kind: "upgrade" },
    }),
  ).replace(/&#x27;/g, "'");
}

/** A stand-in for the page's document: the elements a removal may focus, by selector. */
function fakeDocument(present: readonly string[]) {
  const doc = {
    activeElement: null as unknown,
    queried: [] as string[],
    querySelector(selector: string) {
      doc.queried.push(selector);
      if (!present.includes(selector)) return null;
      const element = {
        selector,
        focus() {
          doc.activeElement = element;
        },
      };
      return element;
    },
  };
  return doc;
}

const removeButtons = () => hooks.buttons.filter((props) => props["data-shot-focus"] === "remove");

beforeEach(() => {
  vi.clearAllMocks();
  hooks.staleForm = null;
  hooks.transitions = [];
  hooks.buttons = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the shot direction form across renders", () => {
  it("shows the newer saved direction once edits made meanwhile were undone — and starts from its revision", () => {
    // Revision 1 was shown, edited, revision 2 arrived (another tab: 8 s, silent), then the edit was undone by hand.
    const rev1 = { revision: 1, prompt: "Wide shot of the archive.", durationSeconds: 5, audioMode: "native" as const, locationId: null };
    const rev2 = { revision: 2, prompt: "Slow push-in on the ledger.", durationSeconds: 8, audioMode: "off" as const, locationId: null };
    let form = editShot(initialShotForm(rev1), { prompt: "Wide shot of the archive, at night." });
    form = receiveShot(form, rev2);
    hooks.staleForm = editShot(form, { prompt: rev1.prompt });

    const html = render([shotEntry({ revision: 2, prompt: rev2.prompt, durationSeconds: 8, audioMode: "off" })]);

    expect(html).toContain('name="shotRevision" value="2"');
    expect(html).toContain(">Slow push-in on the ledger.</textarea>");
    expect(html).toContain("8 s · Silent");
    expect(html).not.toContain("This shot was changed somewhere else");
    expect(html).not.toContain('name="shotRevision" value="1"');
  });

  it("keeps unsaved edits and their revision when a newer direction arrives, and says so", () => {
    const rev1 = { revision: 1, prompt: "Wide shot of the archive.", durationSeconds: 5, audioMode: "native" as const, locationId: null };
    hooks.staleForm = editShot(initialShotForm(rev1), { prompt: "Wide shot of the archive, at night." });

    const html = render([shotEntry({ revision: 2, prompt: "Slow push-in on the ledger.", durationSeconds: 8, audioMode: "off" })]);

    expect(html).toContain('name="shotRevision" value="1"');
    expect(html).toContain(">Wide shot of the archive, at night.</textarea>");
    expect(html).toContain("This shot was changed somewhere else");
  });
});

describe("keyboard focus after Remove shot", () => {
  it("moves to the next shot of the scene before the removed card goes away", async () => {
    vi.mocked(removeShotAction).mockResolvedValue({ status: "ok", message: "Shot removed." });
    render([shotEntry(), shotEntry({ id: SHOT2, position: 1 })]);
    const next = `[data-shot-id="${SHOT2}"] [data-shot-focus="heading"]`;
    const doc = fakeDocument([next, '[data-shots-focus="add-shot"]', '[data-shots-focus="section"]']);
    vi.stubGlobal("document", doc);

    expect(removeButtons()).toHaveLength(2);
    (removeButtons()[0].onClick as () => void)();
    await Promise.all(hooks.transitions);

    expect(removeShotAction).toHaveBeenCalledWith({ shotId: SHOT1 });
    expect(doc.activeElement).toMatchObject({ selector: next });
    expect(toast.success).toHaveBeenCalledWith("Shot removed.");
  });

  it("moves to the previous shot, else the add-shot form, else the section heading", async () => {
    vi.mocked(removeShotAction).mockResolvedValue({ status: "ok", message: "Shot removed." });
    render([shotEntry(), shotEntry({ id: SHOT2, position: 1 })]);
    const previous = `[data-shot-id="${SHOT1}"] [data-shot-focus="heading"]`;
    let doc = fakeDocument([previous, '[data-shots-focus="add-shot"]']);
    vi.stubGlobal("document", doc);
    (removeButtons()[1].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(doc.activeElement).toMatchObject({ selector: previous });

    hooks.buttons = [];
    hooks.transitions = [];
    render([shotEntry()]);
    doc = fakeDocument(['[data-shots-focus="add-shot"]', '[data-shots-focus="section"]']);
    vi.stubGlobal("document", doc);
    (removeButtons()[0].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(doc.activeElement).toMatchObject({ selector: '[data-shots-focus="add-shot"]' });

    hooks.buttons = [];
    hooks.transitions = [];
    render([shotEntry()]);
    doc = fakeDocument(['[data-shots-focus="section"]']);
    vi.stubGlobal("document", doc);
    (removeButtons()[0].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(doc.activeElement).toMatchObject({ selector: '[data-shots-focus="section"]' });
  });

  it("stays in the card when the removal is refused (the card stays)", async () => {
    vi.mocked(removeShotAction).mockResolvedValue({ status: "error", message: "This shot can't be removed.", retryable: false });
    render([shotEntry(), shotEntry({ id: SHOT2, position: 1 })]);
    const doc = fakeDocument([`[data-shot-id="${SHOT2}"] [data-shot-focus="heading"]`, '[data-shots-focus="section"]']);
    vi.stubGlobal("document", doc);
    (removeButtons()[0].onClick as () => void)();
    await Promise.all(hooks.transitions);
    expect(doc.queried).toEqual([]);
    expect(doc.activeElement).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("This shot can't be removed.");
  });
});

describe("a shot's location (R-15 phase 4)", () => {
  const HALL = "00000000-0000-4000-8000-0000000002a1";
  const OFFICE = "00000000-0000-4000-8000-0000000002a2";
  const locations = {
    locations: [
      { id: HALL, name: "Banquet hall", hasReference: true },
      { id: OFFICE, name: "Harbor office", hasReference: false },
    ],
    // Scene 1 is mapped to the office on the story page.
    sceneLocations: { 1: OFFICE },
  };

  it("shows the shot's location and offers it in the direction form, and preselects a new shot's from its scene", () => {
    const html = render([shotEntry({ locationId: HALL })], { locations });
    expect(html).toContain("Location: Banquet hall — its approved reference image guides the keyframe.");
    // One select per form (the card's and the new shot's), each with "No location" and the story's locations.
    expect(html.match(/name="locationId"/g)).toHaveLength(2);
    expect(html).toContain('<option value="">No location</option>');
    expect(html).toMatch(/<option value="00000000-0000-4000-8000-0000000002a1" selected="">Banquet hall<\/option>/);
    // The add-shot form starts from scene 1's location.
    expect(html).toMatch(/<option value="00000000-0000-4000-8000-0000000002a2" selected="">Harbor office<\/option>/);
    expect(html).toContain("Chosen from the scene's location on the story page.");
  });

  it("says when the keyframe can use the description only", () => {
    expect(render([shotEntry({ locationId: OFFICE })], { locations })).toContain(
      "Location: Harbor office — no approved reference image yet — the keyframe uses its description.",
    );
  });

  it("has no location field when the story has no locations or they couldn't be read (a save then keeps the shot's)", () => {
    for (const extra of [{}, { locations: null }, { locations: { locations: [], sceneLocations: {} } }]) {
      const html = render([shotEntry({ locationId: HALL })], extra);
      expect(html).not.toContain('name="locationId"');
      expect(html).not.toContain("Location:");
    }
  });
});
