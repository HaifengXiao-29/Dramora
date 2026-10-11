import "server-only";

import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import type { MediaRepository } from "@/lib/media/repository";
import { MEDIA_BUCKET, MediaStorageError, type MediaStorage } from "@/lib/media/storage";

/**
 * Deleting the files of deleted assets (decision D-7). A deleted asset row
 * (or one marked deleted, or a deleted account's) leaves a tombstone
 * (media_assets_tombstone), and a file stored without a row whose removal
 * failed gets one too (MediaRepository.addTombstone); this removes their
 * Storage objects and then the tombstones, a batch at a time, retrying later
 * (attempts + 1) when removal fails.
 *
 * Storage and the database only — never a provider — so it runs whatever the
 * media configuration says: in every worker tick, and in the maintenance
 * sweep (lib/ops/maintenance.ts), which also runs while media is switched off
 * (deleted files must not wait for the kill switch). Idempotent: concurrent
 * drains remove the same paths twice at worst (removing a missing file is a
 * no-op). Never throws. Logs counts only, never paths.
 */

export const TOMBSTONE_BATCH = 100;

export type TombstoneDrainDeps = {
  repo: Pick<MediaRepository, "listTombstones" | "deleteTombstones" | "bumpTombstones">;
  storage: Pick<MediaStorage, "remove">;
  timings?: { storageCallTimeoutMs?: number };
};

export type TombstoneDrain = {
  /** Tombstones whose files were removed (and the tombstones deleted). */
  removed: number;
  /** The lookup or the removal failed (retried by the next drain). */
  failed: boolean;
};

/** Rejects with UNAVAILABLE when `promise` doesn't settle within `ms` (the call itself can't be aborted). */
export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MediaStorageError("UNAVAILABLE")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function drainMediaTombstones(deps: TombstoneDrainDeps, limit = TOMBSTONE_BATCH): Promise<TombstoneDrain> {
  let rows;
  try {
    rows = (await deps.repo.listTombstones(limit)).filter((row) => row.bucket === MEDIA_BUCKET);
  } catch (error) {
    logger.error("media.tombstones_lookup_failed", { error });
    return { removed: 0, failed: true };
  }
  if (rows.length === 0) return { removed: 0, failed: false };
  const ids = rows.map((row) => row.id);
  try {
    await withDeadline(
      deps.storage.remove(rows.map((row) => row.path)),
      deps.timings?.storageCallTimeoutMs ?? MEDIA_TIMINGS.storageCallTimeoutMs,
    );
    await deps.repo.deleteTombstones(ids);
    return { removed: ids.length, failed: false };
  } catch (error) {
    logger.error("media.tombstones_remove_failed", { count: ids.length, error });
    await deps.repo.bumpTombstones(ids).catch(() => undefined);
    return { removed: 0, failed: true };
  }
}
