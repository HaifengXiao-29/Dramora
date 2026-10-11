# M11 Phase 1 — Technical Decision Record

Status: accepted for P1.1 (2026-10-10); amended for P1.2 (2026-10-11): D-1
(local image simulator), new D-11 (Gemini image adapter), D-12 (invite-only
access) and D-13 (character profiles and approval); amended for P1.3
(2026-10-11, the lead's defaults — **provisional** until the PO confirms them):
D-1 (the Kling gates; the local video simulator), D-3 (no same-id resubmit
for a provider that can't take it), new D-14 (Kling video adapter), D-15
(video testers and the commercial-terms flag), D-16 (shots, keyframes and
takes) and D-17 (local progress without a cron). Scope:
`docs/milestones/M11-media-phase-1.md`.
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
  succeeds with a `simulated:` result URL that only its own `downloadResult`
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
- Request: the prompt as the first input block, then up to 3 reference images
  (PNG/JPEG, ≤ 7 MB each — a design limit; ≤ 20 MB per request);
  `response_format {type: "image", mime_type: "image/jpeg", aspect_ratio:
  "9:16", image_size}`; `generation_config {thinking_level}`.
- Response: the last image block of the `model_output` steps (thought images
  ignored), strict base64, the body read with a byte cap; the worker validates
  the file (signature, type, exact 9:16 size). Blocked content is recognised
  both as an HTTP error code and as a 200 with `status: "failed"` and a blocked
  `errors[]` code (→ REFUSED); account problems (key, billing, quota, model
  access) → a bounded retry plus a `media.provider_alert` log. No retries in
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
  everyone while media is off — has no media UI: no images, status or
  Cancel. Refunds still happen (worker, sweep), files stay reachable by
  direct URL, a revoked user's jobs keep running, and with media off queued
  (charged) jobs wait until it is back on; operators can cancel never-sent
  jobs with SQL for the sweep to refund (`docs/PRODUCTION_CHECKLIST.md`).
  Showing such users a read-only list with Cancel would be a PO decision.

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
  throws, so it never counts as a miss. `succeeded` takes the first video
  output's https `url` (never `watermark_url`; the worker measures the file);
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
  limiter failing open is acceptable (leases make extra runs harmless). It
  changes nothing itself and never throws. Production keeps the per-minute
  cron; the story page's reference polling doesn't kick the worker.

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
    tasks (is a failed task charged?) and the units charged for 5 s and 8 s;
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
