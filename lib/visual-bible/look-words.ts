import "server-only";

import { parseVisualBibleResult } from "@/lib/ai/schemas/visual-bible";
import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import { logger } from "@/lib/logger";
import { lookSuggestsMinor } from "@/lib/visual-bible/minors";
import type { LookDraft, LookRunKind, SkippedCharacter } from "@/lib/visual-bible/types";

/**
 * Each bible character's latest word (review item R-15): the latest drafted
 * look, or a skip (the story makes them a minor), decided from one story's
 * completed looks runs. One rule for every reader, so they can never
 * disagree: the story page's character cards (lib/db/visual-bible.ts, the
 * user's RLS client) and the redraft's refusal of a character the current
 * story version makes a minor (decision S-9 / V-4, lib/visual-bible/service.ts,
 * through the repository's service-role queries). Each reader supplies the
 * same three bounded queries (LookRunQueries); which runs they read and how
 * the latest word is decided live only here.
 */

/** The run columns the rule reads (all granted to authenticated: supabase/migrations/20261013183208_visual_bible_runs.sql). Never "*". */
export const LOOK_RUN_COLUMNS =
  "id, user_id, story_id, kind, target_name_key, story_version_id, status, result, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at" as const;

/** One visual_bible_runs row, as LOOK_RUN_COLUMNS selects it (any kind: the rule reads only the looks' kinds). */
export type LookRunRecord = {
  id: string;
  user_id: string;
  story_id: string;
  kind: string;
  target_name_key: string | null;
  story_version_id: string;
  status: string;
  result: unknown;
  error_code: string | null;
  credits_charged: number;
  credits_refunded: boolean;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

/** The three queries the rule needs, each of one user's runs of one story, never memoized. */
export type LookRunQueries = {
  /** The newest runs of every kind: by created_at, then id, both descending; at most `limit`. */
  recent(limit: number): Promise<LookRunRecord[]>;
  /** The latest completed whole-cast draft (by completed_at, then id), or null. */
  latestCompletedCast(): Promise<LookRunRecord | null>;
  /** The newest completed redraft of `nameKey` that completed after `after` (by completed_at, then id), or null. */
  latestRedraftAfter(nameKey: string, after: string): Promise<LookRunRecord | null>;
};

/** What the rule decided, and the recent runs of the looks' kinds it read (the page's run in progress and last failure). */
export type LookWords = {
  /** The newest runs of the looks' kinds among the newest VISUAL_BIBLE_LIMITS.pageRunsRead runs, newest first. */
  recent: LookRunRecord[];
  /** The latest drafted look per bible name key (a plain object: look keys up with Object.hasOwn). */
  drafts: Record<string, LookDraft>;
  /** The characters whose latest word is a skip (the story makes them a minor), by name key. */
  skipped: Record<string, SkippedCharacter>;
};

/** The looks' kinds (phase 1): their results are the looks' (lib/ai/schemas/visual-bible.ts). */
const LOOK_KINDS: ReadonlySet<string> = new Set<LookRunKind>(["cast_looks", "character_look"]);

/** Newer first: by a timestamp, then id (a stable order for equal times). */
function newerFirst(at: (row: LookRunRecord) => string) {
  return (a: LookRunRecord, b: LookRunRecord) => {
    const diff = Date.parse(at(b)) - Date.parse(at(a));
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  };
}

/** When a run completed (its updated_at for a row without completed_at). */
export const runCompletedAt = (row: Pick<LookRunRecord, "completed_at" | "updated_at">) => row.completed_at ?? row.updated_at;

/**
 * Each name key's latest word, from completed runs newest first: the newest
 * run that covers a character decides — its look (a draft), or, for a
 * whole-cast draft that left them out, a skip (an older look of a character
 * the story now makes a minor is never shown). A result that doesn't
 * validate is skipped (logged), never trusted.
 *
 * The minors backstop (lib/visual-bible/minors.ts): a stored look that reads
 * as a minor redrawn as an adult is never shown (no draft, no skip: a redraft
 * stays possible), and every character in `minors` — those the current
 * bible makes minors, keyed by name key — is a skip read on the current
 * story version whatever the runs say.
 */
export function latestLookWords(
  rows: readonly LookRunRecord[],
  currentStoryVersionId: string | null,
  context: Record<string, unknown>,
  minors: ReadonlyMap<string, string> = new Map(),
): Pick<LookWords, "drafts" | "skipped"> {
  // Maps, made into plain objects at the end: a key like "__proto__" stays an own property.
  const drafts = new Map<string, LookDraft>();
  const skipped = new Map<string, SkippedCharacter>();
  const decided = new Set<string>();
  for (const row of [...rows].filter((candidate) => LOOK_KINDS.has(candidate.kind)).sort(newerFirst(runCompletedAt))) {
    const kind = row.kind as LookRunKind;
    const parsed = parseVisualBibleResult(row.result, kind);
    if (!parsed.success) {
      logger.error("visual_bible.stored_result_invalid", { ...context, runId: row.id });
      continue;
    }
    for (const character of parsed.data.characters) {
      if (decided.has(character.nameKey)) continue;
      decided.add(character.nameKey);
      const look = {
        appearance: character.appearance,
        wardrobe: character.wardrobe,
        consistentTraits: character.consistentTraits,
      };
      if (lookSuggestsMinor(look)) {
        logger.warn("visual_bible.stored_draft_hidden", { ...context, runId: row.id });
        continue;
      }
      drafts.set(character.nameKey, {
        nameKey: character.nameKey,
        name: character.name,
        look,
        runId: row.id,
        kind,
        storyVersionId: row.story_version_id,
        completedAt: runCompletedAt(row),
        fromCurrentStoryVersion: row.story_version_id === currentStoryVersionId,
      });
    }
    for (const character of parsed.data.skipped) {
      if (decided.has(character.nameKey)) continue;
      decided.add(character.nameKey);
      skipped.set(character.nameKey, {
        nameKey: character.nameKey,
        name: character.name,
        runId: row.id,
        storyVersionId: row.story_version_id,
        fromCurrentStoryVersion: row.story_version_id === currentStoryVersionId,
      });
    }
  }
  for (const [nameKey, name] of minors) {
    const decidedBy = drafts.get(nameKey)?.runId ?? skipped.get(nameKey)?.runId ?? null;
    drafts.delete(nameKey);
    if (currentStoryVersionId !== null) {
      skipped.set(nameKey, { nameKey, name, runId: decidedBy, storyVersionId: currentStoryVersionId, fromCurrentStoryVersion: true });
    }
  }
  return { drafts: Object.fromEntries(drafts), skipped: Object.fromEntries(skipped) };
}

/**
 * Reads what decides each character's latest word and decides it. Bounded:
 * the newest VISUAL_BIBLE_LIMITS.pageRunsRead runs, plus — when they fill the
 * window without a completed whole-cast draft — the latest whole-cast draft
 * (it covers every character) and each of its characters' newest later
 * redraft (at most the cast's size, and only when the window is full).
 * Throws when a query fails (the caller decides what that means).
 */
export async function readLookWords(
  queries: LookRunQueries,
  currentStoryVersionId: string | null,
  context: Record<string, unknown>,
  minors: ReadonlyMap<string, string> = new Map(),
): Promise<LookWords> {
  const window = await queries.recent(VISUAL_BIBLE_LIMITS.pageRunsRead);
  const recent = window.filter((row) => LOOK_KINDS.has(row.kind));
  const completed = recent.filter((row) => row.status === "completed");

  // The latest whole-cast draft covers every character: read it even when more recent runs pushed it out.
  const full = window.length >= VISUAL_BIBLE_LIMITS.pageRunsRead;
  if (full && !completed.some((row) => row.kind === "cast_looks")) {
    const castRun = await queries.latestCompletedCast();
    if (castRun) {
      completed.push(castRun);
      // A redraft that completed after that draft but before the recent window is newer for its character:
      // read each such character's newest one (at most the cast's size, and only when the window is full).
      const covered = new Set(completed.filter((row) => row.kind === "character_look").map((row) => row.target_name_key));
      const parsed = parseVisualBibleResult(castRun.result, "cast_looks");
      const keys = parsed.success
        ? [...parsed.data.characters, ...parsed.data.skipped].map((character) => character.nameKey).filter((key) => !covered.has(key))
        : [];
      const redrafts = await Promise.all(keys.map((key) => queries.latestRedraftAfter(key, runCompletedAt(castRun))));
      for (const redraft of redrafts) if (redraft) completed.push(redraft);
    }
  }

  return { recent, ...latestLookWords(completed, currentStoryVersionId, context, minors) };
}
