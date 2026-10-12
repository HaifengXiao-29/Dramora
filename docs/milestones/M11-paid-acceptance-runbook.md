# M11 Phase 1 — Paid acceptance runbook (real Gemini images, real Kling clips)

Status: **ready, not run.** This test makes real, paid provider calls. It runs
only after the Product Owner's separate, explicit approval (decision record
§4 items 7, 12 and 15; spec "Authorization": "Do not make paid provider API
calls or purchase Kling credits without my separate explicit approval").
Nothing in the repository makes a paid call by itself: no key is set
anywhere, and every automated test uses fakes.

It closes the spec's §11 acceptance ("Do not declare Phase 1 complete based
only on fake-provider tests"), the Kling gaps of decision record §4 item 15
(kling-spec §8) and Gemini's NOT DOCUMENTED list (decision record §3a), and
turns the provider-facts tables (§3, §3a, §3b) from *documented* into
*test-verified* where the test answers them.

Roles: **PO** = Product Owner (accounts, purchases, keys, approvals);
**lead** = the implementation lead (setup, SQL, running the steps,
reconciliation, the record). The lead never sees a key.

---

## 1. Budget (the approved $50 cash ceiling)

Prices (decision record §3a / §3b, documented, read 2026-10-09…11):

| Item | Price | Source |
|---|---|---|
| Gemini `gemini-nano-banana-2.1` | input $1.50 / 1M tokens; image output $30 / 1M (1K image = 1,120 tokens = $0.0336); text and thinking output $7.50 / 1M; a reference image = 1,120 input tokens = $0.00168 | §3a |
| Gemini app estimate (D-11) | 1.5 × (2,000 + 1,120 × refs) + 30 × 1,120 + 7.5 × 4,000 µ$ = **66,600 µ$** with no reference, **68,280 µ$** with one | `estimateUsdMicros` |
| Kling 3.0 Omni 720p | 0.8 units/s with native audio, 0.6 units/s silent | §3b |
| Kling trial pack | **$9.80 / 100 units** ($0.098 / unit), 30 days, 5 concurrent tasks, at most 5 purchases, "30 % off 1st buy" (so a second pack may cost the undiscounted **$14.00**) | §3b |
| What the app records for Kling | units × $0.14 (the list price) — conservative against the caps; for trial units the real cash value is units × $0.098 | D-14 |

Plan per step (§4–§7). "App USD" is what the app reserves and records
(estimate, or actual at the list price):

| Step | Gemini images | Kling units | App USD | Credits charged → refunded |
|---|---|---|---|---|
| T0.2 scene-only keyframe | 1 | — | 0.066600 | 10 |
| T0.3 clip V1, 5 s, sound on | — | 0.8 × 5 = 4.0 | 4.0 × 0.14 = 0.560000 | 100 |
| T0.4 lookups (queries are free) | — | 0 | — | — |
| T0.5 duplicate-id probe (direct call, 3 s silent) | — | 0 if refused, else 0.6 × 3 = 1.8 | not recorded by the app | — |
| T0.6 clip V2, 5 s, sound off | — | 0.6 × 5 = 3.0 | 0.420000 | 75 |
| T1 references: 3 characters × 3 + 1 regeneration | 10 | — | 10 × 0.0666 = 0.666000 | 100 |
| T2 keyframes (one reference each) | 3 | — | 3 × 0.06828 = 0.204840 | 30 |
| T2 clips: 3 × 5 s sound on | — | 3 × 4.0 = 12.0 | 1.680000 | 300 |
| T2 one regenerated clip, 5 s sound on | — | 4.0 | 0.560000 | 100 |
| T2 one clip cancelled before it was sent | — | 0 | 0 (released) | 100 → 100 refunded |
| T3 acceptance clip, 8 s sound on | — | 0.8 × 8 = 6.4 | 0.896000 | 160 |
| **Total** | **14** | **29.4 + 1.8 = 31.2** | **5.053440** | **975 charged, 100 refunded, 875 net** |

Cash:

- Kling: trial pack 1, **$9.80**. 31.2 of its 100 units are used (cash value
  31.2 × $0.098 = $3.06); the rest expires after 30 days.
- Gemini, pay as you go: planned at the app's estimate, 1 × 0.0666 + 10 ×
  0.0666 + 3 × 0.06828 = **$0.94** (the image tokens alone are 14 × $0.0336
  = $0.47; the rest is the estimate's allowance for prompt and thinking
  tokens). An estimate, not a maximum: the actual prompt and thinking
  tokens may exceed the allowances (2,000 / 4,000 per call) — this test
  measures them, and stop rule 10 stops it at $2.
- **Planned cash: $9.80 + $0.94 = $10.74.**
- Allowed contingency, inside the ceiling: trial pack 2 (≤ $14.00) only if
  pack 1 runs out — which needs 68.8 more units than planned and trips the
  stop rules (§8) long before; on the Gemini side the operator stops at the
  $5.00 budget alert (a Google budget only alerts, it doesn't stop spend).
  **Worst case if the operator stops at the $5 alert: $9.80 + $14.00 +
  $5.00 = $28.80.** What the setup itself enforces, even if nobody stops:
  Kling ≤ the packs bought (no cash balance or automatic top-up: an
  exhausted pack answers 1102), so ≤ $23.80 for two; Gemini ≤ the app's
  **$12 monthly global cap** (§3.1) on recorded cost — every image call,
  retries included, is checked against the caps before it is made — plus
  what calls in flight cost above their estimate: **about $9.80 + $14.00 +
  $12.00 ≈ $36 ≤ $50.** The remaining ceiling is never spent without a new
  PO approval, and a third trial pack is never bought.

App-side caps for the test (USD, the app's own estimates; set in §3.1):
user and global **$6 per UTC day, $12 per month**. The plan is $5.05 in
total; the busiest planned day (T2: 0.20484 + 1.68 + 0.56 = $2.44) fits a
day's cap twice over, and $12 a month bounds the app's whole test at about
2.4 × the plan.

Credits for the test account: the 100 signup credits pay for the story and
the episode script (15 + 20 + 10 = 45 credits, `CREDIT_COSTS`); the media
steps charge 975 (`MEDIA_CREDIT_COSTS`, provisional: 10 per image, 20 / 15
per second with / without sound), so the lead grants 1,100 test credits
(§3.3).

---

## 2. Prerequisites (PO)

- [ ] **P1 Approval.** The PO approves this runbook and its $50 ceiling —
      the whole sequence, or each tier (T0, T1, T2, T3) separately. Record the
      approval (date, wording) in the decision record.
- [ ] **P2 A staging Supabase project** (a second hosted project; checklist
      §11 already lists one): Kling fetches the clip's first frame from a
      signed Storage URL, which must be **public https**. The local stack's
      signed URLs are `http://127.0.0.1:54321/…`: the Kling adapter refuses a
      non-https first frame before sending anything (the clip fails
      `PROVIDER_REJECTED`, refunded). So the whole test runs with `npm run
      dev` on the lead's machine **against the staging project** (its signed
      URLs are `https://<ref>.supabase.co/storage/v1/object/sign/…`). The
      Free plan is enough: Storage is included, and 720p clips of 5–8 s are
      expected far below its 50 MB upload limit (§9 Q7 shows the sizes).
      Auth → URL configuration must allow `http://localhost:3000/**`. No
      deployment may run the media worker against this project during the
      test (deployments keep `MEDIA_ENABLED` off, so the media cron skips).
      Exposing the local stack through a tunnel instead is not part of this
      plan.
- [ ] **P3 Google (Gemini).** In Google AI Studio, create the key in a
      **dedicated** Google Cloud project with **billing enabled** (the model
      has no free tier). Restrict the key to the Generative Language API. In
      Cloud Billing, set a **budget of $5** with alerts at 50 %, 90 % and
      100 % (budgets alert, they don't stop spend; the app's caps and the
      §8 stop rules do). Note the project's usage tier (Tier 1 allows $10 per
      10 minutes).
- [ ] **P4 Kling.** A Kling developer account (Kling AI Pte. Ltd.,
      Singapore) at the API console; create an **API key** (shown once);
      optionally create a **webhook secret** (Basic Settings → Webhook) —
      this local test doesn't use callbacks (§4, item 5); buy **trial pack 1
      ($9.80, 100 units)**. Keep no cash balance or automatic top-up on the
      account, so nothing can bill beyond the prepaid units (an exhausted
      pack answers 1102 and the app refunds). Don't set an IP allow-list, or
      allow the lead machine's address.
- [ ] **P5 Keys only in `.env.local`.** The PO types `GEMINI_API_KEY` and
      `KLING_API_KEY` (and `KLING_WEBHOOK_SECRET`, if created) into the lead
      machine's `.env.local` — never into chat, a ticket, git, Vercel or a
      shell command line. `.env.local` is git-ignored (`.env*` in
      `.gitignore`). The lead never prints the file (`grep -c '^GEMINI_API_KEY=.'
      .env.local` only counts).
- [ ] **P6 A story to work on.** A story whose current version has a
      generated bible with at least three characters, and one generated
      episode script with at least three scenes, owned by the PO's test
      account on staging. Making them uses the text tools (Anthropic, outside
      this budget — a few cents — and only with a key the PO has approved for
      staging), or reuse such a story if staging already has one.
- [ ] **P7 A test account.** The PO signs up on the staging app
      (`http://localhost:3000` against staging) and confirms the email. Its
      email is used only to look up its id in §3.3.
- [ ] **P8 Location.** Gemini may be called only from Google's available
      regions, and the caller's location counts (checklist §4.1; decision
      record §4 item 11): the lead's machine **and its network egress** (no
      VPN or proxy elsewhere) must be in a country listed at
      ai.google.dev/gemini-api/docs/available-regions. In the EEA, the UK or
      Switzerland the billing-enabled project (P3) is what makes it a paid
      service, as the terms require there. Record the country used in §10.

---

## 3. Lead setup

### 3.1 `.env.local` (staging, the dev server)

Keep the local-stack file: `cp .env.local .env.local.localstack` (also
git-ignored). Then, next to the staging project's Supabase values
(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`) and the PO's provider keys (P5):

```bash
# localhost: no callback_url is sent (polling only)
NEXT_PUBLIC_APP_URL=http://localhost:3000
MEDIA_ENABLED=true
MEDIA_SPEND_USER_DAILY_USD=6
MEDIA_SPEND_USER_MONTHLY_USD=12
MEDIA_SPEND_GLOBAL_DAILY_USD=6
MEDIA_SPEND_GLOBAL_MONTHLY_USD=12
# a placeholder host that matches nothing; replaced in T0.3
KLING_RESULT_HOSTS=pending-discovery.invalid
# one clip at a time (T2's cancel-before-send check needs it)
KLING_CONCURRENCY=1
# manual worker / sweep ticks (§3.4): at least 16 characters, e.g. openssl rand -hex 32
CRON_SECRET=
# all of these stay empty: no simulator (it never runs against staging anyway),
# clips for video testers only, no retention, no integration suite against staging
MEDIA_DEV_SIMULATED=
KLING_COMMERCIAL_TERMS_CONFIRMED=
MEDIA_RETENTION_UNAPPROVED_DAYS=
MEDIA_RETENTION_APPROVED_DAYS=
ALLOW_REMOTE_INTEGRATION=
```

Why the placeholder host: no Kling result host is documented, and without a
non-empty `KLING_RESULT_HOSTS` the Kling adapter isn't wired at all. The
placeholder wires it; the real host is read in T0.3 before the first
download, so no clip is lost.

### 3.2 The staging database

- Migrations applied to staging up to `20261011182658_media_story_in_flight_replay.sql`
  (checklist §2.2: `supabase link` with the database password typed at the
  prompt, then `supabase db push`). Check in the staging SQL editor:
  `select max(version) from supabase_migrations.schema_migrations;` →
  `20261011182658` or later (the app writes the job status `completed`,
  which schemas before `20261011173042` refuse, and the per-story limit of
  2 jobs in progress — review item R-3 — is the database's), and Storage →
  Buckets lists `media` (private).

### 3.3 The test account: invitation, video tester, test credits

In the staging SQL editor (never put an email in `granted_by` or a log):

```sql
select id from auth.users where email = '<the PO test account email>';   -- note the uuid

insert into public.media_access (user_id, granted_by, video_tester)
values ('<uuid>', 'paid-acceptance-2026-10', true)
on conflict (user_id) do update set video_tester = true;

-- Test credits through the credit function (one ledger entry, a deterministic reference: re-running grants nothing).
select * from public.grant_credits('<uuid>', 1100, 'admin_grant', 'paid-acceptance:<uuid>', 'Paid acceptance test credits');
```

### 3.4 Running and watching

- Start: `npm run dev 2>&1 | tee -a /tmp/dramora-paid-test.log` (the log
  stays on the machine and is deleted in §11; it can hold Next.js stack
  traces).
- `config.status` (first log line) must show `media.enabled: true`,
  `media.imageProvider: "gemini"`, `media.videoProvider: "kling"`,
  `media.klingTermsConfirmed: false`, `media.retention.enabled: false` —
  and never `"simulated"`.
- No cron runs locally. The start actions kick the worker after their
  response, the episode page's polling kicks it while a job runs
  (`refreshMediaAction`, at most 4 times a minute), and a manual tick runs it
  at any time (the secret is read from the file, never typed):

  ```bash
  node --env-file=.env.local --input-type=module -e '
  const r = await fetch("http://localhost:3000/api/cron/media", { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  console.log(r.status, await r.text());'
  # the maintenance sweep (pending refunds, stale claims, tombstones): the same with /api/cron/maintenance
  ```

- Provider call facts come from the `media.provider_call` lines (statuses,
  integer codes, request ids, token and unit counts, cost — never a URL or
  response text):

  ```bash
  grep '"event":"media.provider_call"' /tmp/dramora-paid-test.log | node -e '
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const e = JSON.parse(line);
    console.log([e.time, e.provider, e.operation ?? "generate", e.outcome, e.httpStatus, e.errorCode ?? "", e.taskStatus ?? "",
      e.inputTokens ?? "", e.imageTokens ?? "", e.thoughtTokens ?? "", e.units ?? "", e.costUsdMicros ?? "", e.durationMs].join("\t"));
  });'
  ```

- After every tier, run the reconciliation queries (§9) with `<test start>`
  = the UTC time the tier began.

Kling task facts that the app never logs (result hosts, `billing[]`) are read
directly from Kling with the task id from `ops_media_job_costs`, printing
**host names only, never a URL** (the key is read from the file):

```bash
# K1 — a task's status, output hosts, durations and billing
node --env-file=.env.local --input-type=module -e '
const [taskId] = process.argv.slice(1);
const r = await fetch(`https://api-singapore.klingai.com/tasks?task_ids=${encodeURIComponent(taskId)}`,
  { headers: { Authorization: `Bearer ${process.env.KLING_API_KEY}` }, redirect: "error" });
const body = await r.json();
const task = Array.isArray(body.data) ? body.data[0] : undefined;
const host = (u) => { try { return new URL(u).hostname; } catch { return null; } };
console.log(JSON.stringify({ http: r.status, code: body.code, requestId: body.request_id, status: task?.status,
  externalId: task?.external_id,
  outputs: (task?.outputs ?? []).map((o) => ({ type: o.type, duration: o.duration, urlHost: host(o.url), watermarkHost: host(o.watermark_url) })),
  billing: task?.billing ?? null }, null, 2));' '<provider_task_id>'
```

```bash
# K2 — a lookup by external id (our job id), and one for an id that exists nowhere
node --env-file=.env.local --input-type=module -e '
const look = async (id) => {
  const r = await fetch(`https://api-singapore.klingai.com/tasks?external_task_ids=${encodeURIComponent(id)}`,
    { headers: { Authorization: `Bearer ${process.env.KLING_API_KEY}` }, redirect: "error" });
  const body = await r.json().catch(() => null);
  return { http: r.status, code: body?.code, tasks: Array.isArray(body?.data) ? body.data.length : null,
    statuses: Array.isArray(body?.data) ? body.data.map((t) => t.status) : null };
};
console.log(JSON.stringify({ job: await look(process.argv[1]), unknown: await look(crypto.randomUUID()) }));' '<job id>'
```

```bash
# K3 — download the result without a Referer (redirect reported as a host only) and keep it for ffprobe
node --env-file=.env.local --input-type=module -e '
import { writeFileSync } from "node:fs";
const [taskId, out] = process.argv.slice(1);
const q = await fetch(`https://api-singapore.klingai.com/tasks?task_ids=${encodeURIComponent(taskId)}`,
  { headers: { Authorization: `Bearer ${process.env.KLING_API_KEY}` }, redirect: "error" });
const url = (await q.json()).data?.[0]?.outputs?.find((o) => o.type === "video")?.url;
if (!url) { console.log("no video url yet"); process.exit(1); }
const res = await fetch(url, { redirect: "manual" });
const location = res.headers.get("location");
console.log(JSON.stringify({ status: res.status, redirectHost: location ? new URL(location, url).hostname : null,
  type: res.headers.get("content-type"), bytes: res.headers.get("content-length") }));
if (res.ok) writeFileSync(out, Buffer.from(await res.arrayBuffer()));' '<provider_task_id>' /tmp/dramora-kling-<step>.mp4
# optional (brew install ffmpeg): frame rate, profile and the audio track
ffprobe -v error -show_entries stream=codec_type,codec_name,profile,width,height,r_frame_rate,duration -of json /tmp/dramora-kling-<step>.mp4
```

---

## 4. T0 — spike checks (Kling §4 item 15 / kling-spec §8; Gemini's NOT DOCUMENTED list)

Planned: 1 Gemini image, 7.0 units (+ 1.8 if the duplicate probe creates a
task). Start time: ________ UTC.

- **T0.1 Configuration (free).** §3.4's `config.status` values; the story
  and episode pages show "Character references" and "Video shots" for the
  test account (and nothing for a second, uninvited account).
- **T0.2 Scene-only keyframe (1 image, est. $0.0666, 10 credits).** On the
  episode page, add a shot **without characters** (no faces yet), sound on,
  5 s; generate its keyframe; approve it. Record from the asset row (§9 Q7)
  and the `media.provider_call` line: the MIME type (`image/jpeg` asked
  for), 768×1376, `inputTokens`, `imageTokens`, `thoughtTokens` (thinking
  tokens per image at "minimal": not documented), `costUsdMicros` vs the
  66,600 µ$ estimate, `durationMs`, and that the image arrived inline (a
  stored file = inline `data`; a `uri`-only image block can't be decoded:
  `PROVIDER_UNAVAILABLE` after the retries, refunded). An answer with no
  image block at all (text only) ends `REFUSED` after one call (counted).
- **T0.3 Clip V1 and the result host (4.0 units, app $0.56, 100 credits).**
  Generate the clip from the approved keyframe. As soon as the page says
  "Rendering at the provider" (`provider_processing`; §9 Q1 shows the
  `provider_task_id`), **stop the dev server** (Ctrl-C) — no worker runs
  now. Run K2 with the job id right away (lookup consistency, item 2), then
  K1 every minute until Kling says `status: "succeeded"` (Kling's own
  status; our job ends `completed` once the worker stores the clip). Put
  the `urlHost` value(s) into `KLING_RESULT_HOSTS` (comma-separated,
  exactly as printed; the `watermarkHost` is never downloaded and stays
  out). Our own logs and ops
  views never carry a result URL or host (`media.result_url_refused` logs
  only the job id and a reason): the host comes from K1, or from the task's
  details in the Kling console (copy the host name only, never the link —
  it is a hotlink-protected download URL). Run K3 (item 4) and,
  optionally, ffprobe (item 3). Restart `npm run dev`, open the episode page:
  the worker resumes the job (its lease expired), downloads the clip from
  the allowed host, validates and stores it — **one** Kling task (Kling
  console). If the worker saw Kling's `succeeded` before the hosts were
  set, the job ends `PROVIDER_FAILED` (`media.result_url_refused`),
  refunded — record it, keep the clip's facts from K1/K3, and continue
  (the plan's 4.0 units are spent either way).
- **T0.4 Lookups (free).** K2 again for V1's job id (one task) and the
  unknown id (record: an empty `data`, or which code).
- **T0.5 Duplicate external id (0 or 1.8 units).** One direct create that
  reuses V1's job id as `external_task_id`, 3 s, sound off, with a fresh
  10-minute signed URL of V1's first frame — prints only the HTTP status,
  Kling's integer code, the request id and a task id if one was created:

  ```bash
  node --env-file=.env.local --input-type=module -e '
  import { createClient } from "@supabase/supabase-js";
  const [jobId] = process.argv.slice(1);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data: job, error } = await admin.from("media_jobs").select("input").eq("id", jobId).single();
  if (error) throw error;
  const signed = await admin.storage.from("media").createSignedUrl(job.input.keyframe.path, 600);
  if (signed.error) throw signed.error;
  const body = { contents: [{ type: "prompt", text: job.input.prompt }, { type: "first_frame", url: signed.data.signedUrl }],
    settings: { resolution: "720p", duration: 3, audio: "off", multi_shot: false, aspect_ratio: "9:16" },
    options: { external_task_id: jobId, watermark_info: { enabled: false } } };
  const r = await fetch("https://api-singapore.klingai.com/omni-video/kling-3.0-omni", { method: "POST",
    headers: { Authorization: `Bearer ${process.env.KLING_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body), redirect: "error" });
  const answer = await r.json().catch(() => null);
  console.log(JSON.stringify({ http: r.status, code: answer?.code ?? null, requestId: answer?.request_id ?? null,
    taskId: answer?.data?.id ?? null }));' '<V1 job id>'
  ```

  A refusal (record status and code; whether V1's task id comes back) is
  the hoped-for answer. A new task id means Kling **accepts** a duplicate
  external id: Kling must stay `supportsSameIdResubmit: false` (decision
  record D-3) — read it with K1 for its `billing[]`.
- **T0.6 Clip V2, sound off (3.0 units, app $0.42, 75 credits).** Edit the
  shot to sound off (a new revision), generate. It must succeed and be
  stored (validated as portrait 9:16 within 1 %, 5 s ± 1 s); record its
  size, codec and `has_audio` (§9 Q7) and, with K1, its `billing[]` units.
- **Stop here** if V1 or V2 was refused with code 1201 (`aspect_ratio`
  together with `first_frame`), came back other than portrait 9:16, or failed
  validation (`INVALID_OUTPUT`): the adapter or the validation needs a code
  change first (decision record D-14) — stop rule 12.

What T0 answers:

| Gap | Answered by | Record |
|---|---|---|
| Kling 1. duplicate `external_task_id` | T0.5 | HTTP status, code, whether the old id comes back, billing if accepted |
| Kling 2. lookup consistency; unknown id | T0.3 (K2 seconds after the submit), T0.4 | tasks found right after the create; the unknown id's answer |
| Kling 3. output for a 9:16 first frame at 720p | T0.3, T0.6 (asset rows, K3 + ffprobe) | container, codec / profile, pixel size, fps, audio; `aspect_ratio` accepted with `first_frame` |
| Kling 4. result hosts, plain GET, redirects, lifetime | T0.3 (K1, K3); K3 again after 24 h | the host(s) → `KLING_RESULT_HOSTS`; status without a Referer; redirect hosts; still fetchable after N hours |
| Kling 5. callback shape, count, retries | not here: needs a public https app URL (a deployment) | "not tested (polling only)" |
| Kling 6. `billing[]` on succeeded / failed tasks; units for 5 s and 8 s | K1 on every task (T0, T2, T3) | units for 5 s / 8 s, sound on / off; a failed task's billing if one fails — if a failed task is charged, failed clips must count toward the failure budget before real users (decision record D-4) |
| Kling 7. a signed Supabase URL with a query string as `first_frame.url`; when Kling fetches it | T0.3 succeeding; staging Storage logs (the object GET's time vs `submitted_at`) | accepted yes / no; fetch delay |
| Kling 8. external id limits | T0.3 (a 36-character lower-case UUID accepted) | accepted yes / no |
| Gemini: output MIME, `delivery` default, thinking tokens per image, latency | T0.2, T1 (asset rows, `media.provider_call`) | MIME, inline / uri, tokens, `durationMs` |
| Gemini: a block as an HTTP error or as `status: "failed"` | only if a refusal happens (never provoked) | the HTTP status and code from `media.provider_call` |
| Gemini: rate limits, the region error, `store: false` and abuse logs, per-image size limit | not tested | "not documented, not tested" |

## 5. T1 — character references (Gemini; 10 images, est. $0.666, 100 credits)

Start time: ________ UTC. On the story page (the test account):

1. Save a visual profile for three characters (appearance, wardrobe,
   consistent traits; fictional adults only — never a real person's
   likeness, never a minor; the prompts say so too, decision record D-21).
2. Generate three references per character, at most two running at a time
   (the in-flight limit): 9 images, 90 credits.
3. Approve one per character; "Use this instead" on another candidate of one
   character; clear and re-approve one (all free).
4. Regenerate once for one character (its 4th; 10 credits).
5. Check each stored image (§9 Q7): JPEG, 768×1376; the page shows them
   only to the owner (open one asset URL in a private window: 404).

## 6. T2 — shots, keyframes and clips (3 images est. $0.205; 16.0 units, app $2.24; 530 credits, 100 refunded)

Start time: ________ UTC. On the episode page:

1. Add three shots with one approved character each (scene 1–3), 5 s, sound
   on; generate and approve their keyframes (3 images, 30 credits; each
   reads one approved reference: est. 68,280 µ$).
2. Generate clip A. While it renders, **refresh** the page: the status
   stays "Rendering at the provider", nothing restarts (one task in the
   Kling console). Wait until A is stored.
3. **Worker restart:** generate clip B; when it is at the provider, stop the
   dev server for 3 minutes (longer than the 120 s lease), start it again
   and open the page: the clip continues from its stored task id and
   finishes — still one task, one charge (§9 Q1: one `provider_task_id`,
   `attempts` 0 — a submit that got its task id resets it, and a stored
   clip leaves it at 0; a value above 0 means saves were retried — and Q8
   empty).
4. **Cancel before it is sent:** with `KLING_CONCURRENCY=1` and clip B still
   rendering, start clip C: the page says "Waiting for a free generation
   slot" (queued, never sent). Cancel it: cancelled, 100 credits refunded,
   spend released, nothing at Kling. (If B finished first, start C while
   another clip renders.) Then generate clip C again (it counts as the third
   clip).
5. **Regenerate** clip A once (a new job, 100 credits); keep both takes
   ready; select one as the take, play it (byte ranges), download it.
6. K1 for each task: `billing[]` units (expected 4.0 each).

## 7. T3 — acceptance (6.4 units, app $0.896, 160 credits)

Start time: ________ UTC.

1. Edit one shot to 8 s, sound on (a new revision), generate the clip and
   **kill the dev server within a second or two** of clicking Generate
   (`pkill -9 -f "next dev"`). Wait 3 minutes, start it again, open the
   page. Record which path the job took — each is correct:
   - the submit reached Kling but its answer wasn't stored (`running`
     without a task id → `reconciling`): found by job id and adopted, **no
     second submit**, then stored;
   - the task id was stored (at the provider): polled on and stored;
   - the server died before the submit left (no task at Kling): two lookups
     a minute apart find nothing → `EXPIRED`, refunded, never resubmitted
     (Kling can't take the same id again) — then generate the 8 s clip once
     more (another 6.4 units; still inside the stop rules).

   Every path ends with at most **one** Kling task per job (console, K2) and
   one charge (§9 Q3 empty). If the console shows a task for a job that
   ended `EXPIRED` (the lookups missed a task that exists: Kling item 2),
   Kling bills it while the user is refunded and, without callbacks, its
   result is never delivered — record it as the answer to item 2 and don't
   repeat the kill.
2. K1: units for 8 s (expected 6.4).
3. The spec's §11 list, with evidence:

| §11 criterion | Evidence |
|---|---|
| Select an episode and its exact script version | T2 shots pinned to the version (`media_shots.episode_version_id`) |
| References generated and explicitly approved | T1 |
| A real image-to-video provider integrated | T0.3, T0.6, T2, T3 (Kling 3.0 Omni with `first_frame`) |
| A clip generated from an image and previewed by its owner | T2.5 (play, download; 404 for anyone else) |
| Asynchronous; survives refreshes and recoverable worker interruptions | T2.2, T2.3, T3.1 |
| Credits charged and refunded through the credit service | §9 Q2 / Q3 (ledger rows `media_job:{id}`) |
| No duplicate jobs or refunds | §9 Q3 empty, Q8 empty; one task per job in the console |
| Failures and costs observable | §9 Q2, Q5, Q6; console reconciliation within 10 % |
| Automated tests cover billing, retry and access paths | the suites (README → Media generation → Tests) |
| Required checks pass; documentation | the P1.4 completion gates; this runbook |

## 8. Stop rules

Stop the test (Ctrl-C the dev server; start nothing new) and report to the
PO when any of these happens. Jobs already at Kling finish on their own
(Kling has no cancel): restart the server later only to let them settle.

1. A step's provider usage above 120 % of its plan (a 5 s clip with sound
   billed over 4.8 units, an 8 s over 7.68; a Gemini image over $0.08).
2. A charge in a provider console the app didn't record, or the app's
   recorded cost and the console disagreeing by more than 10 % for a tier.
3. Two content refusals (`REFUSED`) in a row on harmless prompts.
4. Two off-spec outputs (`INVALID_OUTPUT`), or one from Kling.
5. Any sign of a duplicate task: two tasks for one job id (console, K2), or
   more Kling tasks than clip jobs with a `submitted_at` (§9 Q1) — the
   deliberate T0.5 probe aside.
6. A key, a signed URL, a result URL or user text in a log line or a view:
   `grep -nE 'AIza[0-9A-Za-z_-]{30,}|whsec_[A-Za-z0-9+/=]{10,}|Bearer [A-Za-z0-9._-]{10,}|/object/sign/|[?&](token|X-Amz-Signature|Signature|sig)=' /tmp/dramora-paid-test.log`
   must print nothing, and neither must `grep -c '<each result host>'`.
7. A face refusal by Kling (a decision point: not retried).
8. §9 Q3 returns a row, or a refund stays pending more than 15 minutes
   after a manual maintenance tick.
9. A `media.provider_alert` line (an account problem: key, billing, units,
   access, policy) — fix it in the console; never retry around it.
10. Spend off plan: more than 40 Kling units used before T3 (the plan:
    24.8, 1.6 ×), or Gemini actual above $2 (the plan's estimate: $0.94,
    2.1 ×).
11. `ops_media_stalled` not empty for 30 minutes while the server runs, or a
    clip reconciling for longer than 75 minutes.
12. Anything that needs a code change (adapter, validation, limits): never
    patched during the paid test — it goes through the normal milestone
    process and a new approval.

## 9. Reconciliation SQL (staging SQL editor; `<test start>` in UTC)

```sql
-- Q1 per job: credits from the ledger, provider cost, the task id for the console
select job_id, kind, provider, status, error_code, provider_task_id, attempts, clip_seconds, clip_audio, reference_images,
       price_credits, credits_charged, credits_refunded, refund_recorded,
       estimate_usd_micros, actual_usd_micros,
       case when provider = 'kling' then round(actual_usd_micros / 140000.0, 3) end as kling_units,
       spend_reserved_micros, spend_actual_micros, spend_released, created_at, submitted_at, completed_at
  from ops_media_job_costs
 where created_at >= '<test start>'
 order by created_at;

-- Q2 charges vs refunds vs provider USD, per kind and provider
select kind, provider, count(*) as jobs,
       count(*) filter (where status = 'completed') as completed,
       count(*) filter (where status in ('failed', 'cancelled')) as failed_or_cancelled,
       sum(credits_charged) as credits_charged, sum(credits_refunded) as credits_refunded,
       sum(credits_charged) - sum(credits_refunded) as credits_net,
       sum(estimate_usd_micros) / 1e6 as estimate_usd, sum(actual_usd_micros) / 1e6 as actual_usd,
       sum(case when provider = 'kling' then actual_usd_micros end) / 140000.0 as kling_units
  from ops_media_job_costs
 where created_at >= '<test start>'
 group by kind, provider order by kind, provider;

-- Q3 ledger invariants: must return no rows
select job_id, status, price_credits, credits_charged, credits_refunded, refund_recorded
  from ops_media_job_costs
 where created_at >= '<test start>'
   and (credits_charged not in (0, price_credits)                       -- one charge, of the priced amount
        or credits_refunded not in (0, credits_charged)                 -- at most one refund, of the whole charge
        or (status = 'completed' and (credits_charged <> price_credits or credits_refunded <> 0))
        or (status not in ('failed', 'cancelled') and credits_refunded <> 0)
        or (refund_recorded and credits_refunded <> credits_charged));  -- the flag matches the ledger (0 = 0: never charged)

-- Q4 refunds still pending, and stalled jobs
select job_id, kind, status, error_code, completed_at from ops_media_job_costs
 where created_at >= '<test start>' and status in ('failed', 'cancelled') and not refund_recorded;
select * from ops_media_stalled order by age desc;

-- Q5 failures by code
select kind, provider, error_code, count(*) as jobs, sum(credits_refunded) as credits_refunded,
       sum(actual_usd_micros) / 1e6 as provider_usd_recorded
  from ops_media_job_costs
 where created_at >= '<test start>' and status in ('failed', 'cancelled')
 group by kind, provider, error_code order by jobs desc;

-- Q6 per UTC day
select * from ops_media_costs_daily where day >= '<test day>' order by day, kind, provider;

-- Q7 what was stored (size, length, codec, sound)
select a.id, a.kind, a.mime, a.width, a.height, a.duration_ms, a.video_codec, a.has_audio, a.byte_size, a.created_at
  from media_assets a join media_jobs j on j.id = a.job_id
 where j.created_at >= '<test start>' order by a.created_at;

-- Q8 one task per job: must return no rows
select provider, provider_task_id, count(*) from media_jobs
 where provider_task_id is not null group by 1, 2 having count(*) > 1;

-- Q9 what counts against today's caps
select sum(coalesce(actual_micros, estimate_micros)) / 1e6 as usd_counted_today
  from media_spend_reservations where day = (now() at time zone 'utc')::date and released_at is null;
```

Console checks after each tier: Kling — the console's task list (one task
per clip job with a `submitted_at`, plus the T0.5 probe if it created one)
and units left (100 − Q2's `kling_units` − the probe; Kling's own cost
report lags up to 12 h); Google — the project's billing report (lags hours)
against Q2's Gemini `actual_usd`. Over 10 % apart → stop rule 2.

## 10. What to record

For every step: UTC time, job id(s), Kling task id or the Gemini request id
(from `media.provider_call`), outcome and code, tokens or units, the app's
estimate and actual (µ$), the console's amount, credits charged and refunded.

Then update `docs/milestones/M11-decision-record.md`:

- §3 / §3a / §3b: each fact the test answered (the §4 table) gets its value,
  "paid acceptance test, <date>" as the source and **test-verified** as the
  status; facts it didn't answer keep their status, with "not tested
  (<reason>)".
- §4 item 15: each of the eight gaps closed or carried forward; whether
  Kling may ever set `supportsSameIdResubmit` (only if T0.5 refused the
  duplicate **and** T0.3 found the task by job id at once).
- `KLING_RESULT_HOSTS`: the hosts (not secret) for the production checklist.
- D-11 / D-14 provisional defaults: measured Gemini thinking tokens and cost
  per 1K image (keep or change the 2,000 / 4,000 allowances), Kling units per
  5 s / 8 s, output size / codec / fps (keep or tighten the clip validation).
- Spend: cash per provider vs the plan (§1), and the remaining trial units.
- The country the Gemini calls were made from (P8).
- Any Gemini answer without an image (`REFUSED` with `errorCode` `no_image`
  or `media.provider_no_image`): how often, on which prompts (no text).
- Kling item 6: whether a failed task was billed — if yes, §4 item 15's
  note (count `PROVIDER_FAILED` toward the failure budget) becomes a
  required code change before real users.

## 11. Rollback (right after the test)

1. Stop the dev server. The PO deletes the Gemini key (AI Studio → API keys)
   and, unless more tests are approved, unlinks billing from the test
   project; deletes the Kling API key and the webhook secret in the Kling
   console (the trial units can't be refunded and expire after 30 days).
2. The lead removes `GEMINI_API_KEY`, `KLING_API_KEY` and
   `KLING_WEBHOOK_SECRET` from `.env.local` (check: `grep -cE
   '^(GEMINI_API_KEY|KLING_API_KEY|KLING_WEBHOOK_SECRET)=.' .env.local` → 0),
   then restores the local-stack file (`cp .env.local.localstack
   .env.local`). `npm run dev` → `config.status` shows
   `media.imageProvider` / `media.videoProvider` `"none"` (or `"simulated"`
   with the local simulator).
3. In the staging SQL editor, withdraw the tester flag (and the invitation,
   unless the PO keeps it for later tests):
   `update public.media_access set video_tester = false where user_id = '<uuid>';`
   `delete from public.media_access where user_id = '<uuid>';`
4. Delete `/tmp/dramora-paid-test.log` and `/tmp/dramora-kling-*.mp4`.
5. Record the rollback date and who did it in the decision record.

## 12. After the test (PO decisions)

The test answers facts; these stay PO decisions (decision record §4): the
credit prices (`MEDIA_CREDIT_COSTS`, provisional), the default clip audio
mode, the spending caps, Kling's written commercial terms (still required
before any non-tester gets clips), the 18+ position and regions (Gemini's
terms), retention days (`MEDIA_RETENTION_*_DAYS`, off until set), Vercel Pro
and Supabase Pro for production, whether callbacks are tested on a
deployment (Kling item 5), the content policy (adults only and scenes with
minors refused, real-person likeness and consent, an in-app "AI-generated"
label; decision record D-21, §4 item 20), the public pages' "doesn't
generate images or video" copy before invited users get media (§4 item 21),
and the processors in the privacy policy (Google; Kling AI Pte. Ltd.:
prompts and responses logged 30 days, results kept 30 days; §4 item 22).
