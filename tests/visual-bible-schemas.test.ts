import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { buildSchemaCorrection } from "@/lib/ai/prompts/correction";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { storyBibleSchema } from "@/lib/ai/schemas/story";
import { STORABLE_TEXT_MESSAGE } from "@/lib/ai/schemas/text";
import {
  castLooksSchema,
  lookNameKey,
  parseCastLooks,
  parseCharacterLook,
  parseVisualBibleResult,
  toVisualBibleResult,
  visualBibleResultSchema,
  type CastLooksAnswer,
} from "@/lib/ai/schemas/visual-bible";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import { characterProfileSchema } from "@/lib/validation/media";

/**
 * The visual bible's answer contract (lib/ai/schemas/visual-bible.ts): looks
 * keyed by the server's character numbers, every number exactly once, every
 * string within the profile's own limits — so a suggestion the user takes
 * over always passes the profile save.
 */

const look = (number: number, text = "Late twenties, a dark braid.") => ({
  number,
  appearance: text,
  wardrobe: "Oilskin coat over a grey sweater.",
  consistentTraits: "Her mother's brass keys.",
});

const answer = (characters: number[], skipped: number[] = []) => ({ characters: characters.map((n) => look(n)), skipped });

const messages = (result: { error?: z.ZodError }) => result.error?.issues.map((issue) => issue.message) ?? [];

const cjk = (length: number) => "中".repeat(length);

/** A maximal answer: every character drafted, every field at its limit, CJK. */
function maximalAnswer(castSize: number): CastLooksAnswer {
  return {
    characters: Array.from({ length: castSize }, (_, index) => ({
      number: index + 1,
      appearance: cjk(MEDIA_LIMITS.appearanceMaxChars),
      wardrobe: cjk(MEDIA_LIMITS.wardrobeMaxChars),
      consistentTraits: cjk(MEDIA_LIMITS.traitsMaxChars),
    })),
    skipped: [],
  };
}

type JsonSchema = { properties: Record<string, JsonSchema>; items: JsonSchema; required?: string[]; maxLength?: number; maxItems?: number };

describe("the answer schema", () => {
  const json = z.toJSONSchema(castLooksSchema) as unknown as JsonSchema;
  const item = json.properties.characters.items;

  it("is what both operations send the provider", () => {
    expect(PROVIDER_SCHEMAS.draftCastLooks).toBe(castLooksSchema);
    expect(PROVIDER_SCHEMAS.redraftCharacterLook).toBe(castLooksSchema);
  });

  it("asks for numbers and looks only: no name, every field required", () => {
    expect(Object.keys(json.properties)).toEqual(["characters", "skipped"]);
    expect(json.required).toEqual(["characters", "skipped"]);
    expect(Object.keys(item.properties)).toEqual(["number", "appearance", "wardrobe", "consistentTraits"]);
    expect(item.required).toEqual(["number", "appearance", "wardrobe", "consistentTraits"]);
    expect(JSON.stringify(json)).not.toMatch(/"name"/);
  });

  it("bounds every look by the character profile's limits (MEDIA_LIMITS)", () => {
    expect(item.properties.appearance.maxLength).toBe(MEDIA_LIMITS.appearanceMaxChars);
    expect(item.properties.wardrobe.maxLength).toBe(MEDIA_LIMITS.wardrobeMaxChars);
    expect(item.properties.consistentTraits.maxLength).toBe(MEDIA_LIMITS.traitsMaxChars);
  });

  it("uses the limits the profile save enforces: a maximal suggestion passes it, one more character fails both", () => {
    const [maximal] = maximalAnswer(1).characters;
    expect(characterProfileSchema.safeParse(maximal).success).toBe(true);
    expect(parseCharacterLook({ characters: [maximal], skipped: [] }).success).toBe(true);
    for (const [field, max] of [
      ["appearance", MEDIA_LIMITS.appearanceMaxChars],
      ["wardrobe", MEDIA_LIMITS.wardrobeMaxChars],
      ["consistentTraits", MEDIA_LIMITS.traitsMaxChars],
    ] as const) {
      const longer = { ...maximal, [field]: cjk(max + 1) };
      expect(characterProfileSchema.safeParse(longer).success, field).toBe(false);
      expect(parseCharacterLook({ characters: [longer], skipped: [] }).success, field).toBe(false);
    }
  });

  it("numbers characters 1 to the bible's largest cast", () => {
    const bibleCast = (z.toJSONSchema(storyBibleSchema) as unknown as JsonSchema).properties.characters;
    expect(VISUAL_BIBLE_LIMITS.castMax).toBe(bibleCast.maxItems);
    expect(json.properties.characters.maxItems).toBe(VISUAL_BIBLE_LIMITS.castMax);
    expect(json.properties.skipped.maxItems).toBe(VISUAL_BIBLE_LIMITS.castMax);
    for (const bad of [0, VISUAL_BIBLE_LIMITS.castMax + 1, 1.5]) {
      expect(castLooksSchema.safeParse(answer([bad])).success, `number ${bad}`).toBe(false);
      expect(castLooksSchema.safeParse({ characters: [], skipped: [bad] }).success, `skipped ${bad}`).toBe(false);
    }
  });

  it("is small for the provider's grammar: no optional field, no union, two arrays (pinned after its compile check)", () => {
    const sent = JSON.stringify(zodOutputFormat(castLooksSchema).schema);
    expect(sent).not.toContain("anyOf");
    expect(sent.match(/"type":"array"/g)).toHaveLength(2);
    expect(sent.match(/"type":"object"/g)).toHaveLength(2);
  });

  it("leaves room in the output cap for a maximal CJK answer (at most one token per CJK character)", () => {
    const castLooks = JSON.stringify(maximalAnswer(VISUAL_BIBLE_LIMITS.castMax)).length;
    const oneLook = JSON.stringify(maximalAnswer(1)).length;
    expect(castLooks).toBeLessThanOrEqual(0.75 * AI_OPERATIONS.draftCastLooks.maxOutputTokens);
    expect(oneLook).toBeLessThanOrEqual(0.3 * AI_OPERATIONS.redraftCharacterLook.maxOutputTokens);
  });
});

describe("parseCastLooks", () => {
  it("accepts every number exactly once, drafted or skipped, in any order", () => {
    expect(parseCastLooks(answer([1, 2, 3]), 3).success).toBe(true);
    expect(parseCastLooks(answer([3, 1], [2]), 3).success).toBe(true);
    expect(parseCastLooks(answer([1, 2, 3, 4, 5, 6, 7, 8]), 8).success).toBe(true);
  });

  it("accepts an answer that skips everyone (the service settles it as REFUSED)", () => {
    expect(parseCastLooks({ characters: [], skipped: [1, 2] }, 2).success).toBe(true);
  });

  it("refuses a missing character, naming the numbers", () => {
    const result = parseCastLooks(answer([1], [3]), 4);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["characters"],
        message: 'Missing characters: 2, 4. Return each number from 1 to 4 once, in "characters" or in "skipped".',
      }),
    ]);
  });

  it("refuses a character listed twice: twice drafted, or drafted and skipped", () => {
    expect(parseCastLooks(answer([1, 2, 1]), 2).error?.issues).toEqual([
      expect.objectContaining({ path: ["characters", 2, "number"], message: "Character 1 is listed more than once." }),
    ]);
    expect(parseCastLooks(answer([1, 2], [2]), 2).error?.issues).toEqual([
      expect.objectContaining({ path: ["skipped", 0], message: "Character 2 is listed more than once." }),
    ]);
  });

  it("refuses a number outside the cast", () => {
    const result = parseCastLooks(answer([1, 2, 3]), 2);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ["characters", 2, "number"], message: "Character 3 isn't in <cast>: use the numbers 1 to 2." }),
    ]);
  });

  it("keeps every message to numbers: a retry's correction note never quotes the answer's text", () => {
    const secret = "SECRET appearance text";
    const result = parseCastLooks({ characters: [look(1, secret), look(1, secret), look(5, secret)], skipped: [] }, 3);
    expect(result.success).toBe(false);
    const note = buildSchemaCorrection(result.error!.issues);
    expect(note).not.toContain("SECRET");
    expect(note).toContain("Character 1 is listed more than once.");
    expect(note).toContain("Character 5 isn't in <cast>: use the numbers 1 to 3.");
    expect(note).toContain("Missing characters: 2, 3.");
  });

  it("validates every field: storable, trimmed, not empty", () => {
    const nul = parseCastLooks({ characters: [{ ...look(1), wardrobe: "Coat\u0000" }], skipped: [] }, 1);
    expect(nul.error?.issues).toEqual([
      expect.objectContaining({ path: ["characters", 0, "wardrobe"], message: STORABLE_TEXT_MESSAGE }),
    ]);
    expect(parseCastLooks({ characters: [{ ...look(1), appearance: "   " }], skipped: [] }, 1).success).toBe(false);
    const trimmed = parseCastLooks({ characters: [{ ...look(1), appearance: "  Dark braid.  " }], skipped: [] }, 1);
    expect(trimmed.data?.characters[0].appearance).toBe("Dark braid.");
    expect(parseCastLooks({ characters: [], skipped: [] }, 1).success).toBe(false);
    expect(parseCastLooks({ characters: [{ number: 1 }], skipped: [] }, 1).success).toBe(false);
    expect(parseCastLooks(null, 1).success).toBe(false);
  });

  it("only takes a cast size the schema can express", () => {
    expect(() => parseCastLooks(answer([1]), 0)).toThrow(RangeError);
    expect(() => parseCastLooks(answer([1]), VISUAL_BIBLE_LIMITS.castMax + 1)).toThrow(RangeError);
  });
});

describe("parseCharacterLook", () => {
  it("is a cast of one: number 1, drafted or skipped", () => {
    expect(parseCharacterLook(answer([1])).success).toBe(true);
    expect(parseCharacterLook({ characters: [], skipped: [1] }).success).toBe(true);
  });

  it("refuses both, neither, a second entry and any other number", () => {
    expect(messages(parseCharacterLook(answer([1], [1])))).toEqual(["Character 1 is listed more than once."]);
    expect(messages(parseCharacterLook({ characters: [], skipped: [] }))).toEqual([
      'Missing character 1. Return it once, in "characters" or in "skipped".',
    ]);
    expect(messages(parseCharacterLook(answer([2])))).toEqual([
      "Character 2 isn't in <cast>: use the number 1.",
      'Missing character 1. Return it once, in "characters" or in "skipped".',
    ]);
    expect(parseCharacterLook(answer([1, 1])).success).toBe(false);
  });
});

describe("the stored result", () => {
  const cast = [
    { number: 1, name: "Mara Quinn", nameKey: "mara quinn" },
    { number: 2, name: "Elias Venn", nameKey: "elias venn" },
    { number: 3, name: "Juno Park", nameKey: "juno park" },
  ];

  it("maps each number to the bible name the server gave it, in cast order", () => {
    const result = toVisualBibleResult({ characters: [look(3, "Round glasses."), look(1)], skipped: [2] }, cast);
    expect(result).toEqual({
      characters: [
        { nameKey: "mara quinn", name: "Mara Quinn", ...omitNumber(look(1)) },
        { nameKey: "juno park", name: "Juno Park", ...omitNumber(look(3, "Round glasses.")) },
      ],
      skipped: [{ nameKey: "elias venn", name: "Elias Venn" }],
    });
    expect(parseVisualBibleResult(result, "cast_looks").success).toBe(true);
  });

  it("maps a redraft's number 1 to its character", () => {
    const result = toVisualBibleResult({ characters: [look(1)], skipped: [] }, [{ number: 1, name: "Juno Park", nameKey: "juno park" }]);
    expect(result.characters.map((entry) => entry.name)).toEqual(["Juno Park"]);
    expect(parseVisualBibleResult(result, "character_look").success).toBe(true);
  });

  it("never invents a character: a number outside the cast is a programming error", () => {
    expect(() => toVisualBibleResult({ characters: [look(4)], skipped: [] }, cast)).toThrow(RangeError);
    expect(() => toVisualBibleResult({ characters: [], skipped: [9] }, cast)).toThrow(RangeError);
  });

  it("is validated on read: keys match their names, each character once, the kind's shape", () => {
    const valid = toVisualBibleResult({ characters: [look(1), look(2)], skipped: [3] }, cast);
    expect(parseVisualBibleResult(valid, "cast_looks").success).toBe(true);
    const mismatched = { ...valid, characters: [{ ...valid.characters[0], nameKey: "elias venn" }, valid.characters[1]] };
    expect(parseVisualBibleResult(mismatched, "cast_looks").success).toBe(false);
    const twice = { ...valid, skipped: [{ nameKey: "mara quinn", name: "Mara Quinn" }] };
    expect(parseVisualBibleResult(twice, "cast_looks").success).toBe(false);
    // A completed run drafted something; a redraft is exactly its one character.
    expect(parseVisualBibleResult({ characters: [], skipped: valid.skipped }, "cast_looks").success).toBe(false);
    expect(parseVisualBibleResult(valid, "character_look").success).toBe(false);
    expect(parseVisualBibleResult({ characters: [valid.characters[0]], skipped: valid.skipped }, "character_look").success).toBe(false);
    for (const bad of [null, "text", [], { characters: "x", skipped: [] }, { characters: [{ ...valid.characters[0], appearance: "" }], skipped: [] }]) {
      expect(parseVisualBibleResult(bad, "cast_looks").success).toBe(false);
    }
  });

  it("keeps the profile's limits and storable text on read", () => {
    const [entry] = toVisualBibleResult({ characters: [look(1)], skipped: [] }, cast).characters;
    const read = (changes: object) => parseVisualBibleResult({ characters: [{ ...entry, ...changes }], skipped: [] }, "cast_looks").success;
    expect(read({ appearance: cjk(MEDIA_LIMITS.appearanceMaxChars) })).toBe(true);
    expect(read({ appearance: cjk(MEDIA_LIMITS.appearanceMaxChars + 1) })).toBe(false);
    expect(read({ wardrobe: cjk(MEDIA_LIMITS.wardrobeMaxChars + 1) })).toBe(false);
    expect(read({ consistentTraits: cjk(MEDIA_LIMITS.traitsMaxChars + 1) })).toBe(false);
    expect(read({ consistentTraits: "a\ud800" })).toBe(false);
  });

  it("keys names as the database does (lower(trim(name))), also when lower-casing lengthens one", () => {
    expect(lookNameKey("  Mara Quinn ")).toBe("mara quinn");
    expect(lookNameKey("苏晴")).toBe("苏晴");
    const long = "İ".repeat(VISUAL_BIBLE_LIMITS.nameMax);
    expect(lookNameKey(long).length).toBe(2 * VISUAL_BIBLE_LIMITS.nameMax);
    const result = toVisualBibleResult({ characters: [look(1)], skipped: [] }, [{ number: 1, name: long, nameKey: lookNameKey(long) }]);
    expect(parseVisualBibleResult(result, "character_look").success).toBe(true);
  });

  it("stays far below the result column's size check at its largest (CJK, 3 bytes a character)", () => {
    const names = Array.from({ length: VISUAL_BIBLE_LIMITS.castMax }, (_, index) => {
      const name = `${index}${cjk(VISUAL_BIBLE_LIMITS.nameMax - 1)}`;
      return { number: index + 1, name, nameKey: lookNameKey(name) };
    });
    const result = toVisualBibleResult(maximalAnswer(VISUAL_BIBLE_LIMITS.castMax), names);
    expect(visualBibleResultSchema.safeParse(result).success).toBe(true);
    // ~37 KB of JSON; the jsonb column's check (pg_column_size, visual_bible_runs) must allow it with room to spare.
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(40_000);
  });
});

/** A look's fields without its number (as the stored result keeps them). */
function omitNumber(value: ReturnType<typeof look>) {
  return { appearance: value.appearance, wardrobe: value.wardrobe, consistentTraits: value.consistentTraits };
}
