import "server-only";

import { createSettlement, type SettlementStore } from "@/lib/ai/paid-operation";
import type { refundCredits } from "@/lib/credits/service";
import { MEDIA_TIMINGS } from "@/lib/media/config";
import type { MediaQuota } from "@/lib/media/quota";

/**
 * How a media job's charge is settled: the shared createSettlement
 * (lib/ai/paid-operation.ts, unchanged) over a media settlement store —
 * guarded fail (or cancel) first, then one full refund through the credit
 * service with the job's stable reference, then the refund flag. Each store
 * is bound to one job and to who may still change it: the start request or
 * a cancel (MediaRepository.unleased) or the worker holding the lease
 * (MediaRepository.forLease), so a worker that lost its lease settles
 * nothing. Never used for a job whose provider task may still be running,
 * except EXPIRED: at the end of the reconciliation horizon, or — for a
 * provider without same-id resubmit (Kling) — after two lookup misses (its
 * task may still run and bill; a late result is delivered free).
 */

/** One job = one provider task = one credit charge (decision D-4). */
export const mediaCreditReference = (jobId: string) => `media_job:${jobId}`;

export const MEDIA_REFUND_DESCRIPTION = "Refund: media generation failed";

export type MediaSettlementDeps = {
  refundCredits: typeof refundCredits;
  quota: Pick<MediaQuota, "recordFailure">;
  now: () => Date;
};

export function mediaSettlement(deps: MediaSettlementDeps, store: SettlementStore) {
  return createSettlement({
    store,
    refundCredits: deps.refundCredits,
    reference: mediaCreditReference,
    description: MEDIA_REFUND_DESCRIPTION,
    idKey: "media_job_id",
    logKey: "jobId",
    logPrefix: "media",
    now: deps.now,
    chargeSettledAfterMs: MEDIA_TIMINGS.chargeSettledAfterMs,
    quota: deps.quota,
  });
}
