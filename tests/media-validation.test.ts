import { describe, expect, it } from "vitest";

import { MEDIA_LIMITS } from "@/lib/config/media";
import {
  assetIdSchema,
  cancelMediaJobSchema,
  characterProfileSchema,
  createShotSchema,
  startCharacterReferenceSchema,
  startKeyframeSchema,
  startVideoClipSchema,
} from "@/lib/validation/media";

const ID = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
const ID2 = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ID3 = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ID4 = "e4eaaaf2-d142-11e1-b3e4-080027620cdd";

function messages(result: { success: boolean; error?: { issues: { message: string; path: PropertyKey[] }[] } }) {
  return (result.error?.issues ?? []).map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

const SHOT = {
  episodeVersionId: ID,
  sceneNumber: 2,
  prompt: "She opens the door; rain behind her.",
  durationSeconds: 5,
  audioMode: "native",
  characterIds: [ID2],
};

describe("start and cancel schemas", () => {
  it("accept a request id and the subject id (lower-cased)", () => {
    expect(startCharacterReferenceSchema.parse({ requestId: ID, characterId: ID2.toUpperCase() })).toEqual({ requestId: ID, characterId: ID2 });
    expect(startKeyframeSchema.parse({ requestId: ID.toUpperCase(), shotId: ID2 })).toEqual({ requestId: ID, shotId: ID2 });
    expect(startVideoClipSchema.parse({ requestId: ID, shotId: ID2 })).toEqual({ requestId: ID, shotId: ID2 });
    expect(cancelMediaJobSchema.parse({ jobId: ID })).toEqual({ jobId: ID });
  });

  it("refuse missing or malformed ids with a user message", () => {
    expect(messages(startKeyframeSchema.safeParse({ requestId: "x", shotId: ID }))).toEqual(["requestId: Please reload the page and try again."]);
    expect(messages(startVideoClipSchema.safeParse({ requestId: ID, shotId: "../etc" }))).toEqual(["shotId: Shot not found."]);
    expect(messages(startCharacterReferenceSchema.safeParse({ requestId: ID }))).toEqual(["characterId: Character not found."]);
    expect(messages(cancelMediaJobSchema.safeParse({ jobId: 7 }))).toEqual(["jobId: Generation not found."]);
  });

  it("strip anything the client must never choose (cost, model, provider, user)", () => {
    const parsed = startVideoClipSchema.parse({
      requestId: ID,
      shotId: ID2,
      cost: 0,
      credits: 1,
      model: "expensive",
      provider: "other",
      userId: ID3,
      estimateUsdMicros: 0,
    });
    expect(parsed).toEqual({ requestId: ID, shotId: ID2 });
  });
});

describe("characterProfileSchema", () => {
  it("accepts empty fields and trims, normalizes line endings and drops NUL", () => {
    expect(characterProfileSchema.parse({ appearance: "", wardrobe: "", consistentTraits: "" })).toEqual({
      appearance: "",
      wardrobe: "",
      consistentTraits: "",
    });
    expect(
      characterProfileSchema.parse({ appearance: "  Tall,\r\nshort black hair\u0000 ", wardrobe: "Red coat", consistentTraits: "Scar over left eye" }),
    ).toEqual({ appearance: "Tall,\nshort black hair", wardrobe: "Red coat", consistentTraits: "Scar over left eye" });
  });

  it.each([
    ["appearance", MEDIA_LIMITS.appearanceMaxChars],
    ["wardrobe", MEDIA_LIMITS.wardrobeMaxChars],
    ["consistentTraits", MEDIA_LIMITS.traitsMaxChars],
  ])("bounds %s at %d characters (CRLF counted once)", (field, max) => {
    const base = { appearance: "", wardrobe: "", consistentTraits: "" };
    expect(characterProfileSchema.safeParse({ ...base, [field]: "a".repeat(max) }).success).toBe(true);
    expect(characterProfileSchema.safeParse({ ...base, [field]: `${"a".repeat(max - 1)}\r\n` }).success).toBe(true);
    const result = characterProfileSchema.safeParse({ ...base, [field]: "a".repeat(max + 1) });
    expect(result.success).toBe(false);
    expect(messages(result)[0]).toMatch(new RegExp(`^${field}: Keep the .+ under ${max} characters\\.$`));
  });

  it("refuses text Postgres can't store (a lone surrogate) and non-strings", () => {
    const result = characterProfileSchema.safeParse({ appearance: "bad \ud800 text", wardrobe: "", consistentTraits: "" });
    expect(messages(result)).toEqual(["appearance: Use plain text without special characters."]);
    expect(characterProfileSchema.safeParse({ appearance: 5, wardrobe: "", consistentTraits: "" }).success).toBe(false);
  });
});

describe("createShotSchema", () => {
  it("accepts a shot from JSON or a form (numbers as strings)", () => {
    expect(createShotSchema.parse(SHOT)).toEqual(SHOT);
    expect(createShotSchema.parse({ ...SHOT, sceneNumber: "2", durationSeconds: " 8 ", audioMode: "off", characterIds: [] })).toEqual({
      ...SHOT,
      durationSeconds: 8,
      audioMode: "off",
      characterIds: [],
    });
  });

  it("trims the prompt, drops NUL and bounds it", () => {
    expect(createShotSchema.parse({ ...SHOT, prompt: "  a\u0000b\r\nc  " }).prompt).toBe("ab\nc");
    expect(createShotSchema.safeParse({ ...SHOT, prompt: "p".repeat(MEDIA_LIMITS.promptMaxChars) }).success).toBe(true);
    expect(messages(createShotSchema.safeParse({ ...SHOT, prompt: "p".repeat(MEDIA_LIMITS.promptMaxChars + 1) }))).toEqual([
      "prompt: Keep the prompt under 2,000 characters.",
    ]);
    expect(messages(createShotSchema.safeParse({ ...SHOT, prompt: "   \u0000 " }))).toEqual(["prompt: Write the prompt."]);
  });

  it.each([0, -1, 13, 2.5, "two", "", "1e1", null])("refuses scene number %j", (sceneNumber) => {
    expect(messages(createShotSchema.safeParse({ ...SHOT, sceneNumber }))).toEqual(["sceneNumber: Choose a scene."]);
  });

  it.each([3, 6, 10, 15, 0, "5.0", "x", 5.5])("refuses clip length %j (only the supported durations)", (durationSeconds) => {
    expect(messages(createShotSchema.safeParse({ ...SHOT, durationSeconds }))).toEqual(["durationSeconds: Choose a clip length."]);
  });

  it("refuses unknown audio modes", () => {
    for (const audioMode of ["NATIVE", "on", "", null]) {
      expect(messages(createShotSchema.safeParse({ ...SHOT, audioMode })), String(audioMode)).toEqual([
        "audioMode: Choose whether the clip has sound.",
      ]);
    }
  });

  it(`allows at most ${MEDIA_LIMITS.maxCharactersPerShot} distinct characters`, () => {
    expect(createShotSchema.parse({ ...SHOT, characterIds: [ID2, ID3, ID4] }).characterIds).toEqual([ID2, ID3, ID4]);
    expect(messages(createShotSchema.safeParse({ ...SHOT, characterIds: [ID, ID2, ID3, ID4] }))).toEqual([
      "characterIds: Choose at most 3 characters.",
    ]);
    // The same character twice (also in another letter case).
    expect(messages(createShotSchema.safeParse({ ...SHOT, characterIds: [ID2, ID2.toUpperCase()] }))).toEqual([
      "characterIds: Choose each character once.",
    ]);
    expect(messages(createShotSchema.safeParse({ ...SHOT, characterIds: ["nope"] }))).toEqual(["characterIds.0: Character not found."]);
    expect(messages(createShotSchema.safeParse({ ...SHOT, characterIds: ID2 }))).toEqual(["characterIds: Character not found."]);
  });

  it("never takes aspect, resolution, cost, model or ownership from the client", () => {
    const parsed = createShotSchema.parse({ ...SHOT, aspect: "16:9", resolution: "4k", cost: 0, model: "m", userId: ID3, storyId: ID4 });
    expect(Object.keys(parsed).sort()).toEqual(["audioMode", "characterIds", "durationSeconds", "episodeVersionId", "prompt", "sceneNumber"]);
  });
});

describe("assetIdSchema", () => {
  it("accepts a UUID (lower-cased) and nothing else", () => {
    expect(assetIdSchema.parse(ID.toUpperCase())).toBe(ID);
    for (const value of ["", "1", `${ID}.png`, `${ID}/../x`, "6f9619ff8b864d01b42d00c04fc964ff", null]) {
      expect(assetIdSchema.safeParse(value).success, String(value)).toBe(false);
    }
  });
});
