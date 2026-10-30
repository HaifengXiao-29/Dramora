import { CREDIT_COSTS } from "@/lib/config/credits";

/**
 * Episode Generator configuration (client-safe). Credit costs live in
 * lib/config/credits.ts; model settings in lib/ai/operations.ts. Limits must
 * match the CHECK constraints on public.episodes and public.episode_versions.
 */

export const EPISODE_LIMITS = {
  /** Scenes per episode script. */
  scenesMin: 2,
  scenesMax: 12,
  /** Action and dialogue lines per scene. */
  linesPerSceneMax: 30,
  /** The user's note for a (re)generation. */
  directionMax: 500,
  /** Screenplay text, generated or edited. */
  scriptTextMax: 40_000,
  /** The tail of the previous episode's screenplay handed to the next episode's script (lib/episodes/continuity.ts). */
  previousEndingMax: 1_500,
  /**
   * Versions kept per episode: generations and edits; failed attempts don't
   * count (they have a separate bound of 1,000). Matches the database trigger.
   */
  versionsMax: 100,
} as const;

/**
 * What a script change is (episode_versions.kind): the whole episode, one
 * scene, or only the dialogue of one scene — or a free edit of the text.
 */
export type EpisodeOperation = "episode" | "scene" | "dialogue";
export type EpisodeVersionKind = EpisodeOperation | "edit";

export const EPISODE_OPERATIONS: readonly EpisodeOperation[] = ["episode", "scene", "dialogue"];

/** Operations on one scene of the current script: their target is the scene number (1…scenesMax). */
export type SceneOperation = Exclude<EpisodeOperation, "episode">;

export function isSceneOperation(operation: EpisodeOperation): operation is SceneOperation {
  return operation !== "episode";
}

/**
 * Server-controlled cost of an episode operation (the UI shows the same
 * numbers). Rewriting a scene's dialogue costs what regenerating the scene
 * does. Edits are free.
 */
export function episodeOperationCost(operation: EpisodeOperation): number {
  switch (operation) {
    case "episode":
      return CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
    case "scene":
    case "dialogue":
      return CREDIT_COSTS.REGENERATE_EPISODE_SCENE;
  }
}

export const TIMES_OF_DAY = [
  { value: "day", label: "Day" },
  { value: "night", label: "Night" },
  { value: "dawn", label: "Dawn" },
  { value: "dusk", label: "Dusk" },
  { value: "continuous", label: "Continuous" },
] as const;

export type TimeOfDay = (typeof TIMES_OF_DAY)[number]["value"];

export function timeOfDayLabel(value: string): string {
  return TIMES_OF_DAY.find((t) => t.value === value)?.label ?? value;
}

/** Versions listed on an episode (newest first). */
export const EPISODE_VERSION_HISTORY_LIMIT = 30;

/**
 * A script change still "processing" after this long was interrupted (the
 * request can't legitimately run this long); it is marked failed and refunded.
 */
export const EPISODE_GENERATION_STALE_AFTER_MS = 6 * 60 * 1000;
