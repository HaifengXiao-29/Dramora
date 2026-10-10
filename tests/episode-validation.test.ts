import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EPISODE_LIMITS, EPISODE_OPERATIONS } from "@/lib/config/episodes";
import { STORY_LIMITS } from "@/lib/config/stories";
import {
  episodeNumberSchema,
  generateEpisodeSchema,
  restoreEpisodeVersionSchema,
  saveEpisodeEditSchema,
} from "@/lib/validation/episode";

const REQUEST_ID = "7d0e9c2a-4b1f-4c3e-9a8d-2f6b5e1c0a93";
const STORY_ID = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const VERSION_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const USER_ID = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

/** A form submission as the browser sends it (all strings). */
const generateForm = (overrides: Record<string, unknown> = {}) => ({
  requestId: REQUEST_ID,
  storyId: STORY_ID,
  episodeNumber: "3",
  baseVersionId: "",
  operation: "episode",
  target: "",
  direction: "",
  ...overrides,
});

const editForm = (overrides: Record<string, unknown> = {}) => ({
  requestId: REQUEST_ID,
  storyId: STORY_ID,
  episodeNumber: "3",
  baseVersionId: VERSION_ID,
  scriptText: "EPISODE 3 — THE LEDGER TURNS\n\nSCENE 1 — ARCHIVE — DAY",
  ...overrides,
});

type Parser = {
  safeParse: (value: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } };
};

function errorsOf(schema: Parser, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success).toBe(false);
  const errors: Record<string, string[]> = {};
  for (const issue of result.error?.issues ?? []) (errors[String(issue.path[0])] ??= []).push(issue.message);
  return errors;
}

describe("episodeNumberSchema", () => {
  it("parses 1…20 from a URL or form value", () => {
    expect(STORY_LIMITS.episodesMax).toBe(20);
    expect(episodeNumberSchema.parse("1")).toBe(1);
    expect(episodeNumberSchema.parse(" 7 ")).toBe(7);
    expect(episodeNumberSchema.parse("07")).toBe(7);
    expect(episodeNumberSchema.parse("20")).toBe(20);
  });

  it("rejects anything else as 'Episode not found.'", () => {
    for (const value of ["0", "00", "21", "99", "100", "-1", "1.5", "1e1", "abc", "", " ", "0x1", "3; drop table", "3/edit"]) {
      const result = episodeNumberSchema.safeParse(value);
      expect(result.success, value).toBe(false);
      expect(result.error?.issues[0].message, value).toBe("Episode not found.");
    }
    for (const value of [3, null, undefined, ["3"]]) {
      expect(episodeNumberSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("generateEpisodeSchema", () => {
  it("parses a whole-episode generation without a target or base", () => {
    expect(generateEpisodeSchema.parse(generateForm({ target: "  " }))).toEqual({
      requestId: REQUEST_ID,
      storyId: STORY_ID,
      episodeNumber: 3,
      baseVersionId: null,
      operation: "episode",
      target: null,
      direction: null,
    });
  });

  it("parses a scene regeneration on the version the page showed", () => {
    expect(
      generateEpisodeSchema.parse(generateForm({ operation: "scene", target: " 2 ", baseVersionId: ` ${VERSION_ID} ` })),
    ).toEqual({
      requestId: REQUEST_ID,
      storyId: STORY_ID,
      episodeNumber: 3,
      baseVersionId: VERSION_ID,
      operation: "scene",
      target: 2,
      direction: null,
    });
  });

  it("parses a dialogue regeneration of one scene on the version the page showed", () => {
    expect(
      generateEpisodeSchema.parse(
        generateForm({ operation: "dialogue", target: "4", baseVersionId: VERSION_ID, direction: " Colder. " }),
      ),
    ).toEqual({
      requestId: REQUEST_ID,
      storyId: STORY_ID,
      episodeNumber: 3,
      baseVersionId: VERSION_ID,
      operation: "dialogue",
      target: 4,
      direction: "Colder.",
    });
  });

  it("carries the base version as a UUID, or none before the first script", () => {
    expect(generateEpisodeSchema.parse(generateForm({ baseVersionId: VERSION_ID })).baseVersionId).toBe(VERSION_ID);
    expect(generateEpisodeSchema.parse(generateForm({ baseVersionId: "  " })).baseVersionId).toBeNull();
    for (const baseVersionId of ["v3", "1", `${VERSION_ID}'--`, `${VERSION_ID},${REQUEST_ID}`]) {
      expect(errorsOf(generateEpisodeSchema, generateForm({ baseVersionId })).baseVersionId, String(baseVersionId)).toEqual([
        "Please reload the page and try again.",
      ]);
    }
    // Forms always send a string (getFormString); anything else is rejected too.
    expect(errorsOf(generateEpisodeSchema, generateForm({ baseVersionId: undefined })).baseVersionId).toHaveLength(1);
  });

  it("accepts exactly the paid operations (edits are a separate, free action)", () => {
    expect([...EPISODE_OPERATIONS].sort()).toEqual(["dialogue", "episode", "scene"]);
    for (const operation of ["", "edit", "Episode", "Dialogue", "dialog", "lines", "story", "outline", "character", "video", undefined]) {
      expect(errorsOf(generateEpisodeSchema, generateForm({ operation })).operation, String(operation)).toHaveLength(1);
    }
  });

  it("refuses a target for a whole episode", () => {
    for (const target of ["0", "1", "5"]) {
      expect(errorsOf(generateEpisodeSchema, generateForm({ operation: "episode", target })).target).toEqual([
        "Choose what to regenerate.",
      ]);
    }
  });

  it.each(["scene", "dialogue"])("requires a scene number from 1 to the most scenes a script can have (%s)", (operation) => {
    expect(EPISODE_LIMITS.scenesMax).toBe(12);
    expect(generateEpisodeSchema.parse(generateForm({ operation, target: "1" })).target).toBe(1);
    expect(generateEpisodeSchema.parse(generateForm({ operation, target: "12" })).target).toBe(12);
    for (const target of ["", "0", "13", "20"]) {
      expect(errorsOf(generateEpisodeSchema, generateForm({ operation, target })).target, target).toEqual([
        "Choose what to regenerate.",
      ]);
    }
  });

  it.each(["scene", "dialogue"])("accepts only small whole-number targets (%s)", (operation) => {
    for (const target of ["-1", "1.5", "1e1", "100", "abc", "0x1", "1,2", "1 or 1=1"]) {
      expect(errorsOf(generateEpisodeSchema, generateForm({ operation, target })).target, target).toBeDefined();
    }
  });

  it("bounds the direction, strips NUL characters and treats blank as none", () => {
    const { directionMax } = EPISODE_LIMITS;
    expect(directionMax).toBe(500);
    expect(generateEpisodeSchema.parse(generateForm({ direction: "  \n " })).direction).toBeNull();
    expect(generateEpisodeSchema.parse(generateForm({ direction: "\u0000" })).direction).toBeNull();
    expect(generateEpisodeSchema.parse(generateForm({ direction: " Make it\u0000 darker.\nAnd faster. " })).direction).toBe(
      "Make it darker.\nAnd faster.",
    );
    expect(generateEpisodeSchema.parse(generateForm({ direction: ` ${"d".repeat(directionMax)} ` })).direction).toHaveLength(
      directionMax,
    );
    expect(errorsOf(generateEpisodeSchema, generateForm({ direction: "d".repeat(directionMax + 1) })).direction).toEqual([
      "Keep the direction under 500 characters.",
    ]);
  });

  it("requires GUID request and story ids and a valid episode number", () => {
    const errors = errorsOf(
      generateEpisodeSchema,
      generateForm({ requestId: "nope", storyId: "../../admin", episodeNumber: "21" }),
    );
    expect(errors.requestId).toEqual(["Please reload the page and try again."]);
    expect(errors.storyId).toEqual(["Story not found."]);
    expect(errors.episodeNumber).toEqual(["Episode not found."]);
    expect(errorsOf(generateEpisodeSchema, generateForm({ requestId: undefined })).requestId).toEqual([
      "Please reload the page and try again.",
    ]);
  });

  it("drops fields the client must not control (cost, model, user, tokens, provider)", () => {
    const result = generateEpisodeSchema.parse(
      generateForm({
        userId: USER_ID,
        amount: "0",
        cost: "0",
        creditsCharged: "0",
        model: "cheap",
        provider: "free",
        maxOutputTokens: "999999",
        episodeId: VERSION_ID,
      }),
    );
    expect(Object.keys(result).sort()).toEqual([
      "baseVersionId",
      "direction",
      "episodeNumber",
      "operation",
      "requestId",
      "storyId",
      "target",
    ]);
  });
});

describe("line endings", () => {
  it("counts a CRLF line break (as form posts send it) once, and stores LF", () => {
    const lines = Array.from({ length: 2000 }, () => "x".repeat(18)).join("\r\n"); // 37,998 chars as LF, 39,997 as CRLF
    const parsed = saveEpisodeEditSchema.parse(editForm({ scriptText: lines }));
    expect(parsed.scriptText).not.toContain("\r");
    expect(parsed.scriptText.length).toBe(2000 * 18 + 1999);
    expect(generateEpisodeSchema.parse(generateForm({ direction: "a\r\nb\rc" })).direction).toBe("a\nb\nc");
  });
});

describe("saveEpisodeEditSchema", () => {
  it("parses an edit of the version the page showed", () => {
    expect(saveEpisodeEditSchema.parse(editForm())).toEqual({
      requestId: REQUEST_ID,
      storyId: STORY_ID,
      episodeNumber: 3,
      baseVersionId: VERSION_ID,
      scriptText: "EPISODE 3 — THE LEDGER TURNS\n\nSCENE 1 — ARCHIVE — DAY",
    });
  });

  it("requires the base version (an edit is always made on a script)", () => {
    for (const baseVersionId of ["", "  ", "v1", undefined]) {
      expect(errorsOf(saveEpisodeEditSchema, editForm({ baseVersionId })).baseVersionId, String(baseVersionId)).toEqual([
        "Please reload the page and try again.",
      ]);
    }
  });

  it("trims the text, strips NUL characters and keeps its lines", () => {
    expect(saveEpisodeEditSchema.parse(editForm({ scriptText: "\n  SCENE 1\u0000\n\n  MARA:\n  Hello.  \n" })).scriptText).toBe(
      "SCENE 1\n\n  MARA:\n  Hello.",
    );
  });

  it("refuses an empty or over-long script", () => {
    const { scriptTextMax } = EPISODE_LIMITS;
    for (const scriptText of ["", "   \n\t ", "\u0000\u0000", undefined]) {
      const errors = errorsOf(saveEpisodeEditSchema, editForm({ scriptText }));
      expect(errors.scriptText, JSON.stringify(scriptText)).toHaveLength(1);
    }
    expect(errorsOf(saveEpisodeEditSchema, editForm({ scriptText: " " })).scriptText).toEqual(["The script can't be empty."]);
    expect(errorsOf(saveEpisodeEditSchema, editForm({ scriptText: "s".repeat(scriptTextMax + 1) })).scriptText).toEqual([
      "Keep the script under 40,000 characters.",
    ]);
    expect(saveEpisodeEditSchema.parse(editForm({ scriptText: ` ${"s".repeat(scriptTextMax)}\n` })).scriptText).toHaveLength(
      scriptTextMax,
    );
  });

  it("requires GUID ids and a valid episode number", () => {
    const errors = errorsOf(saveEpisodeEditSchema, editForm({ requestId: "1", storyId: "x", episodeNumber: "0" }));
    expect(errors.requestId).toEqual(["Please reload the page and try again."]);
    expect(errors.storyId).toEqual(["Story not found."]);
    expect(errors.episodeNumber).toEqual(["Episode not found."]);
  });

  it("drops fields the client must not control (content, cost, user, version number)", () => {
    const result = saveEpisodeEditSchema.parse(
      editForm({ userId: USER_ID, content: "{}", creditsCharged: "5", versionNumber: "1", kind: "episode", model: "x" }),
    );
    expect(Object.keys(result).sort()).toEqual(["baseVersionId", "episodeNumber", "requestId", "scriptText", "storyId"]);
  });
});

describe("restoreEpisodeVersionSchema", () => {
  it("accepts GUIDs and an episode number 1…20 only", () => {
    expect(restoreEpisodeVersionSchema.safeParse({ storyId: STORY_ID, episodeNumber: 3, versionId: VERSION_ID }).success).toBe(true);
    expect(restoreEpisodeVersionSchema.safeParse({ storyId: STORY_ID, episodeNumber: 20, versionId: VERSION_ID }).success).toBe(true);
    for (const input of [
      { storyId: STORY_ID, episodeNumber: 0, versionId: VERSION_ID },
      { storyId: STORY_ID, episodeNumber: 21, versionId: VERSION_ID },
      { storyId: STORY_ID, episodeNumber: 1.5, versionId: VERSION_ID },
      { storyId: STORY_ID, episodeNumber: Number.NaN, versionId: VERSION_ID },
      { storyId: STORY_ID, episodeNumber: "3", versionId: VERSION_ID },
      { storyId: STORY_ID, episodeNumber: 3, versionId: "1" },
      { storyId: STORY_ID, episodeNumber: 3, versionId: `${VERSION_ID}' or '1'='1` },
      { storyId: "", episodeNumber: 3, versionId: VERSION_ID },
      { storyId: `${STORY_ID}/edit`, episodeNumber: 3, versionId: VERSION_ID },
    ]) {
      expect(restoreEpisodeVersionSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });
});

describe("limits match the database", () => {
  it("matches the CHECK constraints of the episodes migration", () => {
    const migration = readFileSync("supabase/migrations/20261007120000_episodes.sql", "utf8");
    expect(migration).toContain(`episode_number between 1 and ${STORY_LIMITS.episodesMax}`);
    expect(migration).toContain(`char_length(direction) <= ${EPISODE_LIMITS.directionMax}`);
    expect(migration).toContain(`char_length(script_text) between 1 and ${EPISODE_LIMITS.scriptTextMax}`);
    // Scene numbers (targets) fit the column's range.
    expect(migration).toContain("target between 1 and 20");
    expect(EPISODE_LIMITS.scenesMax).toBeLessThanOrEqual(20);
    expect(migration).toContain("kind in ('episode', 'scene', 'edit')");
  });
});
