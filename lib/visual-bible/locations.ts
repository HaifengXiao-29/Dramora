import type { LocationExtraction } from "@/lib/ai/schemas/visual-bible";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import type {
  LocationAssignedBy,
  LocationScene,
  LocationSceneStatus,
  LocationSceneSummary,
  StoryLocation,
  StoryLocationWithScenes,
} from "@/lib/visual-bible/types";

/**
 * Locations (review item R-15 phase 2): the pure rules every reader and
 * writer of scene → location mappings shares, so the story page, the
 * carry-over and an extraction can never disagree. Client-safe: no I/O, no
 * server-only import.
 *
 * A mapping (media_location_scenes) is pinned to an episode's GENERATED
 * script version (an edit's generated ancestor, lib/episodes/ancestor.ts)
 * and a scene number, with a snapshot of the scene's location text and time
 * of day. A scene of the current version with no mapping is unmapped; what
 * an earlier script's mapping says about it ("outdated") is computed here on
 * read, never stored (decision S-2). Carry-over (S-11) is computed here too,
 * never in SQL: Postgres lower() and its regex classes depend on the
 * server's locale, and normalizeLocation must stay the one normalization.
 */

/**
 * A scene location's normalized form — the one normalization of location
 * text (R-15): NFKC (full-width → half-width, U+3000 and NBSP → space),
 * whitespace runs collapsed to one space and trimmed, lower-cased. It groups
 * an extraction's scenes (lib/visual-bible/digest.ts), decides carry-over
 * (planLocationCarry) and compares location names (parseLocationExtraction).
 * Re-exported by lib/visual-bible/digest.ts.
 */
export function normalizeLocation(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * New locations one extraction may add: newPerRun, and never more than the
 * story's cap leaves room for (0 at the cap — the service refuses such a run
 * before claiming it, LOCATION_LIMIT).
 */
export function locationsMaxNew(existingCount: number): number {
  const { perStory, newPerRun } = VISUAL_BIBLE_LOCATION_LIMITS;
  return Math.max(0, Math.min(newPerRun, perStory - existingCount));
}

// ------------------------------------------------------------------ inputs

/** One stored mapping (media_location_scenes), as the readers pass it in. */
export type LocationSceneRow = {
  episodeVersionId: string;
  sceneNumber: number;
  /** The snapshot of the scene's location text (scene.location, exactly as the script has it). */
  sourceLocation: string;
  /** The snapshot of the scene's time of day (a TIMES_OF_DAY value). */
  sourceTimeOfDay: string;
  /** Null only for the user's explicit "No location". */
  locationId: string | null;
  assignedBy: LocationAssignedBy;
};

/** A scene of a generated script version, as its content has it (an EpisodeScript scene fits as is). */
export type ScriptScene = { number: number; location: string; timeOfDay: string };

/** A generated script version's scenes and the mappings stored for it. */
export type MappedVersion = {
  episodeVersionId: string;
  scenes: readonly ScriptScene[];
  /** Its mappings (rows of other versions are ignored). */
  rows: readonly LocationSceneRow[];
};

/** A version's mappings without its scenes (an earlier version only lends its rows). */
export type EarlierMappedVersion = {
  episodeVersionId: string;
  rows: readonly LocationSceneRow[];
};

/**
 * One episode of the current outline, as the story page and an extraction
 * read it: its current generated script version (pinnedGeneratedVersion of
 * the episode's current version) with that version's mappings, and the most
 * recent OTHER version of the episode that has mappings (by that version's
 * created_at) with its mappings — null when there is none.
 */
export type EpisodeLocationInput = {
  episodeId: string;
  episodeNumber: number;
  current: MappedVersion;
  earlier: EarlierMappedVersion | null;
};

/** A mapping carry-over plans (assigned_by 'carried'; the service adds the user, story and episode). */
export type CarriedSceneRow = {
  episodeVersionId: string;
  sceneNumber: number;
  /** The NEW version's snapshot: exactly its scene's location text and time of day (the table's guard checks it). */
  sourceLocation: string;
  sourceTimeOfDay: string;
  locationId: string;
  assignedBy: "carried";
};

/** The rows of `rows` that belong to `versionId`, one per scene number (the first; the table's key makes it unique). */
function rowsOf(versionId: string, rows: readonly LocationSceneRow[]): Map<number, LocationSceneRow> {
  const byScene = new Map<number, LocationSceneRow>();
  for (const row of rows) {
    if (row.episodeVersionId === versionId && !byScene.has(row.sceneNumber)) byScene.set(row.sceneNumber, row);
  }
  return byScene;
}

/** The scenes of a version, one per number (the first), in scene order. */
function scenesOf(scenes: readonly ScriptScene[]): ScriptScene[] {
  const seen = new Set<number>();
  return [...scenes]
    .sort((a, b) => a.number - b.number)
    .filter((scene) => {
      if (seen.has(scene.number)) return false;
      seen.add(scene.number);
      return true;
    });
}

// --------------------------------------------------------------- carry-over

/**
 * Carry-over (PO decision V-2, S-11): the mappings a newer generated script
 * version of an episode keeps from its previous mapped version, free and
 * without AI. A mapping of `previous` (only its own rows, only rows with a
 * location — an extraction's, the user's or an earlier carry's) is kept for
 * the scene of `current` with the same number when that scene's location
 * text is the same once normalized (normalizeLocation) and its time of day
 * is exactly the same — and only when `current` has no mapping for that
 * scene yet (a row is never overwritten; the repository also inserts ignoring
 * duplicates). Each planned row takes the NEW version's snapshot. Nothing is
 * carried from a version to itself. In scene order.
 */
export function planLocationCarry(previous: EarlierMappedVersion | null, current: MappedVersion): CarriedSceneRow[] {
  if (!previous || previous.episodeVersionId === current.episodeVersionId) return [];
  const earlier = rowsOf(previous.episodeVersionId, previous.rows);
  const mapped = rowsOf(current.episodeVersionId, current.rows);
  const carried: CarriedSceneRow[] = [];
  for (const scene of scenesOf(current.scenes)) {
    if (mapped.has(scene.number)) continue;
    const row = earlier.get(scene.number);
    if (!row || row.locationId === null) continue;
    if (row.sourceTimeOfDay !== scene.timeOfDay) continue;
    if (normalizeLocation(row.sourceLocation) !== normalizeLocation(scene.location)) continue;
    carried.push({
      episodeVersionId: current.episodeVersionId,
      sceneNumber: scene.number,
      sourceLocation: scene.location,
      sourceTimeOfDay: scene.timeOfDay,
      locationId: row.locationId,
      assignedBy: "carried",
    });
  }
  return carried;
}

// ------------------------------------------------------------------ statuses

/**
 * Every scene of the episodes' current generated scripts with its status
 * (S-2), by episode number and scene number:
 * - a mapping of the current version: "no_location" when its location is
 *   null (the user's "No location"), "carried" when carry-over wrote it,
 *   otherwise "mapped";
 * - no mapping, but the earlier mapped version has one with this scene
 *   number and a location: "outdated", with that location and the earlier
 *   snapshot (the page shows it as "based on an earlier script", never as
 *   current);
 * - otherwise "not_mapped".
 * Mappings of scene numbers the current script doesn't have are ignored.
 */
export function locationSceneStatuses(episodes: readonly EpisodeLocationInput[]): LocationScene[] {
  const scenes: LocationScene[] = [];
  const ordered = [...episodes].sort((a, b) => a.episodeNumber - b.episodeNumber);
  const seenEpisodes = new Set<number>();
  for (const episode of ordered) {
    if (seenEpisodes.has(episode.episodeNumber)) continue;
    seenEpisodes.add(episode.episodeNumber);
    const { current, earlier } = episode;
    const mapped = rowsOf(current.episodeVersionId, current.rows);
    const before =
      earlier && earlier.episodeVersionId !== current.episodeVersionId
        ? rowsOf(earlier.episodeVersionId, earlier.rows)
        : new Map<number, LocationSceneRow>();
    for (const scene of scenesOf(current.scenes)) {
      const base = {
        episodeId: episode.episodeId,
        episodeNumber: episode.episodeNumber,
        episodeVersionId: current.episodeVersionId,
        sceneNumber: scene.number,
        location: scene.location,
        timeOfDay: scene.timeOfDay,
      };
      const row = mapped.get(scene.number);
      if (row) {
        const status: LocationSceneStatus =
          row.locationId === null ? "no_location" : row.assignedBy === "carried" ? "carried" : "mapped";
        scenes.push({ ...base, status, locationId: row.locationId, earlier: null });
        continue;
      }
      const old = before.get(scene.number);
      if (old && old.locationId !== null) {
        scenes.push({
          ...base,
          status: "outdated",
          locationId: old.locationId,
          earlier: { episodeVersionId: old.episodeVersionId, location: old.sourceLocation, timeOfDay: old.sourceTimeOfDay },
        });
        continue;
      }
      scenes.push({ ...base, status: "not_mapped", locationId: null, earlier: null });
    }
  }
  return scenes;
}

/** Whether a scene is one an extraction maps: it has no mapping of its current version ("outdated" or "not_mapped"). */
export function isUnmappedScene(scene: Pick<LocationScene, "status">): boolean {
  return scene.status === "outdated" || scene.status === "not_mapped";
}

/** The counts the Locations header shows; `unmapped` is what an extraction would map (NOTHING_TO_EXTRACT at 0). */
export function summarizeLocationScenes(scenes: readonly Pick<LocationScene, "status">[]): LocationSceneSummary {
  const count = (status: LocationSceneStatus) => scenes.filter((scene) => scene.status === status).length;
  const outdated = count("outdated");
  const notMapped = count("not_mapped");
  return {
    scenes: scenes.length,
    mapped: count("mapped"),
    carried: count("carried"),
    noLocation: count("no_location"),
    outdated,
    notMapped,
    unmapped: outdated + notMapped,
  };
}

/**
 * The story page's Locations section: each location with its current scenes
 * ("mapped" and "carried") and the scenes an earlier script mapped to it
 * ("outdated"), then the scenes under "No location" and the scenes not
 * mapped. Every current scene is listed exactly once, so each one is
 * reachable (a scene whose location isn't among `locations` — removed while
 * the page read — is listed as not mapped). Locations keep their order.
 */
export function groupLocationScenes(
  locations: readonly StoryLocation[],
  scenes: readonly LocationScene[],
): { locations: StoryLocationWithScenes[]; noLocation: LocationScene[]; notMapped: LocationScene[] } {
  const cards = locations.map((location) => ({ ...location, scenes: [] as LocationScene[], earlierScenes: [] as LocationScene[] }));
  const byId = new Map(cards.map((card) => [card.id, card]));
  const noLocation: LocationScene[] = [];
  const notMapped: LocationScene[] = [];
  for (const scene of scenes) {
    const card = scene.locationId === null ? undefined : byId.get(scene.locationId);
    if (scene.status === "no_location") noLocation.push(scene);
    else if (!card || scene.status === "not_mapped") notMapped.push(scene);
    else if (scene.status === "outdated") card.earlierScenes.push(scene);
    else card.scenes.push(scene);
  }
  return { locations: cards, noLocation, notMapped };
}

// ---------------------------------------------------------------- extraction

/** A scene group of an extraction's digest: its number in <scene_groups> and its scenes. */
export type NumberedSceneGroup<S> = { number: number; scenes: readonly S[] };

/** A saved location as an extraction's digest numbered it in <existing_locations>. */
export type NumberedLocation = { number: number; id: string; name: string };

/** Where a validated extraction puts one scene. */
export type LocationAssignment<S> = {
  scene: S;
  target: { kind: "existing"; locationId: string } | { kind: "new"; index: number };
};

/** What a validated extraction writes: new locations (index = position), the scenes' mappings and the scenes left unmapped. */
export type LocationExtractionPlan<S> = {
  newLocations: { name: string; description: string; dayNotes: string; nightNotes: string }[];
  assignments: LocationAssignment<S>[];
  unplaced: S[];
};

/**
 * A validated answer (parseLocationExtraction) mapped back to what the
 * server numbered: group numbers to their scenes, existing numbers to the
 * saved locations' ids, new locations by their index in the answer's order.
 * Ids and scenes come only from the digest the server built, never from the
 * model; a number the digest doesn't have is a programming error.
 */
export function planLocationExtraction<S>(
  extraction: LocationExtraction,
  groups: readonly NumberedSceneGroup<S>[],
  existing: readonly NumberedLocation[],
): LocationExtractionPlan<S> {
  const groupByNumber = new Map(groups.map((group) => [group.number, group]));
  const locationByNumber = new Map(existing.map((location) => [location.number, location]));
  const scenesOfGroup = (number: number) => {
    const group = groupByNumber.get(number);
    if (!group) throw new RangeError("planLocationExtraction: a group outside the digest");
    return group.scenes;
  };
  const assignments: LocationAssignment<S>[] = [];
  for (const entry of extraction.existing) {
    const location = locationByNumber.get(entry.number);
    if (!location) throw new RangeError("planLocationExtraction: an existing location outside the digest");
    for (const number of entry.groups) {
      for (const scene of scenesOfGroup(number)) assignments.push({ scene, target: { kind: "existing", locationId: location.id } });
    }
  }
  extraction.created.forEach((entry, index) => {
    for (const number of entry.groups) {
      for (const scene of scenesOfGroup(number)) assignments.push({ scene, target: { kind: "new", index } });
    }
  });
  return {
    newLocations: extraction.created.map(({ name, description, dayNotes, nightNotes }) => ({ name, description, dayNotes, nightNotes })),
    assignments,
    unplaced: extraction.unplaced.flatMap((number) => [...scenesOfGroup(number)]),
  };
}
