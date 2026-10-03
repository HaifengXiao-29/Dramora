import type { ReasoningEffort } from "@/lib/ai/provider";
import { CREDIT_COSTS } from "@/lib/config/credits";

/**
 * Per-operation AI settings — the single place for limits, sampling and
 * versions. The model comes from lib/ai/config.ts; costs from
 * lib/config/credits.ts. Bump a version whenever its prompt or schema changes:
 * it is stored with every result.
 */

export type AIOperationConfig = {
  promptVersion: string;
  schemaVersion: string;
  /** Reasoning counts toward this too, so leave room beyond the output itself. */
  maxOutputTokens: number;
  /** null = the model's default sampling (some models reject explicit values). */
  temperature: number | null;
  effort: ReasoningEffort | null;
  /** Per attempt. */
  timeoutMs: number;
  /**
   * Wall-clock budget for all attempts. Must stay below the maxDuration of
   * every route that runs the operation (300 s), which stays below the stale
   * threshold after which an unfinished run is settled as interrupted.
   */
  deadlineMs: number;
  /** One retry for invalid output or a transient provider failure. */
  maxAttempts: number;
};

/** Extraction and writing: little reasoning needed, and it keeps latency and cost down. */
const LOW_EFFORT = "low" as ReasoningEffort | null;

export const AI_OPERATIONS = {
  analyzeDrama: {
    creditCost: CREDIT_COSTS.ANALYZE_DRAMA,
    promptVersion: "analyzer-v1",
    schemaVersion: "drama-analysis-v1",
    /** Room for long or CJK sources. */
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** Story bible: overview, characters, world and season arc (also a full regeneration). */
  generateStoryBible: {
    promptVersion: "story-bible-v1",
    schemaVersion: "story-bible-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** Episode-by-episode outline for the story's episode count (at most 20). */
  generateEpisodeOutline: {
    promptVersion: "episode-outline-v1",
    schemaVersion: "episode-outline-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** One character, rewritten in the context of the rest of the story. */
  regenerateStoryCharacter: {
    promptVersion: "story-character-v1",
    schemaVersion: "story-character-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** One episode of the outline, rewritten in the context of its neighbours. */
  regenerateOutlineEpisode: {
    promptVersion: "outline-episode-v1",
    schemaVersion: "outline-episode-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** An episode script with its production breakdown (scenes, lines, visual/audio direction). */
  generateEpisodeScript: {
    promptVersion: "episode-script-v1",
    schemaVersion: "episode-script-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
  /** One scene of an episode script, rewritten in the context of the rest. */
  regenerateEpisodeScene: {
    promptVersion: "episode-scene-v1",
    schemaVersion: "episode-script-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: 110_000,
    deadlineMs: 240_000,
    maxAttempts: 2,
  },
} as const satisfies Record<string, AIOperationConfig & { creditCost?: number }>;

export type AIOperationName = keyof typeof AI_OPERATIONS;
