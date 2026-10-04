import { z } from "zod";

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
  characters: z.array(text(80)).min(1).max(8),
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
 * The longest screenplay a script may render to: the stored limit, less room
 * for the episode heading added when it is stored.
 */
export const SCREENPLAY_MAX = EPISODE_LIMITS.scriptTextMax - 200;

/**
 * A script's scenes are numbered 1…n in order, with well-formed lines, and
 * its screenplay fits the stored limit (the schema's maximums alone allow more).
 */
export function parseEpisodeScript(value: unknown) {
  return episodeScriptSchema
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
  const regenerated = parseSceneRegeneration(value, number);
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

/** Stored content, validated on read. */
export function parseStoredEpisodeScript(value: unknown) {
  return parseEpisodeScript(value);
}
