import { z } from "zod";

import { withFullWidthPunctuation } from "@/lib/ai/schemas/cjk-punctuation";
import { optionalText, text } from "@/lib/ai/schemas/text";
import { EPISODE_LIMITS, TIMES_OF_DAY } from "@/lib/config/episodes";
import { renderScreenplay } from "@/lib/episodes/screenplay";

/**
 * The Episode Generator's output contract (schema versions in
 * lib/ai/operations.ts): a production-ready episode package — scenes with
 * location, time, characters, action and dialogue lines with emotional
 * direction, visual and audio direction — designed to be consumed later by
 * production providers without any provider-specific fields. Every string and
 * list is bounded, every string storable (lib/ai/schemas/text.ts); every
 * response is validated before it is stored or shown.
 */

export const LINE_KINDS = ["action", "dialogue"] as const;

/** The most characters a scene lists (sceneSchema), its speakers included (withSpeakersInCast). */
export const SCENE_CHARACTERS_MAX = 8;

export const scriptLineSchema = z.object({
  kind: z.enum(LINE_KINDS),
  /** The speaking character (dialogue only; null for action). */
  character: optionalText(80),
  text: text(400),
  /** Emotional or delivery direction, e.g. "whispering, furious" (dialogue only). */
  direction: optionalText(120),
});

export const sceneSchema = z.object({
  number: z.number().int().min(1).max(EPISODE_LIMITS.scenesMax),
  location: text(120),
  timeOfDay: z.enum(TIMES_OF_DAY.map((t) => t.value) as [string, ...string[]]),
  characters: z.array(text(80)).min(1).max(SCENE_CHARACTERS_MAX),
  summary: text(300),
  lines: z.array(scriptLineSchema).min(1).max(EPISODE_LIMITS.linesPerSceneMax),
  visualDirection: text(400).describe("Camera, framing and what the viewer sees."),
  audioDirection: text(300).describe("Music, sound effects and voice tone."),
  transition: optionalText(120),
  sceneHook: optionalText(240).describe("What pulls the viewer into the next scene."),
});

export const episodeScriptSchema = z.object({
  title: text(120),
  objective: text(300).describe("What this episode must accomplish in the season."),
  openingHook: text(300).describe("What grabs the viewer in the first seconds."),
  scenes: z.array(sceneSchema).min(EPISODE_LIMITS.scenesMin).max(EPISODE_LIMITS.scenesMax),
  endingCliffhanger: text(300),
});

/** Output of a single-scene regeneration. */
export const sceneRegenerationSchema = z.object({ scene: sceneSchema });

export type ScriptLine = z.infer<typeof scriptLineSchema>;
export type Scene = z.infer<typeof sceneSchema>;
export type EpisodeScript = z.infer<typeof episodeScriptSchema>;

/** Dialogue names its speaker; action doesn't (and carries no delivery direction). */
function checkLines(lines: ScriptLine[], ctx: z.RefinementCtx, path: (string | number)[]) {
  lines.forEach((line, index) => {
    if (line.kind === "dialogue" && !line.character) {
      ctx.addIssue({ code: "custom", path: [...path, index, "character"], message: "Dialogue needs a speaker." });
    }
    if (line.kind === "action" && (line.character || line.direction)) {
      ctx.addIssue({ code: "custom", path: [...path, index], message: "Action lines have no speaker or delivery." });
    }
  });
}

/**
 * A scene whose cast lists everyone who speaks in it: a dialogue speaker the
 * model left out of `characters` (the 2026-10-28 test round found two) is
 * appended, in order of their first line, while the cast has room
 * (SCENE_CHARACTERS_MAX — a scene already full keeps its list, so no script,
 * stored or new, is ever refused for it). The production breakdown and the
 * shot form read the cast from `characters`. Names match exactly after
 * trimming; nothing else changes.
 */
export function withSpeakersInCast(scene: Scene): Scene {
  const listed = new Set(scene.characters.map((name) => name.trim()));
  const missing: string[] = [];
  for (const line of scene.lines) {
    const speaker = line.kind === "dialogue" ? line.character?.trim() : undefined;
    if (speaker && !listed.has(speaker) && scene.characters.length + missing.length < SCENE_CHARACTERS_MAX) {
      listed.add(speaker);
      missing.push(speaker);
    }
  }
  return missing.length === 0 ? scene : { ...scene, characters: [...scene.characters, ...missing] };
}

/**
 * The longest screenplay a script may render to: the stored limit, less room
 * for the episode heading added when it is stored.
 */
export const SCREENPLAY_MAX = EPISODE_LIMITS.scriptTextMax - 200;

/**
 * A script's scenes are numbered 1…n in order, with well-formed lines, each
 * listing everyone who speaks in it (withSpeakersInCast adds a missing
 * speaker), and its screenplay fits the stored limit (the schema's maximums
 * alone allow more).
 * Every script goes through here — a generation, a merged scene or dialogue
 * rewrite, a free edit and a stored script on read — so the rule holds for
 * scripts stored before it, too.
 */
export function parseEpisodeScript(value: unknown) {
  return episodeScriptSchema
    .transform((script) => ({ ...script, scenes: script.scenes.map(withSpeakersInCast) }))
    .superRefine((script, ctx) => {
      script.scenes.forEach((scene, index) => {
        if (scene.number !== index + 1) {
          ctx.addIssue({ code: "custom", path: ["scenes", index, "number"], message: "Scenes must be numbered in order." });
        }
        checkLines(scene.lines, ctx, ["scenes", index, "lines"]);
      });
      const length = renderScreenplay(script).length;
      if (length > SCREENPLAY_MAX) {
        ctx.addIssue({
          code: "custom",
          path: ["scenes"],
          // Lengths only (never the text): the retry's correction note quotes this.
          message: `The script is too long: its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}.`,
          params: { screenplayLength: length },
        });
      }
    })
    .safeParse(value);
}

/**
 * A newly generated script (generateEpisodeScript): the model's answer with
 * the half-width punctuation of its Chinese text made full-width
 * (lib/ai/schemas/cjk-punctuation.ts), then parseEpisodeScript. Only for the
 * model's answers — stored scripts and a user's edits are never rewritten.
 */
export function parseGeneratedEpisodeScript(value: unknown) {
  return parseEpisodeScript(withFullWidthPunctuation(value));
}

/** A regenerated scene keeps its number and has well-formed lines. */
export function parseSceneRegeneration(value: unknown, number: number) {
  return sceneRegenerationSchema
    .superRefine((result, ctx) => {
      if (result.scene.number !== number) {
        ctx.addIssue({ code: "custom", path: ["scene", "number"], message: `Expected scene ${number}.` });
      }
      checkLines(result.scene.lines, ctx, ["scene", "lines"]);
    })
    .safeParse(value);
}

/**
 * A merged-script issue, pathed against what the model wrote ({ scene }): the
 * regenerated scene's own fields, or the whole-script constraint it broke.
 */
function toSceneIssue(issue: z.core.$ZodIssue, index: number): z.core.$ZodIssue {
  const [head, at, ...rest] = issue.path;
  if (head === "scenes" && at === index) return { ...issue, path: ["scene", ...rest] };
  const length: unknown = issue.code === "custom" ? issue.params?.screenplayLength : undefined;
  if (typeof length === "number") {
    return {
      code: "custom",
      path: ["scene"],
      message: `Too long for the episode: with this scene its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the scene by at least ${length - SCREENPLAY_MAX} characters.`,
    };
  }
  // Anything else is about the rest of the script, which the model didn't write.
  return { code: "custom", path: ["scene"], message: "Doesn't fit the rest of the episode's script." };
}

/**
 * A regenerated scene in its episode: valid on its own (parseSceneRegeneration)
 * and together with the rest of the script (parseEpisodeScript — e.g. the
 * screenplay must still fit the stored limit). Returns the episode's full new
 * script. Issues are pathed against the model's answer ({ scene }), so a
 * retry's correction note points at the scene it wrote, not at the script.
 */
export function parseSceneInScript(value: unknown, script: EpisodeScript, number: number): z.ZodSafeParseResult<EpisodeScript> {
  // The model's answer only (as parseGeneratedEpisodeScript): the rest of the stored script stays as it is.
  const regenerated = parseSceneRegeneration(withFullWidthPunctuation(value), number);
  if (!regenerated.success) return { success: false, error: new z.ZodError(regenerated.error.issues) as z.ZodError<EpisodeScript> };
  const index = script.scenes.findIndex((scene) => scene.number === number);
  const merged = parseEpisodeScript({
    ...script,
    scenes: script.scenes.map((scene, i) => (i === index ? regenerated.data.scene : scene)),
  });
  if (merged.success) return merged;
  const issues = merged.error.issues.map((issue) => toSceneIssue(issue, index));
  return { success: false, error: new z.ZodError(issues) as z.ZodError<EpisodeScript> };
}

// ------------------------------------------------------------------ dialogue

/**
 * One rewritten dialogue line: which line of the scene it replaces (its index
 * in the scene's lines, from 0) and its new words and delivery direction.
 */
export const dialogueLineSchema = z.object({
  index: z
    .number()
    .int()
    .min(0)
    .max(EPISODE_LIMITS.linesPerSceneMax - 1)
    .describe("The line's index in the scene's lines."),
  text: text(400),
  /** Emotional or delivery direction, e.g. "whispering, furious". */
  direction: optionalText(120),
});

/**
 * Output of a dialogue regeneration: only the scene's rewritten dialogue
 * lines. Speakers, action lines, the order and number of lines and the rest
 * of the scene are never taken from the model — the server merges these into
 * a copy of the stored scene (parseDialogueInScript).
 */
export const dialogueRegenerationSchema = z.object({
  dialogue: z.array(dialogueLineSchema).min(1).max(EPISODE_LIMITS.linesPerSceneMax),
});

export type DialogueLine = z.infer<typeof dialogueLineSchema>;

/** Where a scene's dialogue lines are: their indexes in its lines, in order. */
export function dialogueLineIndices(scene: Scene): number[] {
  return scene.lines.flatMap((line, index) => (line.kind === "dialogue" ? [index] : []));
}

const indexList = (indices: readonly number[]) => indices.join(", ");

/**
 * Rewritten dialogue for a scene whose dialogue lines are at `indices`: one
 * entry for each of them, none for anything else (an action line, a line
 * that doesn't exist, the same line twice). Messages carry indexes only,
 * never text (a retry's correction note quotes them).
 */
export function parseDialogueRegeneration(value: unknown, indices: readonly number[]) {
  const expected = new Set(indices);
  return dialogueRegenerationSchema
    .superRefine((result, ctx) => {
      const seen = new Set<number>();
      result.dialogue.forEach((line, position) => {
        if (!expected.has(line.index)) {
          ctx.addIssue({
            code: "custom",
            path: ["dialogue", position, "index"],
            message: `Line ${line.index} isn't one of the scene's dialogue lines (${indexList(indices)}).`,
          });
        } else if (seen.has(line.index)) {
          ctx.addIssue({
            code: "custom",
            path: ["dialogue", position, "index"],
            message: `Line ${line.index} is listed more than once.`,
          });
        }
        seen.add(line.index);
      });
      const missing = indices.filter((index) => !seen.has(index));
      if (missing.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["dialogue"],
          message: `Missing dialogue lines: ${indexList(missing)}. Return one entry per dialogue line.`,
        });
      }
    })
    .safeParse(value);
}

/**
 * The scene with its dialogue lines' words and delivery replaced. Every line
 * keeps its kind and speaker, and the scene everything else, exactly as stored.
 */
export function mergeDialogue(scene: Scene, dialogue: readonly DialogueLine[]): Scene {
  const byIndex = new Map(dialogue.map((line) => [line.index, line]));
  return {
    ...scene,
    lines: scene.lines.map((line, index) => {
      const rewritten = line.kind === "dialogue" ? byIndex.get(index) : undefined;
      return rewritten ? { ...line, text: rewritten.text, direction: rewritten.direction } : line;
    }),
  };
}

/** A merged-script issue, pathed against what the model wrote ({ dialogue }). */
function toDialogueIssue(issue: z.core.$ZodIssue, sceneIndex: number, dialogue: readonly DialogueLine[]): z.core.$ZodIssue {
  const [head, at, field, line, ...rest] = issue.path;
  if (head === "scenes" && at === sceneIndex && field === "lines" && typeof line === "number") {
    const position = dialogue.findIndex((entry) => entry.index === line);
    if (position >= 0) return { ...issue, path: ["dialogue", position, ...rest] };
  }
  const length: unknown = issue.code === "custom" ? issue.params?.screenplayLength : undefined;
  if (typeof length === "number") {
    return {
      code: "custom",
      path: ["dialogue"],
      message: `Too long for the episode: with this dialogue its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the dialogue by at least ${length - SCREENPLAY_MAX} characters.`,
    };
  }
  // Anything else is about the rest of the script, which the model didn't write.
  return { code: "custom", path: ["dialogue"], message: "Doesn't fit the rest of the episode's script." };
}

/**
 * Rewritten dialogue in its episode: exactly the scene's dialogue lines
 * (parseDialogueRegeneration), merged into a copy of the scene
 * (mergeDialogue), and the whole script valid with it (parseEpisodeScript —
 * e.g. the screenplay must still fit the stored limit). Returns the episode's
 * full new script; issues are pathed against the model's answer ({ dialogue }).
 */
export function parseDialogueInScript(value: unknown, script: EpisodeScript, number: number): z.ZodSafeParseResult<EpisodeScript> {
  const index = script.scenes.findIndex((scene) => scene.number === number);
  const scene = script.scenes[index];
  if (!scene) {
    const issue: z.core.$ZodIssue = { code: "custom", path: [], message: `Scene ${number} isn't in the script.` };
    return { success: false, error: new z.ZodError([issue]) as z.ZodError<EpisodeScript> };
  }
  // The model's answer only (as parseGeneratedEpisodeScript): the rest of the stored script stays as it is.
  const rewritten = parseDialogueRegeneration(withFullWidthPunctuation(value), dialogueLineIndices(scene));
  if (!rewritten.success) return { success: false, error: new z.ZodError(rewritten.error.issues) as z.ZodError<EpisodeScript> };
  const merged = parseEpisodeScript({
    ...script,
    scenes: script.scenes.map((current, i) => (i === index ? mergeDialogue(current, rewritten.data.dialogue) : current)),
  });
  if (merged.success) return merged;
  const issues = merged.error.issues.map((issue) => toDialogueIssue(issue, index, rewritten.data.dialogue));
  return { success: false, error: new z.ZodError(issues) as z.ZodError<EpisodeScript> };
}

/** Stored content, validated on read. */
export function parseStoredEpisodeScript(value: unknown) {
  return parseEpisodeScript(value);
}
