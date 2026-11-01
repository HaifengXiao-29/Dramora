import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { buildSchemaCorrection } from "@/lib/ai/prompts/correction";
import { parseDramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { parseDialogueRegeneration, parseEpisodeScript, parseSceneRegeneration } from "@/lib/ai/schemas/episode";
import {
  parseCharacterRegeneration,
  parseEpisodeOutline,
  parseEpisodeRegeneration,
  parseStoryBible,
} from "@/lib/ai/schemas/story";
import { STORABLE_TEXT_MESSAGE, isStorableText, optionalText, text } from "@/lib/ai/schemas/text";
import { parseCastLooks, parseLocationExtraction, parseVisualBibleResult } from "@/lib/ai/schemas/visual-bible";
import {
  sampleAnalysis,
  sampleCharacter,
  sampleEpisodeOutline,
  sampleEpisodeScript,
  sampleOutlineEpisode,
  sampleScene,
  sampleStoryBible,
} from "@/tests/support/fake-ai";

/**
 * Every string of every AI output schema must be storable (lib/ai/schemas/text.ts):
 * Postgres refuses U+0000 and lone surrogates in text and jsonb, so output
 * carrying one (JSON's \u0000 / \ud800 escapes make that possible) must fail
 * validation — retried, then counted as invalid output — instead of passing
 * and failing the save as an uncounted SAVE_FAILED.
 */

const NUL = "\u0000";
const LONE_HIGH = "\ud800";
const LONE_LOW = "\udc00";
const UNSTORABLE = [
  ["U+0000", NUL],
  ["a lone high surrogate", LONE_HIGH],
  ["a lone low surrogate", LONE_LOW],
] as const;

type Parse = (value: unknown) => { success: boolean; error?: z.ZodError };

/** The AI output parsers, each with a valid sample (a fresh object every call) and one of its free-text fields. */
const OUTPUTS: [string, Parse, () => unknown, (string | number)[]][] = [
  ["drama analysis", parseDramaAnalysis, sampleAnalysis, ["characters", 0, "name"]],
  ["story bible", parseStoryBible, sampleStoryBible, ["world", "setting"]],
  ["episode outline", (value) => parseEpisodeOutline(value, 4), () => sampleEpisodeOutline(4), ["episodes", 1, "majorEvents", 0]],
  [
    "character regeneration",
    (value) => parseCharacterRegeneration(value, []),
    () => ({ character: sampleCharacter("Ines Vale") }),
    ["character", "arc"],
  ],
  [
    "outline episode regeneration",
    (value) => parseEpisodeRegeneration(value, 2),
    () => ({ episode: sampleOutlineEpisode(2) }),
    ["episode", "cliffhanger"],
  ],
  ["episode script", parseEpisodeScript, () => sampleEpisodeScript(3), ["scenes", 0, "lines", 0, "text"]],
  ["scene regeneration", (value) => parseSceneRegeneration(value, 2), () => ({ scene: sampleScene(2) }), ["scene", "visualDirection"]],
  [
    "dialogue regeneration",
    (value) => parseDialogueRegeneration(value, [1, 2, 4]),
    () => ({
      dialogue: [
        { index: 1, text: "You signed it after she died.", direction: "quiet, certain" },
        { index: 2, text: "Paper remembers what people forget.", direction: "cold" },
        { index: 4, text: "Then so will I.", direction: "barely a whisper" },
      ],
    }),
    ["dialogue", 1, "text"],
  ],
  [
    // A redraft's answer (parseCharacterLook) is this schema for a cast of one.
    "cast looks",
    (value) => parseCastLooks(value, 3),
    () => ({
      characters: [
        {
          number: 1,
          appearance: "Late twenties, wind-burned cheeks, a dark braid.",
          wardrobe: "Oilskin coat over a grey sweater.",
          consistentTraits: "Her mother's brass keys.",
        },
        {
          number: 3,
          appearance: "Early thirties, round glasses, quick smile.",
          wardrobe: "Mustard cardigan, ink-stained cuffs.",
          consistentTraits: "A notary stamp on a cord.",
        },
      ],
      skipped: [2],
    }),
    ["characters", 1, "wardrobe"],
  ],
  [
    "stored visual bible result",
    (value) => parseVisualBibleResult(value, "cast_looks"),
    () => ({
      characters: [
        {
          nameKey: "mara quinn",
          name: "Mara Quinn",
          appearance: "Late twenties, a dark braid.",
          wardrobe: "Oilskin coat.",
          consistentTraits: "Brass keys.",
        },
        {
          nameKey: "juno park",
          name: "Juno Park",
          appearance: "Early thirties, round glasses.",
          wardrobe: "Mustard cardigan.",
          consistentTraits: "A notary stamp.",
        },
      ],
      skipped: [{ nameKey: "elias venn", name: "Elias Venn" }],
    }),
    ["characters", 0, "appearance"],
  ],
  [
    // R-15 phase 2: an existing entry's (empty, ignored) fields must be storable too.
    "location extraction",
    (value) => parseLocationExtraction(value, { groupCount: 3, existingCount: 1, existingNames: ["Town archive"], maxNew: 20 }),
    () => ({
      locations: [
        { existing: 1, name: "", description: "", dayNotes: "", nightNotes: "", groups: [2] },
        {
          existing: 0,
          name: "Lighthouse stairwell",
          description: "A narrow cast-iron stairwell spiralling up a whitewashed tower, salt-stained walls, brass handrail.",
          dayNotes: "Grey daylight through slit windows.",
          nightNotes: "One caged bulb on each landing.",
          groups: [1, 3],
        },
      ],
      unplaced: [],
    }),
    ["locations", 1, "description"],
  ],
  [
    "stored locations result",
    (value) => parseVisualBibleResult(value, "locations"),
    () => ({
      newLocations: [
        { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Lighthouse stairwell" },
        { id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", name: "Town archive" },
        { id: "c56a4180-65aa-42ec-a945-5fd21dec0538", name: "Harbour office" },
      ],
      mappedScenes: 5,
      unplacedScenes: 1,
      keptScenes: 0,
    }),
    ["newLocations", 1, "name"],
  ],
];

/** Paths of every string in a value. */
function stringPaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof value === "string") return [path];
  if (Array.isArray(value)) return value.flatMap((item, index) => stringPaths(item, [...path, index]));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => stringPaths(item, [...path, key]));
  return [];
}

function setAt(value: unknown, path: (string | number)[], change: (current: string) => string): void {
  let node = value as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  node[last] = change(node[last] as string);
}

describe("isStorableText", () => {
  it.each([["plain text"], [""], ["中文的剧本"], ["emoji 😀 (a surrogate pair)"], ["tabs\tand\nnewlines"]])("accepts %j", (value) => {
    expect(isStorableText(value)).toBe(true);
  });

  it.each([
    ["U+0000", "Heir\u0000ess"],
    ["only U+0000", NUL],
    ["a lone high surrogate", `a${LONE_HIGH}b`],
    ["a lone low surrogate", `a${LONE_LOW}b`],
    ["a reversed pair", `${LONE_LOW}${LONE_HIGH}`],
    ["a pair cut off at the end", "end \ud83d"],
  ])("rejects %s", (_name, value) => {
    expect(isStorableText(value)).toBe(false);
  });
});

describe("text / optionalText", () => {
  it.each(UNSTORABLE)("text rejects %s with the storable-text message", (_name, bad) => {
    const result = text(40).safeParse(`Mara${bad}Quinn`);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([expect.objectContaining({ code: "custom", message: STORABLE_TEXT_MESSAGE })]);
  });

  it.each(UNSTORABLE)("optionalText rejects %s", (_name, bad) => {
    expect(optionalText(40).safeParse(bad).success).toBe(false);
  });

  it("keeps trimming, the length limits and null", () => {
    expect(text(10).parse("  Mara 😀  ")).toBe("Mara 😀");
    expect(text(10).safeParse("   ").success).toBe(false);
    expect(text(3).safeParse("abcd").success).toBe(false);
    expect(optionalText(10).parse(null)).toBeNull();
    expect(optionalText(10).parse("  ")).toBe("");
    expect(optionalText(3).safeParse("abcd").success).toBe(false);
  });

  it("gives the retry a correction note that names the field and the rule, never the rejected text", () => {
    const result = parseDramaAnalysis({ ...sampleAnalysis(), characters: [{ ...sampleAnalysis().characters[0], name: `SECRET${NUL}` }] });
    expect(result.success).toBe(false);

    const note = buildSchemaCorrection(result.error!.issues);

    expect(note).toContain(`- characters[0].name: ${STORABLE_TEXT_MESSAGE}`);
    expect(note).not.toContain("SECRET");
    expect(note).not.toContain(NUL);
  });
});

describe("every AI output schema", () => {
  it.each(OUTPUTS)("%s: the sample is valid", (_name, parse, sample) => {
    expect(parse(sample()).success).toBe(true);
  });

  it.each(OUTPUTS)("%s: rejects U+0000 or a lone surrogate in every string field", (_name, parse, sample) => {
    const paths = stringPaths(sample());
    expect(paths.length).toBeGreaterThan(5);
    for (const path of paths) {
      for (const [, bad] of UNSTORABLE) {
        const value = sample();
        setAt(value, path, (current) => `${current.slice(0, 2)}${bad}`);
        const result = parse(value);
        expect(result.success, `${path.join(".")} with ${JSON.stringify(bad)}`).toBe(false);
      }
    }
  });

  it.each(OUTPUTS)("%s: names the field that isn't storable", (_name, parse, sample, path) => {
    const value = sample();
    setAt(value, path, (current) => `${current.slice(0, 2)}${NUL}`);

    expect(parse(value).error?.issues).toEqual([expect.objectContaining({ code: "custom", path, message: STORABLE_TEXT_MESSAGE })]);
  });

  it.each(OUTPUTS)("%s: accepts CJK and emoji (well-formed surrogate pairs)", (_name, parse, sample, path) => {
    const value = sample();
    setAt(value, path, (current) => `${current.slice(0, 2)} 中文 😀`);

    expect(parse(value).success).toBe(true);
  });
});

describe("schema versions", () => {
  it("moved every operation to a schema version with storable strings (v2 or later), stored with every result", () => {
    const versions = Object.fromEntries(Object.entries(AI_OPERATIONS).map(([name, operation]) => [name, operation.schemaVersion]));
    expect(versions).toEqual({
      // v3: the provider writes the retention lists as text (R-13); the stored format is v2's.
      analyzeDrama: "drama-analysis-v3",
      generateStoryBible: "story-bible-v2",
      generateEpisodeOutline: "episode-outline-v2",
      regenerateStoryCharacter: "story-character-v2",
      regenerateOutlineEpisode: "outline-episode-v2",
      // v3: every scene lists everyone who speaks in it (withSpeakersInCast); the provider schema is v2's.
      // v4: Chinese text's half-width punctuation is made full-width before validation.
      generateEpisodeScript: "episode-script-v4",
      // A scene regeneration stores the whole script: the same schema.
      regenerateEpisodeScene: "episode-script-v4",
      // Introduced with storable strings: the model answers only the rewritten lines. v2: full-width punctuation.
      regenerateEpisodeDialogue: "episode-dialogue-v2",
      // Introduced with storable strings (R-15): looks keyed by the character's number.
      draftCastLooks: "cast-looks-v1",
      redraftCharacterLook: "character-look-v1",
      // The benchmark judge (not a product operation): introduced with storable strings.
      judgeBenchmarkSeason: "bench-judge-v1",
      // Script Doctor V2 (benchmark only): introduced with storable strings.
      detectContinuity: "continuity-detect-v1",
      // v2: up to six patches per issue (validation only; the provider schema is v1's).
      repairContinuity: "continuity-repair-v2",
      evaluateContinuity: "continuity-eval-v1",
      // Next-stage benchmark only: introduced with storable strings.
      adjudicateContinuity: "continuity-adjudicate-v1",
      // Introduced with storable strings (R-15 phase 2): locations keyed by group and location numbers.
      extractLocations: "locations-v1",
    });
  });
});

describe("the provider's JSON schema", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/ai/schemas/text");
    vi.resetModules();
  });

  /** The JSON schemas sent to the provider (lib/ai/anthropic.ts) and generated by zod, for every AI output schema. */
  async function jsonSchemas() {
    const drama = await import("@/lib/ai/schemas/drama-analysis");
    const story = await import("@/lib/ai/schemas/story");
    const episode = await import("@/lib/ai/schemas/episode");
    const visualBible = await import("@/lib/ai/schemas/visual-bible");
    const schemas: Record<string, z.ZodType> = {
      dramaAnalysis: drama.dramaAnalysisSchema,
      dramaAnalysisProvider: drama.dramaAnalysisProviderSchema,
      storyBible: story.storyBibleSchema,
      episodeOutline: story.episodeOutlineSchema,
      characterRegeneration: story.characterRegenerationSchema,
      episodeRegeneration: story.episodeRegenerationSchema,
      storyContent: story.storyContentSchema,
      episodeScript: episode.episodeScriptSchema,
      sceneRegeneration: episode.sceneRegenerationSchema,
      dialogueRegeneration: episode.dialogueRegenerationSchema,
      castLooks: visualBible.castLooksSchema,
      visualBibleResult: visualBible.visualBibleResultSchema,
      locationExtraction: visualBible.locationExtractionSchema,
      locationsRunResult: visualBible.locationsRunResultSchema,
    };
    return Object.fromEntries(
      Object.entries(schemas).map(([name, schema]) => [name, { provider: zodOutputFormat(schema).schema, zod: z.toJSONSchema(schema) }]),
    );
  }

  it("is the same with and without the storable-text refinement (a refinement, not a transform)", async () => {
    vi.resetModules();
    const refined = await jsonSchemas();

    vi.resetModules();
    // The builders as they were before the refinement.
    vi.doMock("@/lib/ai/schemas/text", () => ({
      STORABLE_TEXT_MESSAGE,
      isStorableText: () => true,
      text: (max: number) => z.string().trim().min(1).max(max),
      optionalText: (max: number) => z.string().trim().max(max).nullable(),
    }));
    const plain = await jsonSchemas();
    // The mock reached the schemas: without the refinement, U+0000 passes.
    const unrefined = await import("@/lib/ai/schemas/drama-analysis");
    const withNul = sampleAnalysis();
    withNul.overview.title = `A${NUL}B`;
    expect(unrefined.parseDramaAnalysis(withNul).success).toBe(true);

    expect(Object.keys(refined)).toHaveLength(14);
    expect(refined).toEqual(plain);
    // Sanity: the comparison sees the strings' limits.
    expect(JSON.stringify(refined.characterRegeneration.zod)).toContain('"maxLength":80');
  });
});
