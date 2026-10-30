import "server-only";

import { parseStoredEpisodeScript, type EpisodeScript } from "@/lib/ai/schemas/episode";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { pinnedGeneratedVersion, type EpisodeVersionLink } from "@/lib/episodes/ancestor";
import { logger } from "@/lib/logger";
import type { EarlierMappedVersion, EpisodeLocationInput, LocationSceneRow, ScriptScene } from "@/lib/visual-bible/locations";

/**
 * What the story's scene → location mappings stand on (review item R-15
 * phase 2), read the same way by every reader — the story page
 * (lib/db/visual-bible.ts, the user's RLS client), the carry-over and an
 * extraction (lib/visual-bible/service.ts, the service-role repositories) —
 * so the statuses the page shows are the ones an extraction acts on. Each
 * reader supplies the same bounded reads (LocationStateReads); the pure rules
 * (statuses, carry-over) are lib/visual-bible/locations.ts.
 *
 * For each episode of the current outline with a script: the generated
 * version its current version derives from (an edit's generated ancestor,
 * lib/episodes/ancestor.ts — the version shots pin and mappings pin), its
 * validated script, its scenes' location texts and times of day exactly as
 * stored (the snapshot a mapping takes; the table's guard compares them
 * byte for byte), that version's mappings, and — only when one of its scenes
 * has no mapping — the episode's most recent other version (by created_at)
 * that has mappings, with them (decision S-2: what "outdated" and the
 * carry-over read).
 */

/** The reads, each of one user's rows of one story (bounded; never memoized). */
export type LocationStateReads = {
  /** The user's episodes of the story (at most 20), with their current version. */
  listEpisodes(): Promise<{ id: string; episodeNumber: number; currentVersionId: string | null }[]>;
  /** The episode's completed versions as chain links, newest first (created_at, then id) — all of them. */
  listVersionLinks(episodeId: string): Promise<EpisodeVersionLink[]>;
  /** A completed version's stored content (unvalidated), or null. */
  findVersionContent(episodeId: string, versionId: string): Promise<unknown>;
  /** The mappings of these script versions (at most SCENE_ROWS_VERSIONS_MAX at a time). */
  listSceneRows(episodeVersionIds: readonly string[]): Promise<LocationSceneRow[]>;
};

/**
 * Script versions whose mappings one read asks for: at most
 * EPISODE_LIMITS.scenesMax rows each (80 × 12 = 960) stays under PostgREST's
 * 1,000-row page (supabase/config.toml max_rows), so a read is never cut short.
 */
export const SCENE_ROWS_VERSIONS_MAX = 80;

/** The most mappings one read of SCENE_ROWS_VERSIONS_MAX versions returns. */
export const SCENE_ROWS_MAX = SCENE_ROWS_VERSIONS_MAX * EPISODE_LIMITS.scenesMax;

/** One episode of the current outline with a readable script. */
export type LocationScript = {
  episodeId: string;
  episodeNumber: number;
  /** The generated version its current version derives from (pinnedGeneratedVersion): the one mappings pin. */
  episodeVersionId: string;
  script: EpisodeScript;
  /** Its scenes in script order: the number, and the location text and time of day exactly as stored. */
  scenes: ScriptScene[];
  /** The episode's completed versions, newest first (where an earlier mapped version is looked for). */
  links: EpisodeVersionLink[];
};

/**
 * The stored content's scenes, location text and time of day exactly as
 * stored, by number (the first scene with a number): what the table's guard
 * compares a mapping's snapshot with (`scene ->> 'location'`).
 */
export function storedScenes(content: unknown): Map<number, { location: string; timeOfDay: string }> {
  const scenes = new Map<number, { location: string; timeOfDay: string }>();
  const list = typeof content === "object" && content !== null ? (content as { scenes?: unknown }).scenes : undefined;
  if (!Array.isArray(list)) return scenes;
  for (const scene of list as unknown[]) {
    if (typeof scene !== "object" || scene === null) continue;
    const { number, location, timeOfDay } = scene as { number?: unknown; location?: unknown; timeOfDay?: unknown };
    if (typeof number !== "number" || !Number.isInteger(number) || scenes.has(number)) continue;
    if (typeof location !== "string" || typeof timeOfDay !== "string") continue;
    scenes.set(number, { location, timeOfDay });
  }
  return scenes;
}

/**
 * The episodes of the current outline (`outlineEpisodeNumbers`) with a
 * readable script, by episode number. An episode without a current version,
 * whose chain can't be resolved or whose stored script doesn't validate is
 * left out (logged). Throws when a read fails.
 */
export async function loadLocationScripts(
  reads: LocationStateReads,
  outlineEpisodeNumbers: readonly number[],
  context: Record<string, unknown>,
): Promise<LocationScript[]> {
  const numbers = new Set(outlineEpisodeNumbers);
  if (numbers.size === 0) return [];
  const episodes = (await reads.listEpisodes()).filter(
    (episode): episode is typeof episode & { currentVersionId: string } =>
      numbers.has(episode.episodeNumber) && episode.currentVersionId !== null,
  );

  const loaded = await Promise.all(
    episodes.map(async (episode): Promise<LocationScript | null> => {
      const links = await reads.listVersionLinks(episode.id);
      const pinned = pinnedGeneratedVersion(episode.currentVersionId, links);
      if (!pinned) {
        logger.warn("visual_bible.location_script_unresolved", { ...context, episodeId: episode.id, versionId: episode.currentVersionId });
        return null;
      }
      const content = await reads.findVersionContent(episode.id, pinned.id);
      const parsed = parseStoredEpisodeScript(content);
      if (!parsed.success) {
        logger.error("visual_bible.location_script_invalid", { ...context, episodeId: episode.id, versionId: pinned.id });
        return null;
      }
      const stored = storedScenes(content);
      const seen = new Set<number>();
      const scenes: ScriptScene[] = [];
      for (const scene of [...parsed.data.scenes].sort((a, b) => a.number - b.number)) {
        if (seen.has(scene.number)) continue;
        seen.add(scene.number);
        const exact = stored.get(scene.number);
        scenes.push({ number: scene.number, location: exact?.location ?? scene.location, timeOfDay: exact?.timeOfDay ?? scene.timeOfDay });
      }
      return {
        episodeId: episode.id,
        episodeNumber: episode.episodeNumber,
        episodeVersionId: pinned.id,
        script: parsed.data,
        scenes,
        links,
      };
    }),
  );
  return loaded.filter((entry): entry is LocationScript => entry !== null).sort((a, b) => a.episodeNumber - b.episodeNumber);
}

/** `items` in slices of at most `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

/**
 * The episode's most recent other version (by created_at: `links` are newest
 * first) that has mappings, with them; null when none has. Only generated
 * versions can have mappings (the table's guard), so edits are skipped.
 * Reads newest first, a slice at a time, and stops at the first slice with
 * any mapping.
 */
async function earlierMappedVersion(reads: LocationStateReads, script: LocationScript): Promise<EarlierMappedVersion | null> {
  const candidates = script.links.filter((link) => link.id !== script.episodeVersionId && link.kind !== "edit").map((link) => link.id);
  for (const slice of chunks(candidates, SCENE_ROWS_VERSIONS_MAX)) {
    const rows = await reads.listSceneRows(slice);
    if (rows.length === 0) continue;
    const newest = slice.find((id) => rows.some((row) => row.episodeVersionId === id));
    if (newest) return { episodeVersionId: newest, rows: rows.filter((row) => row.episodeVersionId === newest) };
  }
  return null;
}

/**
 * The mappings each episode's statuses and carry-over read
 * (EpisodeLocationInput, lib/visual-bible/locations.ts): its current
 * generated version's mappings and, only when one of its scenes has none,
 * its most recent other mapped version's. Throws when a read fails.
 */
export async function loadLocationInputs(reads: LocationStateReads, scripts: readonly LocationScript[]): Promise<EpisodeLocationInput[]> {
  if (scripts.length === 0) return [];
  const currentRows = (
    await Promise.all(chunks(scripts.map((script) => script.episodeVersionId), SCENE_ROWS_VERSIONS_MAX).map((slice) => reads.listSceneRows(slice)))
  ).flat();
  return Promise.all(
    scripts.map(async (script): Promise<EpisodeLocationInput> => {
      const rows = currentRows.filter((row) => row.episodeVersionId === script.episodeVersionId);
      const mapped = new Set(rows.map((row) => row.sceneNumber));
      const needsEarlier = script.scenes.some((scene) => !mapped.has(scene.number));
      return {
        episodeId: script.episodeId,
        episodeNumber: script.episodeNumber,
        current: { episodeVersionId: script.episodeVersionId, scenes: script.scenes, rows },
        earlier: needsEarlier ? await earlierMappedVersion(reads, script) : null,
      };
    }),
  );
}
