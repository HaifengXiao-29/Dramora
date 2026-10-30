import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseLocationExtraction } from "@/lib/ai/schemas/visual-bible";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import { normalizeLocation as digestNormalizeLocation } from "@/lib/visual-bible/digest";
import {
  groupLocationScenes,
  isUnmappedScene,
  locationSceneStatuses,
  locationsMaxNew,
  normalizeLocation,
  planLocationCarry,
  planLocationExtraction,
  summarizeLocationScenes,
  type EpisodeLocationInput,
  type LocationSceneRow,
  type MappedVersion,
  type ScriptScene,
} from "@/lib/visual-bible/locations";
import type { StoryLocation } from "@/lib/visual-bible/types";

/**
 * The pure location rules (lib/visual-bible/locations.ts, R-15 phase 2): the
 * one normalization of location text, carry-over (S-11), the scene statuses
 * (S-2) and the mapping of a validated extraction back to scenes and ids.
 */

const V_OLD = "11111111-1111-4111-8111-111111111111";
const V_NEW = "22222222-2222-4222-8222-222222222222";
const V_OTHER = "33333333-3333-4333-8333-333333333333";
const HALL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STUDY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const scene = (number: number, location: string, timeOfDay = "night"): ScriptScene => ({ number, location, timeOfDay });

const row = (episodeVersionId: string, sceneNumber: number, fields: Partial<LocationSceneRow> = {}): LocationSceneRow => ({
  episodeVersionId,
  sceneNumber,
  sourceLocation: "苏家宴会厅",
  sourceTimeOfDay: "night",
  locationId: HALL,
  assignedBy: "ai",
  ...fields,
});

const version = (episodeVersionId: string, scenes: ScriptScene[], rows: LocationSceneRow[] = []): MappedVersion => ({
  episodeVersionId,
  scenes,
  rows,
});

describe("normalizeLocation: the one normalization of location text", () => {
  it.each([
    ["full-width letters", "ＴＯＷＮ ＡＲＣＨＩＶＥ", "town archive"],
    ["the ideographic space U+3000", "苏家别墅　客厅", "苏家别墅 客厅"],
    ["a no-break space", "Town Archive", "town archive"],
    ["tabs and line breaks", "\tTown\t\tArchive\n", "town archive"],
    ["mixed case", "tOWn ArCHive", "town archive"],
    ["runs of spaces, trimmed", "   苏家  宴会厅   ", "苏家 宴会厅"],
    ["full-width punctuation and digits", "２号仓库（夜）", "2号仓库(夜)"],
  ])("folds %s", (_name, text, expected) => {
    expect(normalizeLocation(text)).toBe(expected);
  });

  it("keeps different places different (no fuzzy matching)", () => {
    expect(normalizeLocation("宴会厅")).not.toBe(normalizeLocation("苏家宴会厅"));
    expect(normalizeLocation("苏家别墅·书房")).not.toBe(normalizeLocation("苏家别墅·客厅"));
  });

  it("is the same function the digest exports (one normalization)", () => {
    expect(digestNormalizeLocation).toBe(normalizeLocation);
    const source = readFileSync("lib/visual-bible/digest.ts", "utf8");
    expect(source).not.toMatch(/function normalizeLocation/);
  });
});

describe("locationsMaxNew", () => {
  it("is newPerRun, never more than the story's cap leaves, 0 at the cap", () => {
    expect(locationsMaxNew(0)).toBe(VISUAL_BIBLE_LOCATION_LIMITS.newPerRun);
    expect(locationsMaxNew(20)).toBe(20);
    expect(locationsMaxNew(25)).toBe(15);
    expect(locationsMaxNew(39)).toBe(1);
    expect(locationsMaxNew(40)).toBe(0);
    expect(locationsMaxNew(45)).toBe(0);
  });
});

describe("planLocationCarry (S-11)", () => {
  const previous = {
    episodeVersionId: V_OLD,
    rows: [
      row(V_OLD, 1, { sourceLocation: "苏家宴会厅", sourceTimeOfDay: "night", locationId: HALL, assignedBy: "ai" }),
      row(V_OLD, 2, { sourceLocation: "苏家别墅·书房", sourceTimeOfDay: "day", locationId: STUDY, assignedBy: "user" }),
      row(V_OLD, 3, { sourceLocation: "Town  Archive", sourceTimeOfDay: "dusk", locationId: STUDY, assignedBy: "carried" }),
    ],
  };

  it("keeps a mapping when the newer version's scene has the same number, location text and time of day — with the NEW snapshot", () => {
    const current = version(V_NEW, [scene(1, "苏家宴会厅", "night"), scene(2, "苏家别墅·书房", "day"), scene(3, " town archive ", "dusk")]);
    expect(planLocationCarry(previous, current)).toEqual([
      { episodeVersionId: V_NEW, sceneNumber: 1, sourceLocation: "苏家宴会厅", sourceTimeOfDay: "night", locationId: HALL, assignedBy: "carried" },
      // Any writer's mapping with a location is carried: the user's too.
      { episodeVersionId: V_NEW, sceneNumber: 2, sourceLocation: "苏家别墅·书房", sourceTimeOfDay: "day", locationId: STUDY, assignedBy: "carried" },
      // Normalized text matches; the snapshot is the new scene's text exactly (the table's guard compares it).
      { episodeVersionId: V_NEW, sceneNumber: 3, sourceLocation: " town archive ", sourceTimeOfDay: "dusk", locationId: STUDY, assignedBy: "carried" },
    ]);
  });

  it("matches only exactly (once normalized): another text, even a near one, is not carried", () => {
    const current = version(V_NEW, [scene(1, "宴会厅", "night"), scene(2, "苏家别墅·客厅", "day"), scene(3, "Town Archives", "dusk")]);
    expect(planLocationCarry(previous, current)).toEqual([]);
  });

  it("needs the same time of day", () => {
    const current = version(V_NEW, [scene(1, "苏家宴会厅", "day"), scene(2, "苏家别墅·书房", "night"), scene(3, "Town Archive", "dawn")]);
    expect(planLocationCarry(previous, current)).toEqual([]);
  });

  it("needs the same scene number: a renumbered scene is not carried", () => {
    const current = version(V_NEW, [scene(1, "苏家别墅·书房", "day"), scene(2, "苏家宴会厅", "night")]);
    expect(planLocationCarry(previous, current)).toEqual([]);
  });

  it("never carries a \"No location\" mapping (no location to keep)", () => {
    const noLocation = { episodeVersionId: V_OLD, rows: [row(V_OLD, 1, { locationId: null, assignedBy: "user" })] };
    expect(planLocationCarry(noLocation, version(V_NEW, [scene(1, "苏家宴会厅")]))).toEqual([]);
  });

  it("never overwrites: a scene the newer version already maps keeps its mapping", () => {
    const current = version(V_NEW, [scene(1, "苏家宴会厅"), scene(2, "苏家别墅·书房", "day")], [row(V_NEW, 1, { locationId: STUDY, assignedBy: "user" })]);
    expect(planLocationCarry(previous, current).map((carried) => carried.sceneNumber)).toEqual([2]);
    // A "No location" row of the newer version is a mapping too.
    const none = version(V_NEW, [scene(1, "苏家宴会厅")], [row(V_NEW, 1, { locationId: null, assignedBy: "user" })]);
    expect(planLocationCarry(previous, none)).toEqual([]);
  });

  it("reads only the given previous version's rows (and the current version's own)", () => {
    const mixed = {
      episodeVersionId: V_OLD,
      rows: [row(V_OTHER, 1, { locationId: STUDY }), row(V_OLD, 2, { sourceLocation: "苏家别墅·书房", sourceTimeOfDay: "day", locationId: STUDY })],
    };
    const current = version(V_NEW, [scene(1, "苏家宴会厅"), scene(2, "苏家别墅·书房", "day")], [row(V_OTHER, 2, { locationId: HALL })]);
    expect(planLocationCarry(mixed, current)).toEqual([
      expect.objectContaining({ sceneNumber: 2, locationId: STUDY, episodeVersionId: V_NEW }),
    ]);
  });

  it("carries nothing without a previous version, or from a version to itself", () => {
    const current = version(V_NEW, [scene(1, "苏家宴会厅")]);
    expect(planLocationCarry(null, current)).toEqual([]);
    expect(planLocationCarry({ episodeVersionId: V_NEW, rows: [row(V_NEW, 1)] }, current)).toEqual([]);
  });

  it("is deterministic and in scene order, whatever order the scenes and rows come in", () => {
    const current = version(V_NEW, [scene(3, "Town Archive", "dusk"), scene(1, "苏家宴会厅"), scene(2, "苏家别墅·书房", "day")]);
    const reversed = { ...previous, rows: [...previous.rows].reverse() };
    const planned = planLocationCarry(previous, current);
    expect(planned.map((carried) => carried.sceneNumber)).toEqual([1, 2, 3]);
    expect(planLocationCarry(reversed, current)).toEqual(planned);
  });
});

describe("locationSceneStatuses (S-2)", () => {
  const episode = (fields: Partial<EpisodeLocationInput> = {}): EpisodeLocationInput => ({
    episodeId: "ep-1",
    episodeNumber: 1,
    current: version(V_NEW, [
      scene(1, "苏家宴会厅"),
      scene(2, "苏家别墅·书房", "day"),
      scene(3, "码头"),
      scene(4, "天台", "dusk"),
      scene(5, "街道", "day"),
    ]),
    earlier: null,
    ...fields,
  });

  it("tells mapped, carried, no location, outdated and not mapped apart", () => {
    const input = episode({
      current: version(
        V_NEW,
        [scene(1, "苏家宴会厅"), scene(2, "苏家别墅·书房", "day"), scene(3, "码头"), scene(4, "天台", "dusk"), scene(5, "街道", "day")],
        [
          row(V_NEW, 1, { assignedBy: "ai", locationId: HALL, sourceLocation: "苏家宴会厅" }),
          row(V_NEW, 2, { assignedBy: "carried", locationId: STUDY, sourceLocation: "苏家别墅·书房", sourceTimeOfDay: "day" }),
          row(V_NEW, 3, { assignedBy: "user", locationId: null, sourceLocation: "码头" }),
        ],
      ),
      earlier: {
        episodeVersionId: V_OLD,
        rows: [row(V_OLD, 4, { sourceLocation: "旧天台", sourceTimeOfDay: "night", locationId: HALL }), row(V_OLD, 1, { locationId: STUDY })],
      },
    });
    const scenes = locationSceneStatuses([input]);
    expect(scenes.map((entry) => [entry.sceneNumber, entry.status, entry.locationId])).toEqual([
      [1, "mapped", HALL],
      [2, "carried", STUDY],
      [3, "no_location", null],
      [4, "outdated", HALL],
      [5, "not_mapped", null],
    ]);
    // A current mapping wins over the earlier script's (scene 1 is HALL, not the earlier STUDY).
    expect(scenes[0].earlier).toBeNull();
    // Outdated: the current scene's own text, and the earlier snapshot for the page's "based on an earlier script".
    expect(scenes[3]).toEqual({
      episodeId: "ep-1",
      episodeNumber: 1,
      episodeVersionId: V_NEW,
      sceneNumber: 4,
      location: "天台",
      timeOfDay: "dusk",
      status: "outdated",
      locationId: HALL,
      earlier: { episodeVersionId: V_OLD, location: "旧天台", timeOfDay: "night" },
    });
  });

  it("maps a user's mapping and an extraction's alike as \"mapped\"", () => {
    const input = episode({ current: version(V_NEW, [scene(1, "苏家宴会厅")], [row(V_NEW, 1, { assignedBy: "user", locationId: STUDY })]) });
    expect(locationSceneStatuses([input]).map((entry) => entry.status)).toEqual(["mapped"]);
  });

  it("never treats an earlier \"No location\" as outdated, nor an earlier version's rows as current", () => {
    const input = episode({
      current: version(V_NEW, [scene(1, "苏家宴会厅"), scene(2, "码头")]),
      earlier: { episodeVersionId: V_OLD, rows: [row(V_OLD, 1, { locationId: null, assignedBy: "user" }), row(V_OLD, 2, { locationId: HALL })] },
    });
    const scenes = locationSceneStatuses([input]);
    expect(scenes.map((entry) => entry.status)).toEqual(["not_mapped", "outdated"]);
    // Outdated is never counted as current: it stays unmapped, and an extraction maps it.
    const summary = summarizeLocationScenes(scenes);
    expect(summary).toEqual({ scenes: 2, mapped: 0, carried: 0, noLocation: 0, outdated: 1, notMapped: 1, unmapped: 2 });
    expect(scenes.filter(isUnmappedScene)).toHaveLength(2);
  });

  it("ignores rows of other versions, and an \"earlier\" that is the current version itself", () => {
    const input = episode({
      current: version(V_NEW, [scene(1, "苏家宴会厅")], [row(V_OTHER, 1, { locationId: HALL })]),
      earlier: { episodeVersionId: V_NEW, rows: [row(V_NEW, 1, { locationId: HALL })] },
    });
    expect(locationSceneStatuses([input]).map((entry) => entry.status)).toEqual(["not_mapped"]);
    const otherRows = episode({
      current: version(V_NEW, [scene(1, "苏家宴会厅")]),
      earlier: { episodeVersionId: V_OLD, rows: [row(V_OTHER, 1, { locationId: HALL })] },
    });
    expect(locationSceneStatuses([otherRows]).map((entry) => entry.status)).toEqual(["not_mapped"]);
  });

  it("lists every scene of the current scripts once, by episode then scene number, ignoring rows for scenes it doesn't have", () => {
    const second = episode({
      episodeId: "ep-2",
      episodeNumber: 2,
      current: version(V_OTHER, [scene(2, "码头"), scene(1, "街道", "day")], [row(V_OTHER, 9, { locationId: HALL })]),
    });
    const first = episode({ current: version(V_NEW, [scene(1, "苏家宴会厅")]) });
    const scenes = locationSceneStatuses([second, first]);
    expect(scenes.map((entry) => `E${entry.episodeNumber}S${entry.sceneNumber}:${entry.status}`)).toEqual([
      "E1S1:not_mapped",
      "E2S1:not_mapped",
      "E2S2:not_mapped",
    ]);
  });

  it("summarizes for the Locations header: unmapped = outdated + not mapped", () => {
    const input = episode({
      current: version(
        V_NEW,
        [scene(1, "a"), scene(2, "b"), scene(3, "c"), scene(4, "d"), scene(5, "e")],
        [row(V_NEW, 1, { sourceLocation: "a" }), row(V_NEW, 2, { sourceLocation: "b", assignedBy: "carried" }), row(V_NEW, 3, { sourceLocation: "c", locationId: null, assignedBy: "user" })],
      ),
      earlier: { episodeVersionId: V_OLD, rows: [row(V_OLD, 4)] },
    });
    expect(summarizeLocationScenes(locationSceneStatuses([input]))).toEqual({
      scenes: 5,
      mapped: 1,
      carried: 1,
      noLocation: 1,
      outdated: 1,
      notMapped: 1,
      unmapped: 2,
    });
  });
});

describe("groupLocationScenes", () => {
  const location = (id: string, name: string): StoryLocation => ({
    id,
    name,
    description: "",
    dayNotes: "",
    nightNotes: "",
    origin: "extracted",
    revision: 1,
    createdAt: "2026-10-18T00:00:00Z",
    updatedAt: "2026-10-18T00:00:00Z",
  });

  it("puts each current scene in exactly one list: its location's card, earlier scenes, No location or not mapped", () => {
    const scenes = locationSceneStatuses([
      {
        episodeId: "ep-1",
        episodeNumber: 1,
        current: version(
          V_NEW,
          [scene(1, "a"), scene(2, "b"), scene(3, "c"), scene(4, "d"), scene(5, "e"), scene(6, "f")],
          [
            row(V_NEW, 1, { sourceLocation: "a", locationId: HALL }),
            row(V_NEW, 2, { sourceLocation: "b", locationId: STUDY, assignedBy: "carried" }),
            row(V_NEW, 3, { sourceLocation: "c", locationId: null, assignedBy: "user" }),
            // A location removed while the page read: listed as not mapped, so the scene stays reachable.
            row(V_NEW, 6, { sourceLocation: "f", locationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }),
          ],
        ),
        earlier: { episodeVersionId: V_OLD, rows: [row(V_OLD, 4, { locationId: HALL })] },
      },
    ]);
    const grouped = groupLocationScenes([location(HALL, "宴会厅"), location(STUDY, "书房")], scenes);
    expect(grouped.locations.map((card) => [card.name, card.scenes.map((entry) => entry.sceneNumber), card.earlierScenes.map((entry) => entry.sceneNumber)])).toEqual([
      ["宴会厅", [1], [4]],
      ["书房", [2], []],
    ]);
    expect(grouped.noLocation.map((entry) => entry.sceneNumber)).toEqual([3]);
    expect(grouped.notMapped.map((entry) => entry.sceneNumber)).toEqual([5, 6]);
    const listed = [
      ...grouped.locations.flatMap((card) => [...card.scenes, ...card.earlierScenes]),
      ...grouped.noLocation,
      ...grouped.notMapped,
    ].map((entry) => entry.sceneNumber);
    expect(listed.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("planLocationExtraction", () => {
  type Ref = { episodeNumber: number; sceneNumber: number };
  const groups = [
    { number: 1, scenes: [{ episodeNumber: 1, sceneNumber: 1 }, { episodeNumber: 2, sceneNumber: 3 }] as Ref[] },
    { number: 2, scenes: [{ episodeNumber: 1, sceneNumber: 2 }] as Ref[] },
    { number: 3, scenes: [{ episodeNumber: 2, sceneNumber: 1 }] as Ref[] },
    { number: 4, scenes: [{ episodeNumber: 3, sceneNumber: 1 }] as Ref[] },
  ];
  const existing = [
    { number: 1, id: HALL, name: "苏家宴会厅" },
    { number: 2, id: STUDY, name: "苏家别墅·书房" },
  ];

  it("maps group numbers to their scenes and location numbers to ids; new locations by their index", () => {
    const parsed = parseLocationExtraction(
      {
        locations: [
          { existing: 2, name: "", description: "", dayNotes: "", nightNotes: "", groups: [3] },
          { existing: 0, name: "码头", description: "夜色中的旧码头，生锈的吊机和木栈道。", dayNotes: "", nightNotes: "探照灯扫过水面。", groups: [2] },
          { existing: 1, name: "", description: "", dayNotes: "", nightNotes: "", groups: [1] },
        ],
        unplaced: [4],
      },
      { groupCount: 4, existingCount: 2, existingNames: existing.map((entry) => entry.name), maxNew: 1 },
    );
    expect(parsed.success).toBe(true);
    const plan = planLocationExtraction(parsed.data!, groups, existing);
    expect(plan.newLocations).toEqual([{ name: "码头", description: "夜色中的旧码头，生锈的吊机和木栈道。", dayNotes: "", nightNotes: "探照灯扫过水面。" }]);
    expect(plan.assignments).toEqual([
      { scene: { episodeNumber: 1, sceneNumber: 1 }, target: { kind: "existing", locationId: HALL } },
      { scene: { episodeNumber: 2, sceneNumber: 3 }, target: { kind: "existing", locationId: HALL } },
      { scene: { episodeNumber: 2, sceneNumber: 1 }, target: { kind: "existing", locationId: STUDY } },
      { scene: { episodeNumber: 1, sceneNumber: 2 }, target: { kind: "new", index: 0 } },
    ]);
    expect(plan.unplaced).toEqual([{ episodeNumber: 3, sceneNumber: 1 }]);
  });

  it("never invents a scene or a location: a number outside the digest is a programming error", () => {
    expect(() => planLocationExtraction({ existing: [{ number: 3, groups: [1] }], created: [], unplaced: [] }, groups, existing)).toThrow(RangeError);
    expect(() => planLocationExtraction({ existing: [], created: [], unplaced: [9] }, groups, existing)).toThrow(RangeError);
  });
});
