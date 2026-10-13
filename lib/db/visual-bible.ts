import "server-only";

import { requireUser } from "@/lib/auth/session";
import { parseVisualBibleResult } from "@/lib/ai/schemas/visual-bible";
import { VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { logger } from "@/lib/logger";
import { storyIdSchema } from "@/lib/validation/story";
import type {
  FailedLookRun,
  LookDraft,
  SkippedCharacter,
  StoryLookDrafts,
  VisualBibleRunKind,
} from "@/lib/visual-bible/types";

/**
 * The signed-in user's visual-bible runs of one story (review item R-15),
 * read through their own RLS client for the story page's character cards:
 * each bible character's latest drafted look, the characters the latest
 * draft left out (the story makes them minors), the run in progress and the
 * newest run when it failed. Only granted columns are selected
 * (supabase/migrations/20261013183208_visual_bible_runs.sql: never the
 * request id, the inputs, provider, model, versions, tokens or latency).
 * Bounded (the newest VISUAL_BIBLE_LIMITS.pageRunsRead runs, plus — when they
 * fill the page — the latest whole-cast draft and each of its characters'
 * newest later redraft), never memoized (the page re-renders
 * after the actions' writes), and every stored result is validated again
 * (parseVisualBibleResult): a row that doesn't validate is skipped, never
 * shown. All writes go through the visual-bible service.
 *
 * Drafts are suggestions: the page shows them next to the profile and the
 * user's own save (saveCharacterProfile) is the only way into a profile.
 */

// Granted to authenticated. Never select "*".
const RUN_COLUMNS =
  "id, user_id, story_id, kind, target_name_key, story_version_id, status, result, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at" as const;

type RunRow = {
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

const KINDS: ReadonlySet<string> = new Set<VisualBibleRunKind>(["cast_looks", "character_look"]);

/** A fresh signal: the read is never served from Next.js request memoization. */
const fresh = () => new AbortController().signal;

/** Newer first: by a timestamp, then id (a stable order for equal times). */
function newerFirst(at: (row: RunRow) => string) {
  return (a: RunRow, b: RunRow) => {
    const diff = Date.parse(at(b)) - Date.parse(at(a));
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  };
}

const completedAt = (row: RunRow) => row.completed_at ?? row.updated_at;

/**
 * Each name key's latest word, from completed runs newest first: the newest
 * run that covers a character decides — its look (a draft), or, for a
 * whole-cast draft that left them out, a skip (an older look of a character
 * the story now makes a minor is never shown). A result that doesn't
 * validate is skipped (logged), never trusted.
 */
function latestPerName(rows: RunRow[], currentStoryVersionId: string | null, context: Record<string, unknown>) {
  // Maps, made into plain objects at the end: a key like "__proto__" stays an own property.
  const drafts = new Map<string, LookDraft>();
  const skipped = new Map<string, SkippedCharacter>();
  const decided = new Set<string>();
  for (const row of [...rows].sort(newerFirst(completedAt))) {
    const kind = row.kind as VisualBibleRunKind;
    const parsed = parseVisualBibleResult(row.result, kind);
    if (!parsed.success) {
      logger.error("visual_bible.stored_result_invalid", { ...context, runId: row.id });
      continue;
    }
    for (const character of parsed.data.characters) {
      if (decided.has(character.nameKey)) continue;
      decided.add(character.nameKey);
      drafts.set(character.nameKey, {
        nameKey: character.nameKey,
        name: character.name,
        look: {
          appearance: character.appearance,
          wardrobe: character.wardrobe,
          consistentTraits: character.consistentTraits,
        },
        runId: row.id,
        kind,
        storyVersionId: row.story_version_id,
        completedAt: completedAt(row),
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
  return { drafts: Object.fromEntries(drafts), skipped: Object.fromEntries(skipped) };
}

function failureOf(row: RunRow): FailedLookRun {
  return {
    runId: row.id,
    kind: row.kind as VisualBibleRunKind,
    targetNameKey: row.target_name_key,
    errorCode: row.error_code ?? "INTERNAL",
    creditsCharged: row.credits_charged,
    refunded: row.credits_refunded,
    at: completedAt(row),
  };
}

/**
 * What the story page shows about the cast's drafted looks.
 * `currentStoryVersionId` is the story's current version (a draft from
 * another one is flagged `fromCurrentStoryVersion: false`). Null when the
 * runs couldn't be read (logged): the page then shows the section without
 * drafts. Look drafts up with Object.hasOwn (keys are bible name keys).
 */
export async function getStoryLookDrafts(
  storyId: string,
  currentStoryVersionId: string | null,
): Promise<StoryLookDrafts | null> {
  if (!storyIdSchema.safeParse(storyId).success) return null;
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };
  const runs = () =>
    supabase.from("visual_bible_runs").select(RUN_COLUMNS).eq("user_id", user.id).eq("story_id", storyId);

  try {
    const recent = await runs()
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(VISUAL_BIBLE_LIMITS.pageRunsRead)
      .abortSignal(fresh());
    if (recent.error) throw recent.error;
    const rows = ((recent.data ?? []) as RunRow[]).filter((row) => KINDS.has(row.kind));
    const completed = rows.filter((row) => row.status === "completed");

    // The latest whole-cast draft covers every character: read it even when more recent runs pushed it out.
    const full = (recent.data ?? []).length >= VISUAL_BIBLE_LIMITS.pageRunsRead;
    if (full && !completed.some((row) => row.kind === "cast_looks")) {
      const cast = await runs()
        .eq("kind", "cast_looks")
        .eq("status", "completed")
        .order("completed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh());
      if (cast.error) throw cast.error;
      const castRun = ((cast.data ?? []) as RunRow[])[0];
      if (castRun) {
        completed.push(castRun);
        // A redraft that completed after that draft but before the recent window is newer for its character:
        // read each such character's newest one (at most the cast's size, and only when the window is full).
        const covered = new Set(completed.filter((row) => row.kind === "character_look").map((row) => row.target_name_key));
        const parsed = parseVisualBibleResult(castRun.result, "cast_looks");
        const keys = parsed.success
          ? [...parsed.data.characters, ...parsed.data.skipped].map((character) => character.nameKey).filter((key) => !covered.has(key))
          : [];
        const redrafts = await Promise.all(
          keys.map((key) =>
            runs()
              .eq("kind", "character_look")
              .eq("status", "completed")
              .eq("target_name_key", key)
              .gt("completed_at", completedAt(castRun))
              .order("completed_at", { ascending: false })
              .order("id", { ascending: false })
              .limit(1)
              .abortSignal(fresh()),
          ),
        );
        for (const redraft of redrafts) {
          if (redraft.error) throw redraft.error;
          completed.push(...((redraft.data ?? []) as RunRow[]));
        }
      }
    }

    const { drafts, skipped } = latestPerName(completed, currentStoryVersionId, context);

    // At most one run is processing per story (unique index). One past the stale
    // threshold was interrupted: the next run (or the sweep) settles it, so it doesn't block the page.
    const staleBefore = Date.now() - VISUAL_BIBLE_STALE_AFTER_MS;
    const running = rows.find((row) => row.status === "processing" && Date.parse(row.updated_at) >= staleBefore);
    const processing = running
      ? {
          runId: running.id,
          kind: running.kind as VisualBibleRunKind,
          targetNameKey: running.target_name_key,
          startedAt: running.created_at,
        }
      : null;

    // The newest settled run, when it failed: shown until a later run completes.
    const settled = rows.find((row) => row.status === "completed" || row.status === "failed");
    const lastFailure = settled?.status === "failed" ? failureOf(settled) : null;

    return { drafts, skipped, processing, lastFailure };
  } catch (error) {
    logger.error("visual_bible.read_drafts_failed", { ...context, error });
    return null;
  }
}
