import { describe, expect, it } from "vitest";

import { MEDIA_LIMITS } from "@/lib/config/media";
import {
  approveKeyframeSchema,
  approveReferenceSchema,
  assetIdSchema,
  cancelMediaJobSchema,
  characterProfileSchema,
  clearReferenceSchema,
  createShotSchema,
  removeShotSchema,
  saveCharacterProfileSchema,
  selectTakeSchema,
  startCharacterReferenceSchema,
  startKeyframeSchema,
  startVideoClipSchema,
  updateShotSchema,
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
    expect(startCharacterReferenceSchema.parse({ requestId: ID, characterId: ID2.toUpperCase(), shownRevision: 3 })).toEqual({
      requestId: ID,
      characterId: ID2,
      shownRevision: 3,
    });
    expect(startKeyframeSchema.parse({ requestId: ID.toUpperCase(), shotId: ID2, shotRevision: 1 })).toEqual({
      requestId: ID,
      shotId: ID2,
      shotRevision: 1,
    });
    expect(startVideoClipSchema.parse({ requestId: ID, shotId: ID2, shotRevision: "4" })).toEqual({ requestId: ID, shotId: ID2, shotRevision: 4 });
    expect(cancelMediaJobSchema.parse({ jobId: ID })).toEqual({ jobId: ID });
  });

  it("refuse missing or malformed ids with a user message", () => {
    expect(messages(startKeyframeSchema.safeParse({ requestId: "x", shotId: ID, shotRevision: 1 }))).toEqual([
      "requestId: Please reload the page and try again.",
    ]);
    expect(messages(startVideoClipSchema.safeParse({ requestId: ID, shotId: "../etc", shotRevision: 1 }))).toEqual(["shotId: Shot not found."]);
    expect(messages(startCharacterReferenceSchema.safeParse({ requestId: ID, shownRevision: 1 }))).toEqual(["characterId: Character not found."]);
    expect(messages(cancelMediaJobSchema.safeParse({ jobId: 7 }))).toEqual(["jobId: Generation not found."]);
  });

  it("strip anything the client must never choose (cost, model, provider, user)", () => {
    const parsed = startVideoClipSchema.parse({
      requestId: ID,
      shotId: ID2,
      shotRevision: 2,
      cost: 0,
      credits: 1,
      model: "expensive",
      provider: "other",
      userId: ID3,
      estimateUsdMicros: 0,
    });
    expect(parsed).toEqual({ requestId: ID, shotId: ID2, shotRevision: 2 });
  });
});

describe("the shown profile revision of a character-reference start", () => {
  it("is required, a whole number of at least 1, from JSON or a form", () => {
    const base = { requestId: ID, characterId: ID2 };
    expect(startCharacterReferenceSchema.parse({ ...base, shownRevision: 1 }).shownRevision).toBe(1);
    expect(startCharacterReferenceSchema.parse({ ...base, shownRevision: " 12 " }).shownRevision).toBe(12);
    expect(startCharacterReferenceSchema.parse({ ...base, shownRevision: 2_147_483_647 }).shownRevision).toBe(2_147_483_647);
    for (const shownRevision of [undefined, null, 0, -1, 1.5, "1.5", "", "x", "1e3", 2_147_483_648, "99999999999", Number.NaN]) {
      expect(messages(startCharacterReferenceSchema.safeParse({ ...base, shownRevision })), String(shownRevision)).toEqual([
        "shownRevision: Please reload the page and try again.",
      ]);
    }
  });
});

describe("saveCharacterProfileSchema", () => {
  const SAVE = { storyId: ID, name: "Mara Quinn", appearance: "Short dark hair", wardrobe: "", consistentTraits: "", shownRevision: 0 };

  it("accepts the story, the bible name, the three fields and the shown revision (0 = no profile yet)", () => {
    expect(saveCharacterProfileSchema.parse({ ...SAVE, storyId: ID.toUpperCase(), name: "  Mara Quinn\u0000 ", shownRevision: "0" })).toEqual({
      ...SAVE,
      storyId: ID,
    });
    expect(saveCharacterProfileSchema.parse({ ...SAVE, shownRevision: 7 }).shownRevision).toBe(7);
    // The fields follow characterProfileSchema (trim, CRLF → LF, NUL dropped).
    expect(saveCharacterProfileSchema.parse({ ...SAVE, appearance: " Tall,\r\nfreckles\u0000 " }).appearance).toBe("Tall,\nfreckles");
  });

  it("refuses a missing or unusable story, name or revision with a reload message", () => {
    expect(messages(saveCharacterProfileSchema.safeParse({ ...SAVE, storyId: "x" }))).toEqual(["storyId: Story not found."]);
    for (const name of ["", "   ", "\u0000", "n".repeat(81), "bad \ud800", 5, null]) {
      expect(messages(saveCharacterProfileSchema.safeParse({ ...SAVE, name })), String(name)).toEqual([
        "name: Please reload the page and try again.",
      ]);
    }
    expect(saveCharacterProfileSchema.safeParse({ ...SAVE, name: "n".repeat(80) }).success).toBe(true);
    for (const shownRevision of [undefined, -1, 0.5, "x", "-1", 2_147_483_648]) {
      expect(messages(saveCharacterProfileSchema.safeParse({ ...SAVE, shownRevision })), String(shownRevision)).toEqual([
        "shownRevision: Please reload the page and try again.",
      ]);
    }
  });

  it("bounds the fields like characterProfileSchema", () => {
    const result = saveCharacterProfileSchema.safeParse({ ...SAVE, appearance: "a".repeat(MEDIA_LIMITS.appearanceMaxChars + 1) });
    expect(messages(result)).toEqual([`appearance: Keep the appearance under ${MEDIA_LIMITS.appearanceMaxChars} characters.`]);
  });

  it("never takes ownership, the character id or the revision to write from the client", () => {
    const parsed = saveCharacterProfileSchema.parse({ ...SAVE, userId: ID3, characterId: ID4, profileRevision: 99, approvedAssetId: ID2 });
    expect(Object.keys(parsed).sort()).toEqual(["appearance", "consistentTraits", "name", "shownRevision", "storyId", "wardrobe"]);
  });
});

describe("approve and clear reference schemas", () => {
  it("take only the character and (to approve) the image, lower-cased", () => {
    expect(approveReferenceSchema.parse({ characterId: ID.toUpperCase(), assetId: ID2.toUpperCase(), userId: ID3 })).toEqual({
      characterId: ID,
      assetId: ID2,
    });
    expect(clearReferenceSchema.parse({ characterId: ID, assetId: ID2 })).toEqual({ characterId: ID });
  });

  it("refuse malformed ids with a user message", () => {
    expect(messages(approveReferenceSchema.safeParse({ characterId: ID, assetId: "../x" }))).toEqual(["assetId: Image not found."]);
    expect(messages(approveReferenceSchema.safeParse({ characterId: "x", assetId: ID }))).toEqual(["characterId: Character not found."]);
    expect(messages(clearReferenceSchema.safeParse({}))).toEqual(["characterId: Character not found."]);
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

// ====================================================================== P1.3

describe("the shown shot revision of a keyframe or clip start", () => {
  it.each([
    ["startKeyframeSchema", startKeyframeSchema],
    ["startVideoClipSchema", startVideoClipSchema],
  ] as const)("%s requires a whole number of at least 1, from JSON or a form", (_name, schema) => {
    const base = { requestId: ID, shotId: ID2 };
    expect(schema.parse({ ...base, shotRevision: 1 }).shotRevision).toBe(1);
    expect(schema.parse({ ...base, shotRevision: " 12 " }).shotRevision).toBe(12);
    expect(schema.parse({ ...base, shotRevision: 2_147_483_647 }).shotRevision).toBe(2_147_483_647);
    for (const shotRevision of [undefined, null, 0, -1, 1.5, "1.5", "", "x", "1e3", 2_147_483_648, "99999999999", Number.NaN]) {
      expect(messages(schema.safeParse({ ...base, shotRevision })), String(shotRevision)).toEqual([
        "shotRevision: Please reload the page and try again.",
      ]);
    }
  });
});

describe("updateShotSchema", () => {
  const UPDATE = { shotId: ID, shotRevision: 3, prompt: "Rain on the glass.", durationSeconds: 8, audioMode: "off" };

  it("takes the shot, the shown revision and the direction (from JSON or a form), lower-casing the id", () => {
    expect(updateShotSchema.parse({ ...UPDATE, shotId: ID.toUpperCase() })).toEqual(UPDATE);
    expect(updateShotSchema.parse({ ...UPDATE, shotRevision: "3", durationSeconds: " 5 ", audioMode: "native" })).toEqual({
      ...UPDATE,
      durationSeconds: 5,
      audioMode: "native",
    });
  });

  it("bounds the direction exactly like createShotSchema", () => {
    expect(updateShotSchema.parse({ ...UPDATE, prompt: "  a\u0000b\r\nc  " }).prompt).toBe("ab\nc");
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, prompt: "p".repeat(MEDIA_LIMITS.promptMaxChars + 1) }))).toEqual([
      "prompt: Keep the prompt under 2,000 characters.",
    ]);
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, prompt: " " }))).toEqual(["prompt: Write the prompt."]);
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, prompt: "bad \ud800" }))).toEqual(["prompt: Use plain text without special characters."]);
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, durationSeconds: 6 }))).toEqual(["durationSeconds: Choose a clip length."]);
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, audioMode: "loud" }))).toEqual(["audioMode: Choose whether the clip has sound."]);
  });

  it("refuses a missing or unusable shot or revision with a user message", () => {
    expect(messages(updateShotSchema.safeParse({ ...UPDATE, shotId: "../x" }))).toEqual(["shotId: Shot not found."]);
    for (const shotRevision of [undefined, 0, -2, 2.5, "x"]) {
      expect(messages(updateShotSchema.safeParse({ ...UPDATE, shotRevision })), String(shotRevision)).toEqual([
        "shotRevision: Please reload the page and try again.",
      ]);
    }
  });

  it("never takes the pin, the characters, pointers, cost or ownership from the client", () => {
    const parsed = updateShotSchema.parse({
      ...UPDATE,
      episodeVersionId: ID2,
      sceneNumber: 4,
      characterIds: [ID3],
      keyframeAssetId: ID4,
      revision: 99,
      aspect: "16:9",
      cost: 0,
      userId: ID3,
    });
    expect(Object.keys(parsed).sort()).toEqual(["audioMode", "durationSeconds", "prompt", "shotId", "shotRevision"]);
  });
});

describe("removeShotSchema", () => {
  it("takes only the shot id (lower-cased)", () => {
    expect(removeShotSchema.parse({ shotId: ID.toUpperCase(), force: true, userId: ID2 })).toEqual({ shotId: ID });
    expect(messages(removeShotSchema.safeParse({}))).toEqual(["shotId: Shot not found."]);
    expect(messages(removeShotSchema.safeParse({ shotId: "x" }))).toEqual(["shotId: Shot not found."]);
  });
});

describe("approveKeyframeSchema and selectTakeSchema", () => {
  it.each([
    ["approveKeyframeSchema", approveKeyframeSchema, "Image not found."],
    ["selectTakeSchema", selectTakeSchema, "Clip not found."],
  ] as const)("%s takes the shot and an asset id, or null (an empty form field) to clear", (_name, schema, notFound) => {
    expect(schema.parse({ shotId: ID.toUpperCase(), assetId: ID2.toUpperCase(), userId: ID3 })).toEqual({ shotId: ID, assetId: ID2 });
    expect(schema.parse({ shotId: ID, assetId: null })).toEqual({ shotId: ID, assetId: null });
    expect(schema.parse({ shotId: ID, assetId: "" })).toEqual({ shotId: ID, assetId: null });
    // Clearing is never implied: a missing asset is invalid.
    expect(messages(schema.safeParse({ shotId: ID }))).toEqual([`assetId: ${notFound}`]);
    for (const assetId of ["../x", " ", 5, "null", `${ID}.mp4`]) {
      expect(messages(schema.safeParse({ shotId: ID, assetId })), String(assetId)).toEqual([`assetId: ${notFound}`]);
    }
    expect(messages(schema.safeParse({ shotId: "x", assetId: ID }))).toEqual(["shotId: Shot not found."]);
  });
});
