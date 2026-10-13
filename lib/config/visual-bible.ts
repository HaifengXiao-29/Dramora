import { STORY_LIMITS } from "@/lib/config/stories";

/**
 * Visual bible configuration (review item R-15; client-safe). Phase 1 drafts
 * character looks: paid text operations on the story page, behind the media
 * gate. Credit costs live in lib/config/credits.ts (VISUAL_BIBLE_CREDIT_COSTS),
 * model settings in lib/ai/operations.ts. Limits must match the CHECK
 * constraints on public.visual_bible_runs.
 */

export const VISUAL_BIBLE_LIMITS = {
  /** Characters a whole-cast draft covers: every character of a story bible (storyBibleSchema allows 2–8). */
  castMax: 8,
  /** A bible character's name (storyCharacterSchema.name), and so its name key (visual_bible_runs.target_name_key). */
  nameMax: 80,
  /** Episode scripts a draft reads (and pins in visual_bible_runs.episode_versions): an outline has at most this many episodes. */
  episodesMax: STORY_LIMITS.episodesMax,
  /** The user's note for a redraft (visual_bible_runs.direction). */
  directionMax: STORY_LIMITS.directionMax,
  /** Runs the story page reads, newest first, to find each character's latest draft. */
  pageRunsRead: 40,
} as const;

/**
 * What a draft's prompt may carry (lib/visual-bible/digest.ts builds it,
 * deterministically, from the whole bible — every field that may state a
 * character's age — the episode scripts and the saved looks). Scripts are never sent whole — 20 episodes can hold ~1.3M
 * characters — only where each character appears: their scene count, the
 * distinct places and times of day, and a few short excerpts that name them.
 * Lengths are UTF-16 code units of the digest's JSON (CJK text: one per
 * character). The prompt says excerpts may be truncated.
 *
 * Worst case (a maximal CJK bible, every saved look at its limit and 20
 * maximal episode scripts; tests/visual-bible-prompts.test.ts) the whole
 * prompt stays within promptMaxChars: ~80k characters, under ~70k tokens.
 */
export const VISUAL_BIBLE_DIGEST = {
  /** Excerpts per character: action lines or visual direction that name them, spread over the season. */
  excerptsPerCharacter: 6,
  /** One excerpt, its "E3S2: " reference included (longer text is cut, ending with "…"). */
  excerptMaxChars: 200,
  /** Of a character's script digest, at most this much lists the places they appear in (the rest is for excerpts). */
  locationCharsPerCharacter: 600,
  /** One character's script digest (its JSON). */
  scriptCharsPerCharacter: 2_000,
  /** The script digest of the whole cast (its characters' JSON together). */
  scriptCharsTotal: 16_000,
  /** The whole prompt (the task and every block), checked by the worst-case test. */
  promptMaxChars: 80_000,
} as const;

/**
 * A visual-bible run still "processing" after this long was interrupted (the
 * story page's actions run at most maxDuration 300 s): it is marked failed and
 * refunded, by the user's next run or the maintenance sweep.
 */
export const VISUAL_BIBLE_STALE_AFTER_MS = 6 * 60 * 1000;
