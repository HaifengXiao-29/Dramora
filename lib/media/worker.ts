import "server-only";

import { randomUUID } from "node:crypto";

import { IMAGE_SIZES_9X16, MEDIA_LIMITS } from "@/lib/config/media";
import { refundCredits } from "@/lib/credits/service";
import { logger } from "@/lib/logger";
import { MEDIA_TIMINGS, getMediaConfig, type MediaConfig } from "@/lib/media/config";
import type { MediaFailureCode } from "@/lib/media/errors";
import { imageJobInputSchema, videoJobInputSchema, type ImageJobInput, type VideoJobInput } from "@/lib/media/job-input";
import {
  SIMULATED_RESULT_SCHEME,
  isMediaProviderError,
  type ImageProvider,
  type MediaUsage,
  type VideoProvider,
  type VideoTaskStatus,
} from "@/lib/media/providers/types";
import { getMediaQuota, type MediaQuota } from "@/lib/media/quota";
import {
  WORKER_STATUSES,
  getMediaRepository,
  type MediaJobPatch,
  type MediaJobRow,
  type MediaRepository,
  type WorkerJobStatus,
} from "@/lib/media/repository";
import { mediaSettlement } from "@/lib/media/settlement";
import {
  MEDIA_BUCKET,
  createSupabaseMediaStorage,
  isMediaStorageError,
  mediaExtension,
  mediaPath,
  type MediaStorage,
} from "@/lib/media/storage";
import { drainMediaTombstones, withDeadline } from "@/lib/media/tombstones";
import { isMediaValidationError, readCapped, validateImage, validateVideo } from "@/lib/media/validate";

/**
 * The media worker (decision record D-2, D-3): one tick leases due jobs
 * (media_claim_jobs, FOR UPDATE SKIP LOCKED) and moves each one on. Run by
 * the media cron route and kicked with after() after a start or a verified
 * callback; any number of ticks may overlap — every write is guarded by the
 * job's status AND this tick's lease, so a tick whose lease expired (another
 * one took the job over) changes nothing.
 *
 *   character_reference / keyframe (synchronous):
 *     queued → running → generate (aborted at imageCallTimeoutMs) → validate
 *     → store (renewing the lease first; ≤ saveMaxAttempts while the bytes
 *     are held) → completed. Refused → REFUSED; bad file → INVALID_OUTPUT;
 *     too slow → TIMEOUT; transient → queued again with backoff (≤
 *     submitMaxAttempts, then PROVIDER_UNAVAILABLE). A running image job
 *     whose worker died mid-call → INTERRUPTED + refund: never called again.
 *     Every call may have been billed: the spend reservation counts each one
 *     (the last at its reported cost, the earlier ones at the estimate), each
 *     later call is made only if the caps still allow one more estimate
 *     (media_extend_spend; else PROVIDER_UNAVAILABLE, refunded, not called),
 *     and an image job that was called once can't be cancelled.
 *
 *   video_clip (asynchronous; our job id is the provider's external task id):
 *     queued → running → submit → provider_processing (task id, deadline,
 *     horizon) → poll with backoff → completed: fetch the result (https,
 *     allow-listed hosts, no redirect off the list, streamed byte cap) →
 *     validate → store (≤ saveMaxAttempts across ticks, over about an hour)
 *     → completed. Refused at submit → REFUSED / PROVIDER_REJECTED;
 *     transient before a task exists → queued with backoff (≤
 *     submitMaxAttempts, then PROVIDER_UNAVAILABLE); unknown outcome
 *     (ambiguous, timeout, crash after sending) → reconciling. The task
 *     failed → REFUSED / PROVIDER_FAILED.
 *
 *   reconciling (the outcome is unknown, never a blind resubmit):
 *     look the task up by job id; found → adopt it (provider_processing);
 *     absent in two lookups reconcileLookupGapMs apart → queued, resubmitted
 *     with the SAME job id — only for a provider that supports that
 *     (supportsSameIdResubmit); for any other (Kling) → EXPIRED + refund,
 *     never resubmitted; lookups failing → keep trying until the horizon,
 *     then EXPIRED + refund. A running clip whose worker died → reconciling
 *     (no task id) or provider_processing (task id). A clip past its deadline
 *     → reconciling (polled until the horizon).
 *
 *   Once a submit was sent with an unknown outcome (submitted_at is set),
 *   the task may exist and bill: the job is settled only by the provider's
 *   own answer, by its reconciliation horizon or — for a provider without
 *   supportsSameIdResubmit (Kling) — by the two lookup misses (both EXPIRED;
 *   its task may still run and bill, so its estimate keeps counting) — never
 *   by the submit-attempt cap, nor because its provider isn't wired in any more.
 *   A resubmit refused as a duplicate (the task exists) or one that used up
 *   the attempts ends the resubmitting: the job keeps being looked up until
 *   the horizon (attempts ≥ submitMaxAttempts marks "no more submits").
 *
 *   A result that shows up after EXPIRED is delivered free when a verified
 *   provider callback names the job (deliverLateResult; expired jobs aren't
 *   polled), and its cost recorded.
 *
 *   Results are downloaded only over https from the provider's allow-listed
 *   hosts — except a "simulated:" result URL of a provider that defines
 *   downloadResult (the local video simulator), whose bytes come from it.
 *
 * Every failure settles through the shared createSettlement with a
 * lease-bound store (lib/media/settlement.ts): guarded fail → one refund →
 * refunded flag. Spend changes only after this tick's settlement went
 * through: the actual cost is recorded when the provider reports it; a job
 * that never reached a provider releases its reservation.
 *
 * Time: a tick starts no provider work after `budgetMs`, and starts a job
 * only if the job's worst case (every call it may make running into its
 * timeout, jobWorstCaseMs) still ends before `deadlineMs` — below the
 * routes' maxDuration, so a tick is never killed mid-job. Fetching a result
 * checks again (deliveryWorstCaseMs) and renews the lease first; every
 * storage call has a timeout.
 *
 * `attempts` counts the current phase: provider calls/submits before a task
 * exists, then (once the provider reports the result) attempts to store it.
 * For a reconciling clip without a task, `deadline_at` holds the time of the
 * first lookup that found nothing (the 2-miss rule; a clip has no deadline
 * before it has a task). Logs carry ids, codes and counts only.
 */

export type MediaTimings = { -readonly [K in keyof typeof MEDIA_TIMINGS]: number };

export type MediaWorkerDeps = {
  repo: MediaRepository;
  storage: MediaStorage;
  config: () => MediaConfig;
  refundCredits: typeof refundCredits;
  quota: Pick<MediaQuota, "recordFailure">;
  now: () => Date;
  /** Fetches provider result URLs (always with redirect: "manual"). */
  fetch: typeof fetch;
  /** Jitter source, [0, 1). */
  random: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Overrides of MEDIA_TIMINGS (tests). */
  timings?: Partial<MediaTimings>;
};

export type MediaWorkerSummary = {
  /** Leases taken. */
  claimed: number;
  completed: number;
  /** Settled as failed or cancelled (refund attempted) by this tick. */
  failed: number;
  /** Left in reconciling (outcome still unknown). */
  reconciling: number;
  /** Left for a later tick: at the provider, waiting on a backoff, requeued, or not reached within the budget. */
  deferred: number;
  tombstonesRemoved: number;
};

type Outcome = "completed" | "failed" | "reconciling" | "deferred";

/** Jobs leased per claim. */
const CLAIM_BATCH = 4;
/** A submit, status or lookup call is aborted after this (MEDIA_TIMINGS.providerCallTimeoutMs). */
export const PROVIDER_CALL_TIMEOUT_MS = MEDIA_TIMINGS.providerCallTimeoutMs;
/** Redirects followed (each to an allow-listed host only). */
export const MAX_RESULT_REDIRECTS = 3;
/** Writing a new provider task id is retried this often before the lease-expiry recovery takes over. */
export const TASK_STORE_ATTEMPTS = 3;

const TASK_ID = /^[\x21-\x7e]{1,200}$/;

const iso = (ms: number) => new Date(ms).toISOString();

function costOf(usage: MediaUsage | undefined): number | null {
  const cost = usage?.costUsdMicros;
  return typeof cost === "number" && Number.isSafeInteger(cost) && cost >= 0 ? cost : null;
}

const timingsOf = (deps: Pick<MediaWorkerDeps, "timings">): MediaTimings => ({ ...MEDIA_TIMINGS, ...deps.timings });

/**
 * The longest a job can take in a tick from where it is now — every call it
 * may make running into its timeout, plus the database writes around them.
 * A tick starts a job only if this still fits before its deadline. Fetching
 * a video result is checked separately (deliveryWorstCaseMs) once the
 * provider reports one.
 */
export function jobWorstCaseMs(job: Pick<MediaJobRow, "kind" | "status">, t: MediaTimings = MEDIA_TIMINGS): number {
  const image = job.kind !== "video_clip";
  switch (job.status) {
    case "queued":
      // Image: its reference images (read in parallel), the call, one store. Clip: the first frame's signed URL, the submit.
      return image
        ? t.storageCallTimeoutMs + t.imageCallTimeoutMs + t.storageUploadTimeoutMs + t.workerMarginMs
        : t.storageCallTimeoutMs + t.providerCallTimeoutMs + t.workerMarginMs;
    case "running":
      // A dead worker's job: an image job is settled from the database; a clip is looked up or polled once.
      return image ? t.workerMarginMs : t.providerCallTimeoutMs + t.workerMarginMs;
    default:
      // One poll or lookup.
      return t.providerCallTimeoutMs + t.workerMarginMs;
  }
}

/** Downloading a reported video result and storing it. */
export function deliveryWorstCaseMs(t: MediaTimings = MEDIA_TIMINGS): number {
  return t.resultFetchTimeoutMs + t.storageUploadTimeoutMs + t.workerMarginMs;
}

/** What a job's spend reservation records when it settles or moves on. */
type Spend = {
  /** The job never reached a provider: its reservation stops counting. */
  release?: boolean;
  /** The provider's reported cost of the job's last call (also recorded on the job row). */
  actual?: number | null;
  /** What the reservation counts, when more than `actual` (an image job's earlier calls at the estimate). */
  counted?: number | null;
};

type FetchResult =
  | { ok: true; bytes: Uint8Array }
  /** The URL breaks the fetch policy (scheme, host, credentials, redirect): never retried. */
  | { ok: false; reason: "refused" }
  /** Bigger than the cap. */
  | { ok: false; reason: "too_large" }
  /** Network error, error status or timeout: retried (it may be fetchable later). */
  | { ok: false; reason: "unavailable"; error: unknown };

type SaveResult = { outcome: "completed" | "lost" | "pending" } | { outcome: "failed"; error: unknown };

type StoredFile = {
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
  durationMs: number | null;
  videoCodec: string | null;
  hasAudio: boolean | null;
};

/** Whether the provider is the one the job was priced for and started with (a job never moves to another provider). */
function sameProvider<P extends { name: string; model: string }>(provider: P | null, job: MediaJobRow): P | null {
  return provider && provider.name === job.provider ? provider : null;
}

/** Drops a file no asset row refers to; when that fails (or it may still be landing) a tombstone makes the drain retry it. */
async function dropFile(
  deps: Pick<MediaWorkerDeps, "repo" | "storage">,
  t: MediaTimings,
  jobId: string,
  path: string,
  options: { tombstone?: boolean } = {},
): Promise<void> {
  let removed = false;
  try {
    await withDeadline(deps.storage.remove([path]), t.storageCallTimeoutMs);
    removed = true;
  } catch (error) {
    logger.error("media.orphan_remove_failed", { jobId, error });
  }
  if (removed && !options.tombstone) return;
  try {
    await deps.repo.addTombstone(MEDIA_BUCKET, path);
  } catch (error) {
    logger.error("media.orphan_tombstone_failed", { jobId, error });
  }
}

function createContext(deps: MediaWorkerDeps, token: string, deadlineAt: number) {
  const t = timingsOf(deps);
  const { repo } = deps;
  const config = deps.config();
  const nowMs = () => deps.now().getTime();
  /** Time left before this tick must have finished every job it started. */
  const remaining = () => deadlineAt - nowMs();

  const backoff = (n: number, base = t.pollBaseMs, cap = t.pollCapMs) =>
    Math.round(Math.min(cap, base * 2 ** Math.max(0, n)) * (0.5 + 0.5 * deps.random()));
  /** Polls back off with the time since submission (no counter needed): ~base, 2·base, 4·base … up to the cap. */
  const pollDelay = (job: MediaJobRow) => {
    const since = job.submitted_at ? Math.max(0, nowMs() - Date.parse(job.submitted_at)) : 0;
    return backoff(Math.floor(Math.log2(1 + since / t.pollBaseMs)));
  };
  const horizonOf = (job: MediaJobRow) =>
    job.reconcile_until
      ? Date.parse(job.reconcile_until)
      : Date.parse(job.submitted_at ?? job.created_at) + t.reconcileHorizonMs;

  const settlement = (job: MediaJobRow) =>
    mediaSettlement({ refundCredits: deps.refundCredits, quota: deps.quota, now: deps.now }, repo.forLease(job.id, token));

  const update = (job: MediaJobRow, from: readonly WorkerJobStatus[], patch: MediaJobPatch) =>
    repo.updateLeased(job.id, token, from, patch);

  /** Gives the job back for a later tick (a backoff or the budget), guarded by its status and this lease. */
  async function release(job: MediaJobRow, patch: MediaJobPatch = {}): Promise<boolean> {
    const from = (WORKER_STATUSES as readonly string[]).includes(job.status) ? [job.status as WorkerJobStatus] : WORKER_STATUSES;
    try {
      return await update(job, from, { ...patch, lease_owner: null });
    } catch (error) {
      logger.error("media.release_failed", { jobId: job.id, error });
      return false;
    }
  }

  async function finalizeSpend(jobId: string, spend: Spend): Promise<void> {
    const counted = spend.counted ?? spend.actual;
    try {
      if (spend.release) await repo.finalizeSpend(jobId, null, true);
      else if (typeof counted === "number") await repo.finalizeSpend(jobId, counted, false);
    } catch (error) {
      logger.error("media.spend_finalize_failed", { jobId, error });
    }
  }

  /**
   * Fails the job (guarded by this lease) and refunds it, then — only if this
   * tick's settlement went through — settles the spend: released when the
   * job never reached a provider, the counted cost when known (otherwise the
   * estimate keeps counting). A tick that lost the lease changes nothing.
   */
  async function fail(job: MediaJobRow, code: MediaFailureCode, spend: Spend = {}, saveError?: unknown): Promise<Outcome> {
    const settle = settlement(job);
    const settled =
      code === "SAVE_FAILED"
        ? await settle.settleSaveFailure(job.user_id, job.id, saveError ?? null, job.created_at, 0, { inputTokens: 0, outputTokens: 0 })
        : await settle.settleFailure(job.user_id, job.id, code, job.created_at);
    if (!settled) return "deferred";
    if (typeof spend.actual === "number" && !spend.release) {
      await repo.recordActualCost(job.id, spend.actual).catch((error: unknown) => {
        logger.error("media.cost_record_failed", { jobId: job.id, error });
      });
    }
    await finalizeSpend(job.id, spend);
    return "failed";
  }

  // ---------------------------------------------------------------- files

  async function loadFile(path: string, maxBytes: number): Promise<Uint8Array> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.storageCallTimeoutMs);
    try {
      const file = await deps.storage.stream(path, { signal: controller.signal });
      if (file.status !== 200 || !file.body) throw new Error("media input file unreadable");
      return await readCapped(file.body, maxBytes, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  function allowedResultUrl(url: URL, hosts: readonly string[]): boolean {
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      (url.port === "" || url.port === "443") &&
      hosts.some((host) => host.toLowerCase() === url.hostname.toLowerCase())
    );
  }

  /**
   * The local simulator's result (a "simulated:" URL): its bytes come from
   * the provider's downloadResult, within the result-fetch timeout (the clip
   * byte cap is validateVideo's, as for every result). Never a network fetch.
   */
  async function downloadSimulated(download: NonNullable<VideoProvider["downloadResult"]>, resultUrl: string): Promise<FetchResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.resultFetchTimeoutMs);
    try {
      const bytes = await download(resultUrl, controller.signal);
      if (!(bytes instanceof Uint8Array)) return { ok: false, reason: "unavailable", error: new Error("simulated result unreadable") };
      return { ok: true, bytes };
    } catch (error) {
      return { ok: false, reason: "unavailable", error };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Downloads a provider result: https, allow-listed hosts only, redirects followed only onto the list, capped while streaming. */
  async function fetchResult(job: MediaJobRow, resultUrl: string): Promise<FetchResult> {
    const hosts = config.providers.resultHosts[job.provider] ?? [];
    let url: URL;
    try {
      url = new URL(resultUrl);
    } catch {
      logger.warn("media.result_url_refused", { jobId: job.id, reason: "invalid" });
      return { ok: false, reason: "refused" };
    }
    // Only the provider that made the job, and only if it serves "simulated:" results itself; every other URL is
    // held to the https allow-list below (which refuses this scheme).
    const simulator = url.protocol === SIMULATED_RESULT_SCHEME ? sameProvider(config.providers.video, job) : null;
    if (simulator?.downloadResult) return downloadSimulated(simulator.downloadResult.bind(simulator), resultUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.resultFetchTimeoutMs);
    try {
      for (let redirects = 0; ; redirects++) {
        if (!allowedResultUrl(url, hosts)) {
          logger.warn("media.result_url_refused", { jobId: job.id, reason: redirects === 0 ? "host" : "redirect" });
          return { ok: false, reason: "refused" };
        }
        let response: Response;
        try {
          response = await deps.fetch(url.href, {
            redirect: "manual",
            signal: controller.signal,
            cache: "no-store",
            headers: { accept: "video/mp4" },
          });
        } catch (error) {
          return { ok: false, reason: "unavailable", error };
        }
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          await response.body?.cancel().catch(() => undefined);
          if (!location || redirects >= MAX_RESULT_REDIRECTS) {
            logger.warn("media.result_url_refused", { jobId: job.id, reason: "redirect" });
            return { ok: false, reason: "refused" };
          }
          try {
            url = new URL(location, url);
          } catch {
            logger.warn("media.result_url_refused", { jobId: job.id, reason: "redirect" });
            return { ok: false, reason: "refused" };
          }
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false, reason: "unavailable", error: new Error(`result fetch status ${response.status}`) };
        }
        try {
          return { ok: true, bytes: await readCapped(response, MEDIA_LIMITS.maxClipBytes, controller.signal) };
        } catch (error) {
          if (isMediaValidationError(error) && error.reason === "too_large") return { ok: false, reason: "too_large" };
          return { ok: false, reason: "unavailable", error };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Stores a validated result as the job's asset (asset id = job id: one job,
   * one asset) and marks the job completed — each attempt renews this tick's
   * lease first, so a worker that lost the job stores nothing. The file goes
   * to a fresh path (never reused). `attempts` > 1 retries within this tick,
   * while the deadline leaves room for another upload.
   */
  async function save(job: MediaJobRow, storyId: string, file: StoredFile, spend: Spend, attempts: number): Promise<SaveResult> {
    const path = mediaPath(job.user_id, storyId, randomUUID(), mediaExtension(file.mime));
    let uploaded = false;
    /** An upload was sent: the file may exist (an answer lost, or still landing after its timeout). */
    let sent = false;
    let timedOut = false;
    let lastError: unknown = null;
    const status = job.status as WorkerJobStatus;
    /** Our file isn't the job's asset (none stored, or another one): it goes. A failed lookup leaves it (it may be the asset's). */
    const dropUnlessStored = async (stored: { path: string } | null | undefined) => {
      if (sent && stored !== undefined && stored?.path !== path) await dropFile(deps, t, job.id, path, { tombstone: timedOut });
    };

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) {
        const delay = t.saveRetryDelayMs * (attempt - 1);
        if (remaining() < delay + t.storageUploadTimeoutMs + t.workerMarginMs) break;
        await deps.sleep(delay);
      }
      let renewed: boolean;
      try {
        renewed = await update(job, [status], { lease_expires_at: iso(nowMs() + t.leaseSeconds * 1000) });
      } catch (error) {
        lastError = error;
        logger.error("media.save_failed", { jobId: job.id, attempt, step: "lease", error });
        continue;
      }
      if (!renewed) {
        // Lost the job: a file an earlier attempt of this save uploaded goes, unless it became the job's asset.
        if (sent) await dropUnlessStored(await repo.findAssetById(job.id).catch(() => undefined));
        return { outcome: "lost" };
      }

      try {
        if (!uploaded) {
          sent = true;
          try {
            await withDeadline(deps.storage.upload(path, file.bytes, file.mime), t.storageUploadTimeoutMs);
          } catch (error) {
            // Our own earlier attempt's upload whose answer was lost: the path is this save's alone.
            if (!(isMediaStorageError(error) && error.code === "ALREADY_EXISTS")) {
              if (isMediaStorageError(error) && error.code === "UNAVAILABLE") timedOut = true;
              throw error;
            }
          }
          uploaded = true;
        }
        const inserted = await repo.insertAsset({
          id: job.id,
          userId: job.user_id,
          storyId,
          kind: job.kind,
          characterId: job.character_id,
          shotId: job.shot_id,
          locationId: job.location_id,
          jobId: job.id,
          bucket: MEDIA_BUCKET,
          path,
          mime: file.mime,
          byteSize: file.byteSize,
          width: file.width,
          height: file.height,
          durationMs: file.durationMs,
          videoCodec: file.videoCodec,
          hasAudio: file.hasAudio,
          sha256: file.sha256,
          provider: job.provider,
          model: job.model,
        });
        if (inserted === "exists") {
          // The job's asset is already stored (an attempt whose answer was lost, or another tick): keep that one.
          const existing = await repo.findAssetById(job.id);
          if (existing && existing.path !== path) await dropFile(deps, t, job.id, path);
        }
        if (await repo.markCompleted(job.id, token, [status], { outputAssetId: job.id, actualUsdMicros: spend.actual ?? null })) {
          await finalizeSpend(job.id, spend);
          return { outcome: "completed" };
        }
        // The job changed under us (lease taken over, or settled).
        const current = await repo.getJob(job.id);
        if (current?.status === "completed") return { outcome: "completed" };
        if (current?.status === "failed" && current.error_code === "EXPIRED") {
          // Expired (refunded) meanwhile: the result stays, delivered free like any late result; its cost is recorded.
          if (typeof spend.actual === "number") await repo.recordActualCost(job.id, spend.actual).catch(() => undefined);
          await finalizeSpend(job.id, spend);
          return { outcome: "lost" };
        }
        if (current && (current.status === "failed" || current.status === "cancelled")) {
          // Refunded elsewhere: the result must not outlive the settled job (the database marks it deleted too).
          await repo.deleteAsset(job.id).catch((error: unknown) => {
            logger.error("media.asset_cleanup_failed", { jobId: job.id, error });
          });
        }
        return { outcome: "lost" };
      } catch (error) {
        lastError = error;
        logger.error("media.save_failed", { jobId: job.id, attempt, error });
      }
    }

    // Not confirmed. If the asset row did go in, leave the job to the recovery (it completes it); a file that isn't the asset goes.
    let stored;
    try {
      stored = await repo.findAssetById(job.id);
    } catch (error) {
      logger.error("media.save_check_failed", { jobId: job.id, error });
      return { outcome: "failed", error: lastError };
    }
    await dropUnlessStored(stored);
    return stored ? { outcome: "pending" } : { outcome: "failed", error: lastError };
  }

  // ---------------------------------------------------------------- images

  /**
   * An image job's spend after `calls` provider calls that may each have been
   * billed: the last at its reported cost (else its estimate), every earlier
   * one at the estimate. One call without a cost: the reservation's estimate
   * already says it (nothing to record).
   */
  function imageSpend(job: MediaJobRow, calls: number, lastCost: number | null): Spend {
    if (calls <= 1) return { actual: lastCost };
    return { actual: lastCost, counted: (lastCost ?? job.estimate_usd_micros) + job.estimate_usd_micros * (calls - 1) };
  }

  /**
   * A failure before any result: queued again with backoff, or settled after
   * the last attempt — PROVIDER_UNAVAILABLE, except for a clip already sent
   * with an unknown outcome, which is reconciled (its task may exist) and
   * never submitted again. The spend so far counts against the caps at once.
   */
  async function retryLater(job: MediaJobRow, spend: Spend): Promise<Outcome> {
    if (job.attempts >= t.submitMaxAttempts) {
      if (job.kind === "video_clip" && !neverSubmitted(job)) return toReconciling(job, nowMs(), { noMoreSubmits: true });
      return fail(job, "PROVIDER_UNAVAILABLE", spend);
    }
    if (!spend.release && typeof spend.counted === "number") await finalizeSpend(job.id, { counted: spend.counted });
    await update(job, ["running"], {
      status: "queued",
      next_run_at: iso(nowMs() + backoff(job.attempts - 1)),
      lease_owner: null,
    });
    return "deferred";
  }

  /**
   * Whether the spending caps still allow an image job's next call: its
   * reservation is raised to `calls` estimates (every call it may have been
   * billed for, this one included) only within the caps (media_extend_spend).
   * The job's start checked one estimate; each later call is checked before
   * it is made, never only recorded after it (D-5, fail closed; P1.4 review).
   * No caps configured, refused or unclear → false.
   */
  async function spendAllows(job: MediaJobRow, calls: number): Promise<boolean> {
    const caps = config.spendCaps;
    let allowed = false;
    try {
      allowed = caps !== null && (await repo.extendSpend(job.id, job.user_id, job.estimate_usd_micros * calls, caps));
    } catch (error) {
      logger.error("media.retry_spend_failed", { jobId: job.id, error });
      return false;
    }
    if (!allowed) logger.warn("media.retry_spend_refused", { jobId: job.id, attempts: job.attempts, caps: caps !== null });
    return allowed;
  }

  async function runImage(job: MediaJobRow): Promise<Outcome> {
    const provider: ImageProvider | null = sameProvider(config.providers.image, job);
    // Earlier attempts: each may have reached the provider (and been billed).
    const prior = job.attempts;
    const untouched: Spend = prior === 0 ? { release: true } : imageSpend(job, prior, null);
    if (!provider) return fail(job, "PROVIDER_UNAVAILABLE", untouched);
    const parsed = imageJobInputSchema.safeParse(job.input);
    if (!parsed.success) {
      logger.error("media.input_invalid", { jobId: job.id });
      return fail(job, "PROVIDER_REJECTED", untouched);
    }
    const input: ImageJobInput = parsed.data;
    const attempt = prior + 1;
    // A later call: only if the caps still allow it — otherwise settled now (refunded) without calling.
    if (prior > 0 && !(await spendAllows(job, attempt))) return fail(job, "PROVIDER_UNAVAILABLE", untouched);
    // The lease covers the reference reads (≤ storageCallTimeoutMs, within the lease's own margin), the call and the save after it.
    const started = await update(job, ["queued"], {
      status: "running",
      attempts: attempt,
      lease_expires_at: iso(nowMs() + t.imageCallTimeoutMs + t.leaseSeconds * 1000),
    });
    if (!started) return "deferred";
    const running: MediaJobRow = { ...job, status: "running", attempts: attempt };

    let referenceImages: { bytes: Uint8Array; mime: string }[];
    try {
      // In parallel: at most one storage timeout before the call.
      referenceImages = await Promise.all(
        input.references.map(async (reference) => ({
          bytes: await loadFile(reference.path, MEDIA_LIMITS.maxImageBytes),
          mime: reference.mime,
        })),
      );
    } catch (error) {
      logger.error("media.input_unavailable", { jobId: job.id, error });
      return retryLater(running, imageSpend(job, prior, null));
    }

    // From here on this attempt reached the provider.
    const called = (cost: number | null) => imageSpend(job, attempt, cost);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.imageCallTimeoutMs);
    let result;
    try {
      result = await provider.generate({ prompt: input.prompt, referenceImages, size: input.size }, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return fail(running, "TIMEOUT", called(null));
      if (isMediaProviderError(error)) {
        logger.warn("media.provider_error", { jobId: job.id, code: error.code, providerRequestId: error.providerRequestId });
        switch (error.code) {
          case "CONTENT_REJECTED":
            return fail(running, "REFUSED", called(null));
          case "INVALID_REQUEST":
            return fail(running, "PROVIDER_REJECTED", called(null));
          case "TIMEOUT":
            return fail(running, "TIMEOUT", called(null));
          case "NOT_FOUND":
            return fail(running, "PROVIDER_FAILED", called(null));
          default:
            return retryLater(running, called(null));
        }
      }
      logger.error("media.provider_crashed", { jobId: job.id, error });
      return retryLater(running, called(null));
    } finally {
      clearTimeout(timer);
    }

    const spend = called(costOf(result.usage));
    let validated;
    try {
      validated = validateImage(result.bytes, {
        maxBytes: job.kind === "keyframe" ? MEDIA_LIMITS.maxKeyframeInputBytes : MEDIA_LIMITS.maxImageBytes,
        allowedSizes: IMAGE_SIZES_9X16,
        declaredMime: result.mime,
      });
    } catch (error) {
      logger.warn("media.output_invalid", { jobId: job.id, reason: isMediaValidationError(error) ? error.reason : "unknown" });
      return fail(running, "INVALID_OUTPUT", spend);
    }

    const saved = await save(
      running,
      input.storyId,
      { ...validated, bytes: result.bytes, durationMs: null, videoCodec: null, hasAudio: null },
      spend,
      t.saveMaxAttempts,
    );
    switch (saved.outcome) {
      case "completed":
        logger.info("media.completed", { jobId: job.id, userId: job.user_id, kind: job.kind, attempts: attempt });
        return "completed";
      case "lost":
        return "deferred";
      case "pending":
        await release(running);
        return "deferred";
      case "failed":
        return fail(running, "SAVE_FAILED", spend, saved.error);
    }
  }

  /** A running image job whose worker stopped mid-call: never called again — completed if its result was stored, else INTERRUPTED. */
  async function recoverImage(job: MediaJobRow): Promise<Outcome> {
    const stored = await repo.findAssetById(job.id);
    if (stored && stored.job_id === job.id && stored.status === "ready") {
      if (await repo.markCompleted(job.id, token, ["running"], { outputAssetId: job.id, actualUsdMicros: null })) return "completed";
      return "deferred";
    }
    logger.warn("media.interrupted", { jobId: job.id, kind: job.kind });
    return fail(job, "INTERRUPTED", imageSpend(job, job.attempts, null));
  }

  // ---------------------------------------------------------------- video

  const neverSubmitted = (job: MediaJobRow) => job.submitted_at === null && job.provider_task_id === null;

  /**
   * The submit's outcome is unknown: reconcile by job id (first lookup after
   * reconcileLookupGapMs), within the horizon of the FIRST send.
   * `noMoreSubmits`: the task is known to exist (a duplicate answer) or the
   * submit attempts are used up — it is only looked up from now on.
   */
  async function toReconciling(job: MediaJobRow, sentAtMs: number, options: { noMoreSubmits?: boolean } = {}): Promise<Outcome> {
    const submittedAt = job.submitted_at ?? iso(sentAtMs);
    const ok = await update(job, ["running"], {
      status: "reconciling",
      submitted_at: submittedAt,
      reconcile_until: job.reconcile_until ?? iso(Date.parse(submittedAt) + t.reconcileHorizonMs),
      deadline_at: null,
      next_run_at: iso(nowMs() + t.reconcileLookupGapMs),
      lease_owner: null,
      ...(options.noMoreSubmits ? { attempts: Math.max(job.attempts, t.submitMaxAttempts) } : {}),
    });
    logger.warn("media.submit_ambiguous", { jobId: job.id, attempts: job.attempts, resubmits: !options.noMoreSubmits });
    return ok ? "reconciling" : "deferred";
  }

  /** A queued clip that was sent before (unknown outcome) and won't be submitted now: back to reconciling (queued → running → reconciling). */
  async function reconcileFromQueue(job: MediaJobRow, options: { noMoreSubmits?: boolean }): Promise<Outcome> {
    const started = await update(job, ["queued"], {
      status: "running",
      lease_expires_at: iso(nowMs() + t.leaseSeconds * 1000),
    });
    if (!started) return "deferred";
    return toReconciling({ ...job, status: "running" }, nowMs(), options);
  }

  async function submitVideo(job: MediaJobRow): Promise<Outcome> {
    // Only a provider with a concurrency slot entry is submitted to (media_claim_jobs leased it within its slots).
    const wired = Object.hasOwn(config.providerSlots, job.provider);
    const provider: VideoProvider | null = wired ? sameProvider(config.providers.video, job) : null;
    if (!neverSubmitted(job)) {
      // Sent before with an unknown outcome: the task may exist and bill. Never settled by the
      // attempt cap or a missing provider — only reconciled — and never resubmitted past the horizon,
      // nor to a provider that can't take the same id again.
      if (nowMs() >= horizonOf(job)) return expire(job, "horizon");
      if (!provider) return reconcileFromQueue(job, {});
      if (job.attempts >= t.submitMaxAttempts || !provider.supportsSameIdResubmit) return reconcileFromQueue(job, { noMoreSubmits: true });
    }
    if (!provider) return fail(job, "PROVIDER_UNAVAILABLE", { release: true });
    const parsed = videoJobInputSchema.safeParse(job.input);
    if (!parsed.success) {
      logger.error("media.input_invalid", { jobId: job.id });
      return fail(job, "PROVIDER_REJECTED", { release: neverSubmitted(job) });
    }
    const input: VideoJobInput = parsed.data;
    if (job.attempts >= t.submitMaxAttempts) return fail(job, "PROVIDER_UNAVAILABLE", { release: true });

    const attempt = job.attempts + 1;
    const started = await update(job, ["queued"], {
      status: "running",
      attempts: attempt,
      // Covers the first frame's signed URL and the submit (each ≤ its timeout, both within the lease).
      lease_expires_at: iso(nowMs() + t.providerCallTimeoutMs + t.leaseSeconds * 1000),
    });
    if (!started) return "deferred";
    const running: MediaJobRow = { ...job, status: "running", attempts: attempt };

    let firstFrameUrl: string;
    try {
      firstFrameUrl = await withDeadline(deps.storage.signedUrl(input.keyframe.path, t.signedUrlProviderSeconds), t.storageCallTimeoutMs);
    } catch (error) {
      logger.error("media.input_unavailable", { jobId: job.id, error });
      return retryLater(running, { release: neverSubmitted(running) });
    }

    const sentAt = nowMs();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.providerCallTimeoutMs);
    let taskId: string;
    try {
      ({ taskId } = await provider.submit(
        { jobId: job.id, prompt: input.prompt, firstFrameUrl, durationSeconds: input.durationSeconds, audio: input.audio },
        controller.signal,
      ));
    } catch (error) {
      if (controller.signal.aborted) return toReconciling(running, sentAt);
      if (!isMediaProviderError(error)) {
        // Unknown: the request may have been sent and accepted.
        logger.error("media.provider_crashed", { jobId: job.id, error });
        return toReconciling(running, sentAt);
      }
      logger.warn("media.provider_error", { jobId: job.id, code: error.code, providerRequestId: error.providerRequestId });
      switch (error.code) {
        case "CONTENT_REJECTED":
          return fail(running, "REFUSED", { release: neverSubmitted(running) });
        case "INVALID_REQUEST":
          // After an earlier send with an unknown outcome this is "that external id exists": the task
          // exists — reconciled (looked up until the horizon), never submitted again.
          return running.submitted_at !== null
            ? toReconciling(running, sentAt, { noMoreSubmits: true })
            : fail(running, "PROVIDER_REJECTED", { release: true });
        case "AMBIGUOUS":
        case "TIMEOUT":
          return toReconciling(running, sentAt);
        default:
          return retryLater(running, { release: neverSubmitted(running) });
      }
    } finally {
      clearTimeout(timer);
    }
    if (typeof taskId !== "string" || !TASK_ID.test(taskId)) {
      logger.error("media.task_id_invalid", { jobId: job.id });
      return toReconciling(running, sentAt);
    }

    const submittedAt = running.submitted_at ?? iso(sentAt);
    const atProvider: MediaJobRow = { ...running, submitted_at: submittedAt };
    const patch: MediaJobPatch = {
      status: "provider_processing",
      provider_task_id: taskId,
      submitted_at: submittedAt,
      deadline_at: iso(sentAt + t.videoDeadlineMs),
      reconcile_until: running.reconcile_until ?? iso(Date.parse(submittedAt) + t.reconcileHorizonMs),
      attempts: 0,
      next_run_at: iso(nowMs() + pollDelay(atProvider)),
      lease_owner: null,
    };
    for (let tries = 1; tries <= TASK_STORE_ATTEMPTS; tries++) {
      try {
        if (await update(running, ["running"], patch)) logger.info("media.submitted", { jobId: job.id, attempts: attempt });
        return "deferred";
      } catch (error) {
        logger.error("media.task_store_failed", { jobId: job.id, tries, error });
      }
    }
    // The task exists but isn't recorded: when this lease expires, the job is reconciled by job id (never resubmitted blindly).
    return "deferred";
  }

  /** A running clip whose worker stopped: with a task → provider_processing; without → reconciling (looked up, never resubmitted blindly). */
  async function recoverVideo(job: MediaJobRow): Promise<Outcome> {
    if (job.provider_task_id) {
      const deadline = job.deadline_at ?? iso(Date.parse(job.submitted_at ?? job.created_at) + t.videoDeadlineMs);
      const ok = await update(job, ["running"], { status: "provider_processing", deadline_at: deadline, next_run_at: iso(nowMs()) });
      return ok ? pollVideo({ ...job, status: "provider_processing", deadline_at: deadline }) : "deferred";
    }
    const submittedAt = job.submitted_at ?? iso(nowMs());
    const patch: MediaJobPatch = {
      status: "reconciling",
      submitted_at: submittedAt,
      reconcile_until: job.reconcile_until ?? iso(Date.parse(submittedAt) + t.reconcileHorizonMs),
      deadline_at: null,
      next_run_at: iso(nowMs()),
    };
    if (!(await update(job, ["running"], patch))) return "deferred";
    logger.warn("media.reconciling", { jobId: job.id, reason: "lease_expired" });
    return reconcile({ ...job, status: "reconciling", submitted_at: submittedAt, reconcile_until: patch.reconcile_until ?? null, deadline_at: null });
  }

  /**
   * EXPIRED + refund, without a terminal answer from the provider: past the reconciliation horizon ("horizon"), or
   * — for a provider that can't take the same job id again — after two lookups reconcileLookupGapMs apart found no
   * task ("absent_no_resubmit", right after media.resubmit_unsupported). Either way the task may still run and bill:
   * its estimate keeps counting, and a later result is delivered free on a verified callback.
   */
  async function expire(job: MediaJobRow, reason: "horizon" | "absent_no_resubmit"): Promise<Outcome> {
    logger.warn("media.expired", { jobId: job.id, hasTask: job.provider_task_id !== null, reason });
    return fail(job, "EXPIRED");
  }

  /** The provider reported the result: fetch, validate, store (a failed store is retried on a later tick, ≤ saveMaxAttempts). */
  async function deliver(job: MediaJobRow, status: Extract<VideoTaskStatus, { state: "completed" }>): Promise<Outcome> {
    const cost = costOf(status.usage);
    const parsed = videoJobInputSchema.safeParse(job.input);
    if (!parsed.success) {
      logger.error("media.input_invalid", { jobId: job.id });
      return fail(job, "PROVIDER_FAILED", { actual: cost });
    }
    const input = parsed.data;

    // Not enough of this tick left to download and store it: the next tick does (re-reading the status).
    if (remaining() < deliveryWorstCaseMs(t)) {
      await release(job, { next_run_at: iso(nowMs()) });
      return job.status === "reconciling" ? "reconciling" : "deferred";
    }
    // The lease covers the download (the store renews it again).
    const renewed = await update(job, [job.status as WorkerJobStatus], {
      lease_expires_at: iso(nowMs() + t.resultFetchTimeoutMs + t.leaseSeconds * 1000),
    }).catch((error: unknown) => {
      logger.error("media.lease_renew_failed", { jobId: job.id, error });
      return false;
    });
    if (!renewed) return "deferred";

    const fetched = await fetchResult(job, status.resultUrl);
    if (!fetched.ok && fetched.reason === "refused") return fail(job, "PROVIDER_FAILED", { actual: cost });
    if (!fetched.ok && fetched.reason === "too_large") return fail(job, "INVALID_OUTPUT", { actual: cost });
    if (!fetched.ok) return saveLater(job, fetched.error, cost);

    let validated;
    try {
      validated = validateVideo(fetched.bytes, {
        maxBytes: MEDIA_LIMITS.maxClipBytes,
        expectedDurationMs: input.durationSeconds * 1000,
        toleranceMs: MEDIA_LIMITS.durationToleranceMs,
        requireAudio: input.audio === "native",
      });
    } catch (error) {
      logger.warn("media.output_invalid", { jobId: job.id, reason: isMediaValidationError(error) ? error.reason : "unknown" });
      return fail(job, "INVALID_OUTPUT", { actual: cost });
    }

    const saved = await save(
      job,
      input.storyId,
      {
        bytes: fetched.bytes,
        mime: validated.mime,
        width: validated.width,
        height: validated.height,
        byteSize: validated.byteSize,
        sha256: validated.sha256,
        durationMs: validated.durationMs,
        videoCodec: validated.videoCodec,
        hasAudio: validated.hasAudio,
      },
      { actual: cost },
      1,
    );
    switch (saved.outcome) {
      case "completed":
        logger.info("media.completed", { jobId: job.id, userId: job.user_id, kind: job.kind });
        return "completed";
      case "lost":
        return "deferred";
      case "pending":
        await release(job, { next_run_at: iso(nowMs()) });
        return "deferred";
      case "failed":
        return saveLater(job, saved.error, cost);
    }
  }

  /** One failed attempt to fetch or store the result: retried on later ticks (saveRetryBaseMs…saveRetryCapMs) while attempts remain, then SAVE_FAILED. */
  async function saveLater(job: MediaJobRow, error: unknown, cost: number | null): Promise<Outcome> {
    const attempts = job.attempts + 1;
    if (attempts >= t.saveMaxAttempts) return fail(job, "SAVE_FAILED", { actual: cost }, error);
    logger.warn("media.save_retry", { jobId: job.id, attempts });
    await release(job, { attempts, next_run_at: iso(nowMs() + backoff(attempts - 1, t.saveRetryBaseMs, t.saveRetryCapMs)) });
    return job.status === "reconciling" ? "reconciling" : "deferred";
  }

  /** Acts on a task status (provider_processing, or reconciling with a known task). */
  async function handleStatus(job: MediaJobRow, status: VideoTaskStatus): Promise<Outcome> {
    switch (status.state) {
      case "completed":
        return deliver(job, status);
      case "failed":
        logger.warn("media.task_failed", { jobId: job.id, code: status.code, contentRejected: status.contentRejected });
        return fail(job, status.contentRejected ? "REFUSED" : "PROVIDER_FAILED", { actual: costOf(status.usage) });
      default:
        return waitForTask(job);
    }
  }

  /** The task is still running: poll again later; past the deadline → reconciling; past the horizon → EXPIRED. */
  async function waitForTask(job: MediaJobRow): Promise<Outcome> {
    if (job.status === "reconciling") {
      if (nowMs() >= horizonOf(job)) return expire(job, "horizon");
      await release(job, { next_run_at: iso(nowMs() + pollDelay(job)) });
      return "reconciling";
    }
    const deadline = job.deadline_at ? Date.parse(job.deadline_at) : horizonOf(job);
    if (nowMs() >= deadline) {
      logger.warn("media.reconciling", { jobId: job.id, reason: "deadline" });
      await release(job, { status: "reconciling", next_run_at: iso(nowMs() + pollDelay(job)) });
      return "reconciling";
    }
    await release(job, { next_run_at: iso(nowMs() + pollDelay(job)) });
    return "deferred";
  }

  async function withTimeout<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.providerCallTimeoutMs);
    try {
      return await call(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async function pollVideo(job: MediaJobRow): Promise<Outcome> {
    const provider = sameProvider(config.providers.video, job);
    if (!provider || !job.provider_task_id) return waitForTask(job);
    const taskId = job.provider_task_id;
    let status: VideoTaskStatus;
    try {
      status = await withTimeout((signal) => provider.status(taskId, signal));
    } catch (error) {
      logger.warn("media.poll_failed", { jobId: job.id, code: isMediaProviderError(error) ? error.code : "UNKNOWN" });
      return waitForTask(job);
    }
    return handleStatus(job, status);
  }

  /** The lookup itself failed: keep reconciling with backoff until the horizon. */
  async function lookupFailed(job: MediaJobRow, error: unknown): Promise<Outcome> {
    logger.warn("media.lookup_failed", { jobId: job.id, code: isMediaProviderError(error) ? error.code : "UNKNOWN" });
    if (nowMs() >= horizonOf(job)) return expire(job, "horizon");
    await release(job, { next_run_at: iso(nowMs() + pollDelay(job)) });
    return "reconciling";
  }

  async function reconcile(job: MediaJobRow): Promise<Outcome> {
    const provider = sameProvider(config.providers.video, job);
    if (!provider) return waitForTask(job);
    if (job.provider_task_id) return pollVideo(job);

    let found: Awaited<ReturnType<VideoProvider["findByJobId"]>>;
    try {
      found = await withTimeout((signal) => provider.findByJobId(job.id, signal));
    } catch (error) {
      return lookupFailed(job, error);
    }

    if (found) {
      if (typeof found.taskId !== "string" || !TASK_ID.test(found.taskId)) return lookupFailed(job, new Error("invalid task id"));
      const deadline = iso(Date.parse(job.submitted_at ?? job.created_at) + t.videoDeadlineMs);
      let adopted: boolean;
      try {
        adopted = await update(job, ["reconciling"], {
          status: "provider_processing",
          provider_task_id: found.taskId,
          attempts: 0,
          deadline_at: deadline,
          next_run_at: iso(nowMs()),
        });
      } catch (error) {
        // E.g. a task id another job already has: keep reconciling (bounded by the horizon).
        return lookupFailed(job, error);
      }
      if (!adopted) return "deferred";
      logger.info("media.task_adopted", { jobId: job.id });
      return handleStatus(
        { ...job, status: "provider_processing", provider_task_id: found.taskId, attempts: 0, deadline_at: deadline },
        found.status,
      );
    }

    // No task for this job id.
    if (nowMs() >= horizonOf(job)) return expire(job, "horizon");
    const firstMiss = job.deadline_at ? Date.parse(job.deadline_at) : null;
    if (firstMiss === null) {
      await release(job, { deadline_at: iso(nowMs()), next_run_at: iso(nowMs() + t.reconcileLookupGapMs) });
      return "reconciling";
    }
    if (nowMs() - firstMiss >= t.reconcileLookupGapMs) {
      if (job.attempts >= t.submitMaxAttempts) {
        // No more submits (the task is known to exist, or the attempts are used up): only looked up, until the horizon.
        await release(job, { next_run_at: iso(nowMs() + pollDelay(job)) });
        return "reconciling";
      }
      if (!provider.supportsSameIdResubmit) {
        // The provider can't safely take the same id again (decision record §4 item 9): absent twice → EXPIRED and
        // refunded, never resubmitted. Its estimate keeps counting (the task may exist); a late result is still
        // delivered free on a verified callback (deliverLateResult).
        logger.warn("media.resubmit_unsupported", { jobId: job.id, attempts: job.attempts });
        return expire(job, "absent_no_resubmit");
      }
      // Absent in two lookups far enough apart: never created. Submitted again, with the same job id.
      logger.warn("media.resubmit", { jobId: job.id, attempts: job.attempts });
      await release(job, { status: "queued", deadline_at: null, next_run_at: iso(nowMs()) });
      return "deferred";
    }
    await release(job, { next_run_at: iso(firstMiss + t.reconcileLookupGapMs) });
    return "reconciling";
  }

  async function processJob(job: MediaJobRow): Promise<Outcome> {
    const image = job.kind !== "video_clip";
    switch (job.status) {
      case "queued":
        return image ? runImage(job) : submitVideo(job);
      case "running":
        // Leased again only after the lease expired: its worker stopped mid-call.
        return image ? recoverImage(job) : recoverVideo(job);
      case "provider_processing":
        return pollVideo(job);
      case "reconciling":
        return reconcile(job);
      default:
        await release(job);
        return "deferred";
    }
  }

  /** Whether the job's worst case still ends before this tick's deadline. */
  const fits = (job: MediaJobRow) => remaining() >= jobWorstCaseMs(job, t);

  async function drainTombstones(): Promise<number> {
    if (remaining() < t.storageCallTimeoutMs + t.workerMarginMs) return 0;
    return (await drainMediaTombstones({ repo, storage: deps.storage, timings: t })).removed;
  }

  return { t, config, processJob, release, fits, drainTombstones, fetchResult };
}

/**
 * One worker tick: leases due jobs and moves each one on until the budget is
 * spent (no new provider work after `budgetMs`; a job starts only if its
 * worst case ends within `deadlineMs`; leased jobs not started are handed
 * back), then drains storage tombstones. Both are measured from the start of
 * the tick (callers inside a request pass what is left of theirs).
 * `workerId` must be unique per tick (it is the lease token). Never throws.
 */
export async function runMediaWorker(
  deps: MediaWorkerDeps,
  options: { workerId: string; budgetMs?: number; deadlineMs?: number },
): Promise<MediaWorkerSummary> {
  const summary: MediaWorkerSummary = { claimed: 0, completed: 0, failed: 0, reconciling: 0, deferred: 0, tombstonesRemoved: 0 };
  const token = options.workerId;
  const startedAt = deps.now().getTime();
  let context: ReturnType<typeof createContext>;
  try {
    const t = timingsOf(deps);
    context = createContext(deps, token, startedAt + (options.deadlineMs ?? t.workerDeadlineMs));
  } catch (error) {
    logger.error("media.worker_failed", { error });
    return summary;
  }
  const budgetMs = options.budgetMs ?? context.t.workerBudgetMs;
  const overBudget = () => deps.now().getTime() - startedAt >= budgetMs;
  const seen = new Set<string>();

  try {
    let again = true;
    while (again && !overBudget()) {
      let batch: MediaJobRow[];
      try {
        batch = await deps.repo.claimJobs(token, CLAIM_BATCH, context.t.leaseSeconds, context.config.providerSlots);
      } catch (error) {
        logger.error("media.claim_failed", { error });
        break;
      }
      if (batch.length === 0) break;
      summary.claimed += batch.length;
      for (const job of batch) {
        // A job seen twice in one tick is due again right away: leave it for the next tick.
        if (seen.has(job.id)) {
          again = false;
          await context.release(job);
          summary.deferred++;
          continue;
        }
        seen.add(job.id);
        // Out of budget, or not enough time left for this job's worst case: the next tick takes it.
        if (overBudget() || !context.fits(job)) {
          await context.release(job);
          summary.deferred++;
          continue;
        }
        let outcome: Outcome;
        try {
          outcome = await context.processJob(job);
        } catch (error) {
          logger.error("media.job_crashed", { jobId: job.id, status: job.status, error });
          await context.release(job);
          outcome = "deferred";
        }
        summary[outcome]++;
      }
    }
  } catch (error) {
    logger.error("media.worker_failed", { error });
  }

  summary.tombstonesRemoved = await context.drainTombstones();
  logger.info("media.worker_tick", { ...summary });
  return summary;
}

export type LateDelivery = "delivered" | "already_delivered" | "not_ready" | "ignored";

/**
 * A result that showed up after its job EXPIRED (refunded): delivered free —
 * fetched, validated and stored as the job's asset (one job, one asset: a
 * second delivery finds it) — and its provider cost recorded. Never charges.
 * Only for EXPIRED: a job refunded for any other reason never gets a result.
 * Runs only on a verified callback (expired jobs aren't polled).
 */
export async function deliverLateResult(deps: MediaWorkerDeps, jobId: string): Promise<LateDelivery> {
  const t = timingsOf(deps);
  const context = createContext(deps, `late-${randomUUID()}`, deps.now().getTime() + t.workerDeadlineMs);
  const job = await deps.repo.getJob(jobId);
  if (!job || job.kind !== "video_clip" || job.status !== "failed" || job.error_code !== "EXPIRED") return "ignored";
  if (job.output_asset_id || (await deps.repo.findAssetById(job.id))) return "already_delivered";
  const provider = sameProvider(context.config.providers.video, job);
  const parsed = videoJobInputSchema.safeParse(job.input);
  if (!provider || !parsed.success) return "ignored";
  const input = parsed.data;

  let status: VideoTaskStatus;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), t.providerCallTimeoutMs);
    try {
      const taskId = job.provider_task_id ?? (await provider.findByJobId(job.id, controller.signal))?.taskId;
      if (!taskId) return "not_ready";
      status = await provider.status(taskId, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    logger.warn("media.late_lookup_failed", { jobId: job.id, code: isMediaProviderError(error) ? error.code : "UNKNOWN" });
    return "not_ready";
  }
  if (status.state === "failed") {
    const cost = costOf(status.usage);
    if (cost !== null) await deps.repo.recordActualCost(job.id, cost).catch(() => undefined);
    return "not_ready";
  }
  if (status.state !== "completed") return "not_ready";

  const cost = costOf(status.usage);
  const fetched = await context.fetchResult(job, status.resultUrl);
  if (!fetched.ok) return "not_ready";
  let validated;
  try {
    validated = validateVideo(fetched.bytes, {
      maxBytes: MEDIA_LIMITS.maxClipBytes,
      expectedDurationMs: input.durationSeconds * 1000,
      toleranceMs: MEDIA_LIMITS.durationToleranceMs,
      requireAudio: input.audio === "native",
    });
  } catch (error) {
    logger.warn("media.output_invalid", { jobId: job.id, reason: isMediaValidationError(error) ? error.reason : "unknown" });
    return "not_ready";
  }

  const path = mediaPath(job.user_id, input.storyId, randomUUID(), "mp4");
  let timedOut = false;
  try {
    try {
      await withDeadline(deps.storage.upload(path, fetched.bytes, validated.mime), t.storageUploadTimeoutMs);
    } catch (error) {
      if (isMediaStorageError(error) && error.code === "UNAVAILABLE") timedOut = true;
      throw error;
    }
    const inserted = await deps.repo.insertAsset({
      id: job.id,
      userId: job.user_id,
      storyId: input.storyId,
      kind: job.kind,
      characterId: job.character_id,
      shotId: job.shot_id,
      locationId: job.location_id,
      jobId: job.id,
      bucket: MEDIA_BUCKET,
      path,
      mime: validated.mime,
      byteSize: validated.byteSize,
      width: validated.width,
      height: validated.height,
      durationMs: validated.durationMs,
      videoCodec: validated.videoCodec,
      hasAudio: validated.hasAudio,
      sha256: validated.sha256,
      provider: job.provider,
      model: job.model,
    });
    if (inserted === "exists") {
      await dropFile(deps, t, job.id, path);
      return "already_delivered";
    }
  } catch (error) {
    logger.error("media.late_save_failed", { jobId: job.id, error });
    // An insert whose answer was lost may have gone in: keep a file an asset row refers to.
    const stored = await deps.repo.findAssetById(job.id).catch(() => undefined);
    if (stored === undefined) {
      // Unknown: leave the file (it may be the asset's); nothing refers to it otherwise, so a tombstone would be wrong too.
      return "not_ready";
    }
    if (!stored || stored.path !== path) {
      await dropFile(deps, t, job.id, path, { tombstone: timedOut });
      return stored ? "already_delivered" : "not_ready";
    }
  }
  if (cost !== null) {
    await deps.repo.recordActualCost(job.id, cost).catch(() => undefined);
    await deps.repo.finalizeSpend(job.id, cost, false).catch((error: unknown) => {
      logger.error("media.spend_finalize_failed", { jobId: job.id, error });
    });
  }
  logger.info("media.late_delivered", { jobId: job.id, userId: job.user_id });
  return "delivered";
}

export type CallbackAction = "woken" | LateDelivery;

/**
 * A verified provider callback names a job (by our job id or its task id):
 * it only wakes the job (the worker re-reads the task from the provider,
 * never trusting the callback's content), or delivers a late result of an
 * expired job. Idempotent: duplicate callbacks change nothing more.
 */
export async function handleMediaCallback(
  deps: MediaWorkerDeps,
  hint: { provider: string; jobId?: string; taskId?: string },
): Promise<CallbackAction> {
  const job = hint.jobId
    ? await deps.repo.getJob(hint.jobId)
    : hint.taskId
      ? await deps.repo.findJobByTask(hint.provider, hint.taskId)
      : null;
  if (!job || job.provider !== hint.provider) return "ignored";
  // A task id that isn't the job's own: not about this job.
  if (hint.taskId && job.provider_task_id && hint.taskId !== job.provider_task_id) return "ignored";
  if (job.status === "queued" || job.status === "provider_processing" || job.status === "reconciling") {
    return (await deps.repo.wakeJob(job.id, deps.now())) ? "woken" : "ignored";
  }
  if (job.status === "failed" && job.error_code === "EXPIRED") return deliverLateResult(deps, job.id);
  return "ignored";
}

/** The production worker dependencies: service-role DB and storage, credit service, media quota and configuration. */
export function getMediaWorkerDeps(): MediaWorkerDeps {
  return {
    repo: getMediaRepository(),
    storage: createSupabaseMediaStorage(),
    config: () => getMediaConfig(),
    refundCredits,
    quota: getMediaQuota(),
    now: () => new Date(),
    fetch: (input, init) => fetch(input, init),
    random: Math.random,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
