import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { buildSchemaCorrection } from "@/lib/ai/prompts/correction";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { STORABLE_TEXT_MESSAGE } from "@/lib/ai/schemas/text";
import {
  locationExtractionSchema,
  locationsRunResultSchema,
  parseLocationExtraction,
  parseVisualBibleResult,
  type LocationExtractionAnswer,
  type LocationExtractionOptions,
} from "@/lib/ai/schemas/visual-bible";
import { VISUAL_BIBLE_LOCATION_DIGEST, VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";

/**
 * The location extraction's answer contract (lib/ai/schemas/visual-bible.ts,
 * R-15 phase 2, decision S-5): groups and saved locations by number, every
 * group exactly once, new locations bounded by what an extraction may draft
 * and by the run's room for new locations — and its stored result (S-6).
 */

const L = VISUAL_BIBLE_LOCATION_LIMITS;
const cjk = (length: number) => "中".repeat(length);

type Entry = LocationExtractionAnswer["locations"][number];

const existingEntry = (existing: number, groups: number[], text: Partial<Entry> = {}): Entry => ({
  existing,
  name: "",
  description: "",
  dayNotes: "",
  nightNotes: "",
  groups,
  ...text,
});

const newEntry = (name: string, groups: number[], fields: Partial<Entry> = {}): Entry => ({
  existing: 0,
  name,
  description: `${name}: a wide hall with a coffered ceiling, cream walls and brass sconces; warm and formal.`,
  dayNotes: "Daylight through tall windows.",
  nightNotes: "Chandeliers lit.",
  groups,
  ...fields,
});

const SAVED = ["苏家宴会厅", "Town Archive"];

const options = (fields: Partial<LocationExtractionOptions> = {}): LocationExtractionOptions => ({
  groupCount: 4,
  existingCount: SAVED.length,
  existingNames: SAVED,
  maxNew: 20,
  ...fields,
});

const parse = (locations: Entry[], unplaced: number[] = [], opts: Partial<LocationExtractionOptions> = {}) =>
  parseLocationExtraction({ locations, unplaced }, options(opts));

const messages = (result: { error?: z.ZodError }) => result.error?.issues.map((issue) => issue.message) ?? [];

type JsonSchema = {
  properties: Record<string, JsonSchema>;
  items: JsonSchema;
  required?: string[];
  maxLength?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
};

describe("the answer schema (also the provider schema)", () => {
  const json = z.toJSONSchema(locationExtractionSchema) as unknown as JsonSchema;
  const item = json.properties.locations.items;

  it("is what extractLocations sends the provider", () => {
    expect(PROVIDER_SCHEMAS.extractLocations).toBe(locationExtractionSchema);
  });

  it("asks for numbers, drafted text and groups only — every field required", () => {
    expect(Object.keys(json.properties)).toEqual(["locations", "unplaced"]);
    expect(json.required).toEqual(["locations", "unplaced"]);
    expect(Object.keys(item.properties)).toEqual(["existing", "name", "description", "dayNotes", "nightNotes", "groups"]);
    expect(item.required).toEqual(["existing", "name", "description", "dayNotes", "nightNotes", "groups"]);
  });

  it("bounds the drafted text by what an extraction may draft, and the numbers by the digest", () => {
    expect(item.properties.name.maxLength).toBe(L.nameMax);
    expect(item.properties.description.maxLength).toBe(L.draftDescriptionMax);
    expect(item.properties.dayNotes.maxLength).toBe(L.draftNotesMax);
    expect(item.properties.nightNotes.maxLength).toBe(L.draftNotesMax);
    expect(item.properties.existing).toMatchObject({ minimum: 0, maximum: L.perStory });
    expect(item.properties.groups.maxItems).toBe(VISUAL_BIBLE_LOCATION_DIGEST.groupsMax);
    expect(item.properties.groups.items).toMatchObject({ minimum: 1, maximum: VISUAL_BIBLE_LOCATION_DIGEST.groupsMax });
    expect(json.properties.unplaced.maxItems).toBe(VISUAL_BIBLE_LOCATION_DIGEST.groupsMax);
    expect(json.properties.locations.maxItems).toBe(L.perStory + L.newPerRun);
  });

  it("tells the model what a description is: concise, visual, no people, no plot, no rendering style", () => {
    expect(item.properties.description.description).toContain("in 2 to 4 sentences");
    expect(item.properties.description.description).toContain("No people, no plot, no rendering style.");
    expect(item.properties.name.description).toContain("Empty for an existing location.");
  });

  it("is small for the provider's grammar: no optional field, no union, three arrays, two objects", () => {
    const sent = JSON.stringify(zodOutputFormat(locationExtractionSchema).schema);
    expect(sent).not.toContain("anyOf");
    expect(sent).not.toContain('"null"');
    expect(sent.match(/"type":"array"/g)).toHaveLength(3);
    expect(sent.match(/"type":"object"/g)).toHaveLength(2);
  });

  it("would fit a concise maximal run (20 new places, every group) in the output cap; one at every schema maximum would not", () => {
    // What the prompt asks for: 2–4 sentences (~160 CJK characters), short notes.
    const concise: LocationExtractionAnswer = {
      locations: [
        ...Array.from({ length: L.newPerRun }, (_, index) =>
          newEntry(`${index}${cjk(11)}`, [index + 1], { description: cjk(160), dayNotes: cjk(40), nightNotes: cjk(40) }),
        ),
        ...Array.from({ length: L.perStory - L.newPerRun }, (_, index) =>
          existingEntry(index + 1, Array.from({ length: 11 }, (__, at) => L.newPerRun + 1 + index * 11 + at)),
        ),
      ],
      unplaced: [],
    };
    const conciseChars = JSON.stringify(concise).length;
    // ~9.3k characters; at most one token per CJK character (and fewer for the JSON around it), with room for reasoning.
    expect(conciseChars).toBeLessThanOrEqual(0.75 * AI_OPERATIONS.extractLocations.maxOutputTokens);

    // Every field at its schema maximum: ~20.3k characters, 14.4k of them CJK text (~16.5k tokens) — over the cap, so
    // the answer would be cut off (invalid output: retried once, then refunded). The prompt's 2–4 sentences keep real
    // answers far below.
    const maximal: LocationExtractionAnswer = {
      locations: [
        ...Array.from({ length: L.newPerRun }, (_, index) =>
          newEntry(`${index}${cjk(L.nameMax - 2)}`, [index + 1], {
            description: cjk(L.draftDescriptionMax),
            dayNotes: cjk(L.draftNotesMax),
            nightNotes: cjk(L.draftNotesMax),
          }),
        ),
        ...Array.from({ length: L.perStory - 1 }, (_, index) =>
          existingEntry(index + 1, Array.from({ length: 6 }, (__, at) => 21 + index * 6 + at)),
        ),
      ],
      unplaced: [],
    };
    const maximalChars = JSON.stringify(maximal).length;
    expect(maximalChars).toBeGreaterThan(AI_OPERATIONS.extractLocations.maxOutputTokens);
    expect(maximalChars).toBeLessThan(21_000);
  });
});

describe("parseLocationExtraction: valid answers", () => {
  it("accepts every group exactly once across saved and new locations, normalized", () => {
    const result = parse([newEntry("  苏家别墅·书房  ", [3, 2]), existingEntry(1, [1]), existingEntry(2, [4])]);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      existing: [
        { number: 1, groups: [1] },
        { number: 2, groups: [4] },
      ],
      created: [
        {
          name: "苏家别墅·书房",
          description: "苏家别墅·书房  : a wide hall with a coffered ceiling, cream walls and brass sconces; warm and formal.",
          dayNotes: "Daylight through tall windows.",
          nightNotes: "Chandeliers lit.",
          groups: [2, 3],
        },
      ],
      unplaced: [],
    });
  });

  it("keeps a new location's name on one line", () => {
    const result = parse([newEntry("苏家别墅\n\t书房", [1, 2, 3, 4])]);
    expect(result.data?.created[0].name).toBe("苏家别墅 书房");
  });

  it("accepts empty day and night notes for a new location", () => {
    expect(parse([newEntry("码头", [1, 2, 3, 4], { dayNotes: "", nightNotes: "  " })]).success).toBe(true);
  });

  it("merges entries of the same saved location (lenient)", () => {
    const result = parse([existingEntry(1, [3]), existingEntry(2, [2]), existingEntry(1, [4, 1])]);
    expect(result.data?.existing).toEqual([
      { number: 1, groups: [1, 3, 4] },
      { number: 2, groups: [2] },
    ]);
  });

  it("treats a new entry named like a saved location as that location, ignoring its text (lenient)", () => {
    // Full-width, U+3000 and case: the same name once normalized.
    const result = parse([newEntry("ＴＯＷＮ　archive", [1, 2], { description: "A rewrite of the saved text." }), newEntry("苏家宴会厅", [3, 4])], [], {
      maxNew: 0,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      existing: [
        { number: 1, groups: [3, 4] },
        { number: 2, groups: [1, 2] },
      ],
      created: [],
      unplaced: [],
    });
  });

  it("ignores whatever the model wrote for a saved location (its saved text never changes)", () => {
    const result = parse([existingEntry(1, [1, 2, 3, 4], { name: "Renamed", description: "Rewritten.", dayNotes: "x", nightNotes: "y" })]);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ existing: [{ number: 1, groups: [1, 2, 3, 4] }], created: [], unplaced: [] });
  });

  it("leaves out a new location with no group (it would add nothing), even without text", () => {
    const result = parse([newEntry("空房间", []), existingEntry(1, [1, 2, 3, 4]), newEntry("", [], { description: "" })], [], { maxNew: 1 });
    expect(result.success).toBe(true);
    expect(result.data?.created).toEqual([]);
  });

  it("allows \"unplaced\" once every new location the run may add is added", () => {
    const result = parse([newEntry("码头", [1]), newEntry("天台", [2])], [4, 3], { maxNew: 2 });
    expect(result.success).toBe(true);
    expect(result.data?.unplaced).toEqual([3, 4]);
  });

  it("allows \"unplaced\" when no new location may be added at all (maxNew 0)", () => {
    const result = parse([existingEntry(1, [1])], [2, 3, 4], { maxNew: 0 });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ existing: [{ number: 1, groups: [1] }], created: [], unplaced: [2, 3, 4] });
  });

  it("works without saved locations", () => {
    const result = parse([newEntry("码头", [1, 2]), newEntry("天台", [3, 4])], [], { existingCount: 0, existingNames: [] });
    expect(result.data?.created.map((entry) => entry.name)).toEqual(["码头", "天台"]);
  });
});

describe("parseLocationExtraction: refused answers (INVALID_OUTPUT after the retry)", () => {
  it("refuses a group number outside <scene_groups>", () => {
    expect(messages(parse([existingEntry(1, [1, 2, 3, 4, 5])]))).toEqual(["Group 5 isn't in <scene_groups>: use the numbers 1 to 4."]);
    expect(messages(parse([existingEntry(1, [2])], [], { groupCount: 1 }))).toEqual([
      "Group 2 isn't in <scene_groups>: use the number 1.",
      'Missing group: 1. Put each group from 1 to 1 in exactly one location\'s "groups", or in "unplaced".',
    ]);
    for (const bad of [0, -1, 1.5, VISUAL_BIBLE_LOCATION_DIGEST.groupsMax + 1]) {
      expect(parse([existingEntry(1, [bad, 1, 2, 3, 4])]).success, `group ${bad}`).toBe(false);
    }
  });

  it("refuses a group listed twice: in two locations, in a location and in \"unplaced\", or twice in one", () => {
    expect(parse([existingEntry(1, [1, 2]), newEntry("码头", [2, 3, 4])]).error?.issues).toEqual([
      expect.objectContaining({ path: ["locations", 1, "groups", 0], message: "Group 2 is listed more than once." }),
    ]);
    expect(messages(parse([newEntry("码头", [1, 2])], [2, 3, 4], { maxNew: 1 }))).toEqual(["Group 2 is listed more than once."]);
    expect(messages(parse([existingEntry(1, [1, 1, 2, 3, 4])]))).toEqual(["Group 1 is listed more than once."]);
    // The same group in two entries of one saved location is still a group listed twice.
    expect(messages(parse([existingEntry(1, [1, 2]), existingEntry(1, [2, 3, 4])]))).toEqual(["Group 2 is listed more than once."]);
  });

  it("refuses a missing group, naming the numbers", () => {
    expect(parse([existingEntry(1, [1, 3])]).error?.issues).toEqual([
      expect.objectContaining({
        path: ["locations"],
        message: 'Missing groups: 2, 4. Put each group from 1 to 4 in exactly one location\'s "groups", or in "unplaced".',
      }),
    ]);
    // A long list is cut in the message (a retry's correction note quotes it).
    const many = parse([existingEntry(1, [1])], [], { groupCount: 100 });
    expect(messages(many)[0]).toMatch(/^Missing groups: 2, 3, .*, 31 and 69 more\. /);
  });

  it("refuses an existing number outside <existing_locations>", () => {
    expect(messages(parse([existingEntry(3, [1, 2, 3, 4])]))).toEqual([
      "Location 1: existing location 3 isn't in <existing_locations>: use 0 for a new location or 1 to 2.",
    ]);
    expect(messages(parse([existingEntry(2, [1, 2, 3, 4])], [], { existingCount: 1, existingNames: ["苏家宴会厅"] }))).toEqual([
      "Location 1: existing location 2 isn't in <existing_locations>: use 0 for a new location or 1.",
    ]);
    expect(messages(parse([existingEntry(1, [1, 2, 3, 4])], [], { existingCount: 0, existingNames: [] }))).toEqual([
      'Location 1: <existing_locations> is empty, so "existing" must be 0 (a new location).',
    ]);
    for (const bad of [-1, 1.5, L.perStory + 1]) {
      expect(parse([existingEntry(bad, [1, 2, 3, 4])]).success, `existing ${bad}`).toBe(false);
    }
  });

  it("refuses a new location without a name or a description (blank counts as empty)", () => {
    expect(parse([newEntry("  ", [1, 2, 3, 4])]).error?.issues).toEqual([
      expect.objectContaining({ path: ["locations", 0, "name"], message: "Location 1 is new but has no name." }),
    ]);
    expect(parse([existingEntry(1, [1]), newEntry("码头", [2, 3, 4], { description: "  " })]).error?.issues).toEqual([
      expect.objectContaining({ path: ["locations", 1, "description"], message: "Location 2 is new but has no description." }),
    ]);
  });

  it("refuses a new location whose name or description shows nothing: only control or format characters", () => {
    expect(parse([newEntry("\u200b", [1, 2, 3, 4])]).error?.issues).toEqual([
      expect.objectContaining({ path: ["locations", 0, "name"], message: "Location 1 is new but has no name." }),
    ]);
    expect(messages(parse([newEntry("\u0001\u2060", [1, 2, 3, 4])]))).toEqual(["Location 1 is new but has no name."]);
    expect(messages(parse([newEntry("码头", [1, 2, 3, 4], { description: "\u200e\u0007" })]))).toEqual([
      "Location 1 is new but has no description.",
    ]);
    // Visible text around them is fine.
    expect(parse([newEntry("\u200b码头", [1, 2, 3, 4])]).success).toBe(true);
  });

  it("refuses two new locations with the same name once normalized", () => {
    expect(parse([newEntry("Harbour Office", [1, 2]), newEntry(" ｈａｒｂｏｕｒ　office ", [3, 4])]).error?.issues).toEqual([
      expect.objectContaining({
        path: ["locations", 1, "name"],
        message: "Locations 1 and 2 are both new and have the same name: make them one location.",
      }),
    ]);
  });

  it("refuses more new locations than the run may add", () => {
    expect(messages(parse([newEntry("码头", [1]), newEntry("天台", [2]), newEntry("街道", [3, 4])], [], { maxNew: 2 }))).toEqual([
      'Too many new locations: 3, at most 2. Merge places that are the same, or put the groups left over in "unplaced".',
    ]);
    expect(messages(parse([existingEntry(1, [1, 2, 3]), newEntry("码头", [4])], [], { maxNew: 0 }))).toEqual([
      'No new location can be added: put each group in an existing location or in "unplaced".',
    ]);
    // At the story's cap less one: one new location at most.
    const thirtyNine = Array.from({ length: L.perStory - 1 }, (_, index) => `Saved ${index + 1}`);
    expect(
      parse([newEntry("码头", [1, 2]), newEntry("天台", [3, 4])], [], { existingCount: 39, existingNames: thirtyNine, maxNew: 1 }).success,
    ).toBe(false);
  });

  it("refuses \"unplaced\" while the run could still add new locations", () => {
    expect(parse([newEntry("码头", [1, 2])], [3, 4], { maxNew: 2 }).error?.issues).toEqual([
      expect.objectContaining({
        path: ["unplaced"],
        message: '"unplaced" is only for groups left over once 2 new locations are added: put each of these groups in an existing location or a new one.',
      }),
    ]);
    expect(messages(parse([existingEntry(1, [1])], [2, 3, 4], { maxNew: 1 }))[0]).toContain("once 1 new location is added");
  });

  it("validates every string, a saved location's ignored ones included: storable, within its bound", () => {
    expect(parse([existingEntry(1, [1, 2, 3, 4], { description: "x\u0000" })]).error?.issues).toEqual([
      expect.objectContaining({ path: ["locations", 0, "description"], message: STORABLE_TEXT_MESSAGE }),
    ]);
    expect(parse([newEntry("码\ud800", [1, 2, 3, 4])]).success).toBe(false);
    const bounds = [
      ["name", L.nameMax],
      ["description", L.draftDescriptionMax],
      ["dayNotes", L.draftNotesMax],
      ["nightNotes", L.draftNotesMax],
    ] as const;
    for (const [field, max] of bounds) {
      expect(parse([newEntry("码头", [1, 2, 3, 4], { [field]: cjk(max) })]).success, `${field} at ${max}`).toBe(true);
      expect(parse([newEntry("码头", [1, 2, 3, 4], { [field]: cjk(max + 1) })]).success, `${field} at ${max + 1}`).toBe(false);
      expect(parse([existingEntry(1, [1, 2, 3, 4], { [field]: cjk(max + 1) })]).success, `existing ${field} at ${max + 1}`).toBe(false);
    }
  });

  it("refuses what isn't an answer at all", () => {
    for (const bad of [null, "text", [], {}, { locations: [] }, { unplaced: [] }, { locations: "x", unplaced: [] }]) {
      expect(parseLocationExtraction(bad, options()).success).toBe(false);
    }
    expect(parse([{ existing: 1, groups: [1, 2, 3, 4] } as unknown as Entry]).success).toBe(false);
    expect(parse(Array.from({ length: L.perStory + L.newPerRun + 1 }, () => existingEntry(1, [])), [1, 2, 3, 4], { maxNew: 0 }).success).toBe(false);
  });

  it("keeps every message to numbers: a retry's correction note never quotes the answer's text", () => {
    const secret = "SECRET place";
    const result = parse(
      [newEntry(secret, [1, 9]), newEntry(secret, [1], { description: "" }), existingEntry(7, [2], { name: secret })],
      [3],
      { maxNew: 1 },
    );
    expect(result.success).toBe(false);
    const note = buildSchemaCorrection(result.error!.issues);
    expect(note).not.toContain("SECRET");
    expect(note).toContain("Group 9 isn't in <scene_groups>");
    expect(note).toContain("Locations 1 and 2 are both new and have the same name");
    expect(note).toContain("Location 2 is new but has no description.");
    expect(note).toContain("Too many new locations: 2, at most 1.");
    expect(note).toContain("existing location 7 isn't in <existing_locations>");
  });

  it("only takes options the digest can produce", () => {
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ groupCount: 0 }))).toThrow(RangeError);
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ groupCount: VISUAL_BIBLE_LOCATION_DIGEST.groupsMax + 1 }))).toThrow(
      RangeError,
    );
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ existingCount: 3 }))).toThrow(RangeError);
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ maxNew: L.newPerRun + 1 }))).toThrow(RangeError);
    const forty = Array.from({ length: L.perStory }, (_, index) => `Saved ${index}`);
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ existingCount: 40, existingNames: forty, maxNew: 1 }))).toThrow(
      RangeError,
    );
    expect(() => parseLocationExtraction({ locations: [], unplaced: [] }, options({ maxNew: -1 }))).toThrow(RangeError);
  });
});

describe("the stored result of a location extraction (S-6)", () => {
  const ids = ["0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7"];
  const valid = {
    newLocations: [
      { id: ids[0], name: "码头" },
      { id: ids[1], name: "天台" },
    ],
    mappedScenes: 12,
    unplacedScenes: 2,
    keptScenes: 1,
  };

  it("validates on read under its own kind only", () => {
    expect(parseVisualBibleResult(valid, "locations").success).toBe(true);
    expect(parseVisualBibleResult({ ...valid, newLocations: [] }, "locations").success).toBe(true);
    expect(parseVisualBibleResult(valid, "cast_looks").success).toBe(false);
    expect(parseVisualBibleResult(valid, "character_look").success).toBe(false);
    const looks = { characters: [{ nameKey: "mara", name: "Mara", appearance: "a", wardrobe: "b", consistentTraits: "c" }], skipped: [] };
    expect(parseVisualBibleResult(looks, "cast_looks").success).toBe(true);
    expect(parseVisualBibleResult(looks, "locations").success).toBe(false);
  });

  it("is bounded: names, counts, ids, at most newPerRun locations, each once", () => {
    const read = (changes: object) => locationsRunResultSchema.safeParse({ ...valid, ...changes }).success;
    expect(read({ newLocations: [{ id: ids[0], name: cjk(L.nameMax) }] })).toBe(true);
    expect(read({ newLocations: [{ id: ids[0], name: cjk(L.nameMax + 1) }] })).toBe(false);
    expect(read({ newLocations: [{ id: ids[0], name: "码\u0000" }] })).toBe(false);
    expect(read({ newLocations: [{ id: "not-an-id", name: "码头" }] })).toBe(false);
    expect(read({ newLocations: [{ id: ids[0], name: "码头" }, { id: ids[0].toUpperCase(), name: "天台" }] })).toBe(false);
    expect(read({ mappedScenes: -1 })).toBe(false);
    expect(read({ keptScenes: 1.5 })).toBe(false);
    expect(read({ mappedScenes: 238, unplacedScenes: 1, keptScenes: 1 })).toBe(true);
    expect(read({ mappedScenes: 239, unplacedScenes: 1, keptScenes: 1 })).toBe(false);
    const tooMany = Array.from({ length: L.newPerRun + 1 }, (_, index) => ({
      id: `0f8fad5b-d9cb-469f-a165-${String(index).padStart(12, "0")}`,
      name: `Place ${index}`,
    }));
    expect(read({ newLocations: tooMany })).toBe(false);
    expect(read({ newLocations: tooMany.slice(0, L.newPerRun) })).toBe(true);
  });

  it("stays far below the result column's 64 KB check at its largest (CJK, 3 bytes a character)", () => {
    const largest = {
      newLocations: Array.from({ length: L.newPerRun }, (_, index) => ({
        id: `0f8fad5b-d9cb-469f-a165-${String(index).padStart(12, "0")}`,
        name: `${index}${cjk(L.nameMax - 2)}`,
      })),
      mappedScenes: 240,
      unplacedScenes: 0,
      keptScenes: 0,
    };
    expect(locationsRunResultSchema.safeParse(largest).success).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(largest), "utf8")).toBeLessThan(8_000);
  });
});
