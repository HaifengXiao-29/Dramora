# M11 Phase 1 — Technical Decision Record

Status: accepted for P1.1 (2026-10-10); amended for P1.2 (2026-10-11): D-1
(local image simulator), new D-11 (Gemini image adapter), D-12 (invite-only
access) and D-13 (character profiles and approval); amended for P1.3
(2026-10-11, the lead's defaults — **provisional** until the PO confirms them):
D-1 (the Kling gates; the local video simulator), D-3 (no same-id resubmit
for a provider that can't take it), new D-14 (Kling video adapter), D-15
(video testers and the commercial-terms flag), D-16 (shots, keyframes and
takes) and D-17 (local progress without a cron); amended for P1.4
(2026-10-11, the lead's defaults — **provisional** until the PO confirms
them): new D-18 (retention, off by default), D-19 (cost reconciliation and
the paid acceptance runbook) and D-20 (the project media overview, with a
D-13 amendment for the profile form); amended by the P1.4 review
(2026-10-11, provisional likewise): D-4, D-5 (the caps checked before
every image retry), D-11 (an answer without an image is a refusal), D-12,
D-18 (the regeneration limit counts kept files; the cutoff margin), D-19,
and new D-21 (the content rule in the media prompts); amended by review
items R-3 and R-7 (2026-10-11): D-5 and D-6 (at most 2 jobs in progress per
story, counted by the database at the claim; the media quota fails closed);
amended by review item R-15 Phase 1 (2026-10-13; prices and the content rule
**provisional**): new D-22 (visual bible looks); amended by review item R-15
Phase 2 (2026-10-18; the price, the content rule for places and the Chinese
terms **provisional**): new D-23 (locations and scene mappings) and a D-22
amendment (a minor's redraft refused on the server, reviewer item V-4);
amended by review item R-15 Phase 3 (2026-11-02; the price, the content rule
for places and the Chinese copy **provisional**): new D-24 (location
reference images); amended by review item R-15 Phase 4 (2026-11-02): new
D-25 (a shot's location in its keyframes; 4 reference images per keyframe).
Scope: `docs/milestones/M11-media-phase-1.md`.
Every provider fact below is **unverified until confirmed by documentation or a
controlled test** (safeguard 2); the facts tables record the source, the date it
was read, and its status. No real provider call has been made: every Gemini
and Kling fact is documented only, until the separately approved paid tests
(Kling: the paid spike, §4 item 15).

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
  variable can select them in the app. P1.1 shipped no real adapter; P1.2 adds
  the Gemini image adapter (D-11), tested only with a fake `fetch` and dummy
  keys — it has never called Google. P1.3 adds the Kling video adapter
  (D-14), tested the same way — it has never called Kling.
- **Kling gates (P1.3, safeguard 1; provisional):** the Kling adapter is wired
  in only when `KLING_API_KEY` is plausible (printable ASCII without
  whitespace, ≤ 512 characters: the key format isn't documented) **and**
  `KLING_RESULT_HOSTS` is a non-empty list of valid host names — no result host
  is documented, so none is guessed: empty → not wired
  (`media.config_invalid` `kling_no_result_hosts`; an invalid entry →
  `invalid_kling_result_hosts`). Even when wired, Kling clips are open only to
  invited users marked as video testers (`media_access.video_tester`) until
  `KLING_COMMERCIAL_TERMS_CONFIRMED` is exactly `true` (D-15). No Kling key
  is set in any environment, so Kling is off everywhere today.
- **Amendment (PO, 2026-10-11): local-only image simulator.** A simulated
  image provider (`lib/media/providers/simulated-image.ts`, name
  `simulated-image`) may be wired in by `getMediaProviders()` only when ALL
  hold: `MEDIA_DEV_SIMULATED` is exactly `true` (trimmed, case-insensitive),
  `NODE_ENV` is `development` (every `next build` bundle has `production`),
  `VERCEL_ENV` is unset or empty, and `NEXT_PUBLIC_SUPABASE_URL` is a loopback
  URL (127.0.0.1, localhost, [::1]). Otherwise it stays off and logs
  `media.config_invalid` (`simulated_outside_dev`) once. A flag set where the
  simulator can't run (or to anything but `true` / `false`) wires **no image
  provider at all**, `GEMINI_API_KEY` included: asking for the simulator never
  falls through to paid calls (e.g. `next start` locally runs with
  `NODE_ENV=production`) — fail closed, decided in the P1.2 review
  (2026-10-11) as the reading of "otherwise it stays off" that can't cause
  unexpected paid use; the log is an error. It makes no network
  request of its own (no provider is called) and costs nothing (estimate 1 micro-dollar, actual 0; credits are still
  charged and refunded in the local ledger); its images are real 9:16 PNGs
  marked SIMULATED, and the page shows a "Simulated images — local development
  only; no provider is called" banner. With both the flag (valid) and
  `GEMINI_API_KEY` set, the simulator wins (`config.status`
  `media.imageProvider: "simulated"`). It is not a test fake: tests keep using
  `tests/support/fake-media.ts`.
- **Local video simulator (P1.3, the lead's reading of the amendment above;
  provisional — the PO amended D-1 for images):**
  `lib/media/providers/simulated-video.ts` (name `simulated-video`, model
  `simulated`) is wired in under exactly the same four-condition gate,
  together with the image simulator (both or neither); it wins over
  `KLING_API_KEY` too, and a refused flag wires no video provider either
  (`config.status` `media.videoProvider`). It calls no provider and costs
  nothing (estimate 1 µ$, actual 0). Every clip is a real MP4: H.264
  Constrained Baseline, 360×640, 24 fps, exactly the requested 5 or 8 s — one
  I_PCM key frame (hazard stripes, SIMULATED, "LOCAL DEV ONLY", "NO PROVIDER
  CALLED", the length and sound, colours from the prompt's hash) then P_Skip
  frames — plus a silent AAC-LC 48 kHz mono track when sound is on (`h264.ts`,
  `mp4.ts`). It is stateless: the task id carries the job id, submit time,
  length, sound and prompt hash; a task reports "processing" for 4 s, then
  `completed` with a `simulated:` result URL that only its own `downloadResult`
  serves (the worker never fetches it; every https result still goes through
  the host allow-list, D-14). A lookup by job id finds nothing, so a lost
  submit answer is resubmitted with the same id (`supportsSameIdResubmit:
  true`: the task lives only in its id). It needs no video-tester flag or
  terms (it isn't Kling). The page shows a "Simulated clips" banner (images
  and clips together when both are simulated). The four variants (5 / 8 s,
  sound on / off) were decoded once with macOS `avconvert` on the development
  machine during the build (never in tests or app code); browser playback is
  part of the manual smoke test. Known spec deviation: the I_PCM key frame
  (the first access unit, about 355 KB) is roughly twice H.264 level 3.0's
  Annex A limit for access unit 0 — 384 × max(PicSizeInMbs 920, fR ·
  MaxMBPS ≈ 235) ÷ MinCR 2 ≈ 176.6 KB — although the stream says level 3.0.
  AVFoundation decodes it; a (hardware) decoder that enforces the limit may
  refuse it, so the smoke test plays a simulated take in Chrome, Firefox and
  Safari. It only concerns the local simulator, never a provider's clips.

### D-2 Job lifecycle (database-backed queue + worker)
- One `media_jobs` row per provider call: **one job = one provider task = one
  credit charge** (`media_job:{jobId}`). A voluntary regeneration is a new job.
- Status: `claimed` (not runnable, not yet charged) → `queued` → `running` →
  `provider_processing` → `completed` | `failed` | `cancelled`, plus
  `reconciling` (unknown provider outcome). The success status is
  `completed`, the repository's naming (as `drama_analyses`, `story_versions`
  and `episode_versions`; PO 2026-10-10, review item R-1): the first media
  migrations spelled it `succeeded`, renamed — constraints, guard trigger,
  `ops_media_costs_daily`'s column and existing rows — by
  `20261011173042_media_job_completed.sql`. A provider's own success status
  (Kling's `succeeded`) is mapped to `completed` in its adapter only
  (`lib/media/providers/kling.ts`); the provider interface, the worker, its
  logs (`media.completed`) and summary, the pages and the ops views all say
  `completed`. Refund state is the existing `credits_refunded` flag:
  failed/cancelled + false = "refund pending", + true = "refunded". A guard
  trigger allows only legal transitions; terminal rows are frozen except the
  refund flag.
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
- `completed` requires the job's own `ready` asset (database guard). A result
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
- **P1.3: only for a provider that can take the same id again.**
  `VideoProvider.supportsSameIdResubmit` says whether that same-id resubmit
  is safe (it needs a provider that refuses a duplicate external id and shows
  a created task to lookups at once). Kling: `false` — both are undocumented
  (§4 item 9) — so the worker never resubmits a Kling clip: after the two
  misses the job fails `EXPIRED` and is refunded (logged
  `media.resubmit_unsupported`); its estimate keeps counting against the caps
  (a task may exist after all), and a late result is still delivered free on
  a verified callback. A task the lookup does find is adopted as before. The
  fakes default to `true` (P1.1's engine), the local simulator is `true`.
- A clip that was ever sent is **never** settled by the submit-attempt cap or
  by a missing provider: it stays in reconciliation until its horizon (or,
  for a provider without same-id resubmit, until the two misses above —
  `media.expired` logs `reason: "horizon"` or `"absent_no_resubmit"`). A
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
  earlier call), each later call is made only if the caps still allow it
  (D-5, P1.4 review), and an image job can't be cancelled once a provider
  call was made.
- Failure budget: content refusals (`REFUSED` — also a Gemini answer without
  an image, D-11), invalid output (`INVALID_OUTPUT`) and image calls that ran
  out of time (`TIMEOUT`) count; outages, `EXPIRED`, `INTERRUPTED`,
  `CANCELLED` don't. A Kling task that failed for any reason but its content
  (`PROVIDER_FAILED`) doesn't count either: if the paid test shows that
  Kling bills failed tasks (§4 item 15 (6), not documented), it must count
  before real users get clips — a user who can make tasks fail would
  otherwise spend provider cash without using the budget.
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
- **Image retries (P1.4 review):** a job reserves one estimate when it
  starts; an image job may call again after an unclear or transient failure
  (≤ 4 calls, each possibly billed). Each later call is checked first:
  `media_extend_spend` (migration `20261011162753_media_spend_extend.sql`;
  security definer, empty `search_path`, service role only, the same
  advisory lock) raises the job's live reservation to every call it may
  have been billed for, this one included, only if all four caps allow the
  difference (summed over the reservation's own UTC day and month); false or
  any error → the job is settled `PROVIDER_UNAVAILABLE` and refunded without
  calling. Before, those calls were only recorded afterwards, so an
  in-flight job could spend four estimates past a full cap. The caps now
  bound recorded spend except a call's actual cost above its estimate (at
  most the calls in flight).
- Defaults [PO]: global $20/day and $200/month; per user $8/day and $40/month.
- **Review item R-7 (2026-10-11):** the caps stay the only bound on dollars,
  but they are no longer the only check that fails closed — the media quota
  does too (D-6). Both are refused before anything is charged: a cap RPC
  error after the claim (the claim undone; `tests/integration` "the cap
  check itself fails"), a quota error before or right after it.

### D-6 Quota (D2)
- A media quota of its own (`lib/media/quota.ts`, `createMediaQuota` /
  `getMediaQuota()`): the shared quota's steps — `admit()` before the claim
  (replays never get there), `confirm()` right after it with the job's row
  counted (the claim undone over the limit), `recordFailure()` for the
  shared `COUNTED_FAILURES` and content-rejected saves — over
  `mediaInFlight` 2 per user (counted from `media_jobs`, `claimed` …
  `reconciling`), `mediaAttempts` 30/day, `mediaFailures` 10/day. Media does
  not share the text tools' in-flight/attempt/failure budgets, and has no
  free edits.
- **Fails closed (review item R-7, 2026-10-11; the handoff §5.5: cost and
  quota checks fail closed).** Until R-7 it was an instance of the shared
  `createAIQuota` and failed open like the text tools' — the in-flight count
  included — with the spend caps (D-5) as the only fail-closed bound. Now an
  error counting the user's jobs in progress, an error from the limiter, or
  an answer that isn't one refuses the start as `QUOTA_UNAVAILABLE` ("briefly
  unavailable … You haven't been charged") — in `admit()` before anything is
  claimed (no attempt is counted when an earlier check fails), and in
  `confirm()` (the claim undone) — so nothing is charged and no
  provider is called. The limiter's fail-closed variants are additive
  (`consumeRateLimitStrict` / `isRateLimitedStrict` in `lib/rate-limit`:
  they throw `RateLimitUnavailableError` and log `rate_limit.unavailable`
  with `failClosed: true`) and only the media quota uses them; the text
  tools' `createAIQuota` (`lib/ai/paid-operation.ts`) and `consumeRateLimit`
  / `isRateLimited` are unchanged and still fail open. `recordFailure()`
  errors are only logged (`media_quota.record_failure_failed`: the job is
  already settled). Logs: `media_quota.unavailable` (error, `check`
  `in_flight` / `failures` / `attempts`) and `media_quota.refused` (warn).
  Trade-off: while `rate_limit_counters` or the job count is unavailable,
  new media starts pause (replays, running jobs, refunds and the text tools
  don't). The refresh kick (`mediaRefreshKicks`, D-17) stays fail-open on
  purpose: it starts nothing paid and leases make extra worker runs harmless.
- **Per story (review item R-3; the PO's limit, 2026-10-10):** at most
  `MEDIA_LIMITS.inFlightPerStory` = 2 jobs in progress per story — its
  character references, keyframes and clips together, the same statuses as
  the per-user count. Counted from `media_jobs` in the same statement that
  claims the job, not by the rate limiter: the `media_jobs_story_in_flight`
  BEFORE INSERT trigger (`20261011174719_media_story_in_flight.sql`) takes a
  transaction-level advisory lock keyed by the story (the per-user row caps'
  pattern, `20261009120000_hardening.sql`), so concurrent claims for one
  story serialize, and refuses the insert (P0001, hint
  `media_story_in_flight`) at the limit. A retried request id skips the
  count (it reaches the unique key: replays are never refused) — after
  locking the job it found `FOR KEY SHARE`
  (`20261011182658_media_story_in_flight_replay.sql`, review of R-3): a claim
  being deleted at that moment is waited for and, once gone, the start is
  counted like any other, so a request id reused on a full story can't slip
  in uncounted; a subject of another user isn't counted for (the deferred
  owner keys refuse it).
  `claimJob` maps the hint to `STORY_BUSY`; the service answers a twin
  claimed meanwhile with its job, else refuses `STORY_BUSY` — nothing
  claimed, reserved or charged (the start used one daily attempt in
  `admit()`, like any start that reaches the claim). `tests/media-config.test.ts`
  pins the SQL constant to the config. With the per-user limit also at 2
  (and all of a story's jobs its owner's), a story reaches its limit before
  its user only in a burst of concurrent starts — the database then refuses
  the third claim as `STORY_BUSY` where `confirm()` would have undone it as
  `RUNNING_LIMIT`; the per-story limit matters on its own once the per-user
  limit is raised.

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
- **Review item R-8 (2026-10-11), video takes through our origin:** every
  preview, seek and download of an MP4 runs through a Vercel Function, so it
  counts toward function duration (the asset route sets no `maxDuration`, so
  the platform default applies — 300 s on Vercel per the 2026-10-10 research;
  a slow client on a large file holds the function open) and toward
  Vercel data transfer, on top of Supabase egress. Real Kling clip sizes are
  NOT DOCUMENTED (simulated clips are about 0.36 MB); the paid test records
  them. If sizes or traffic make this costly, the alternative is a short-lived
  signed redirect to Supabase Storage, which needs the Supabase origin added to
  the CSP `media-src` (a PO decision; the browser would then see the signed
  URL). No change until the paid test measures it.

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

### D-11 Gemini image adapter (P1.2; provider facts read 2026-10-11)
- **API: the Interactions API**, `POST
  https://generativelanguage.googleapis.com/v1beta/interactions`, one
  synchronous, non-streaming call per job. Google calls it generally
  available and recommended for new projects, and its image guide's primary
  path for this model; `generateContent` is "legacy" and its image settings
  contradict each other across official pages (§3a). The v1 reference doesn't
  list the model yet, so the base URL stays server configuration
  (`GEMINI_IMAGE_CONFIG`, `lib/media/config.ts`).
- **`store: false` on every request** (the Interactions API stores
  interactions by default: 55 days on the paid tier). Google's 55-day abuse
  monitoring log applies either way. The body is built by one function and a
  unit test pins it exactly; nothing else is sent (no tools/grounding, safety
  settings, previous interaction, background, streaming, token limit,
  sampling parameters, service tier or system instruction).
- The key is sent only in the `x-goog-api-key` header (never `?key=`), read
  only in `lib/media/config.ts` (a value with whitespace inside or under
  20 characters is ignored); the logger redacts `AIza…` keys.
- Request: the prompt as the first input block, then up to 4 reference images
  (3 until R-15 Phase 4: three characters and now a location, D-25)
  (PNG/JPEG, ≤ 7 MB each — a design limit; ≤ 20 MB per request);
  `response_format {type: "image", mime_type: "image/jpeg", aspect_ratio:
  "9:16", image_size}`; `generation_config {thinking_level}`.
- Response: the last image block of the `model_output` steps (thought images
  ignored), strict base64, the body read with a byte cap; the worker validates
  the file (signature, type, exact 9:16 size). Blocked content is recognised
  both as an HTTP error code and as a 200 with `status: "failed"` and a blocked
  `errors[]` code (→ REFUSED); account problems (key, billing, quota, model
  access) → a bounded retry plus a `media.provider_alert` log. **An answer
  without an image (P1.4 review)** — a completed interaction whose output
  steps hold no image block (text only, or only thought images), or the
  `no_image` error code (HTTP error or `errors[]`) — is a content outcome,
  `CONTENT_REJECTED` → REFUSED: one call, never retried, counted toward the
  failure budget (D-4). The user's own description can make the model
  answer in text only (a soft refusal); treated as an outage it was retried
  up to 4 billed calls per job, refunded, and never used the failure budget
  or the regeneration limit (about 120 free billed calls per user per day). No retries in
  the adapter; network failures before sending → UNAVAILABLE, after sending →
  AMBIGUOUS (an image call may be billed, so its spend still counts). Response
  text never reaches an error, a log or the database.
- Cost from `usage` in integer micro-dollars: input $1.50, image output $30,
  text and thinking output $7.50 per 1M tokens (all output at the image rate
  when the modality breakdown is missing). Estimate before a start:
  `1.5 × (text allowance + 1,120 per reference) + 30 × image tokens + 7.5 ×
  thought allowance` → **66,600 µ$ (about $0.067) for a 1K reference** with the
  defaults.
- **Defaults (chosen by the lead, provisional until staging measures them):**
  image size **1K** (768×1376) for references; `thinking_level` **"minimal"**
  (the cheapest; thinking can't be turned off); estimate allowances 2,000 text
  and 4,000 thinking tokens per call.

### D-12 Invite-only access (P1.2)
- A server-only table `media_access (user_id primary key → auth.users on
  delete cascade, granted_at, granted_by ≤ 80 characters)`: RLS on with no
  policies, nothing granted to `anon` / `authenticated`, explicit
  `service_role` grants (migration `20261011004206_media_access.sql`).
  Operators grant and revoke with SQL; users can't read or write it, not even
  their own row.
- Fail closed: no row, or a failed lookup, means no access. The media service
  checks it in every method that creates, changes or starts anything
  (profiles, approvals, shots, jobs) — after the configuration check — but
  never in cancelling, settling or reading one's own files. A start whose
  request id already has a job is answered with that job before the check:
  replays are never refused, so a retry of a charged start is never told it
  wasn't charged (P1.2 review).
- The story page shows the "Character references" section only when media is
  available to the user (`getAvailability()`); otherwise it shows nothing
  about media (no teaser, no disabled button). So a user without access — or
  everyone while media is off — sees no media on the story and episode
  pages: no images, status or Cancel there. Refunds still happen (worker,
  sweep), the owner's files stay served by the asset route, a revoked user's
  jobs keep running, and with media off queued (charged) jobs wait until it
  is back on; operators can cancel never-sent jobs with SQL for the sweep to
  refund (`docs/PRODUCTION_CHECKLIST.md`). **P1.4 (D-20):** the project
  page's Media tab stays visible to such users, read-only, where they
  already have media — their thumbnails and job statuses, and Cancel for
  their queued, never-sent jobs (refunded at once) — so that is no longer
  only an operator step.

### D-13 Character profiles and approval (P1.2)
- Saving a profile from the page is a compare-and-swap on `profile_revision`
  (the revision the page showed; 0 = no profile yet): a stale page is refused
  (`PROFILE_CHANGED`) instead of overwriting another tab's save.
- Generating a reference takes the shown revision and requires a non-empty
  appearance (`APPEARANCE_REQUIRED`): both are checked before anything is
  claimed or charged, and again right after the claim (the claim is undone).
- Editing a profile does **not** clear the approved reference.
- Approval takes only a ready `character_reference` image of that character
  owned by the user (`REFERENCE_NOT_APPROVABLE`); the database trigger
  enforces the same. Approving and clearing are free. Approving the image
  that already is the reference writes nothing and isn't recorded in
  analytics (a replay).

### D-14 Kling video adapter (P1.3; provider facts fetched 2026-10-11, §3b)
- `lib/media/providers/kling.ts` (`kling-3.0-omni`, the new API) implements
  `VideoProvider`: `POST https://api-singapore.klingai.com/omni-video/kling-3.0-omni`
  creates a task, `GET /tasks?task_ids=` reads its status and `GET
  /tasks?external_task_ids=` looks it up by our job id; the key goes only in
  `Authorization: Bearer` and is read only in `lib/media/config.ts`. No
  `cancel` (none is documented) and no `downloadResult`.
- The body comes only from `buildKlingCreateBody()` (`tests/media-kling.test.ts`
  pins it): the prompt and the shot's approved keyframe as `first_frame` (a
  1-hour signed URL), `settings {resolution: "720p", duration, audio:
  "native" | "off", multi_shot: false, aspect_ratio: "9:16"}`, `options
  {external_task_id: <job id>, watermark_info: {enabled: false}}` and
  `callback_url` only when configured — nothing else (no `refer_image`,
  elements, last frame or frame id). **Provisional:** `aspect_ratio` with a
  first frame isn't documented (drop it if the spike gets a 1201; the
  default, 16:9, would fail validation).
- Pre-checks before anything is sent (a UUID job id, a prompt of 1–3,072 code
  points, an https frame URL, a duration of 3–15 s, the audio mode) →
  `INVALID_REQUEST`. One call per job, no retries in the adapter (the worker
  owns retries and timeouts), `redirect: "error"`, bodies read with a byte
  cap (64 KiB create, 256 KiB query). Errors map by Kling's integer `code`
  first — 1100–1102 share HTTP 429 with rate limiting — then by HTTP status:
  1301 at submit → `CONTENT_REJECTED`; 1200 / 1201 → `INVALID_REQUEST`; 1300
  (platform policy) → `INVALID_REQUEST` with an alert; 1302 / 1303 →
  `RATE_LIMITED` / `CONCURRENCY_LIMITED`; authentication, account, access,
  unknown method / resource and IP allow-list codes → `UNAVAILABLE` (a bounded
  retry, then refunded) plus `media.provider_alert` (error); 5001 →
  `UNAVAILABLE`; another 5xxx, or an answer cut off after sending, at submit
  → `AMBIGUOUS` (reconciled by job id). Kling's free-text `message` is never
  read, logged or thrown: only HTTP statuses, integer codes, request ids and
  documented task statuses reach a log line (`media.provider_call`).
- A lookup returns "no task" only for an empty `data` list; anything unclear
  throws, so it never counts as a miss. Kling's `succeeded` → our
  `completed` with the first video output's https `url` (never
  `watermark_url`; the worker measures the file);
  `failed` → `PROVIDER_FAILED` (no failure code is documented, so content
  refusals are recognised only at submit); the legacy `succeed` or any other
  status keeps polling.
- Cost: `billing[]` read as exact decimals — package units × the $0.14 list
  price plus USD cash amounts, rounded up; any other currency → no cost
  recorded (the estimate keeps counting). Estimate: 0.8 / 0.6 units per second
  (sound on / off) × $0.14 — 560,000 µ$ for 5 s with sound, 896,000 for 8 s;
  420,000 / 672,000 silent. The list price is the highest documented one, so
  the caps reserve conservatively; billing follows the generated duration,
  so the actual cost can be slightly higher (rounding isn't documented).
- Results are downloaded only over https from `KLING_RESULT_HOSTS` (the D-1
  gate). Callbacks: `callback_url = <NEXT_PUBLIC_APP_URL>/api/media/callback/kling`
  is sent only when `KLING_WEBHOOK_SECRET` is a valid `whsec_` secret **and**
  the app URL is a public https origin (without a secret Kling sends unsigned
  callbacks, which the route refuses); otherwise polling only. Verification is
  the existing Standard Webhooks check (Kling's documented test vector is a
  unit-test fixture); `parseCallbackHint` reads the new shape (`id` → task,
  `external_id` → job) and the legacy one. Concurrency: `KLING_CONCURRENCY`
  (1–20, default 1) slots, never above the account's package limit.
- **Output validation (provisional until the spike):** clips are checked with
  `validateVideo` as before — MP4, portrait 9:16 within 1 %, duration ± 1 s,
  an audio track when sound is on — without a fixed list of pixel sizes (the
  output size, codec and frame rate aren't documented).

### D-15 Video testers and the commercial-terms flag (P1.3; provisional)
- `media_access.video_tester boolean not null default false` (migration
  `20261011120806_media_video.sql`): server-only like the rest of the table —
  operators set it with SQL, users can't read or write it.
- Clips with any video provider except the local simulator are open only to
  invited users who are video testers until that provider's commercial-use
  terms are confirmed. In production (`productionVideoTermsConfirmed`) only
  the provider named `kling` has a flag, `KLING_COMMERCIAL_TERMS_CONFIRMED`,
  and only exactly `true` counts (`isKlingTermsConfirmed()`; any other
  non-empty value, also `TRUE` or ` true`, is invalid → not confirmed, logged
  once). A future adapter has no flag, so its clips stay tester-only until it
  gets one.
- Checked in the service's gate for video (`NO_VIDEO_ACCESS`, before
  anything is read or claimed) and again right after a clip's claim (the
  claim is undone). Never in cancelling, settling or the worker: withdrawing
  the flag stops new clips, never one already started.
- `getAvailability()` gains `video: {available: true, provider: "kling" |
  "simulated"} | {available: false, reason: "no_video_provider" |
  "no_video_access"}` (any provider but the simulator reports as `kling`).
  The episode page shows its "Video shots" section only when clips are
  available to the user — no shot or keyframe UI without clips, no disabled
  teaser (the lead's call): shots of a user whose clips were withdrawn stop
  showing, while their jobs still settle normally.

### D-16 Shots, keyframes and takes (P1.3; provisional)
- **Pinned version:** the episode page adds shots to the version it shows
  when that is a completed generated version (not an edit), and for an edit
  to its generated ancestor in the loaded history; with none, the section
  explains that shots need a generated version (D-9's trigger enforces the
  pin).
- **Shot revision:** `media_shots.revision int not null default 1`, owned by
  the shots guard trigger — bumped whenever `prompt`, `duration_seconds` or
  `audio_mode` changes, a writer's own value ignored. Editing is a
  compare-and-swap on the revision the page showed (`SHOT_CHANGED`); a
  keyframe or clip start takes it (`shotRevision`, required) and is refused
  with `SHOT_CHANGED` before the claim and again right after it (the claim is
  undone) — also when what the frozen input starts from changed meanwhile (a
  different approved reference or keyframe). A clip is never priced or
  generated from a direction the user didn't see; jobs keep the input they
  started with.
- A shot's characters (≤ 3) are fixed at creation (to change them, add a new
  shot). A keyframe uses the shot's prompt plus the approved references of its
  characters; each one must have one (`REFERENCE_REQUIRED`); a shot without
  characters gets a scene-only keyframe. A keyframe isn't approved by itself.
- `approveKeyframe(shotId, assetId | null)` takes only the owner's ready
  keyframe image of that shot (`KEYFRAME_NOT_APPROVABLE`), `selectTake(shotId,
  assetId | null)` only a ready clip of that shot (`TAKE_NOT_SELECTABLE`); the
  shots guard enforces the same (`media_asset_pointer`). A clip needs an
  approved keyframe (`KEYFRAME_REQUIRED`). Both are free; pointing at what is
  already chosen writes nothing (`changed: false`) and isn't recorded
  (`media_keyframe_approved` / `media_take_selected` only when a keyframe or
  take was chosen, never for a clear or a no-op).
- A shot can be removed only while nothing was ever generated for it — no job
  in any state (`SHOT_IN_USE`); the deferred `media_jobs_shot_owner_fk`
  refuses a delete that races a claim. Its character links and any stored
  files go with it (tombstoned).

### D-17 Local progress without a cron (P1.3; provisional)
- Vercel Cron runs only in production. The episode page's shot polling calls
  `refreshMediaAction()` at most every 15 s; it kicks one worker run after
  the response (`after()`, like a start) only when the user is signed in,
  media is enabled and the user has a job the worker works on (queued,
  running, at the provider or reconciling — not `claimed`), at most
  `RATE_LIMITS.mediaRefreshKicks` (4 per 60 s, user subject) times. The
  limiter failing open is acceptable (leases make extra runs harmless; it
  stays fail-open after R-7, unlike the media quota, D-6). It
  changes nothing itself and never throws. Production keeps the per-minute
  cron; the story page's reference polling doesn't kick the worker.

### D-18 Retention, off by default (P1.4; provisional)
- **No retention policy is approved, so nothing is deleted by default.**
  Two independent rules, each off unless the PO sets its days (server-only,
  read only in `lib/media/config.ts` `getMediaRetention()`; whole days
  7–3650; empty → off; anything else → off and logged once,
  `media.config_invalid` `invalid_retention_days`):
  `MEDIA_RETENTION_UNAPPROVED_DAYS` — ready files nothing points at (no
  `approved_asset_id`, `keyframe_asset_id` or `selected_take_asset_id`) —
  and `MEDIA_RETENTION_APPROVED_DAYS` — the pointed-at ones (their pointers
  are cleared). Age is the file's `created_at` (no approval time is stored).
  The proposal of §4 item 4 (30 / 90 days) is not approved.
- Mechanism: one database function, `media_retention_sweep(unapproved_before,
  approved_before, limit)` (migration `20261011152629_media_retention.sql`;
  security definer, empty `search_path`, service role only), called only by
  `lib/media/retention.ts` from the maintenance sweep, before its tombstone
  drain — at most `MEDIA_RETENTION_BATCH` (100, the drain's batch) files a
  run, oldest first. It marks ready assets `deleted`, so the existing
  `media_assets_tombstone` trigger tombstones the file and clears the
  pointers; the drain right after removes the file (usually in the same run). Idempotent (marking
  is one-way). With both rules off the step reports `skipped` and makes no
  database call.
- Never touched: a file an active job (claimed … reconciling) produced or
  reads as input (`media_jobs.input` references / keyframe), job rows, the
  credit ledger and spend reservations. The function refuses cutoffs younger
  than 7 days (a bug can't delete fresh files) and a limit outside 1–500.
  It locks the character or shot row, then the asset, with `SKIP LOCKED`
  before checking the pointers again, so an approval racing it is either
  seen or refused afterwards by the pointer guard; it never waits.
  Residual: a job claimed at the same instant with an approved file as its
  input (approved rule only) may lose that input; it then fails, refunded.
- Runs whatever `MEDIA_ENABLED` says (a storage policy, not generation).
  `config.status` reports `media.retention` (on / off and the days only),
  the sweep's summary `mediaRetention`, the log `media.retention` (counts and
  days). A deletion is irreversible (the Storage objects are removed).
- **Cutoff margin (P1.4 review):** each cutoff is its days plus 2 hours ago
  (`MEDIA_RETENTION_CUTOFF_MARGIN_MS`), computed from the app's clock: a
  7-day rule then never lands on the database's own 7-day floor, so an app
  clock up to an hour ahead of the database's, or a non-UTC database time
  zone across a daylight-saving change, can't make every run fail.
- **The regeneration limit counts kept files (P1.4 review):** the limit of
  5 per character, keyframe and clip counts a subject's unfinished jobs plus
  the ready files its jobs produced (each job once; `countSubjectJobs`, and
  the pages' counts in `lib/db/media.ts`), no longer every success. Before,
  a character or shot whose 5 files retention deleted could never be
  generated again: it can't be deleted (its jobs refer to it) or re-created
  under the same name, and every shot of that character could never get a
  keyframe. Now a deleted file frees one generation. Without retention
  nothing changes (a completed job keeps its ready file), except that a late
  clip delivered free after EXPIRED counts too (it is a file the user has).

### D-19 Cost reconciliation and the paid acceptance runbook (P1.4)
- A per-job service-role view, `ops_media_job_costs` (same migration;
  `security_invoker`, SELECT for `service_role` only): kind, provider,
  model, price version, status, error code, provider task id, attempts, the
  clip length / sound / reference count the job was priced on (from its
  frozen input; no prompt or other user text), the job's price, the
  ledger's charge and refund for `media_job:{id}`, the refund flag, the
  estimated and actual provider cost (micro-USD), the spend reservation and
  the created / sent / finished times. Provider units aren't stored: for
  Kling, units = `actual_usd_micros / 140000` (the adapter prices units at
  the $0.14 list price; trial-pack units cost $0.098, so the app overstates
  trial cash — conservative against the caps).
- The reconciliation SQL (per job, per kind and provider, the ledger
  invariants, pending refunds, stalled jobs, failures by code) is in README
  → Media generation → Costs and reconciliation, the checklist §9 and the
  runbook §9.
- `docs/milestones/M11-paid-acceptance-runbook.md` is the plan for the first
  real calls under the $50 ceiling (§4 item 7): ≈ $10.74 cash planned (one
  Kling trial pack $9.80 + an estimated $0.94 of Gemini: 14 images, 31.2
  units — the Gemini figure is the app's estimate, not a maximum: actual
  prompt and thinking tokens may exceed its allowances, which the test
  measures), $28.80 worst case if the operator stops at the $5 Gemini
  budget alert (a second pack at the undiscounted $14; Google budgets only
  alert), and an enforced bound of about $36 (Kling ≤ the two packs bought,
  no cash balance; Gemini ≤ the app's $12 monthly global cap on recorded
  cost, every image call checked against it since the P1.4 review, plus
  calls in flight), stop rules, what to record (facts → *test-verified*
  with the date) and the key rollback. **Found while writing it:** Kling must fetch
  the first frame from a public https URL, and the local stack's signed URLs
  are `http://127.0.0.1:54321/…` (the adapter refuses them before sending),
  so the clip tiers need a hosted staging Supabase project (§4 item 18); with
  `NEXT_PUBLIC_APP_URL` on localhost no `callback_url` is sent, so the
  callback shape (§4 item 15, gap 5) stays untested until a deployment is.

### D-20 Project media overview (P1.4; provisional — as built in P1.4, the lead verifies it)
- A "Media" tab on the project page (spec §9): per story of the project
  (`stories.project_id`) its characters (name, approved reference thumbnail,
  candidate count, newest reference job) and its shots grouped by episode and
  pinned version (scene, newest keyframe / clip job, the selected take or
  "No take yet"), links to the story and episode pages, and totals
  (references approved, shots, clips ready, jobs running, failed, refunded).
  Read-only: RLS reads of granted columns only, bounded (the
  `PROJECT_MEDIA_*` bounds in `lib/db/media.ts`; the tab says "showing the
  first N"), the P1.2 / P1.3 status labels, no percentages.
- **Visibility:** shown when media is available to the user OR the user
  already has media rows in the project; in the second case read-only with
  a short notice, and Cancel only for queued, never-sent jobs
  (`cancelMediaJobAction`, checked again on the server). Hidden entirely
  otherwise — no tab, no teaser. This settles the open point D-12 had in P1.2
  ("showing such users a read-only list with Cancel would be a PO
  decision") with the lead's default — owners keep sight of what they paid for — for the
  project page only; the story and episode pages still show nothing to
  them. The PO may reverse it.
- **D-13 amendment (P1.4):** the profile form follows the shot form's rule
  (P1.3): a revision older than the one the form started from is ignored (a
  page that hasn't caught up, e.g. right after its own save); a newer one
  replaces the form when it has no unsaved edits and is only recorded while
  it has some.

### D-21 The content rule in the media prompts (P1.4 review; provisional)
- The plan's default ([PO], not yet confirmed): adult, AI-designed
  characters only; scenes with minor characters are refused in M11; no real
  person's likeness; an AI-generated label. As built through P1.3 only the
  prompts carried a rule, and it forbade only "minors in any suggestive
  context" — a photoreal reference of a child character from a bible was
  allowed.
- Until the PO decides (§4 item 20), every media prompt
  (`lib/ai/prompts/media.ts`, `MEDIA_PROMPT_VERSION` `media-2026-10-11`)
  says that every person shown is a fictional adult, clearly 18 or older,
  never a child or teenager whatever the description says, and never a real
  person's likeness (no sexual content, no graphic violence, no text, logos
  or watermarks); the character reference asks for "one adult person (18 or
  older)". `tests/media-prompt.test.ts` pins it with the data rule and the
  fencing. It is an instruction to the model, not a classifier: the
  providers' filters still apply, and a refusal settles as REFUSED
  (counted, refunded). Nothing in the app refuses a scene by itself.
- Not built: an in-app "AI-generated" label (Kling ToS §4.5; Google's
  SynthID is in every Gemini image), age or consent guidance on the profile
  form, or a check for real people's names — all part of the PO decision.
- **Amended 2026-10-28 (test round, Layer 1 of the minors fix, PO-approved):**
  a real whole-cast looks draft redrew a character the bible made seventeen
  as "十八九岁" in a school uniform, and the old suggestion stayed usable
  after a redraft was refused. Deterministic backstops now hold whatever a
  model writes (`lib/visual-bible/minors.ts`, precision first — a flashback
  age or a relative's age never counts): the looks service skips a
  character the bible states is under 18 and drops a look that reads as a
  minor (an age range under 20, teen words, school clothes); the latest-word
  rule hides such stored looks; and the media service refuses a reference,
  keyframe or clip of such a character, or of a saved description that
  describes a minor, before anything is claimed (`MINOR_CHARACTER`). No
  prompt or schema changed. Still open for the PO (§4 item 20): a schema
  field that makes the model state each character's age, voiding a
  suggestion after a refused redraft, and an adult-confirmation on the
  profile form.

### D-22 Visual bible looks (review item R-15 Phase 1, 2026-10-13; plan approved by the PO, prices and content rule provisional)
- **What:** two paid text operations on the story page's "Character
  references" section (Anthropic through `AIProvider`, not a media
  provider): draft a look for every character of the current story bible
  (`draftCastLooks`, run kind `cast_looks`) and redraft one character with
  an optional direction of up to 500 characters (`redraftCharacterLook`,
  `character_look`). A look is the profile's three fields (D-13), bounded
  alike (600 / 400 / 400): appearance (an adult age range, face, hair,
  build, distinctive features), a default wardrobe fitting the setting and
  the character, and consistent traits (signature items, colors,
  accessories). The input is the whole current bible (overview, world,
  season arc, and every field of each character — any of them may state a
  character's age, which the minors rule needs; "no plot" is a rule for the
  answer), a bounded digest of
  the episode scripts (each outlined episode's current generated version —
  an edit reads its generated ancestor, `lib/episodes/ancestor.ts`, the rule
  shots use; the versions read are pinned with the run) and the looks
  already saved, as material to refine: never contradicted unless the
  direction asks.
- **Drafts are suggestions, no second source of truth (D-8):** a draft lives
  only in its run's result (`visual_bible_runs.result`, validated again on
  read) and appears on its character's card; "Use suggestion" / "Use all"
  fill only the profile form, and the user's Save — `saveCharacterProfile`'s
  `profile_revision` compare-and-swap (D-13) — is the only write. No run
  writes `media_characters`. Identity stays in the bible: drafts are keyed
  by the bible name's key, and the model answers by a server-assigned
  number, never writing a name.
- **Gate:** the server refuses both operations exactly when the story page
  hides the media section — `getMediaService().getAvailability()` not
  available → `NO_MEDIA_ACCESS` (reason `no_access`) or `MEDIA_UNAVAILABLE`
  (any other), so `media_access` keeps its one reader (D-12) — after a
  replay of the request id is answered (replays are never refused). The
  page renders nothing new without media or on an earlier story version.
- **Paid-run rules:** the text tools' shared blocks and their quota (the
  fail-open limiter; its in-flight count includes visual-bible runs), not
  the media quota (D-6); the story version the page showed (`STORY_CHANGED`
  before claiming and again right after the claim); one visual-bible run per
  story at a time, all kinds (a partial unique index →
  `GENERATION_IN_PROGRESS`); the charge `visual_bible:{run id}` before
  generating; any failure refunded once (`createSettlement`); interrupted
  runs settled after 6 minutes by the user's next run or the maintenance
  sweep (`ops_unsettled_users.visual_bible`).
- **Content rule (D-21 adapted to text; provisional until the PO decides
  the content policy, §4 item 20):** every person a fictional adult, clearly
  18 or older, with an adult age range; never a child or teenager — a
  character the story makes a minor gets no look and is listed as skipped
  (never redrawn as an adult); never a real person, celebrity or public
  figure, no "looks like …" / "长得像…"; nothing sexualized, no nudity,
  bodies only as far as a costume designer needs (build, height
  impression); written in the story's language, names never translated
  (`lib/ai/prompts/visual-bible.ts`, pinned by
  `tests/visual-bible-prompts.test.ts`). A run whose answer drafts no look
  at all (everyone skipped, or the model declined) is settled failed
  `REFUSED` — refunded and counted toward the failure budget, so nobody pays
  for nothing; a partial skip is charged normally.
- **Prices (provisional; the PO set 10 / 3 / 10 for the plan, 2026-10-13,
  instead of the proposed 5 / 2 / 5 — reviewer V-1):**
  `VISUAL_BIBLE_CREDIT_COSTS` in `lib/config/credits.ts` — 10 credits to
  draft the cast's looks, 3 to redraft one character, 10 for Phase 2's
  location extraction (a location's reference image is a media job,
  `MEDIA_CREDIT_COSTS.IMAGE`). Kept out of `CREDIT_COSTS` (the public pages)
  and `MEDIA_CREDIT_COSTS` (one media job = one provider task). Worst case
  at the output caps: 32,000 output tokens over two attempts for the cast
  ($0.32), 12,000 for a redraft ($0.12) — checklist §4.
- **Provider schema (R-13):** both operations send one compact schema
  (`castLooksSchema`: looks and `skipped`, both by number), compile-checked
  with `max_tokens: 1` on every model in `SUPPORTED_MODELS` (2026-10-13, all
  accepted) and pinned in `tests/ai-provider-schemas.test.ts`.
- **Outfits later (reviewer V-3):** `wardrobe` is the character's
  **default** wardrobe. Short dramas change costumes often; per-episode or
  per-scene outfits may come later, and nothing built in Phase 1 assumes one
  outfit forever (no outfit tables yet).
- **Known limitations of Phase 1:** a replayed request whose run completed
  reports "drafted" even if that run skipped someone; the server doesn't
  refuse a redraft of a character the latest whole-cast draft skipped (only
  the page hides the button, and only for a skip read on the current story
  version: such a redraft is drafted, or settled `REFUSED` and refunded); a
  story generation started in the same tab
  disables the draft buttons only once the page refreshes (a draft from the
  changed story is then refused `STORY_CHANGED`, uncharged).
- Locations (their extraction, reference images and use in keyframes) are
  Phases 2–4 of R-15, each with its own migration and review.
- **Amended by R-15 Phase 2 (2026-10-18; D-23, reviewer item V-4):** the
  server now refuses a redraft of a character whose latest word is a skip
  read on the current story version, before anything is claimed or charged
  (`CHARACTER_SKIPPED_MINOR`, after `CHARACTER_NOT_IN_STORY` and before the
  quota). It decides with the rule the character cards use — one module,
  `lib/visual-bible/look-words.ts`, read by the page through RLS and by the
  service through the repository, so they can't disagree: a redraft that
  completed after the skip clears it, and a skip read on another story
  version doesn't refuse. The second known limitation above is closed; the
  first and third stand.

### D-23 Locations and scene mappings (review item R-15 Phase 2, 2026-10-18; plan approved by the PO, the price, the content rule for places and the Chinese terms provisional)
- **What:** a story's locations — name, a visual description (the place,
  its era, architecture or interior, palette, lighting, mood), day notes and
  night notes, a revision — and which location each script scene shows, in
  the story page's "Locations" subsection (the section is now "Characters &
  locations" / 角色与场景; "Characters" is Phase 1's content, unchanged).
  One paid text operation, `extractLocations` (run kind `locations`, on
  Anthropic through `AIProvider`, not a media provider), and free edits. No
  reference images (Phase 3: a `location_reference` image kind) and no shots
  (Phase 4: `media_shots.location_id`) yet. Descriptions stay style-neutral —
  what the place is, never a rendering style — until the PO decides a story
  visual style (reviewer item V-5, before Phase 3). Migration
  `20261018220708_media_locations.sql`: `media_locations`,
  `media_location_scenes`, the kind `locations` on `visual_bible_runs` and
  two service-role functions; RLS read-own on granted columns, the
  anonymous-session guard, no user writes (`scripts/db/media-locations-test.sql`).
- **Pinned to generated script versions:** a mapping is keyed by a scene of
  one exact script version — completed, generated, never an edit: an edit's
  generated ancestor (`lib/episodes/ancestor.ts`), the rule shots use — and
  its number, and stores a snapshot of that scene's location text and time
  of day, which the table's guard requires to equal the stored content byte
  for byte (the service takes it from the stored content, never normalized).
  A row is never re-pinned: a newer script version gets new rows (an
  extraction, the carry-over or the user's move). `location_id` is null only
  for the user's explicit "No location". Removing a location deletes its
  rows in every version (foreign key `ON DELETE CASCADE`), so its scenes are
  unmapped again and nothing points at a missing location.
- **"Outdated" computed on read, never stored:** for each scene of the
  current generated version of each episode in the current outline — mapped
  (an AI or user row with a location), carried ("Kept from the earlier
  script"), no location (the user's row without one), outdated (no row, but
  the episode's most recent other version with rows, by creation, has a row
  with a location for that scene number: shown on that location's card as
  "Based on an earlier script" with the old snapshot, never as current) or
  not mapped. The extract button counts the last two (unmapped). The page
  (`getStoryLocations`, RLS) and the service read the same way —
  `lib/visual-bible/location-state.ts`, with the pure rules in
  `lib/visual-bible/locations.ts` — so the page shows exactly what an
  extraction acts on.
- **Carry-over (the PO's V-2 decision): free, deterministic, no AI.** A scene
  of an episode's current generated version keeps its location when the
  episode's most recent other version with rows has a row with a location
  (whoever assigned it) for the same scene number, the same location text
  once normalized (NFKC, trimmed, whitespace collapsed, case-folded —
  `normalizeLocation`, the one normalization) and the same time of day: a
  new row, `carried`, same location, the new version's snapshot. Everything
  else shows as "Based on an earlier script" until extracted again or moved
  by hand. Lazy and idempotent on the server: on the story page load (media
  available, next to the settle steps, before the reads) and at the start of
  an extraction, before the unmapped scenes are counted (on failure: logged,
  and the extraction maps those scenes itself — correct, just not free). It
  only inserts, ignoring rows written meanwhile (never an update or a
  delete), sorted by (script version, scene number) like the extraction's
  apply, so two writers can't deadlock. It is computed in TypeScript, not
  SQL: Postgres `lower()` and regex classes follow the server's locale, and
  the normalization must stay one function.
- **Extraction and re-extraction:** the input is the unmapped scenes of each
  outlined episode's current generated script (an episode without a
  completed script is skipped; none → `NO_SCRIPTS`), grouped by normalized
  location text, with the bible's overview and world and the saved
  locations as fixed numbered entries (name, a description excerpt, the
  script spellings already mapped to them). The model answers by group and
  saved-location number (it names no scene and no id), merges spellings of
  one physical set (宴会厅 / 苏家宴会厅 / 宴会大厅), keeps separate areas apart
  (苏家别墅·书房 vs 苏家别墅·客厅), reuses saved locations and adds one only for
  a place none matches — at most `min(newPerRun 20, perStory 40 − saved)`.
  Validation (`parseLocationExtraction`) refuses as `INVALID_OUTPUT` a group
  unknown, listed twice or missing, an unknown saved number, a new location
  without a name or description (blank or invisible text included), two new
  ones with the same normalized name, too many new ones, or unplaced groups
  while room for new ones was left; it is lenient where the intent is clear
  (a saved number listed twice is merged, a new location named like a saved
  one is that one, text written for a saved one is ignored). Unplaced
  groups stay not mapped. Later runs map only unmapped scenes, never change
  a saved location's name, description or notes, and a hand-made mapping
  always wins. The request carries only its request id and the story
  version the page showed (`STORY_CHANGED` before claiming and again right
  after the claim); the cost is fixed. Refused before claiming: `NO_SCRIPTS`,
  `NOTHING_TO_EXTRACT` (nothing unmapped after the carry-over),
  `LOCATION_LIMIT` (40 saved). A newer script written after the claim needs
  no refusal: the run maps the versions it froze (pinned in its
  `episode_versions`), and the page shows the newer version's scenes as
  based on an earlier script.
- **One transaction** (`media_apply_location_extraction`): it inserts the
  new locations (an existing name key — a location added meanwhile — is
  reused with its text unchanged, never a 23505), inserts the scene rows
  `ai` with `ON CONFLICT DO NOTHING` (a row written meanwhile wins; counted
  as kept), never updates a location, and completes the run through the
  run's guard; idempotent by run id. A saved location removed meanwhile
  drops its scenes (left unmapped, counted unplaced). Its stored result is
  `{ newLocations: [{ id, name }], mappedScenes, unplacedScenes, keptScenes }`
  (no description text: that lives in `media_locations`). A story filled to
  40 by hand while the run was out refuses the whole answer (atomic): the
  run is settled `SAVE_FAILED` and refunded, not counted toward the failure
  budget — honest and rare; the alternative, a partial apply that creates
  what fits, is the PO's call (§4 item 24). An apply that committed but whose
  answer was lost is never refunded.
- **Free edits** (no AI, no charge, no quota): add a location; save its name,
  description and notes (compare-and-swap on the revision the page showed →
  `LOCATION_CHANGED`; a same-text save changes nothing); move one scene of
  an episode's current generated version to a location or to "No location"
  (another version → `SCRIPT_CHANGED`, before writing; the user's row is
  inserted, or an existing row's location set and it becomes the user's;
  rows of earlier versions are history and never move — an episode outside
  the current outline may be moved too: harmless, and the page lists only
  outlined ones); merge A into B (`media_merge_locations`: A's rows in every
  version move to B keeping who assigned them, A is removed, B's text
  unchanged; compare-and-swap on A's revision); remove a location
  (compare-and-swap; its rows go with it). Merge and remove pass one helper,
  `assertLocationRemovable()`, where Phases 3–4 will refuse a location used
  by an approved image or a shot. Every edit passes the media gate, takes
  the user from the session and the location by user and story; names are
  unique per story (the service compares them normalized,
  `LOCATION_NAME_TAKEN`; the database's key, `lower(btrim(name))`, is a
  weaker backstop). Rate-limited per user (`RATE_LIMITS.locationEdits`,
  300 a day, failing open like the other free edits: the 40 cap and the
  compare-and-swap bound what an edit can do); no analytics event.
- **Locks:** the 40 cap is counted under the story's advisory lock, which
  every insert and rename takes. The merge takes no advisory lock: a rename
  locks its row before the story lock, so a merge that took the story lock
  first could deadlock with it (found in review); it locks its two rows in
  id order instead (`scripts/db/media-concurrency.sh` tests 8–10: the cap
  under 8 racers, merge against a rename while an extraction holds the
  source, an extraction reusing the name of a location being removed).
- **Gate and paid-run rules** as D-22: refused (`MEDIA_UNAVAILABLE` /
  `NO_MEDIA_ACCESS`) exactly when the story page hides the media section,
  after a replay is answered; the carry-over does nothing then. The text
  tools' shared quota; one visual-bible run per story at a time across all
  kinds (`GENERATION_IN_PROGRESS`; the looks and the locations each show the
  other's run as busy, never as their own); the charge
  `visual_bible:{run id}`, ledger description "Location extraction", the
  refund under Phase 1's shared description; the sweep settles interrupted
  runs of every kind.
- **Limits and prompt size** (`lib/config/visual-bible.ts`; the SQL literals
  are pinned to them by `tests/media-locations-sql.test.ts`): 40 locations
  per story, 20 new per run; a name ≤ 80 characters, a description ≤ 800
  (≤ 400 drafted), notes ≤ 300 (≤ 120 drafted); at most 240 scene groups.
  The prompt stays within 80,000 characters for the worst CJK stories (240
  scenes, 40 maximal saved locations): aliases, then description excerpts,
  then snippets are cut to fit, never the groups, names or numbering. That
  always-sent part is about 57,000 characters for a maximal CJK story; text
  made mostly of characters JSON escapes (only model output or a user's
  location names) can push a prompt past 80,000 — accepted: it costs input
  tokens, and a prompt the model can't take fails and is refunded.
- **Provider schema (R-13):** compact, all fields required, no unions
  (`locationExtractionSchema`: locations with `existing` 0 or a saved
  number, name, description, notes and groups; `unplaced`), compile-checked
  with `max_tokens: 1` on every model in `SUPPORTED_MODELS` (2026-10-18, all
  accepted) and pinned in `tests/ai-provider-schemas.test.ts`. Output cap
  16,000 tokens, 180 s per attempt, at most 2 attempts (worst case $0.32 of
  output, like the cast's looks). The prompt asks for 2–4 sentences: a
  concise answer with 20 new places is about 6,500 tokens; one with every
  field at its schema maximum (about 16,500 tokens) would be cut off and
  refunded.
- **Content rule for places (D-21 adapted; provisional, part of §4 item
  20):** describe places, never people — no person at all, no plot; never a
  real person or likeness, never a real, identifiable private place (a real
  city or public landmark may set the scene); a name may keep the scripts'
  wording, including the story's fictional owner of the place (苏家宴会厅);
  nothing sexualized, no gore; written in the story's language, place names
  never translated (its own production-designer system prompt, pinned by
  `tests/visual-bible-location-prompts.test.ts`). To watch in the paid
  acceptance test: whether the model still drops an owner's name.
- **The page:** the carry-over runs before the reads; locations are listed
  by creation, then normalized name, then id (one apply creates its
  locations at the same instant); a scene whose location vanished between
  two reads is shown as not mapped. Every current scene is reachable: the
  cards' scene lists, "Not mapped yet" and "No location", each with a "Move
  to…" select.
- **Chinese terms (proposed, `docs/i18n-glossary.md`):** 场景 is a location
  only (the section 角色与场景); the script's own location field stays 地点;
  a scene stays 场 / 场次 — the two strings that used 场景 for a scene were
  reworded (场次密度, 场次和信息密度, `// PO-REVIEW`), and
  `tests/i18n-terms.test.ts` keeps it so. Extract = 提取场景, outdated = 基于旧版剧本,
  carried = 沿用旧版剧本, merge = 合并, move = 移到, no location = 不指定场景,
  day / night notes = 日景说明 / 夜景说明.
- **Known limitations of Phase 2:** a replayed extraction answers without
  its summary (the page reloads the locations anyway); with media
  available, each story-page load reads the scripts twice (the carry-over
  with the service role, then the page through RLS: a few small queries per
  outlined episode); while an extraction runs in the same tab, the cast
  cards' Save, Generate and Approve stay enabled (they wait, as a notice
  says; only the look-draft buttons are disabled); the database's name key
  is weaker than the service's normalization, so two names that differ only
  in Unicode form or in a case Postgres' `lower()` doesn't fold can coexist
  when saved at the same moment (the service checks before it writes) or
  written directly in SQL — the user can merge them.

### D-24 Location reference images (review item R-15 Phase 3, 2026-11-02; the PO's go-ahead "start phase 3 and 4", live-action kept for V-5; the price, the content rule for places and the Chinese copy provisional)

- **What:** a location (D-23) gets reference images the way a character
  does: a media job of the new kind `location_reference` (migration
  `20261102020757_media_location_references.sql`), one job = one provider
  task = one charge `media_job:{id}` at `MEDIA_CREDIT_COSTS.IMAGE` (10,
  provisional like every media price), through the unchanged engine —
  replay by request id, the gate, the media quota, the per-story in-flight
  limit (a location job counts with the story's other jobs), the spend
  caps, validation, refunds, private storage. One of its ready images can
  be approved as the location's reference (`media_locations.approved_asset_id`,
  free; keyframes use it in Phase 4).
- **Visual style (reviewer item V-5):** the PO chose live-action only for
  now (2026-11-02). Every image stays photorealistic live-action; a story
  style can come later without redoing this (it would feed the prompts).
- **Prompt:** the empty place by day, a wide establishing view at eye
  level, from the location's saved name, description and day notes (night
  notes are for keyframes of night scenes, Phase 4), fenced as data. Its
  content rule replaces the adults-only person rule with a stricter one: no
  people at all (figures, faces, silhouettes, reflections, body parts),
  never an identifiable real private home or a real business's branding,
  nothing sexual or gory, no text or logos (`tests/media-prompt.test.ts`
  pins it). `MEDIA_PROMPT_VERSION` → `media-2026-11-02-location-refs`.
- **Revisions:** a start takes the location's revision the page showed
  (`LOCATION_CHANGED` before the claim and right after it, undoing it) and
  needs a saved description (`DESCRIPTION_REQUIRED`); the card blocks
  Generate while its form has unsaved changes. Approving or clearing never
  moves the revision (only the text does).
- **Who writes what:** the location's text and scenes stay the visual
  bible's (location repository); the approval pointer is media's (the media
  repository's `approveLocationReference`, checked by
  `media_locations_guard`: a ready `location_reference` image of that
  location, hint `media_asset_pointer`; a deleted image clears it).
- **Removing and merging:** a location with any media job can't be merged
  away or removed (`LOCATION_IN_USE`; its jobs, files and charges keep
  pointing at it, like a shot's — `media_jobs_location_owner_fk`, deferred,
  refuses a race). It can still be renamed and edited, and other locations
  can be merged into it.
- **Every rule that knew characters and shots knows locations:** one active
  job per kind and subject (the unique index re-created on
  `coalesce(character_id, shot_id, location_id)` — without it a location's
  key was null), the per-story limit (the trigger returned early for a job
  with neither a character nor a shot), the job and asset guards, the
  tombstone (clears the approval) and retention (an approved location image
  is "approved"; the location row is locked like a character's — before, it
  fell to the shot branch and was skipped forever).
- **Pages:** each location card has its reference images (generate with the
  price, status with Cancel while never sent, approve / use instead /
  clear); the section polls while one is queued or generating. The project
  overview (D-20) lists the locations that have images or image jobs, like
  characters (read-only Cancel for a queued, never-sent job), bounded to the
  100 with the newest activity.
- **Known limitations of Phase 3:** the image is made by day only (no
  night plate); a location with images can't be merged away even when the
  user would rather keep the other one (merge the other into it instead);
  the overview finds a project's location jobs through the user's newest
  300 finished location jobs (older ones of a very busy user are reported
  as not all shown); no real image has been generated (fakes and the local
  simulator only).

### D-25 A shot's location in its keyframes (review item R-15 Phase 4, 2026-11-02; the PO's go-ahead "start phase 3 and 4"; 4 reference images pending the paid test)

- **What:** a shot takes place in one of its story's locations, or none
  (`media_shots.location_id`, migration `20261102023722_media_shot_locations.sql`;
  a composite key keeps it in the shot's story, deferred so a used location
  can't be removed — `LOCATION_IN_USE` — while a story's or an account's
  deletion still works). It is part of the shot's direction: changing it
  moves the revision (`media_shots_guard`), so a keyframe start's
  compare-and-swap covers it (`SHOT_CHANGED`).
- **Pages:** the add-shot form preselects the scene's mapped location (the
  story page's mapping of that exact script version) until the user picks
  one; the shot card shows the shot's location — with whether its approved
  reference image guides the keyframe — and its direction form can change
  it. Without locations (none in the story, or unreadable) there is no
  field, and a save keeps the shot's location (never cleared by omission).
- **Keyframes:** the prompt adds the location's name and description, the
  scene's time of day from the pinned script and the location's notes for
  it (day notes by day, at dawn and dusk; night notes at night; none for
  "continuous"), fenced as data; the location's approved reference image
  goes after the characters' as the last reference (text only without
  one — a location image is optional, as planned). `MEDIA_PROMPT_VERSION` →
  `media-2026-11-02-keyframe-locations`. The re-plan right after the claim
  compares the whole input, so a location's text or approval changed
  meanwhile undoes the claim (`SHOT_CHANGED`, nothing charged).
- **Four reference images:** `MEDIA_LIMITS.maxReferenceImages` (4) bounds
  the job input, the Gemini adapter (`GEMINI_MAX_REFERENCE_IMAGES`) and the
  simulator; the estimate prices each one. Gemini documents up to 14
  reference images and up to 4 characters kept consistent (§3a); whether a
  location plate as the fourth image keeps the characters as consistent is
  for the paid acceptance test.
- **Not stale-marked (as planned):** a keyframe made before its location's
  text or image changed isn't marked outdated; the user regenerates it.
- **Known limitations of Phase 4:** the shot's location isn't sent to the
  clip (the clip starts from the approved keyframe, which shows it); the
  overview (D-20) doesn't show shots' locations; a location's day plate is
  used at night too (its night notes describe the change).

## 3. Provider facts (read 2026-10-10)

Status: **documented** = stated on the official page; **not documented** = the
page doesn't say; **test-verified** = confirmed by a controlled test (none yet;
paid tests need separate PO approval — the plan and what it records:
`docs/milestones/M11-paid-acceptance-runbook.md`).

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
| Kling terms | resale/incorporation restrictions (ToS §3.1 via paid §8.1; paid §8.2.3) vs commercial use not restricted (paid §6.4); labelling (ToS §4.5); consent (§3.7, §8.3); no use against or endangering minors, under-13s barred (§8.2.7); prompts and responses logged 30 days (§5.5 — as the P1.0 fact check read it; re-read the exact wording before the privacy policy is written) | kling.ai/document-api/guides/protocols/paid-service (2026-04-21); kling.ai/docs/user-policy | documented; needs written confirmation |
| Kling Lip Sync (M12) | identify-face 0.05 u + 0.5 u per 5 s; one face; audio 2–60 s, ≤5 MB | kling.ai/document-api/api/video/lip-sync | documented |
| Veo 3.1 Fast | $0.10/s at 720p with audio; 9:16; 4/6/8 s (8 with reference images); Preview; Chinese "not evaluated"; no supplied audio | ai.google.dev/gemini-api/docs/veo (2026-10-08) | documented |

### 3a. Gemini image facts for the adapter (read 2026-10-11)

Official Google pages only (page dates in brackets). Nothing here is
test-verified: no real Gemini call has been made.

| Fact | Value | Source | Status |
|---|---|---|---|
| Which API | Interactions API "Generally Available and recommended for all new projects"; new models launch there; `generateContent` "legacy … remains fully supported" | ai.google.dev/gemini-api/docs/interactions-overview (2026-10-09) | documented |
| Endpoint, auth | `POST https://generativelanguage.googleapis.com/v1beta/interactions`, header `x-goog-api-key`; the v1beta reference lists `gemini-nano-banana-2.1`, the v1 reference doesn't yet | …/docs/image-generation (2026-10-09); ai.google.dev/api/interactions-api (2026-10-09); …/interactions-api-v1 (2026-10-02) | documented |
| Storage | stored by default (paid 55 days, free 1 day); top-level `store: false` opts out, incompatible with `background` and `previous_interaction_id` | interactions-overview (2026-10-09); …/docs/get-started (2026-10-05) | documented |
| Abuse monitoring | prompts and outputs kept 55 days for Prohibited Use Policy enforcement; whether `store` changes this | …/docs/usage-policies (2026-06-09) | documented; effect of `store` not documented |
| Image request | `response_format {type:"image", mime_type:"image/jpeg", aspect_ratio:"9:16", image_size:"1K"\|"2K"}` (uppercase K; 512 not supported for this model); 9:16 = 768×1376 (1K), 1536×2752 (2K) | image-generation (2026-10-09); interactions-api (2026-10-09) | documented |
| Thinking | `thinking_level` minimal / medium (default) / high; "cannot be disabled"; thinking tokens billed; interim thought images not charged; thinking tokens per image | image-generation (2026-10-09); …/docs/thinking (2026-10-09) | documented; tokens per image not documented |
| Reference images | up to 14; up to 4 characters kept consistent; ≤ 20 MB per inline request; 1,120 input tokens per image | image-generation (2026-10-09); …/docs/image-understanding (2026-09-23); Google Cloud model page (2026-10-10) | documented (per-image limit not documented for this API) |
| Response | image as base64 `data` in the last `image` block of a `model_output` step; blocked-content error codes (`safety`, `image_safety`, `prohibited_content`, …); whether a block arrives as an HTTP error or as `status:"failed"` + `errors[]` | interactions-api (2026-10-09); …/docs/api-errors (2026-09-20) | documented; delivery form not documented |
| Price | no free tier; input $1.50, text and thinking output $7.50, image output $30 per 1M tokens; 1K image = 1,120 tokens ($0.0336), 2K = 1,680 ($0.0504); paid data not used to improve products | …/docs/pricing (2026-10-09) | documented |
| Rate limits | per project (RPM, TPM, RPD, images per minute); spend limits per 10 minutes (Tier 1 $10); this model's RPM / IPM / RPD | …/docs/rate-limits (2026-10-09) | documented; per-model numbers not documented |
| Errors and retries | `{"error":{"code","message"}}`; retry 429, 408, 5xx with backoff, never 400/402/403 | api-errors (2026-09-20); …/docs/troubleshooting (2026-10-01) | documented |
| Terms | users 18+ and apps not directed at minors; only from available regions (the caller's location counts; EEA, Switzerland and UK only with paid services); SynthID watermark on every image | ai.google.dev/gemini-api/terms (effective 2026-03-23; page 2026-04-28); …/docs/available-regions (2026-04-28); image-generation (2026-10-09) | documented |
| Conflicts | `safety_settings` in the v1beta reference vs "not supported" in the overview (we never send it); `generateContent` image settings differ between guide and reference (not used); 4K token count (not used) | as above | conflict |

### 3b. Kling facts for the adapter (fetched 2026-10-11)

Official Kling pages only, read in the browser on 2026-10-11 (they carry no
page dates; the API update log's entries are dated). Nothing here is
test-verified: no real Kling call has been made. Only the callback
signature's documented test vector was recomputed locally (no call to Kling).

| Fact | Value | Source | Status |
|---|---|---|---|
| Host, auth | `https://api-singapore.klingai.com` (for servers outside China); new API: `Authorization: Bearer <API key>` only (update log, 06/17/2026); the key is shown once in the console | kling.ai/document-api/api/get-started/authentication; …/guides/get-started/quick-start; …/updates/api | documented; key format, length and prefix not documented |
| Create | `POST /omni-video/kling-3.0-omni`: `contents` (prompt ≤ 3,072 characters; `first_frame` as URL or base64 — jpg/png ≤ 50 MB, sides ≥ 300 px, aspect 1:2.5–2.5:1); `settings` `resolution` 720p/1080p/4k (default 720p), `duration` 3–15 (default 5), `audio` native/original/off (default off), `aspect_ratio` (default 16:9; required only without a first frame), `multi_shot` (default **true**); `options` `callback_url`, `external_task_id` (unique per account), `watermark_info` (default off); the task id is `data.id` | kling.ai/document-api/api/video/3-0-omni/video-omni | documented; `aspect_ratio` together with a first frame, a data-URI prefix, URL rules and when the frame is fetched not documented |
| Query | `GET /tasks?task_ids=` or `?external_task_ids=` (not both), `data` is a list; statuses submitted / processing / succeeded / failed; `outputs[]` video `url` (hotlink-protected, purged after 30 days) and `watermark_url`; `billing[]` (`charge_type` unit / cash, decimal `amount`, `currency`); `message` is free text; no cancel or delete endpoint | same | documented; the answer for an unknown id, batch size, order and lookup consistency not documented |
| Errors | `{code, message, request_id}`: 1000–1004 authentication (401); 1100–1102 account, arrears, package exhausted (**429**); 1103 access (403); 1200 / 1201 parameters; 1202 / 1203 method / resource; 1300 platform policy; 1301 content security; 1302 rate limit; 1303 concurrency over the package limit; 1304 IP allow-list; 5000 / 5001 / 5002 server error / maintenance / backlog timeout | …/get-started/error-codes; …/get-started/concurrency-rules | documented; the answer to a duplicate `external_task_id` not documented |
| Concurrency | per account, model version and package type, shared by all keys; a task holds a slot from submitted until done (failures included); over the limit → 1303; trial packs 5, 180-day packages 20 | …/concurrency-rules; kling.ai/dev/pricing | documented ("no QPS limits" vs 1302 / 1303 naming QPS: conflict, both handled) |
| Callbacks | sent on task status changes when `callback_url` is set; Standard Webhooks (`webhook-id`, `webhook-timestamp` ± 5 min, `webhook-signature` `v1,<base64>` list; HMAC-SHA256 over `id.timestamp.body` with the base64 key after `whsec_`); **no signature headers without a console secret**; a new shape (the task object: `id`, `external_id`, …) and a legacy one (`task_id`, `task_info.external_task_id`, status `succeed`); the documented test vector matches our check | …/get-started/callbacks | documented; which shape this endpoint sends, retries, ordering and source IPs not documented |
| Price | Omni 720p 0.8 units/s with native audio, 0.6 silent; 1 unit = $0.14 list ($0.126 on larger 180-day packs, $0.098 on trial packs: 30 days, ≤ 5 purchases); billed on the generated duration | kling.ai/document-api/pricing/base/video; kling.ai/dev/pricing; …/updates/api | documented; Omni 720p rounding and failed-task billing not documented |
| Output | "720p"; 24 fps stated only for reference-video input; native audio "matching the visuals"; typical generation 1–5 minutes | …/video-omni; …/get-started/kling-skills | container, codec, pixel size, frame rate, output aspect with a first frame and result hosts **not documented** |

## 4. Open assumptions and decisions needing PO approval

1. Credit amounts (D-4) and spending caps (D-5) — provisional defaults
   (still open after P1.4: `MEDIA_CREDIT_COSTS` 10 per image, 20 / 15 per
   second with / without sound; caps 8 / 40 per user, 20 / 200 global).
2. Kling commercial-use terms in writing before enabling it for users.
3. Default clip audio mode (native vs silent), settled by the P1.0 spike.
4. **Retention days** (proposed: unapproved candidates 30 days; approved
   references, first frames and selected takes 90 days). P1.4 built the
   mechanism (D-18) and left it **off**: nothing is deleted until the PO
   approves days and they are set (`MEDIA_RETENTION_*_DAYS`). Weigh with
   the days: an approved file deleted under the approved rule clears its
   approval, so the user has to approve (or generate) another one before
   the next keyframe or clip; the regeneration limit counts only kept files
   (D-18, P1.4 review), so a deleted file frees a paid generation.
5. Edit versions refused for shots (D10) — default applied.
6. Timings (lease 120 s, image call 120 s, video deadline 75 min,
   reconciliation horizon 24 h, charge deferral 10 min, save retries about an
   hour) — defaults applied; to be tuned after the paid spike.
9. Same-id resubmission after two lookup misses relies on provider behaviour
   that is **not documented** for Kling (duplicate `external_task_id`, lookup
   consistency). Before the Kling adapter (P1.3) enables it, the paid spike must
   verify both; otherwise an absent task fails and is refunded instead.
7. **The paid acceptance test** ($50 ceiling, two Kling trial packs at
   most) — separate approval. P1.4: the runbook
   (`docs/milestones/M11-paid-acceptance-runbook.md`, D-19) is ready and has
   not run; it includes the Kling spike (item 15) and Gemini's undocumented
   items, and Phase 1 isn't complete before it (spec §11).
8. Vercel Pro (per-minute cron) and Supabase Pro (Storage in production).
10. **18+ position:** Gemini's terms require users to be 18 or older and the
    app not to be directed at minors — the app needs a position (sign-up
    attestation, terms) before real users get media.
11. **Region restriction:** Google's services may be used only from
    available regions (the server's location counts; EEA, Switzerland and UK
    users only with paid services) — where functions run and whether end
    users must be restricted is a PO / legal decision.
12. **Paid Gemini key:** a key of a billing-enabled project (the model has no
    free tier), set in the Production scope only after the PO approves paid
    use, with a spend cap in Google's console; the first real calls are the
    separately approved paid acceptance test (none has been made).
13. Gemini defaults (D-11: 1K references, "minimal" thinking, the estimate
    allowances) are provisional until that test measures size, thinking
    tokens and cost.
14. **Kling terms in writing** (D-1, D-15): until then
    `KLING_COMMERCIAL_TERMS_CONFIRMED` stays unset and Kling clips are for
    video testers only (`media_access.video_tester`); who is a tester is an
    operator decision, set per row.
15. **The paid Kling spike** (separate approval; no Kling key exists until
    then) must close, before Kling is enabled even for testers: (1) the answer
    to a duplicate `external_task_id` (status, code, whether the existing id
    comes back); (2) lookup consistency — is a new task visible through
    `external_task_ids` at once, and what does an unknown id return (an empty
    `data`, or an error); (3) the output for a 9:16 first frame at 720p
    (container, codec, pixel size, fps), with and without `aspect_ratio:
    "9:16"`, and whether that key is accepted with a first frame; (4) the
    result URL host(s) — they become `KLING_RESULT_HOSTS` — whether a plain
    server-side GET downloads without a Referer, redirects, and the URL
    lifetime; (5) which callback shape this endpoint sends, how many per task
    and the retries on a non-2xx; (6) `billing[]` on succeeded and failed
    tasks (is a failed task charged? — if it is, `PROVIDER_FAILED` must
    count toward the failure budget before real users get clips, D-4) and
    the units charged for 5 s and 8 s;
    (7) whether a signed Supabase URL with a query string works as
    `first_frame.url`, and when Kling fetches it (ours live 1 hour); (8) the
    external id limits (ours is a 36-character lower-case UUID). Items 1–2
    decide whether Kling may ever set `supportsSameIdResubmit` (D-3).
16. P1.3 defaults to confirm (all provisional): the video-tester gate and the
    strict terms flag (D-15), the shot rules (D-16), the refresh kick and its
    limit (D-17), the local video simulator under the image simulator's
    amendment (D-1), clip validation without a pixel-size list (D-14), and
    showing shots only to users who may make clips.
17. Kling needs the Gemini image adapter too: keyframes are images, and media
    is available to users only with an image provider (a Kling key alone
    shows nothing).
18. **A hosted staging Supabase project for the paid test** (D-19): Kling
    fetches the clip's first frame from a signed Storage URL that must be
    public https; the local stack's are loopback http and are refused before
    anything is sent. The Free plan suffices; migrations applied; Auth
    allowing `http://localhost:3000/**`.
19. P1.4 defaults to confirm (all provisional): retention off with its two
    rules and bounds (D-18), the cost view (D-19), and the project
    overview's visibility — also for users whose access was withdrawn —
    with Cancel for never-sent jobs (D-20); from the P1.4 review: the caps
    checked before every image retry (D-5), an answer without an image
    counted as a refusal (D-11), the regeneration limit counting kept files
    and the cutoff margin (D-18), the adults-only prompt rule (D-21).
20. **Content policy for media, before real users** (the plan's [PO]
    default, D-21): adult AI-designed characters only and scenes with minor
    characters refused (Gemini's terms: 18+ users, apps not directed at
    minors; Kling §8.2.7), no real person's likeness without the
    rights-holder's consent (Kling §3.7, §8.3), and an in-app
    "AI-generated" label (Kling ToS §4.5). Today only the provisional
    prompt rule exists (D-21); nothing refuses a scene, labels a file or
    guides the profile form.
21. **Public copy before invited users get media in production:** the
    public pages say the product doesn't generate images or video
    (`lib/content/tools.ts`, the FAQ, the episodes showcase caption; pinned
    by `tests/seo-content.test.ts`). True while media is off everywhere;
    before `MEDIA_ENABLED=true` with invited users in production, the PO
    approves updated copy (and the test changes) or confirms that the
    invite-only beta wording stays acceptable.
22. **Kling as a processor in the privacy policy** (like Google, checklist
    §4.1): Kling AI Pte. Ltd. (Singapore) receives the prompt and the
    user's approved keyframe (fetched by Kling through a 1-hour signed URL),
    logs prompts and responses for 30 days (ToS §5.5, wording to re-read)
    and keeps results on its servers for 30 days.
23. **Visual bible looks (D-22; R-15 Phase 1, awaiting the PO's review):**
    confirm or change the provisional prices (`VISUAL_BIBLE_CREDIT_COSTS`
    10 / 3 / 10) once real output and token use are measured; the content
    rule for looks (minors skipped, the run refunded when nothing is
    drafted) as part of item 20; the proposed Chinese terms (造型, AI 建议,
    采用 — `docs/i18n-glossary.md`) and the Chinese copy marked
    `// PO-REVIEW`; the Phase 1 limitations listed in D-22.
24. **Locations (D-23; R-15 Phase 2, awaiting the PO's review):** confirm
    or change the provisional extraction price (10 credits,
    `VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS`) once real output is
    measured; the content rule for
    places as part of item 20 (and whether the model keeps owners' names in
    place names, to watch in the paid acceptance test); a story filled to 40
    locations during an extraction refusing the whole answer (refunded) or a
    partial apply instead; the limits (40 per story, 20 new per run); the
    proposed Chinese terms (提取场景, 对应, 基于旧版剧本, 沿用旧版剧本, 合并,
    移到, 不指定场景, 日景说明 / 夜景说明 — `docs/i18n-glossary.md`), the
    场次 rewording and the Chinese copy marked `// PO-REVIEW` (the ledger
    labels included: AI 提取场景, and the shared refund reworded to AI
    起草造型或提取场景未完成); the Phase 2 limitations listed in D-23.
25. **Location reference images (D-24; R-15 Phase 3, awaiting the PO's
    review):** the price (`MEDIA_CREDIT_COSTS.IMAGE`, 10, like a character's)
    with the other media prices (item 1); the place rule (no people at all)
    as part of item 20; daytime plates only; refusing to merge or remove a
    location that has images; the Chinese copy marked `// PO-REVIEW` (the
    ledger label 场景参考图 included); the Phase 3 limitations listed in D-24.
26. **A shot's location (D-25; R-15 Phase 4, awaiting the PO's review):**
    four reference images per keyframe (to confirm in the paid acceptance
    test); the time-of-day notes rule; keyframes not stale-marked; the
    Chinese copy (场景 for the shot's location); the Phase 4 limitations
    listed in D-25.

Still open after P1.4 (summary): retention days (item 4); the 18+ position
(10); the region restriction (11); Kling's written commercial terms (2, 14);
the paid acceptance test and its staging project (7, 15, 18); the
provisional credit prices and caps (1) and the P1.2–P1.4 defaults (13, 16,
19); the default clip audio mode (3); Vercel Pro and Supabase Pro (8); the
content policy (20); the public copy (21); the processors in the privacy
policy (22, with Google's in the checklist §4.1). Added by R-15 Phase 1: the
visual bible's prices, content rule and terms (23). Added by R-15 Phase 2:
the locations' price, content rule, cap behaviour, limits and terms (24).
Added by R-15 Phase 3: the location images' price, place rule and rules (25).
Added by R-15 Phase 4: a shot's location and four reference images (26).
