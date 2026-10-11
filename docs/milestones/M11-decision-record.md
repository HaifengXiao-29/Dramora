# M11 Phase 1 — Technical Decision Record

Status: accepted for P1.1 (2026-10-10). Scope: `docs/milestones/M11-media-phase-1.md`.
Every provider fact below is **unverified until confirmed by documentation or a
controlled test** (safeguard 2); the facts table records the source, the date it
was read, and its status.

## 1. Context

- The app has three synchronous paid text tools (analyzer, stories, episodes)
  that share `lib/ai/paid-operation.ts`: claim → quota → charge with a stable
  reference → generate → validate → save, and `createSettlement` (guarded fail →
  refund → mark refunded) on failure.
- The credit service supports only an atomic charge and **one** refund per
  reference (at most the charged amount). There is no hold/reservation API.
- There is no queue, worker, job table or Storage usage. One Vercel Cron
  (`/api/cron/maintenance`, every 15 min) runs the maintenance sweep.
- Story characters exist only inside the story bible JSON of immutable story
  versions, keyed by name (unique per bible, case-insensitive), with no
  appearance fields.

## 2. Decisions

### D-1 Providers (behind adapters; fakes in tests)
- **Image:** Google Gemini `gemini-nano-banana-2.1`. **Video:** Kling 3.0 Omni with
  the shot's approved image as `first_frame` (real image-to-video).
  **Fallback video:** Google Veo 3.1 Fast (Preview).
- Application code depends only on `ImageProvider` / `VideoProvider`
  (`lib/media/providers/types.ts`); vendor request formats, auth, polling and
  error mapping live only in one adapter file per vendor (P1.2/P1.3). Keys are
  read only in `lib/media/config.ts`.
- **Kling is not enabled for real users until its commercial-use terms are
  confirmed in writing** (its ToS §3.1(c)(d)(g) via paid terms §8.1, and paid
  §8.2.3, restrict selling or incorporating the Services; paid §6.4 says
  commercial use "is not restricted").
- Fake providers exist only in `tests/support/fake-media.ts`; no environment
  variable can select them in the app. P1.1 ships no real adapter, so media is
  unavailable in the app until P1.2/P1.3.

### D-2 Job lifecycle (database-backed queue + worker)
- One `media_jobs` row per provider call: **one job = one provider task = one
  credit charge** (`media_job:{jobId}`). A voluntary regeneration is a new job.
- Status: `claimed` (not runnable, not yet charged) → `queued` → `running` →
  `provider_processing` → `succeeded` | `failed` | `cancelled`, plus
  `reconciling` (unknown provider outcome). Refund state is the existing
  `credits_refunded` flag: failed/cancelled + false = "refund pending",
  + true = "refunded". A guard trigger allows only legal transitions; terminal
  rows are frozen except the refund flag.
- Worker: `GET /api/cron/media` (`CRON_SECRET`), every minute on Vercel Cron
  (production only, best effort), plus an `after()` kick after a start and
  after a verified callback. Jobs are leased with `FOR UPDATE SKIP LOCKED`
  (`media_claim_jobs`); every worker write is guarded by status **and** lease
  owner. Budget: stop starting provider work after 150 s (`maxDuration` 300).
- Provider concurrency is shared by all users (Kling: 5 on trial packs, 20 on
  packages, rejects over-limit): a slot is reserved under a lock in the claim
  function before a submit.
- Backoff: `min(cap, base·2^n)·(0.5 + 0.5·random)`; polls base 20 s, cap 120 s.
  Submit: ≤4 attempts for errors before a task exists. Saving a result: ≤5
  attempts (5-minute base, 40-minute cap: about an hour). A job starts in a
  worker run only if its worst case fits before the run's deadline (280 s); the
  lease is renewed before a result download; uploads and signed-URL calls have
  timeouts.
- `succeeded` requires the job's own `ready` asset (database guard). A result
  stored for a job that ended failed/cancelled (except EXPIRED) is marked
  deleted and tombstoned automatically.
- Callbacks (`POST /api/media/callback/[provider]`, outside the proxy): bounded
  raw body → Standard Webhooks signature (HMAC-SHA256, constant time, ±5 min) →
  only wakes the job; the worker re-reads the task from the provider.

### D-3 Failure recovery and reconciliation (safeguard 4)
- The provider task id is our job id (`external_task_id`). An ambiguous submit
  (timeout/connection loss after sending) or an expired lease in `running`
  without a task id → `reconciling`: **look the task up by job id**; found →
  adopt; absent in two lookups 60 s apart → resubmit with the **same** id.
  Never a blind resubmit.
- A clip that was ever sent is **never** settled by the submit-attempt cap or
  by a missing provider: it stays in reconciliation until its horizon. A
  duplicate-id answer to a resubmit counts as proof the task exists ("no more
  submits"). A queued clip that was never sent and whose provider is no longer
  wired is failed (PROVIDER_UNAVAILABLE) and refunded; a sent one is reconciled.
- Video deadline: 75 min after submission without a terminal provider status →
  `reconciling`; lookups continue until a 24 h horizon, then `failed` (EXPIRED)
  and refunded. A late success is delivered without charging again only when a
  verified provider callback names the job (expired jobs are not polled); its
  provider cost is recorded.
- The maintenance sweep never calls providers: its media step only retries
  pending refunds and settles `claimed` rows older than 10 min, and it drains
  storage tombstones on every run (also while media is off).

### D-4 Credits and refunds (no second wallet)
- Charge with the existing `deductCredits` (type `generation`, reference
  `media_job:{id}`, metadata `media_job_id`) **before** the job becomes
  runnable; the job stores the charged amount. Refund with `refundCredits`
  (full amount) through the shared `createSettlement`, at most once (ledger
  unique per reference + guarded fail). A charge whose answer was lost is
  covered by the existing 10-minute "no charge yet" deferral.
- Refund rules: provider rejection before generation, transient errors after
  retries, permanent provider failure, invalid output, persistence failure after
  retries, cancellation before submission, expiry after reconciliation → refund.
  Unknown outcome → reconcile first, never an immediate refund. Cancellation
  after submission is not possible (Kling has no cancel).
- Image calls whose outcome is unknown after sending are treated as possibly
  billed: every call counts against the spending caps (the estimate for each
  earlier call), and an image job can't be cancelled once a provider call was
  made.
- Failure budget: content refusals (`REFUSED`) and invalid output
  (`INVALID_OUTPUT`) count; outages, `EXPIRED`, `INTERRUPTED`, `CANCELLED` don't.
- Credit amounts (`MEDIA_CREDIT_COSTS`, `lib/config/credits.ts`), **provisional
  until the PO confirms**: 10 per image, 20 per second of video with native
  audio, 15 per second silent. Separate from `CREDIT_COSTS`, so public pages and
  existing tests don't change.

### D-5 Spending caps (fail closed)
- USD spend is tracked only in `media_spend` (micro-dollars, per user per
  day/month and global), never as credits. `media_reserve_spend` (security
  definer) raises on any null/invalid cap and returns false over a cap; the
  service refuses on false **or any error**. Missing/invalid cap settings → media
  unavailable. `media_finalize_spend` records the actual cost.
- Defaults [PO]: global $20/day and $200/month; per user $8/day and $40/month.

### D-6 Quota (D2)
- A separate media instance of the shared `createAIQuota` (`lib/media/quota.ts`):
  `mediaInFlight` 2 per user, `mediaAttempts` 30/day, `mediaFailures` 10/day.
  Media does not share the text tools' in-flight/attempt/failure budgets.

### D-7 Storage and delivery (D1)
- One private bucket created by a migration that runs only when
  `storage.buckets` exists (a no-op in the plain-Postgres `test:db`); size limit
  and an allow-list of file types (PNG, JPEG, MP4). **No `storage.objects`
  policies**: only the server touches files.
- Delivery: `GET /api/media/assets/[id]` checks the session and ownership, then
  **streams** the file through our own origin (byte ranges for video seeking,
  exact content type, `private, no-store`). The browser never sees a Supabase
  URL, so the CSP is unchanged. Signed URLs are used only server-side (5 min)
  and for providers fetching input images (1 h, P1.3), and are never logged.
- Files are validated before storage (signature, type, byte cap, dimensions,
  9:16 size list, MP4 duration ±1 s and audio track when required) and written
  to their final path only after validation; deletions leave tombstones the
  worker drains.

### D-8 Characters without a second source of truth
- `media_characters` holds only the new visual layer (appearance, wardrobe,
  consistent traits, approved reference) keyed to (story, lower-cased bible
  name). Identity and personality are read from the bible; no story version,
  schema or prompt changes. A character missing from a later bible is flagged,
  not deleted.

### D-9 Shots
- A shot pins the exact `episode_version_id` (completed, not an edit, same
  owner; enforced by a trigger, immutable) and a scene number checked against
  the pinned package.

### D-10 Operations
- `ops_unsettled_users` gains a `media` column (dropped and re-created with the
  same arguments; no data touched); `ops_media_stalled` lists jobs stuck at the
  provider for alerting. The text tools' 6-minute sweep threshold is unchanged.
- Per-minute cron added to `vercel.json` (D4): any deployment needs Vercel Pro.
- Logs carry ids, codes and counts only; the logger also redacts signed-URL
  tokens and URL signatures.

## 3. Provider facts (read 2026-10-10)

Status: **documented** = stated on the official page; **not documented** = the
page doesn't say; **test-verified** = confirmed by a controlled test (none yet;
paid tests need separate PO approval).

| Fact | Value | Source | Status |
|---|---|---|---|
| Gemini image price | $30/1M image-output tokens: 2K = 1,680 tokens = $0.0504; 1K = 1,120 = $0.0336; input $1.50/1M; thinking output $7.50/1M | ai.google.dev/gemini-api/docs/pricing (page date 2026-10-09) | documented |
| Gemini 9:16 sizes | 768×1376 (1K), 1536×2752 (2K); ratio 0.558 | ai.google.dev/gemini-api/docs/image-generation (2026-10-09) | documented |
| Gemini references | up to 14 images; resemblance for up to 4 characters | same | documented |
| Gemini data | paid tier not used for training; interactions stored 55 days unless `store=false` | ai.google.dev/gemini-api/docs/interactions-overview (2026-10-09) | documented |
| Gemini rate limits, thinking tokens per image, latency | — | — | not documented |
| Kling Omni image-to-video | `POST https://api-singapore.klingai.com/omni-video/kling-3.0-omni`; `first_frame` (optional `last_frame`); `refer_image` and up to 3 `element`s are guidance only | kling.ai/document-api/api/video/3-0-omni/video-omni (no page date) | documented |
| Kling input image | jpg/jpeg/png; ≤50 MB (new API; 10 MB on legacy endpoints and elements); each side ≥300 px; aspect 1:2.5–2.5:1; URL or raw Base64 (no `data:` prefix) | same; …/image-to-video | documented |
| Kling durations / resolutions | integer 3–15 s; 720p/1080p/4K; `multi_shot` default true; `audio` native/off (default off) | same | documented |
| Kling output pixel size, codec, container; output aspect follows the frame | — | — | not documented |
| Kling price | Omni 720p: 0.8 units/s native audio, 0.6 silent; 1 unit = $0.14 (180-day packs from $700 / 5,000 units); trial $9.80 / 100 units, 30 days, ≤5 purchases, 5 concurrent | kling.ai/document-api/pricing/base/video; kling.ai/dev/pricing | documented |
| Kling tasks | statuses submitted/processing/succeeded/failed; `external_task_id` unique per account; `GET /tasks?external_task_ids=`; no cancel endpoint; results purged after 30 days; over-concurrency 1303 rejected | …/video-omni; …/get-started/error-codes; …/concurrency-rules | documented |
| Kling callbacks | Standard Webhooks (`webhook-id`, `webhook-timestamp` ±5 min, `webhook-signature` v1 HMAC-SHA256); unsigned without a console secret; new and legacy payload shapes | kling.ai/document-api/api/get-started/callbacks | documented |
| Kling failed-task billing; maximum task lifetime; duplicate `external_task_id` behaviour; result hosts; AI-made photoreal faces accepted | — | — | not documented |
| Kling terms | resale/incorporation restrictions (ToS §3.1 via paid §8.1; paid §8.2.3) vs commercial use not restricted (paid §6.4); labelling (ToS §4.5); consent (§3.7, §8.3); prompts logged 30 days (§5.5) | kling.ai/document-api/guides/protocols/paid-service (2026-04-21); kling.ai/docs/user-policy | documented; needs written confirmation |
| Kling Lip Sync (M12) | identify-face 0.05 u + 0.5 u per 5 s; one face; audio 2–60 s, ≤5 MB | kling.ai/document-api/api/video/lip-sync | documented |
| Veo 3.1 Fast | $0.10/s at 720p with audio; 9:16; 4/6/8 s (8 with reference images); Preview; Chinese "not evaluated"; no supplied audio | ai.google.dev/gemini-api/docs/veo (2026-10-08) | documented |

## 4. Open assumptions and decisions needing PO approval

1. Credit amounts (D-4) and spending caps (D-5) — provisional defaults.
2. Kling commercial-use terms in writing before enabling it for users.
3. Default clip audio mode (native vs silent), settled by the P1.0 spike.
4. Retention (proposed: unapproved candidates 30 days; approved references,
   first frames and selected takes 90 days) — implemented in P1.4.
5. Edit versions refused for shots (D10) — default applied.
6. Timings (lease 120 s, image call 120 s, video deadline 75 min,
   reconciliation horizon 24 h, charge deferral 10 min, save retries about an
   hour) — defaults applied; to be tuned after the paid spike.
9. Same-id resubmission after two lookup misses relies on provider behaviour
   that is **not documented** for Kling (duplicate `external_task_id`, lookup
   consistency). Before the Kling adapter (P1.3) enables it, the paid spike must
   verify both; otherwise an absent task fails and is refunded instead.
7. The paid spike itself ($50 ceiling, two Kling trial packs) — separate approval.
8. Vercel Pro (per-minute cron) and Supabase Pro (Storage in production).
