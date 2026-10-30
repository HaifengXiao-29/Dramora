import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  LINE_KINDS,
  SCENE_CHARACTERS_MAX,
  SCREENPLAY_MAX,
  dialogueLineIndices,
  dialogueRegenerationSchema,
  episodeScriptSchema,
  mergeDialogue,
  parseDialogueInScript,
  parseDialogueRegeneration,
  parseEpisodeScript,
  parseSceneInScript,
  parseSceneRegeneration,
  parseStoredEpisodeScript,
  sceneRegenerationSchema,
  type EpisodeScript,
  type Scene,
  type ScriptLine,
  withSpeakersInCast,
} from "@/lib/ai/schemas/episode";
import { EPISODE_LIMITS, TIMES_OF_DAY } from "@/lib/config/episodes";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { sampleEpisodeScript, sampleScene } from "@/tests/support/fake-ai";

type Loose = Record<string, unknown>;

/** A sample script with one change applied (the sample is a fresh object every call). */
function scriptWith(change: (script: EpisodeScript & Loose) => void, sceneCount = 3): unknown {
  const script = sampleEpisodeScript(sceneCount) as EpisodeScript & Loose;
  change(script);
  return script;
}

function pathsOf(result: { success: boolean; error?: z.ZodError }): string[] {
  expect(result.success).toBe(false);
  return result.error?.issues.map((issue) => issue.path.join(".")) ?? [];
}

const action = (text: string): ScriptLine => ({ kind: "action", character: null, text, direction: null });
const dialogue = (character: string | null, text: string, direction: string | null = null): ScriptLine => ({
  kind: "dialogue",
  character,
  text,
  direction,
});

/** Every string and array in a JSON schema has an upper bound. */
function unboundedNodes(node: unknown, path = "$"): string[] {
  if (!node || typeof node !== "object") return [];
  const schema = node as Loose;
  const found: string[] = [];
  if (schema.type === "string" && typeof schema.maxLength !== "number" && !Array.isArray(schema.enum)) found.push(path);
  if (schema.type === "array" && typeof schema.maxItems !== "number" && !Array.isArray(schema.prefixItems)) found.push(path);
  for (const [key, value] of Object.entries(schema)) {
    if (Array.isArray(value)) value.forEach((item, index) => found.push(...unboundedNodes(item, `${path}.${key}[${index}]`)));
    else if (value && typeof value === "object") found.push(...unboundedNodes(value, `${path}.${key}`));
  }
  return found;
}

/**
 * A valid 12-scene script whose rendered screenplay is exactly `length`
 * characters long (filled with 400-character action lines, the last one
 * shortened to hit the length).
 */
function scriptOfLength(length: number): EpisodeScript {
  const script = sampleEpisodeScript(EPISODE_LIMITS.scenesMax);
  let filler: ScriptLine | null = null;
  outer: for (let round = 0; round < EPISODE_LIMITS.linesPerSceneMax; round++) {
    for (const scene of script.scenes) {
      if (renderScreenplay(script).length >= length) break outer;
      if (scene.lines.length >= EPISODE_LIMITS.linesPerSceneMax) continue;
      filler = action("x".repeat(400));
      scene.lines.push(filler);
    }
  }
  const overflow = renderScreenplay(script).length - length;
  expect(filler).not.toBeNull();
  expect(overflow).toBeGreaterThanOrEqual(0);
  expect(overflow).toBeLessThan(400);
  filler!.text = "x".repeat(400 - overflow);
  expect(renderScreenplay(script)).toHaveLength(length);
  return script;
}

describe("episode output schemas are bounded", () => {
  it("detects unbounded strings and lists (the check itself works)", () => {
    const loose = z.object({ a: z.string(), b: z.array(z.string().max(2)), c: z.string().max(3).nullable() });
    expect(unboundedNodes(z.toJSONSchema(loose))).toEqual(["$.properties.a", "$.properties.b"]);
  });

  it.each([
    ["episodeScriptSchema", episodeScriptSchema],
    ["sceneRegenerationSchema", sceneRegenerationSchema],
    ["dialogueRegenerationSchema", dialogueRegenerationSchema],
  ] as const)("%s bounds every string and list", (_name, schema) => {
    expect(unboundedNodes(z.toJSONSchema(schema))).toEqual([]);
  });

  it("caps scenes, lines and characters at the server's limits", () => {
    expect(EPISODE_LIMITS).toMatchObject({ scenesMin: 2, scenesMax: 12, linesPerSceneMax: 30 });
    const json = z.toJSONSchema(episodeScriptSchema) as unknown as {
      properties: { scenes: { minItems: number; maxItems: number; items: { properties: Record<string, Loose> } } };
    };
    expect(json.properties.scenes).toMatchObject({ minItems: 2, maxItems: 12 });
    expect(json.properties.scenes.items.properties.lines).toMatchObject({ minItems: 1, maxItems: 30 });
    expect(json.properties.scenes.items.properties.characters).toMatchObject({ minItems: 1, maxItems: 8 });
    expect(json.properties.scenes.items.properties.number).toMatchObject({ minimum: 1, maximum: 12 });
  });
});

describe("parseEpisodeScript", () => {
  it("accepts the sample script unchanged", () => {
    const result = parseEpisodeScript(sampleEpisodeScript());
    expect(result.success).toBe(true);
    expect(result.data).toEqual(sampleEpisodeScript());
  });

  it.each([2, 3, 7, 12])("accepts %i scenes numbered in order", (count) => {
    expect(parseEpisodeScript(sampleEpisodeScript(count)).success).toBe(true);
  });

  it("rejects fewer than 2 or more than 12 scenes", () => {
    expect(pathsOf(parseEpisodeScript(sampleEpisodeScript(1)))).toContain("scenes");
    expect(pathsOf(parseEpisodeScript(sampleEpisodeScript(13)))).toContain("scenes");
    expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script.scenes = []))))).toContain("scenes");
  });

  it("trims strings and keeps null optional fields", () => {
    const result = parseEpisodeScript(
      scriptWith((script) => {
        script.title = "  The Ledger Turns \n";
        script.scenes[0].lines[1].character = "  Mara Quinn ";
        script.scenes[0].transition = null;
        script.scenes[0].sceneHook = null;
        script.scenes[0].lines[1].direction = null;
      }),
    );
    expect(result.success).toBe(true);
    expect(result.data?.title).toBe("The Ledger Turns");
    expect(result.data?.scenes[0].lines[1].character).toBe("Mara Quinn");
    expect(result.data?.scenes[0]).toMatchObject({ transition: null, sceneHook: null });
  });

  it("drops fields that are not part of the package", () => {
    const result = parseEpisodeScript(
      scriptWith((script) => {
        script.provider = "fake";
        (script.scenes[0] as Scene & Loose).videoUrl = "https://example.test/video.mp4";
      }),
    );
    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("provider");
    expect(result.data?.scenes[0]).not.toHaveProperty("videoUrl");
  });

  it("rejects values that are not a script", () => {
    for (const value of [null, undefined, "{}", 42, [], [sampleEpisodeScript()], { script: sampleEpisodeScript() }]) {
      expect(parseEpisodeScript(value).success).toBe(false);
    }
  });

  it("rejects missing or empty required fields", () => {
    for (const field of ["title", "objective", "openingHook", "scenes", "endingCliffhanger"]) {
      expect(pathsOf(parseEpisodeScript(scriptWith((script) => delete script[field])))).toContain(field);
    }
    for (const field of ["title", "objective", "openingHook", "endingCliffhanger"]) {
      expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script[field] = "   "))))).toContain(field);
    }
    for (const field of ["location", "summary", "visualDirection", "audioDirection"] as const) {
      expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script.scenes[1][field] = ""))))).toContain(
        `scenes.1.${field}`,
      );
    }
    // Nullable is not optional: the model must say "none" explicitly.
    expect(
      pathsOf(parseEpisodeScript(scriptWith((script) => delete (script.scenes[0] as Partial<Scene>).transition))),
    ).toContain("scenes.0.transition");
  });

  it("requires scenes numbered 1, 2, 3… in order", () => {
    const swapped = scriptWith((script) => {
      script.scenes[1].number = 3;
      script.scenes[2].number = 2;
    });
    expect(pathsOf(parseEpisodeScript(swapped))).toEqual(["scenes.1.number", "scenes.2.number"]);

    expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script.scenes[0].number = 0))))).toContain("scenes.0.number");
    expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script.scenes[2].number = 2))))).toEqual(["scenes.2.number"]);
    const fromTwo = scriptWith((script) => script.scenes.forEach((scene, index) => (scene.number = index + 2)));
    expect(pathsOf(parseEpisodeScript(fromTwo))).toEqual(["scenes.0.number", "scenes.1.number", "scenes.2.number"]);
  });

  it("accepts every time of day and nothing else", () => {
    for (const { value } of TIMES_OF_DAY) {
      expect(parseEpisodeScript(scriptWith((script) => (script.scenes[0].timeOfDay = value))).success, value).toBe(true);
    }
    for (const value of ["noon", "DAY", "", "morning"]) {
      expect(pathsOf(parseEpisodeScript(scriptWith((script) => (script.scenes[0].timeOfDay = value))))).toContain(
        "scenes.0.timeOfDay",
      );
    }
  });

  it("requires a speaker for dialogue", () => {
    for (const character of [null, "", "   "]) {
      const result = parseEpisodeScript(scriptWith((script) => (script.scenes[1].lines[1] = dialogue(character, "Who's there?"))));
      expect(pathsOf(result), String(character)).toEqual(["scenes.1.lines.1.character"]);
    }
  });

  it("refuses a speaker or delivery direction on action lines", () => {
    const withSpeaker = scriptWith((script) => (script.scenes[0].lines[0] = { ...action("She runs."), character: "Mara Quinn" }));
    expect(pathsOf(parseEpisodeScript(withSpeaker))).toEqual(["scenes.0.lines.0"]);
    const withDirection = scriptWith((script) => (script.scenes[2].lines[0] = { ...action("She runs."), direction: "fast" }));
    expect(pathsOf(parseEpisodeScript(withDirection))).toEqual(["scenes.2.lines.0"]);
  });

  it("accepts only the known line kinds", () => {
    expect([...LINE_KINDS].sort()).toEqual(["action", "dialogue"]);
    for (const kind of ["narration", "voiceover", "", "Dialogue"]) {
      const result = parseEpisodeScript(
        scriptWith((script) => ((script.scenes[0].lines[0] as unknown as Loose).kind = kind)),
      );
      expect(pathsOf(result)).toContain("scenes.0.lines.0.kind");
    }
  });

  it("bounds characters, lines and every text field", () => {
    const cases: [string, (script: EpisodeScript) => void][] = [
      ["scenes.0.characters", (script) => (script.scenes[0].characters = [])],
      ["scenes.0.characters", (script) => (script.scenes[0].characters = Array.from({ length: 9 }, (_, i) => `C${i}`))],
      ["scenes.0.characters.0", (script) => (script.scenes[0].characters = ["c".repeat(81)])],
      ["scenes.0.lines", (script) => (script.scenes[0].lines = [])],
      [
        "scenes.0.lines",
        (script) => (script.scenes[0].lines = Array.from({ length: EPISODE_LIMITS.linesPerSceneMax + 1 }, () => action("Rain."))),
      ],
      ["scenes.0.lines.0.text", (script) => (script.scenes[0].lines[0] = action("x".repeat(401)))],
      ["scenes.0.lines.0.text", (script) => (script.scenes[0].lines[0] = action("  "))],
      ["scenes.0.lines.1.character", (script) => (script.scenes[0].lines[1] = dialogue("c".repeat(81), "Hi."))],
      ["scenes.0.lines.1.direction", (script) => (script.scenes[0].lines[1] = dialogue("Mara Quinn", "Hi.", "d".repeat(121)))],
      ["title", (script) => (script.title = "t".repeat(121))],
      ["objective", (script) => (script.objective = "o".repeat(301))],
      ["openingHook", (script) => (script.openingHook = "h".repeat(301))],
      ["endingCliffhanger", (script) => (script.endingCliffhanger = "c".repeat(301))],
      ["scenes.0.location", (script) => (script.scenes[0].location = "l".repeat(121))],
      ["scenes.0.summary", (script) => (script.scenes[0].summary = "s".repeat(301))],
      ["scenes.0.visualDirection", (script) => (script.scenes[0].visualDirection = "v".repeat(401))],
      ["scenes.0.audioDirection", (script) => (script.scenes[0].audioDirection = "a".repeat(301))],
      ["scenes.0.transition", (script) => (script.scenes[0].transition = "t".repeat(121))],
      ["scenes.0.sceneHook", (script) => (script.scenes[0].sceneHook = "h".repeat(241))],
    ];
    for (const [path, change] of cases) {
      expect(pathsOf(parseEpisodeScript(scriptWith(change))), path).toContain(path);
    }
    // The maximums themselves are allowed.
    const atLimits = scriptWith((script) => {
      script.title = "t".repeat(120);
      script.scenes[0].characters = Array.from({ length: 8 }, (_, i) => `C${i}`);
      script.scenes[0].lines = Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, () => action("Rain."));
      script.scenes[1].lines[0] = action("x".repeat(400));
      script.scenes[1].lines[1] = dialogue("c".repeat(80), "Hi.", "d".repeat(120));
    });
    expect(parseEpisodeScript(atLimits).success).toBe(true);
  });

  it("refuses a script whose screenplay would not fit the stored limit", () => {
    expect(EPISODE_LIMITS.scriptTextMax).toBe(40_000);
    // The stored limit, less room for the episode heading added when it is stored.
    expect(SCREENPLAY_MAX).toBe(EPISODE_LIMITS.scriptTextMax - 200);
    const fits = scriptOfLength(SCREENPLAY_MAX);
    expect(parseEpisodeScript(fits).success).toBe(true);
    // Stored with the longest episode heading, it still fits the column.
    expect(renderScreenplay(fits, { episodeNumber: 20 }).length).toBeLessThanOrEqual(EPISODE_LIMITS.scriptTextMax);

    const tooLong = scriptOfLength(SCREENPLAY_MAX + 1);
    const result = parseEpisodeScript(tooLong);
    expect(pathsOf(result)).toEqual(["scenes"]);
    // The correction note quotes it: the limit and the length (never the text).
    expect(result.error?.issues[0].message).toBe(
      `The script is too long: its screenplay would have ${SCREENPLAY_MAX + 1} characters, at most ${SCREENPLAY_MAX}.`,
    );

    // Every field within its own maximum can still add up to far more than the column holds.
    const maximal = sampleEpisodeScript(EPISODE_LIMITS.scenesMax);
    for (const scene of maximal.scenes) {
      scene.lines = Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, () => action("x".repeat(400)));
    }
    expect(episodeScriptSchema.safeParse(maximal).success).toBe(true);
    expect(pathsOf(parseEpisodeScript(maximal))).toEqual(["scenes"]);
  });

  it("is what stored versions are validated with on read", () => {
    expect(parseStoredEpisodeScript(sampleEpisodeScript()).data).toEqual(sampleEpisodeScript());
    expect(parseStoredEpisodeScript({ title: "x" }).success).toBe(false);
    expect(parseStoredEpisodeScript(scriptOfLength(SCREENPLAY_MAX + 1)).success).toBe(false);
  });
});

describe("parseSceneRegeneration", () => {
  it("accepts a scene that keeps its number", () => {
    const result = parseSceneRegeneration({ scene: sampleScene(2) }, 2);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ scene: sampleScene(2) });
  });

  it("refuses a scene with another number", () => {
    const result = parseSceneRegeneration({ scene: sampleScene(3) }, 2);
    expect(pathsOf(result)).toEqual(["scene.number"]);
    expect(result.error?.issues[0].message).toBe("Expected scene 2.");
    expect(pathsOf(parseSceneRegeneration({ scene: sampleScene(0) }, 1))).toContain("scene.number");
  });

  it("checks the scene's lines like a full script does", () => {
    const noSpeaker = { ...sampleScene(1), lines: [dialogue(null, "Hello?")] };
    expect(pathsOf(parseSceneRegeneration({ scene: noSpeaker }, 1))).toEqual(["scene.lines.0.character"]);
    const actionSpeaker = { ...sampleScene(1), lines: [{ ...action("Run."), character: "Mara Quinn" }] };
    expect(pathsOf(parseSceneRegeneration({ scene: actionSpeaker }, 1))).toEqual(["scene.lines.0"]);
  });

  it("rejects anything that isn't a wrapped scene", () => {
    for (const value of [null, sampleScene(1), { scene: null }, { scenes: [sampleScene(1)] }, { scene: { number: 1 } }]) {
      expect(parseSceneRegeneration(value, 1).success).toBe(false);
    }
  });

  it("is bounded like a script's scene", () => {
    const long = { ...sampleScene(1), lines: [action("x".repeat(401))] };
    expect(pathsOf(parseSceneRegeneration({ scene: long }, 1))).toContain("scene.lines.0.text");
    const many = { ...sampleScene(1), lines: Array.from({ length: 31 }, () => action("Rain.")) };
    expect(pathsOf(parseSceneRegeneration({ scene: many }, 1))).toContain("scene.lines");
  });
});

describe("parseSceneInScript", () => {
  const rewritten = (number: number): Scene => ({ ...sampleScene(number), summary: "Rewritten.", lines: [action("New rain.")] });

  it("returns the episode's full script with the scene replaced", () => {
    const script = sampleEpisodeScript(3);
    const result = parseSceneInScript({ scene: rewritten(2) }, script, 2);

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ ...script, scenes: [script.scenes[0], rewritten(2), script.scenes[2]] });
  });

  it("paths the scene's own problems against the answer ({ scene })", () => {
    expect(pathsOf(parseSceneInScript({ scene: rewritten(3) }, sampleEpisodeScript(3), 2))).toEqual(["scene.number"]);
    const malformed = { ...rewritten(2), lines: [dialogue(null, "Who?")] };
    expect(pathsOf(parseSceneInScript({ scene: malformed }, sampleEpisodeScript(3), 2))).toEqual(["scene.lines.0.character"]);
  });

  it("points a screenplay that grows too long at the scene, with the limit and how much to cut", () => {
    const script = scriptOfLength(SCREENPLAY_MAX - 100);
    const longer = { ...script.scenes[1], lines: Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, () => action("y".repeat(400))) };
    const merged = { ...script, scenes: script.scenes.map((scene, i) => (i === 1 ? longer : scene)) };
    const length = renderScreenplay(merged).length;
    expect(length).toBeGreaterThan(SCREENPLAY_MAX);
    expect(parseSceneRegeneration({ scene: longer }, 2).success).toBe(true);

    const result = parseSceneInScript({ scene: longer }, script, 2);

    expect(pathsOf(result)).toEqual(["scene"]);
    expect(result.error?.issues[0].message).toBe(
      `Too long for the episode: with this scene its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the scene by at least ${length - SCREENPLAY_MAX} characters.`,
    );
  });

  it("maps a whole-script problem on the scene's own position to the scene, anything else to the scene as a whole", () => {
    // Scenes stored out of order (never written by the app): the rewritten scene 2 sits first.
    const swapped = sampleEpisodeScript(3);
    swapped.scenes = [swapped.scenes[1], swapped.scenes[0], swapped.scenes[2]];
    const result = parseSceneInScript({ scene: rewritten(2) }, swapped, 2);
    expect(pathsOf(result)).toEqual(["scene.number", "scene"]);
    expect(result.error?.issues[1].message).toBe("Doesn't fit the rest of the episode's script.");
  });
});

describe("every scene lists everyone who speaks in it (withSpeakersInCast)", () => {
  /** Scene 2 with Vivian speaking but not listed (the 2026-10-28 test round's case). */
  const unlisted = (): Scene => ({ ...sampleScene(2), lines: [...sampleScene(2).lines, dialogue("Vivian Cole", "Admiring our cars?")] });

  it("appends a missing speaker, once, in order of their first line, and changes nothing else", () => {
    const scene: Scene = { ...unlisted(), lines: [...unlisted().lines, dialogue(" 死者 ", "账本在船厂。"), dialogue("Vivian Cole", "Well?")] };
    expect(withSpeakersInCast(scene)).toEqual({ ...scene, characters: ["Mara Quinn", "Elias Venn", "Vivian Cole", "死者"] });
    const listed = sampleScene(1);
    expect(withSpeakersInCast(listed)).toBe(listed);
  });

  it("holds for a generated script, a regenerated scene, rewritten dialogue and a stored script", () => {
    const script = sampleEpisodeScript(3);
    const withUnlisted = { ...script, scenes: [script.scenes[0], unlisted(), script.scenes[2]] };
    const expected = ["Mara Quinn", "Elias Venn", "Vivian Cole"];

    expect(parseEpisodeScript(withUnlisted).data?.scenes[1].characters).toEqual(expected);
    expect(parseStoredEpisodeScript(withUnlisted).data?.scenes[1].characters).toEqual(expected);
    expect(parseSceneInScript({ scene: unlisted() }, script, 2).data?.scenes[1].characters).toEqual(expected);
    const rewritten = parseDialogueInScript(
      { dialogue: [entry(1), entry(2), entry(3)] },
      { ...script, scenes: [script.scenes[0], { ...unlisted(), characters: ["Mara Quinn", "Elias Venn"] }, script.scenes[2]] },
      2,
    );
    expect(rewritten.data?.scenes[1].characters).toEqual(expected);
  });

  it("adds speakers only while the cast has room: a full scene keeps its list and is never refused", () => {
    const full = Array.from({ length: SCENE_CHARACTERS_MAX }, (_, index) => `Extra ${index + 1}`);
    const crowded: Scene = { ...sampleScene(2), characters: full };
    expect(withSpeakersInCast(crowded)).toBe(crowded);
    expect(parseEpisodeScript(scriptWith((script) => (script.scenes[1] = crowded))).data?.scenes[1].characters).toEqual(full);
    const almost: Scene = { ...sampleScene(2), characters: full.slice(0, SCENE_CHARACTERS_MAX - 1) };
    expect(withSpeakersInCast(almost).characters).toEqual([...full.slice(0, SCENE_CHARACTERS_MAX - 1), "Mara Quinn"]);
  });
});

// ------------------------------------------------------------------ dialogue

/** sampleScene(): line 0 is action, lines 1 and 2 are Mara's and Elias's dialogue. */
const entry = (index: number, text = `Line ${index}.`, direction: string | null = null) => ({ index, text, direction });

describe("dialogueLineIndices", () => {
  it("lists where a scene's dialogue lines are, in order", () => {
    expect(dialogueLineIndices(sampleScene(1))).toEqual([1, 2]);
    expect(dialogueLineIndices({ ...sampleScene(1), lines: [action("Rain."), dialogue("Mara", "No."), action("Thunder."), dialogue("Elias", "Yes.")] })).toEqual([1, 3]);
    expect(dialogueLineIndices({ ...sampleScene(1), lines: [action("Silence.")] })).toEqual([]);
  });
});

describe("parseDialogueRegeneration", () => {
  it("accepts exactly one entry per dialogue line, in any order", () => {
    const result = parseDialogueRegeneration({ dialogue: [entry(2, " Two. ", " flat "), entry(1)] }, [1, 2]);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ dialogue: [entry(2, "Two.", "flat"), entry(1)] });
  });

  it("drops anything that isn't an index, words or delivery (speakers and kinds never come from the model)", () => {
    const result = parseDialogueRegeneration(
      { dialogue: [{ ...entry(1), character: "Intruder", kind: "action" }, entry(2)], scene: sampleScene(1) },
      [1, 2],
    );
    expect(result.data).toEqual({ dialogue: [entry(1), entry(2)] });
  });

  it("refuses an action line, a line the scene doesn't have, the same line twice, and a missing line — by index only", () => {
    const issues = (dialogueEntries: unknown[]) =>
      parseDialogueRegeneration({ dialogue: dialogueEntries }, [1, 2]).error?.issues.map((issue) => [issue.path.join("."), issue.message]);

    expect(issues([entry(0, "SECRET"), entry(1), entry(2)])).toEqual([
      ["dialogue.0.index", "Line 0 isn't one of the scene's dialogue lines (1, 2)."],
    ]);
    expect(issues([entry(1), entry(2), entry(3)])).toEqual([["dialogue.2.index", "Line 3 isn't one of the scene's dialogue lines (1, 2)."]]);
    expect(issues([entry(1), entry(1), entry(2)])).toEqual([["dialogue.1.index", "Line 1 is listed more than once."]]);
    expect(issues([entry(2)])).toEqual([["dialogue", "Missing dialogue lines: 1. Return one entry per dialogue line."]]);
    for (const message of (issues([entry(0, "SECRET")]) ?? []).map(([, text]) => text)) expect(message).not.toContain("SECRET");
  });

  it("rejects anything that isn't a list of rewritten lines", () => {
    for (const value of [null, "lines", [], {}, { dialogue: "x" }, { dialogue: [] }, { scene: sampleScene(1) }]) {
      expect(parseDialogueRegeneration(value, [1, 2]).success, JSON.stringify(value)).toBe(false);
    }
    for (const bad of [{ index: -1 }, { index: 1.5 }, { index: "1" }, { index: 30 }, { text: "" }, { text: "   " }, { text: null }]) {
      expect(parseDialogueRegeneration({ dialogue: [{ ...entry(1), ...bad }, entry(2)] }, [1, 2]).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("bounds the words, the delivery and the number of lines like a script's dialogue", () => {
    expect(pathsOf(parseDialogueRegeneration({ dialogue: [entry(1, "x".repeat(401)), entry(2)] }, [1, 2]))).toEqual(["dialogue.0.text"]);
    expect(pathsOf(parseDialogueRegeneration({ dialogue: [entry(1, "Fine.", "d".repeat(121)), entry(2)] }, [1, 2]))).toEqual([
      "dialogue.0.direction",
    ]);
    expect(parseDialogueRegeneration({ dialogue: [entry(1, "x".repeat(400), "d".repeat(120)), entry(2)] }, [1, 2]).success).toBe(true);
    const all = Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, (_, index) => index);
    expect(parseDialogueRegeneration({ dialogue: all.map((index) => entry(index)) }, all).success).toBe(true);
    expect(pathsOf(parseDialogueRegeneration({ dialogue: [...all, 0].map((index) => entry(index)) }, all))).toContain("dialogue");
    const json = z.toJSONSchema(dialogueRegenerationSchema) as unknown as {
      properties: { dialogue: { minItems: number; maxItems: number; items: { properties: Record<string, Loose> } } };
    };
    expect(json.properties.dialogue).toMatchObject({ minItems: 1, maxItems: 30 });
    expect(json.properties.dialogue.items.properties.index).toMatchObject({ minimum: 0, maximum: 29 });
  });
});

describe("mergeDialogue", () => {
  it("replaces only the dialogue lines' words and delivery; kinds, speakers, action and the rest of the scene stay", () => {
    const scene = sampleScene(2);
    const merged = mergeDialogue(scene, [entry(2, "Ink dries.", "smiling"), entry(1, "She was buried.")]);

    expect(merged).toEqual({
      ...scene,
      lines: [
        scene.lines[0],
        { kind: "dialogue", character: "Mara Quinn", text: "She was buried.", direction: null },
        { kind: "dialogue", character: "Elias Venn", text: "Ink dries.", direction: "smiling" },
      ],
    });
    expect(scene).toEqual(sampleScene(2));
  });

  it("never rewrites an action line, even when asked", () => {
    const scene = sampleScene(2);
    expect(mergeDialogue(scene, [entry(0, "Explosions.", "loud")]).lines[0]).toEqual(scene.lines[0]);
  });
});

describe("parseDialogueInScript", () => {
  it("returns the episode's full script with only the scene's dialogue rewritten", () => {
    const script = sampleEpisodeScript(3);
    const result = parseDialogueInScript({ dialogue: [entry(1, "New."), entry(2, "Newer.", "dry")] }, script, 3);

    expect(result.success).toBe(true);
    const scene = script.scenes[2];
    expect(result.data).toEqual({
      ...script,
      scenes: [script.scenes[0], script.scenes[1], mergeDialogue(scene, [entry(1, "New."), entry(2, "Newer.", "dry")])],
    });
  });

  it("paths the answer's own problems against it ({ dialogue })", () => {
    expect(pathsOf(parseDialogueInScript({ dialogue: [entry(0), entry(1), entry(2)] }, sampleEpisodeScript(3), 2))).toEqual([
      "dialogue.0.index",
    ]);
    expect(pathsOf(parseDialogueInScript({ dialogue: [entry(1, "")] }, sampleEpisodeScript(3), 2))).toEqual([
      "dialogue.0.text",
      "dialogue",
    ]);
  });

  it("points dialogue that makes the screenplay too long at the answer, with the limit and how much to cut", () => {
    const script = scriptOfLength(SCREENPLAY_MAX - 100);
    const long = [entry(1, "y".repeat(400), "d".repeat(120)), entry(2, "y".repeat(400), "d".repeat(120))];
    const merged = { ...script, scenes: script.scenes.map((scene, i) => (i === 1 ? mergeDialogue(scene, long) : scene)) };
    const length = renderScreenplay(merged).length;
    expect(length).toBeGreaterThan(SCREENPLAY_MAX);

    const result = parseDialogueInScript({ dialogue: long }, script, 2);

    expect(pathsOf(result)).toEqual(["dialogue"]);
    expect(result.error?.issues[0].message).toBe(
      `Too long for the episode: with this dialogue its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the dialogue by at least ${length - SCREENPLAY_MAX} characters.`,
    );
  });

  it("maps any other whole-script problem to the answer as a whole", () => {
    // Scenes stored out of order (never written by the app).
    const swapped = sampleEpisodeScript(3);
    swapped.scenes = [swapped.scenes[1], swapped.scenes[0], swapped.scenes[2]];
    const result = parseDialogueInScript({ dialogue: [entry(1), entry(2)] }, swapped, 2);
    expect(pathsOf(result)).toEqual(["dialogue", "dialogue"]);
    expect(result.error?.issues[0].message).toBe("Doesn't fit the rest of the episode's script.");
  });

  it("refuses a scene the script doesn't have", () => {
    expect(parseDialogueInScript({ dialogue: [entry(1), entry(2)] }, sampleEpisodeScript(3), 4).success).toBe(false);
  });
});
