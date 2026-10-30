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

/**
 * Locations (R-15 phase 2): story-scoped places with a visual description,
 * and the mapping of each script scene to one of them. The user's own text
 * may be longer than what an extraction drafts. Must match the CHECK
 * constraints and the per-story cap on public.media_locations.
 */
export const VISUAL_BIBLE_LOCATION_LIMITS = {
  /** Locations one story may have (the database enforces it under a lock). */
  perStory: 40,
  /** New locations one extraction may add (and never more than perStory leaves room for). */
  newPerRun: 20,
  /** A location's name as the user types it (and as an extraction drafts it). */
  nameMax: 80,
  /** A location's description as the user types it. */
  descriptionMax: 800,
  /** A location's day or night notes as the user types them. */
  notesMax: 300,
  /** A description an extraction drafts. */
  draftDescriptionMax: 400,
  /** Day or night notes an extraction drafts. */
  draftNotesMax: 120,
} as const;

/**
 * What an extraction's prompt may carry (lib/visual-bible/digest.ts builds it,
 * deterministically): the scenes no location covers yet, grouped by their
 * script location text (normalized), the bible's overview and world, and the
 * story's saved locations as fixed entries. A story has at most 240 scenes
 * (20 episodes × 12), so at most 240 groups; every group is always sent, only
 * the snippets and the saved locations' excerpts are cut to fit.
 */
export const VISUAL_BIBLE_LOCATION_DIGEST = {
  /** Scene groups an extraction sends (every unmapped scene of the current outline fits: 20 × 12). */
  groupsMax: 240,
  /** One group's snippet of its first scene's visual direction or action ("…" when cut). */
  snippetMaxChars: 120,
  /** All groups' snippets together (later groups get none once it is spent). */
  snippetCharsTotal: 12_000,
  /** A saved location's description excerpt in the fixed entries. */
  existingDescriptionChars: 200,
  /** The script spellings already mapped to a saved location, listed as its aliases. */
  existingAliasesMax: 8,
  /** The whole prompt (the task and every block), checked by the worst-case test. */
  promptMaxChars: 80_000,
} as const;
