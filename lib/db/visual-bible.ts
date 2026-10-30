import "server-only";

import { requireUser } from "@/lib/auth/session";
import { EPISODE_LIMITS, type EpisodeVersionKind } from "@/lib/config/episodes";
import { STORY_LIMITS } from "@/lib/config/stories";
import { VISUAL_BIBLE_LOCATION_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { EPISODE_VERSION_CHAIN_MAX, type EpisodeVersionLink } from "@/lib/episodes/ancestor";
import { logger } from "@/lib/logger";
import { storyIdSchema } from "@/lib/validation/story";
import {
  SCENE_ROWS_VERSIONS_MAX,
  loadLocationInputs,
  loadLocationScripts,
  type LocationStateReads,
} from "@/lib/visual-bible/location-state";
import { groupLocationScenes, locationSceneStatuses, normalizeLocation, summarizeLocationScenes } from "@/lib/visual-bible/locations";
import {
  LOOK_RUN_COLUMNS,
  readLookWords,
  runCompletedAt,
  type LookRunQueries,
  type LookRunRecord,
} from "@/lib/visual-bible/look-words";
import type {
  FailedLookRun,
  LocationAssignedBy,
  LocationOrigin,
  LocationScene,
  StoryLocation,
  StoryLocations,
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

/** A fresh signal: the read is never served from Next.js request memoization. */
const fresh = () => new AbortController().signal;

type Client = Awaited<ReturnType<typeof requireUser>>["supabase"];

/** The look rule's queries (lib/visual-bible/look-words.ts) over the user's RLS client: their runs of the story. */
function lookRunQueries(supabase: Client, userId: string, storyId: string): LookRunQueries {
  const runs = () => supabase.from("visual_bible_runs").select(LOOK_RUN_COLUMNS).eq("user_id", userId).eq("story_id", storyId);
  return {
    async recent(limit) {
      const { data, error } = await runs()
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit)
        .abortSignal(fresh());
      if (error) throw error;
      return (data ?? []) as LookRunRecord[];
    },
    async latestCompletedCast() {
      const { data, error } = await runs()
        .eq("kind", "cast_looks")
        .eq("status", "completed")
        .order("completed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh());
      if (error) throw error;
      return ((data ?? []) as LookRunRecord[])[0] ?? null;
    },
    async latestRedraftAfter(nameKey, after) {
      const { data, error } = await runs()
        .eq("kind", "character_look")
        .eq("status", "completed")
        .eq("target_name_key", nameKey)
        .gt("completed_at", after)
        .order("completed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh());
      if (error) throw error;
      return ((data ?? []) as LookRunRecord[])[0] ?? null;
    },
  };
}

function failureOf(
  row: Pick<LookRunRecord, "id" | "kind" | "target_name_key" | "error_code" | "credits_charged" | "credits_refunded" | "updated_at" | "completed_at">,
): FailedLookRun {
  return {
    runId: row.id,
    kind: row.kind as VisualBibleRunKind,
    targetNameKey: row.target_name_key,
    errorCode: row.error_code ?? "INTERNAL",
    creditsCharged: row.credits_charged,
    refunded: row.credits_refunded,
    at: runCompletedAt(row),
  };
}

/**
 * What the story page shows about the cast's drafted looks.
 * `currentStoryVersionId` is the story's current version (a draft from
 * another one is flagged `fromCurrentStoryVersion: false`). Null when the
 * runs couldn't be read (logged): the page then shows the section without
 * drafts. Look drafts up with Object.hasOwn (keys are bible name keys).
 * `minors`: the characters the current bible makes minors, by name key
 * (lib/visual-bible/minors.ts) — skipped whatever the runs say.
 */
export async function getStoryLookDrafts(
  storyId: string,
  currentStoryVersionId: string | null,
  minors: ReadonlyMap<string, string> = new Map(),
): Promise<StoryLookDrafts | null> {
  if (!storyIdSchema.safeParse(storyId).success) return null;
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };

  try {
    // Each character's latest word (the rule the redraft's refusal shares: lib/visual-bible/look-words.ts).
    const { recent: rows, drafts, skipped } = await readLookWords(lookRunQueries(supabase, user.id, storyId), currentStoryVersionId, context, minors);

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

// ------------------------------------------------------------- locations (phase 2)

/** Granted to authenticated (supabase/migrations/20261018220708_media_locations.sql). Never "*". */
const LOCATION_COLUMNS = "id, user_id, story_id, name, description, day_notes, night_notes, origin, revision, created_at, updated_at" as const;
const SCENE_COLUMNS = "episode_version_id, scene_number, source_location, source_time_of_day, location_id, assigned_by" as const;
/** The run columns the Locations header reads (granted; never the inputs or the result). */
const LOCATION_RUN_COLUMNS = "id, kind, target_name_key, status, error_code, credits_charged, credits_refunded, created_at, updated_at, completed_at" as const;

type LocationRecord = {
  id: string;
  name: string;
  description: string;
  day_notes: string;
  night_notes: string;
  origin: LocationOrigin;
  revision: number;
  created_at: string;
  updated_at: string;
};

type SceneRecord = {
  episode_version_id: string;
  scene_number: number;
  source_location: string;
  source_time_of_day: string;
  location_id: string | null;
  assigned_by: LocationAssignedBy;
};

type LocationRunRecord = Pick<
  LookRunRecord,
  "id" | "kind" | "target_name_key" | "status" | "error_code" | "credits_charged" | "credits_refunded" | "created_at" | "updated_at" | "completed_at"
>;

/** The location reads (lib/visual-bible/location-state.ts) over the user's RLS client: their rows of the story. */
function locationStateReads(supabase: Client, userId: string, storyId: string): LocationStateReads {
  return {
    async listEpisodes() {
      const { data, error } = await supabase
        .from("episodes")
        .select("id, episode_number, current_version_id")
        .eq("user_id", userId)
        .eq("story_id", storyId)
        .order("episode_number", { ascending: true })
        .limit(STORY_LIMITS.episodesMax)
        .abortSignal(fresh());
      if (error) throw error;
      return ((data ?? []) as { id: string; episode_number: number; current_version_id: string | null }[]).map((row) => ({
        id: row.id,
        episodeNumber: row.episode_number,
        currentVersionId: row.current_version_id,
      }));
    },
    async listVersionLinks(episodeId) {
      const { data, error } = await supabase
        .from("episode_versions")
        .select("id, kind, base_version_id, status")
        .eq("user_id", userId)
        .eq("episode_id", episodeId)
        .eq("status", "completed")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(EPISODE_VERSION_CHAIN_MAX)
        .abortSignal(fresh());
      if (error) throw error;
      return (
        (data ?? []) as { id: string; kind: EpisodeVersionKind; base_version_id: string | null; status: EpisodeVersionLink["status"] }[]
      ).map((row) => ({ id: row.id, kind: row.kind, baseVersionId: row.base_version_id, status: row.status }));
    },
    async findVersionContent(episodeId, versionId) {
      const { data, error } = await supabase
        .from("episode_versions")
        .select("content")
        .eq("user_id", userId)
        .eq("episode_id", episodeId)
        .eq("id", versionId)
        .eq("status", "completed")
        .abortSignal(fresh())
        .maybeSingle();
      if (error) throw error;
      return (data as { content: unknown } | null)?.content ?? null;
    },
    async listSceneRows(versionIds) {
      if (versionIds.length === 0) return [];
      const { data, error } = await supabase
        .from("media_location_scenes")
        .select(SCENE_COLUMNS)
        .eq("user_id", userId)
        .in("episode_version_id", [...versionIds])
        .limit(Math.min(versionIds.length, SCENE_ROWS_VERSIONS_MAX) * EPISODE_LIMITS.scenesMax)
        .abortSignal(fresh());
      if (error) throw error;
      return ((data ?? []) as SceneRecord[]).map((row) => ({
        episodeVersionId: row.episode_version_id,
        sceneNumber: row.scene_number,
        sourceLocation: row.source_location,
        sourceTimeOfDay: row.source_time_of_day,
        locationId: row.location_id,
        assignedBy: row.assigned_by,
      }));
    },
  };
}

const toLocation = (row: LocationRecord): StoryLocation => ({
  id: row.id,
  name: row.name,
  description: row.description,
  dayNotes: row.day_notes,
  nightNotes: row.night_notes,
  origin: row.origin,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * The page's order of the locations: oldest first, and those made together
 * (one extraction adds its locations in the same instant) by name
 * (normalized), then id — the same order on every read.
 */
function inPageOrder(locations: StoryLocation[]): StoryLocation[] {
  const keyed = locations.map((location) => ({ location, at: Date.parse(location.createdAt), name: normalizeLocation(location.name) }));
  keyed.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.location.id < b.location.id ? -1 : 1));
  return keyed.map(({ location }) => location);
}

/**
 * A scene whose location isn't among the locations read (removed, or made,
 * between the reads) is listed as not mapped — with that status, so the page
 * can rely on it and the summary counts it as unmapped (it corrects itself on
 * the next read).
 */
function withoutDangling(scenes: readonly LocationScene[], locations: readonly StoryLocation[]): LocationScene[] {
  const ids = new Set(locations.map((location) => location.id));
  return scenes.map((scene) =>
    scene.locationId !== null && !ids.has(scene.locationId) ? { ...scene, status: "not_mapped", locationId: null, earlier: null } : scene,
  );
}

/**
 * What the story page shows about the story's locations (R-15 phase 2;
 * decision S-2): the story's locations (with the revision an edit names),
 * each with its current scenes and the scenes an earlier script mapped to it
 * ("based on an earlier script", never current), the scenes under "No
 * location" and the scenes not mapped, the counts the extract button shows,
 * and the visual-bible run in progress (any kind: one per story) and the
 * newest locations extraction when it failed. `outlineEpisodeNumbers` are the
 * episodes of the current story version's outline (the episodes an
 * extraction reads: each one's current generated script, an edit's generated
 * ancestor — lib/visual-bible/location-state.ts, the reads an extraction
 * makes too).
 *
 * The user's own rows through RLS, granted columns only, bounded (at most
 * VISUAL_BIBLE_LOCATION_LIMITS.perStory locations; the mappings of the
 * current scripts and of each episode's most recent other mapped script),
 * never memoized. Run the carry-over first (getVisualBibleService()
 * .carryLocationScenes): the counts then say what an extraction would map.
 * Null when it couldn't be read (logged): the page then offers nothing.
 */
export async function getStoryLocations(
  storyId: string,
  outlineEpisodeNumbers: readonly number[],
): Promise<StoryLocations | null> {
  if (!storyIdSchema.safeParse(storyId).success) return null;
  const { supabase, user } = await requireUser();
  const context = { userId: user.id, storyId };
  const reads = locationStateReads(supabase, user.id, storyId);
  const runs = () => supabase.from("visual_bible_runs").select(LOCATION_RUN_COLUMNS).eq("user_id", user.id).eq("story_id", storyId);

  try {
    const scripts = await loadLocationScripts(reads, outlineEpisodeNumbers, context);
    const [inputs, locationRows, running, settled] = await Promise.all([
      loadLocationInputs(reads, scripts),
      supabase
        .from("media_locations")
        .select(LOCATION_COLUMNS)
        .eq("user_id", user.id)
        .eq("story_id", storyId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(VISUAL_BIBLE_LOCATION_LIMITS.perStory)
        .abortSignal(fresh()),
      // At most one run is processing per story, of any kind (unique index).
      runs().eq("status", "processing").order("created_at", { ascending: false }).limit(1).abortSignal(fresh()),
      // The newest settled extraction: shown when it failed, until a later one completes.
      runs()
        .eq("kind", "locations")
        .neq("status", "processing")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(fresh()),
    ]);
    if (locationRows.error) throw locationRows.error;
    if (running.error) throw running.error;
    if (settled.error) throw settled.error;

    const locations = inPageOrder(((locationRows.data ?? []) as LocationRecord[]).map(toLocation));
    const scenes = withoutDangling(locationSceneStatuses(inputs), locations);
    const grouped = groupLocationScenes(locations, scenes);

    // One past the stale threshold was interrupted: the next run (or the sweep) settles it, so it doesn't block the page.
    const staleBefore = Date.now() - VISUAL_BIBLE_STALE_AFTER_MS;
    const run = ((running.data ?? []) as LocationRunRecord[]).find((row) => Date.parse(row.updated_at) >= staleBefore);
    const last = ((settled.data ?? []) as LocationRunRecord[])[0];

    return {
      ...grouped,
      summary: summarizeLocationScenes(scenes),
      processing: run ? { runId: run.id, kind: run.kind as VisualBibleRunKind, startedAt: run.created_at } : null,
      lastFailure: last?.status === "failed" ? failureOf(last) : null,
    };
  } catch (error) {
    logger.error("visual_bible.read_locations_failed", { ...context, error });
    return null;
  }
}
