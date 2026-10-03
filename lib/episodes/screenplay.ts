import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { timeOfDayLabel } from "@/lib/config/episodes";

/**
 * Renders an episode package as a plain-text screenplay for short vertical
 * drama ("SCENE 1 — LOCATION — TIME", action, CHARACTER (direction): line).
 * Deterministic and client-safe: the server stores this text with every
 * generated version, and users may edit it as a new version.
 */
export function renderScreenplay(script: EpisodeScript, options: { episodeNumber?: number } = {}): string {
  const heading = options.episodeNumber ? `EPISODE ${options.episodeNumber} — ${script.title}` : script.title;
  const blocks: string[] = [heading.toUpperCase(), `Objective: ${script.objective}`, `Opening hook: ${script.openingHook}`];

  for (const scene of script.scenes) {
    const lines = [
      `SCENE ${scene.number} — ${scene.location.toUpperCase()} — ${timeOfDayLabel(scene.timeOfDay).toUpperCase()}`,
      `Characters: ${scene.characters.join(", ")}`,
      `[VISUAL] ${scene.visualDirection}`,
      `[AUDIO] ${scene.audioDirection}`,
      "",
      ...scene.lines.map((line) =>
        line.kind === "dialogue"
          ? `${(line.character ?? "").toUpperCase()}${line.direction ? ` (${line.direction})` : ""}:\n${line.text}`
          : `[ACTION] ${line.text}`,
      ),
    ];
    if (scene.sceneHook) lines.push("", `[HOOK] ${scene.sceneHook}`);
    if (scene.transition) lines.push("", `${scene.transition.toUpperCase()}`);
    blocks.push(lines.join("\n"));
  }

  blocks.push(`ENDING CLIFFHANGER: ${script.endingCliffhanger}`);
  return blocks.join("\n\n");
}
