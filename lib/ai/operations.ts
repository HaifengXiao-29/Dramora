import type { ReasoningEffort } from "@/lib/ai/provider";
import { CREDIT_COSTS } from "@/lib/config/credits";

/**
 * Per-operation AI settings — the single place for limits, sampling and
 * versions. The model comes from lib/ai/config.ts; costs from
 * lib/config/credits.ts. Bump a version whenever its prompt or schema changes:
 * it is stored with every result. (v2 prompts: a retry after rejected output
 * appends the correction note of lib/ai/prompts/correction.ts. v2 schemas:
 * every string must be storable — no U+0000 or lone surrogate,
 * lib/ai/schemas/text.ts. drama-analysis-v3: the provider writes the
 * retention lists as text, one item per line (lib/ai/schemas/provider.ts);
 * the stored analysis's format is unchanged.) Operations introduced after
 * both changes start at v1 (the dialogue rewrite, the visual bible's looks
 * and locations).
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

/**
 * Time budget. Every route that runs these operations has maxDuration 300 s
 * and runs count as stale after 6 minutes, so every deadline is 240 s (30 s
 * left for saving and settling). Calls are non-streaming, so one attempt has
 * to produce its whole answer, reasoning included, before its timeout:
 *
 * - Large operations (analysis, story bible, outline, episode script, the
 *   cast's looks, the locations; up to 16,000 output tokens) get 180 s per attempt, which still needs ~90
 *   tokens/s for a maximal answer (110 s needed ~145 tokens/s). Their schema
 *   maxima exceed 16,000 tokens (e.g. a maximal outline is ~71k characters,
 *   roughly 20k English / 60k CJK tokens), so the cap stays where it is.
 * - Small operations (one character, outline episode, scene or scene's
 *   dialogue, one character's look; up to 6,000
 *   tokens — a maximal character or outline episode is ~3.6k characters,
 *   ≤ ~3.3k tokens even in CJK, leaving room for reasoning) keep 110 s, so two
 *   full attempts fit in the deadline.
 *
 * A retry gets only what is left of the deadline and starts only when that
 * is at least as long as the failed attempt took (and at least
 * MIN_RETRY_MS, lib/ai/paid-operation.ts): a large operation whose first
 * answer took more than 120 s isn't retried — the retry would most likely be
 * cut off, billing its tokens for nothing. Re-measure p95 latency and output
 * tokens per operation (the *.completed logs) before changing these.
 */
const LARGE_TIMEOUT_MS = 180_000;
const SMALL_TIMEOUT_MS = 110_000;
const DEADLINE_MS = 240_000;

export const AI_OPERATIONS = {
  analyzeDrama: {
    creditCost: CREDIT_COSTS.ANALYZE_DRAMA,
    promptVersion: "analyzer-v2",
    schemaVersion: "drama-analysis-v3",
    /** Room for long or CJK sources. */
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /** Story bible: overview, characters, world and season arc (also a full regeneration). */
  generateStoryBible: {
    promptVersion: "story-bible-v2",
    schemaVersion: "story-bible-v2",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /** Episode-by-episode outline for the story's episode count (at most 20). */
  generateEpisodeOutline: {
    promptVersion: "episode-outline-v3",
    schemaVersion: "episode-outline-v2",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /** One character, rewritten in the context of the rest of the story. */
  regenerateStoryCharacter: {
    promptVersion: "story-character-v2",
    schemaVersion: "story-character-v2",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /** One episode of the outline, rewritten in the context of its neighbours. */
  regenerateOutlineEpisode: {
    promptVersion: "outline-episode-v3",
    schemaVersion: "outline-episode-v2",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * An episode script with its production breakdown (scenes, lines,
   * visual/audio direction). v3: every scene lists everyone who speaks in it
   * (withSpeakersInCast, lib/ai/schemas/episode.ts); the provider schema is v2's.
   * v4: the half-width punctuation of Chinese text is made full-width before
   * validation (parseGeneratedEpisodeScript); the provider schema is unchanged.
   */
  generateEpisodeScript: {
    promptVersion: "episode-script-v4",
    schemaVersion: "episode-script-v4",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /** One scene of an episode script, rewritten in the context of the rest. */
  regenerateEpisodeScene: {
    promptVersion: "episode-scene-v2",
    schemaVersion: "episode-script-v4",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * Only the dialogue of one scene (its lines' words and delivery), keyed by
   * line index; the server merges it into the stored scene and stores the
   * whole script in the generateEpisodeScript package format. Introduced with
   * the correction note and storable strings, so it starts at v1.
   *
   * Its schemaVersion names the answer contract (as for the story's
   * character and outline-episode regenerations), not the stored content:
   * a 'dialogue' version's episode_versions.schema_version is
   * "episode-dialogue-v*" while its content is always the package format of
   * generateEpisodeScript.schemaVersion. Anything reading stored scripts by
   * format must go by the content (parseStoredEpisodeScript), not by
   * schema_version alone.
   */
  regenerateEpisodeDialogue: {
    promptVersion: "episode-dialogue-v1",
    // v2: the rewritten lines' Chinese punctuation is made full-width (parseDialogueInScript).
    schemaVersion: "episode-dialogue-v2",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * The visual bible (R-15): a look — appearance, default wardrobe and
   * consistent traits — for every character of the story bible, from a
   * server-built digest of the bible, the episode scripts and the looks the
   * user saved (lib/visual-bible/digest.ts). Keyed by the character's number
   * in the prompt; the server maps numbers to bible names. A maximal CJK
   * answer (8 × 1,400 characters, ~11.5k tokens) needs the large budget.
   * Stored in the run's result as a suggestion, never in a profile.
   */
  draftCastLooks: {
    promptVersion: "cast-looks-v1",
    schemaVersion: "cast-looks-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * One character's look redrafted, with an optional direction: the same
   * answer contract for a cast of one (number 1; ≤ ~1.5k characters).
   */
  redraftCharacterLook: {
    promptVersion: "character-look-v1",
    schemaVersion: "character-look-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * The story's locations (R-15 phase 2, decision S-12): the unmapped scenes
   * of the current scripts, grouped by their location text, mapped to the
   * saved locations or to new ones (at most 20 a run), with each new place's
   * description and day/night notes drafted — from a server-built digest
   * (lib/visual-bible/digest.ts buildLocationDigest), keyed by group and
   * location numbers. The prompt asks for 2–4 sentence descriptions: a
   * concise CJK answer for a maximal run (20 new places, 240 groups) is
   * ~9.3k characters (~6.5k tokens), while one with every field at its
   * schema maximum would be ~20.3k (~16.5k tokens, over the cap — cut off,
   * it ends as invalid output and is refunded), so it needs the large budget.
   */
  extractLocations: {
    promptVersion: "locations-v1",
    schemaVersion: "locations-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * The benchmark judge (benchmarks/, lib/ai/prompts/benchmark.ts): an
   * independent model scores a generated season. Not a product operation —
   * no route, no credits, no database; the benchmark runner calls it only
   * within its spending cap, and only after its provider schema passed the
   * max_tokens: 1 compile check (benchmarks/compile-check.ts).
   */
  judgeBenchmarkSeason: {
    promptVersion: "bench-judge-v1",
    schemaVersion: "bench-judge-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * Script Doctor V2 (lib/continuity/*, lib/ai/prompts/continuity.ts): finds
   * continuity contradictions across a season, answering with refs and exact
   * quotes the server checks. Not a product operation yet — no route, no
   * credits, no database; only the benchmark (benchmarks/continuity/) calls
   * it, within its spending cap and only after its provider schema passed the
   * max_tokens: 1 compile check (benchmarks/compile-checks.json). Large: a
   * whole season goes in, up to 30 issues with quotes come out.
   */
  detectContinuity: {
    promptVersion: "continuity-detect-v1",
    schemaVersion: "continuity-detect-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * Script Doctor V2: local patches (exact original → replacement at one ref)
   * for detected issues. Same status as detectContinuity. v2 (2026-10-30
   * findings): the prompt asks for every place of the wrong fact in the
   * episode, no deletions and no new facts; up to six patches per issue (the
   * provider schema is unchanged).
   */
  repairContinuity: {
    promptVersion: "continuity-repair-v2",
    schemaVersion: "continuity-repair-v2",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * Script Doctor V2: an independent model (never the one that detected or
   * repaired) audits the issues, the applied patches and the issues found
   * after the repairs. Benchmark only, like detectContinuity.
   */
  evaluateContinuity: {
    promptVersion: "continuity-eval-v1",
    schemaVersion: "continuity-eval-v1",
    maxOutputTokens: 16_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: LARGE_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
  /**
   * Next-stage benchmark (workstream A, docs/continuity/next-stage-adversarial-evaluation-plan.md):
   * an independent model classifies every flag raised on an unseeded, real
   * season — genuine error, intentional lie, twist, foreshadowing, user
   * edit, ambiguous source, hallucination or unsupported claim. Benchmark
   * only, gated by its compile check like the other Script Doctor operations.
   */
  adjudicateContinuity: {
    promptVersion: "continuity-adjudicate-v1",
    schemaVersion: "continuity-adjudicate-v1",
    maxOutputTokens: 6_000,
    temperature: null,
    effort: LOW_EFFORT,
    timeoutMs: SMALL_TIMEOUT_MS,
    deadlineMs: DEADLINE_MS,
    maxAttempts: 2,
  },
} as const satisfies Record<string, AIOperationConfig & { creditCost?: number }>;

export type AIOperationName = keyof typeof AI_OPERATIONS;
