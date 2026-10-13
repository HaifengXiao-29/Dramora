import { EPISODE_LIMITS, type EpisodeVersionKind } from "@/lib/config/episodes";

/**
 * An episode version's generated ancestor (decision record D-9): the version
 * whose production breakdown — scenes with their locations, times and
 * characters — a script version carries. A free edit copies its base's
 * package unchanged and only replaces the screenplay text
 * (lib/episodes/service.ts saveEdit), so walking base_version_id while the
 * kind is 'edit' reaches the generated version ('episode', 'scene' or
 * 'dialogue') that shots pin (media_shots_guard refuses edits) and that
 * anything reading an episode's scenes reads.
 *
 * Pure and client-safe: it walks the chain it is given. A caller that needs
 * an answer for any edit loads the episode's whole chain — its completed
 * versions, at most EPISODE_LIMITS.versionsMax (failed attempts are never a
 * base) — not a page of history: the episode page's own copy walks only its
 * 30 loaded versions and finds nothing for a longer edit chain.
 */

/** One version of an episode's chain (episode_versions: id, kind, base_version_id, status). */
export type EpisodeVersionLink = {
  id: string;
  kind: EpisodeVersionKind;
  baseVersionId: string | null;
  status: "processing" | "completed" | "failed";
};

/** The most versions an episode's chain holds (the database's bound on non-failed versions). */
export const EPISODE_VERSION_CHAIN_MAX = EPISODE_LIMITS.versionsMax;

/**
 * The generated version `version` derives from: itself when it isn't an
 * edit, otherwise its base's ancestor. Null when the chain breaks — a base
 * that isn't in `versions` (not loaded, or deleted: base_version_id is then
 * null) or a cycle (the app never writes one; corrupt data never loops).
 */
export function generatedAncestor<T extends EpisodeVersionLink>(version: T, versions: readonly T[]): T | null {
  const byId = new Map(versions.map((entry) => [entry.id, entry]));
  const visited = new Set<string>();
  let cursor: T | undefined = version;
  while (cursor && cursor.kind === "edit") {
    if (visited.has(cursor.id)) return null;
    visited.add(cursor.id);
    cursor = cursor.baseVersionId ? byId.get(cursor.baseVersionId) : undefined;
  }
  return cursor ?? null;
}

/**
 * The completed generated version the version with this id reads its scenes
 * from (the one shots pin), or null: the version isn't in `versions`, its
 * chain breaks, or the generated version isn't completed.
 */
export function pinnedGeneratedVersion<T extends EpisodeVersionLink>(versionId: string, versions: readonly T[]): T | null {
  const version = versions.find((entry) => entry.id === versionId);
  const ancestor = version ? generatedAncestor(version, versions) : null;
  return ancestor?.status === "completed" ? ancestor : null;
}
