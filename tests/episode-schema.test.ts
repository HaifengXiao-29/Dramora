import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  LINE_KINDS,
  SCREENPLAY_MAX,
  episodeScriptSchema,
  parseEpisodeScript,
  parseSceneInScript,
  parseSceneRegeneration,
  parseStoredEpisodeScript,
  sceneRegenerationSchema,
  type EpisodeScript,
  type Scene,
  type ScriptLine,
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
