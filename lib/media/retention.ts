import "server-only";

import { logger } from "@/lib/logger";
import { MEDIA_RETENTION_MAX_DAYS, MEDIA_RETENTION_MIN_DAYS, type MediaRetentionConfig } from "@/lib/media/config";
import type { MediaRetentionStore } from "@/lib/media/repository";

/**
 * Media retention (M11 P1.4, decision record D-18) — OFF by default.
 *
 * No retention policy has been approved by the Product Owner, so nothing is
 * deleted unless days are configured (MEDIA_RETENTION_UNAPPROVED_DAYS /
 * MEDIA_RETENTION_APPROVED_DAYS, lib/media/config.ts getMediaRetention): with
 * both unset this step reads and writes nothing and reports "skipped".
 *
 * With a rule set, one database call (media_retention_sweep through the
 * service-role MediaRetentionStore) marks at most MEDIA_RETENTION_BATCH ready
 * assets deleted, oldest first:
 *   unapproved  files nothing points at (not an approved reference,
 *               keyframe or selected take) older than the unapproved days
 *   approved    approved references, keyframes and selected takes older than
 *               the approved days (their pointers are cleared)
 * (each cutoff is its days plus MEDIA_RETENTION_CUTOFF_MARGIN_MS ago).
 * Marking an asset deleted tombstones its file (the media_assets trigger); the
 * tombstone drain (lib/media/tombstones.ts) then removes it from Storage. Files
 * an active job produced or reads as its input are skipped; jobs, the credit
 * ledger and spend reservations are never touched; marking is one-way, so
 * every run is idempotent. The database also refuses cutoffs younger than
 * 7 days. Runs from the maintenance sweep (lib/ops/maintenance.ts) whatever
 * the media kill switch says: retention is a storage policy, not generation.
 * Logs counts and days only. Never throws.
 */

/**
 * Assets marked per run at most. The maintenance sweep's tombstone drain
 * removes up to 100 files per run (TOMBSTONE_BATCH) right after this step, so
 * retention never outpaces it, even while media is off (no worker drains).
 */
export const MEDIA_RETENTION_BATCH = 100;

const DAY_MS = 86_400_000;

/**
 * Taken off every cutoff, so a rule of exactly the minimum (7 days) never
 * lands on the database's own floor (`now() - interval '7 days'`, from the
 * database's clock): an app clock up to an hour ahead of the database's, or a
 * non-UTC database time zone across a daylight-saving change (7 calendar days
 * = 7 × 24 h ± 1 h), would otherwise make every call fail (22023) and the
 * sweep report an error on every run (P1.4 review). A file is deleted once it
 * is older than its days plus this margin.
 */
export const MEDIA_RETENTION_CUTOFF_MARGIN_MS = 2 * 60 * 60_000;

export type MediaRetentionDeps = {
  store: MediaRetentionStore;
  /** The configured rules (getMediaRetention()); null days = that rule is off. */
  retention: MediaRetentionConfig;
  now(): Date;
};

export type MediaRetentionRun = {
  /** "skipped": no rule configured (nothing read or written); "ran"; "failed": the call failed (the next run retries). */
  status: "skipped" | "ran" | "failed";
  /** The rules this run applied, in days (null = off). */
  unapprovedDays: number | null;
  approvedDays: number | null;
  /** Assets marked deleted this run, per rule (null unless it ran). */
  unapproved: number | null;
  approved: number | null;
  /** The batch was full: more may be due (the next run continues). */
  more: boolean;
};

/** A configured day count, or null (off) for anything outside the accepted range: never delete on a bad value. */
function validDays(days: number | null): number | null {
  return days !== null && Number.isInteger(days) && days >= MEDIA_RETENTION_MIN_DAYS && days <= MEDIA_RETENTION_MAX_DAYS
    ? days
    : null;
}

export async function runMediaRetention(deps: MediaRetentionDeps, limit = MEDIA_RETENTION_BATCH): Promise<MediaRetentionRun> {
  const unapprovedDays = validDays(deps.retention.unapprovedDays);
  const approvedDays = validDays(deps.retention.approvedDays);
  const rules = { unapprovedDays, approvedDays };
  if (unapprovedDays === null && approvedDays === null) {
    return { status: "skipped", ...rules, unapproved: null, approved: null, more: false };
  }

  const now = deps.now().getTime();
  const before = (days: number | null) => (days === null ? null : new Date(now - days * DAY_MS - MEDIA_RETENTION_CUTOFF_MARGIN_MS));
  try {
    const marked = await deps.store.markExpiredAssets(
      { unapprovedBefore: before(unapprovedDays), approvedBefore: before(approvedDays) },
      limit,
    );
    const run: MediaRetentionRun = { status: "ran", ...rules, ...marked, more: marked.unapproved + marked.approved >= limit };
    if (marked.unapproved + marked.approved > 0) logger.info("media.retention", run);
    return run;
  } catch (error) {
    logger.error("media.retention_failed", { ...rules, error });
    return { status: "failed", ...rules, unapproved: null, approved: null, more: false };
  }
}
