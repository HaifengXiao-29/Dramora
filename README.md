# Dramora (working title: ShortDrama AI)

**AI-powered short drama intelligence and production.**

A SaaS that helps short-form creators analyze what makes short dramas work and
turn their own ideas into structured, episodic stories and scene-by-scene
episode scripts. The long-term product vision and architecture are described
in [`PROJECT_SPEC.md`](./PROJECT_SPEC.md).

> **Status:** Milestone 9 — production hardening. Authentication (with
> password reset), the application shell with a getting-started guide,
> projects, profile settings, credits, Stripe subscriptions (Checkout, Billing
> Portal, webhooks, monthly credit grants) and three paid AI tools — the Drama
> Analyzer, the Story Generator (story bible and episode-by-episode outline)
> and the Episode Generator (scene-by-scene episode scripts with a production
> breakdown) — work today, with first-party product analytics, public tool
> pages, rate limits, structured logs and a maintenance cron. Milestone 9
> prepares production but deploys nothing: live Stripe, the production
> Supabase project (with custom SMTP) and the Vercel project are still to be
> set up, following
> [`docs/PRODUCTION_CHECKLIST.md`](./docs/PRODUCTION_CHECKLIST.md). There is
> no video, voice, image or audio generation for users yet: Milestone 11
> Phase 1 (character references and image-to-video) is in progress — its job
> engine and the invite-only character references (with a Gemini image
> adapter) are built and tested against fake providers and a local image
> simulator only; no real provider call has been made (see **Media
> generation**).

### Branding

The product name is not final. Name, tagline and description live in
[`lib/config/brand.ts`](./lib/config/brand.ts) and flow into the logo, page
titles, metadata, the Open Graph image and the footer — change them there.

---

## Tech stack

| Area          | Technology                                                    |
| ------------- | ------------------------------------------------------------- |
| Framework     | [Next.js 16](https://nextjs.org) (App Router, Turbopack)      |
| Language      | TypeScript (strict mode)                                      |
| UI            | React 19, Tailwind CSS 4, [shadcn/ui](https://ui.shadcn.com) (Radix), Lucide icons |
| Database      | PostgreSQL on [Supabase](https://supabase.com), Row Level Security |
| Auth          | Supabase Auth (email + password) via `@supabase/ssr` cookies  |
| Validation    | [Zod](https://zod.dev) (server-side, on every mutation)       |
| Testing       | Vitest (unit, integration), plain SQL against PostgreSQL (RLS, privileges) |
| CI            | GitHub Actions on pull requests (ready, not yet active — see Operations → CI) |
| Hosting       | Vercel (app, cron) + Supabase (database/auth)                 |

## Requirements

- **Node.js 24** (`.nvmrc`; `package.json` pins `engines.node` to `24.x`).
  The Supabase client libraries require Node ≥ 22.
- **npm 10+** (ships with Node).
- A **Supabase** project. The free tier is fine for development; production
  needs a paid plan — pick it with the checklist in
  [`docs/PRODUCTION_CHECKLIST.md`](./docs/PRODUCTION_CHECKLIST.md) and check
  in the dashboard what it includes (backups, PITR, limits).
- Optional: **PostgreSQL 17** binaries (`initdb`, `pg_ctl`, `psql`; Supabase
  runs 17) to run the database tests locally, or **Docker** to run them in a
  container or to run the full local Supabase stack.

```bash
nvm install    # reads .nvmrc
nvm use
```

## Installation

```bash
npm install
cp .env.example .env.local
```

Then fill in `.env.local` (see below) and apply the database migrations.

## Environment variables

[`.env.example`](./.env.example) is the full reference: every variable the
code reads, grouped by public / server-only secret / server-only config /
build guard / platform-set / must-stay-unset / dev-only, with what breaks
without it (a test keeps it complete). In Vercel, set each variable **per
environment** (Production, Preview, Development) — see **Deployment**.

| Variable                        | Required | Exposed to browser | Description |
| ------------------------------- | -------- | ------------------ | ----------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Yes      | Yes                | Your Supabase project URL, e.g. `https://abcd1234.supabase.co`. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes      | Yes                | The project's public client key — the legacy **anon** key or the newer **publishable** key (`sb_publishable_…`). Safe to expose: all data access is enforced by Row Level Security. |
| `SUPABASE_SERVICE_ROLE_KEY`     | Yes      | **Never**          | Secret key that bypasses RLS. Used **only** by server-only code: the credit service, the billing service, the AI tools' persistence and quota, analytics, the rate limiter and the maintenance sweep. Without it the app runs but credits are unavailable, the AI tools fail, webhooks return 503, rate limits fail open and the cron returns 503. Never prefix it with `NEXT_PUBLIC_`. Local stack: `npx supabase status` → `SERVICE_ROLE_KEY`. |
| `NEXT_PUBLIC_APP_URL`           | Prod     | Yes                | Public origin of the app (https, no path or trailing slash), used for auth email links, Stripe return URLs, canonical/OG URLs and the Secure-cookie/HTTPS-header decision. Inlined at build time. Defaults to `http://localhost:3000`. **In production it must be a public https origin**, or paid plans stay closed (`billing.app_url_invalid`) and a Vercel production build fails. It must be *exactly* the origin (`isPublicHttpsUrl`, `lib/env.ts`): lower-case or punycode host, no `?`, `#`, `:443` or trailing dot, and not a reserved name (`.localhost`, `.local`, `.localdomain`, `.internal`, `.test`, `.invalid`, `.example`, `.arpa`, `.onion`, `.alt`) — anything else counts as not public. |
| `STRIPE_SECRET_KEY`             | Billing  | **Never**          | Stripe secret or restricted key (`sk_test_…`/`rk_test_…` in development and Preview, `sk_live_…`/`rk_live_…` in Production only). The mode comes from the prefix. |
| `STRIPE_WEBHOOK_SECRET`         | Billing  | **Never**          | Webhook signing secret (`whsec_…`) from `stripe listen` or the Dashboard endpoint. **Billing only counts as configured with it:** without it paid plans stay closed (`billing.not_configured`) and webhooks return 503. |
| `STRIPE_CREATOR_PRICE_ID` / `STRIPE_PRO_PRICE_ID` / `STRIPE_STUDIO_PRICE_ID` | Billing | No (server-only) | Stripe Price IDs for the paid plans (`npm run stripe:setup` prints them). A plan without one can't be bought. |
| `STRIPE_PORTAL_CONFIGURATION_ID` | Billing | No (server-only)   | Billing Portal configuration (`bpc_…`) from `npm run stripe:setup`. Required: the app verifies in Stripe that plan switching is off and cancellation is at period end before opening the portal. |
| `STRIPE_EXPECTED_MODE`          | Prod     | No (server-only)   | `live` in Production, `test` in Preview and Development — set it explicitly in every scope. A key of the other mode is refused (billing unavailable, webhooks 503, `billing.mode_mismatch`); any other value (also `LIVE`) fails closed. Unset on Vercel, it follows `VERCEL_ENV` and fails closed the same way (`production` → `live`, `preview`/`development` → `test`); unset off Vercel (local, CI) = no check. An explicit value wins over that default, logging `billing.expected_mode_override` (warn) when they differ — then only the `EXPECT_BILLING_LIVE` build guard keeps a test key from opening paid plans in Production (`true` requires a live key, `false` refuses open plans). |
| `EXPECT_BILLING_LIVE`           | No       | No (build guard)   | `true` / `false` (trimmed, case-insensitive; any other non-empty value fails the build), checked during `next build` (`/` is prerendered with the pricing state): `true` fails the build unless paid plans are open **with a live key**, `false` fails it if they are open, and either fails on an expected-mode mismatch. Production: `false` until launch, then `true`. |
| `REQUIRE_PUBLIC_APP_URL`        | No       | No (build guard)   | `1` or `true` enforces the public-URL checks outside Vercel production (the build fails unless `NEXT_PUBLIC_APP_URL` is a public https origin); unset, `0` or `false` = off; any other value also turns it on (trimmed, case-insensitive). On Vercel, `VERCEL_ENV=production` already does this. |
| `ANTHROPIC_API_KEY`             | AI tools | **Never**          | Anthropic API key (`sk-ant-…`). Read only by `lib/ai/config.ts`. Without it the Drama Analyzer, the Story Generator and the Episode Generator show as unavailable and nothing is charged; tests never need it. Set a spend limit in the Anthropic Console. |
| `AI_PROVIDER`                   | No       | No (server-only)   | AI provider adapter. Defaults to `anthropic` (the only adapter today); any other value disables the AI tools (`ai.config_invalid`). |
| `AI_MODEL`                      | No       | No (server-only)   | Model id used for every AI operation. Defaults to `DEFAULT_MODEL` (`claude-sonnet-5-5`) in `lib/ai/config.ts` and must be one of `SUPPORTED_MODELS` there; any other value disables the AI tools (`ai.config_invalid`). Credit prices assume the default — switching needs a pricing review. Clients can never choose it. |
| `CRON_SECRET`                   | Prod     | **Never**          | Authorizes the maintenance and media crons (`Authorization: Bearer <CRON_SECRET>`, sent by Vercel Cron). At least 16 characters, no whitespace (e.g. `openssl rand -hex 32`). Missing → the route refuses to run (503, `ops.cron_not_configured`). Production scope. |
| `RATE_LIMIT_SALT`               | Recommended | **Never**       | Salt for the hashed client-address and email subjects of the rate limiter (raw IPs and emails are never stored). Unset → falls back to `SUPABASE_SERVICE_ROLE_KEY`. Changing it only resets the current windows. |
| `MEDIA_ENABLED`                 | No       | No (server-only)   | `true` / `false` for image and video generation (M11). Off unless set to `true`, all four spending caps are valid and a provider is wired in (`GEMINI_API_KEY`, `KLING_API_KEY` + `KLING_RESULT_HOSTS`, or the local simulators) — and even then only for users invited in the `media_access` table, who see media only with an image provider; Kling clips also need `media_access.video_tester` until `KLING_COMMERCIAL_TERMS_CONFIRMED` is `true`. See **Media generation**. |
| `GEMINI_API_KEY`                | Media    | **Never**          | Google Gemini API key (`AIza…`) of a billing-enabled project, for character reference images (real, **paid** calls; the model has no free tier). Read only by `lib/media/config.ts`, sent only in the `x-goog-api-key` header. **Leave it empty until the PO approves paid use**, then set it in the Production scope only. A value that isn't a plausible key (whitespace inside, or under 20 characters) is ignored (`media.config_invalid`). Tests never need it; no real Gemini call has been made. |
| `KLING_API_KEY`                 | Media    | **Never**          | Kling API key for video clips (Kling 3.0 Omni image-to-video; real, **paid** calls), sent only as `Authorization: Bearer`, read only by `lib/media/config.ts`. Wired in only together with a valid `KLING_RESULT_HOSTS`. **Leave it empty until the PO approves paid use (the paid spike first)**, then Production scope only; even then Kling clips are for video testers only until `KLING_COMMERCIAL_TERMS_CONFIRMED` is `true`. A value with whitespace or over 512 characters is ignored (`media.config_invalid`). Tests never need it; no real Kling call has been made. |
| `KLING_RESULT_HOSTS`            | Kling    | No (server-only)   | Comma-separated host names Kling's result videos may be downloaded from (https only; no scheme, port, path or wildcard). Kling doesn't document them — the paid spike records them. Empty or any invalid entry → the Kling adapter is **not wired in at all** (`media.config_invalid` `kling_no_result_hosts` / `invalid_kling_result_hosts`). |
| `KLING_WEBHOOK_SECRET`          | No       | **Never**          | Kling's callback signing secret (`whsec_…`, Kling console → Webhook). With it and a public https `NEXT_PUBLIC_APP_URL`, tasks call back to `/api/media/callback/kling` (Standard Webhooks signature checked); without it, no `callback_url` is sent (polling only) and that route answers 503. Malformed → ignored (`media.config_invalid`). |
| `KLING_CONCURRENCY`             | No       | No (server-only)   | Concurrent Kling tasks for all users together: 1–20, default 1; never above the account's package limit (trial packs 5, 180-day packages 20). Anything else → 1 (`media.config_invalid`). |
| `KLING_COMMERCIAL_TERMS_CONFIRMED` | No (**PO**) | No (server-only) | Exactly `true` (lower case, nothing around it) only once Kling's commercial-use terms are confirmed in writing: then Kling clips are open to every invited media user. Unset → only users with `media_access.video_tester = true`. Any other value (also `TRUE`, `yes`) counts as not confirmed and is logged. `config.status` → `media.klingTermsConfirmed`. |
| `MEDIA_DEV_SIMULATED`           | Dev only | No (server-only)   | `true` replaces the image and video providers with the **local simulators** (no provider called, nothing spent; images and clips marked SIMULATED) — honoured only under `npm run dev` (`NODE_ENV=development`) with `VERCEL_ENV` unset and a loopback `NEXT_PUBLIC_SUPABASE_URL`; set anywhere else (or to a value other than `true` / `false`) it wires **no provider at all**, not even Gemini or Kling — asking for the simulators never makes paid calls (`media.config_invalid`, error: `simulated_outside_dev` / `invalid_simulated_flag`). It wins over `GEMINI_API_KEY` and `KLING_API_KEY`. **Must stay unset in every deployment.** See **Media generation → Local simulator**. |
| `MEDIA_SPEND_USER_DAILY_USD` / `MEDIA_SPEND_USER_MONTHLY_USD` / `MEDIA_SPEND_GLOBAL_DAILY_USD` / `MEDIA_SPEND_GLOBAL_MONTHLY_USD` | Media | No (server-only) | Spending caps on provider cost in decimal USD (> 0, ≤ 100000), per user and global, per UTC day and month. One missing or invalid → media off (fails closed). Proposed defaults (PO to confirm): 8 / 40 per user, 20 / 200 global. |
| `MEDIA_RETENTION_UNAPPROVED_DAYS` / `MEDIA_RETENTION_APPROVED_DAYS` | No (**PO**) | No (server-only) | Media retention — **off by default; leave both empty until the PO approves a retention policy.** Whole days, 7–3650: generated files nothing points at (unapproved), or approved references, keyframes and selected takes (approved), older than that are deleted by the maintenance sweep (at most 100 per run; irreversible). Empty → that rule off; anything else → off (`media.config_invalid` `invalid_retention_days`). `config.status` → `media.retention`. See **Media generation → Retention**. |

**Must stay unset everywhere:** `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`,
`ANTHROPIC_LOG`, `ANTHROPIC_CUSTOM_HEADERS`. The Anthropic SDK reads them
implicitly; the adapter pins host, auth and log level, but custom headers
can't be switched off. The startup `config.status` line names any that are set,
and `config.anthropic_env_overrides` / `ai.sdk_env_set` warn about them. Dev/test-only:
`ALLOW_REMOTE_INTEGRATION`, `SUPABASE_JWT_SECRET` (integration tests against a
non-local stack), `TEST_DB_PORT`, `PG_BIN`, `MEDIA_DEV_SIMULATED` (the local
image and video simulators) — never in Vercel.

If the Supabase variables are missing, the app still runs: public pages work,
the dashboard redirects to `/login`, and the auth pages explain what to
configure (in development) instead of crashing.

## Supabase setup

1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. **Project Settings → API** (or the **Connect** dialog): copy the **Project URL**,
   the **anon / publishable** key and the **service_role / secret** key into
   `.env.local` (`SUPABASE_SERVICE_ROLE_KEY` is required for credits, the AI
   tools and rate limits).
3. **Authentication → URL Configuration**:
   - **Site URL:** `http://localhost:3000` (in the production project, your
     production URL — set before the first deploy — the same origin as
     `NEXT_PUBLIC_APP_URL`).
   - **Redirect URLs:** add `http://localhost:3000/auth/callback?**` (in the
     production project, only `https://<your-domain>/auth/callback?**` — no
     localhost entries). The callback carries a `?next=` path, e.g. for
     password reset — without `?**` those links don't match the allow-list.
4. **Authentication → Sign In / Providers → Email:**
   - *Confirm email* **on** (required in production): users must click the
     link in the confirmation email before they can sign in. Confirming never
     signs the browser in: the link lands on the sign-in page ("Your email is
     confirmed. Sign in to continue.") and the user signs in with their
     password (see **Accounts**).
   - *Confirm email* **off**: users are signed in immediately after sign-up
     (convenient for local testing only). A repeat sign-up with an address
     that already has an account gets the same "check your email" answer, and
     no email is sent (no enumeration).
   - **Anonymous sign-ins off** (as in `supabase/config.toml`). The app
     treats an anonymous session as signed out, and the database denies it
     all Data API access (`20261009150000_anonymous_guard.sql`).
5. Optional but recommended — **Authentication → Emails → Confirm signup**:
   change the link to use the token-hash flow so confirmation works even when
   the email is opened in a different browser:
   ```html
   <a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=signup&next=/dashboard">Confirm your email</a>
   ```
   The default template also works (it uses the `?code=` flow, handled by the
   same route). Use `type=signup` exactly: the callback accepts token-hash
   links only for signup confirmation (GoTrue's `type=email` would also accept
   recovery and magic-link hashes), and never uses one while the browser is
   already signed in. Neither flow signs the browser in: whoever opens a
   confirmation link only confirms the address, and the account's password is
   still needed to sign in. Keep the default **Reset password** template:
   reset links use the browser-bound `?code=` flow on purpose, so they must be
   opened in the browser that asked for them (otherwise the user lands on
   `/forgot-password?error=link_expired`).
6. **Production email:** configure a custom SMTP sender under
   **Authentication → Emails → SMTP Settings** (a domain with SPF/DKIM). The
   built-in sender is meant for testing and heavily rate-limited (check
   Supabase's docs for its current restrictions), so it can't carry real
   users' confirmation and reset emails. Then size
   **Authentication → Rate Limits** (emails per hour, sign-ups/sign-ins):
   when the hourly email budget is used up, sign-up and reset forms still
   answer as if the email was sent (so they can't reveal which addresses have
   accounts) but no email arrives — see **Accounts**.
7. **Supabase's per-IP Auth rate limits (sign-ups and sign-ins, token
   refreshes, verifications) see only this app's server**, because every Auth
   call comes from it — they count all users together, so size them for total
   traffic. A token refresh refused with 429 signs that user out (auth-js
   drops the session; logged as `auth.proxy_get_claims_failed` with status
   429): each active session refreshes about once per JWT expiry (3,600 s),
   so set **token refreshes** (per 5 minutes) well above peak active sessions
   per hour ÷ 12 — e.g. twice that. The per-client and per-email limits are
   the app's own (`lib/auth/throttle.ts`, see **Rate limits and abuse
   controls**), including budgets for auth email links and session refreshes
   so one client can't use up Supabase's shared buckets.
8. Configure the hosted project in the dashboard: `supabase/config.toml` holds
   local-only values (localhost site URL, confirmations off), so never
   `supabase config push` it to production.
9. Apply the database migrations (next section).

## Database migrations

The schema lives in [`supabase/migrations/`](./supabase/migrations) and is the
source of truth — don't create tables by hand in the dashboard.

The migrations create:

- `20261002213000_foundation.sql` — `profiles` (one row per auth user, created
  by a sign-up trigger) and `projects`, both with Row Level Security: users
  can only read and modify their own rows; `anon` has no access.
- `20261003120000_credits.sql` — `credit_balances` and the append-only
  `credit_transactions` ledger, integrity triggers, RLS (read-own only) and the
  credit functions (callable by `service_role` only). See **Credit system**.
- `20261004120000_billing.sql` — Stripe customers, synced subscriptions, the
  webhook event log and per-user billing rate limits (server-only writes). See
  **Billing (Stripe)**.
- `20261005120000_drama_analyses.sql` — `drama_analyses` (one row per analysis
  request; read-own RLS, server-only writes). See **AI Drama Analyzer**.
- `20261006120000_stories.sql` — `stories` (user-editable briefs) and
  `story_versions` (one row per paid generation; read-own RLS, server-only
  writes). See **AI Story Generator**.
- `20261007120000_episodes.sql` — `episodes` (one row per scripted episode;
  users may only choose its current version) and `episode_versions` (one row
  per generation or edit; read-own RLS, server-only writes). See **AI Episode
  Generator**.
- `20261008120000_analytics.sql` — `analytics_events`, `analytics_daily_counts`,
  `increment_analytics_count()` and the `analytics_funnel` view, all
  service-role only. See **Analytics and error monitoring**.
- `20261009110000_rate_limits.sql` — `rate_limit_counters` (fixed windows;
  subjects are user ids or salted hashes) and `consume_rate_limit()`,
  `rate_limit_used()`, `prune_rate_limits()`, service-role only. See **Rate
  limits and abuse controls**.
- `20261009120000_hardening.sql` — explicit `service_role` grants (no reliance
  on Supabase's default privileges); revokes API roles' access to the credit
  ledger's sequence and `set_updated_at()`; raw length bounds on user text; per-user
  caps (500 projects, 1,000 stories; triggers with hints `project_limit` /
  `story_limit`); indexes for the version foreign keys and the stories list;
  offered episode lengths only (60/90/120/180 s); settled analyses immutable;
  failed attempts no longer count toward the 100-version episode cap
  (separate bound of 1,000). New checks are added `NOT VALID` and then
  validated; one that existing rows violate stays `NOT VALID` with a warning.
- `20261009130000_billing_mode.sql` and `20261009131000_billing_mode_conflict.sql`
  — `livemode` on `stripe_customers` and `subscriptions` (null = recorded
  before M9, treated as current), a guard that a recorded mode never changes,
  and the mode-aware `save_stripe_customer()` /
  `stripe_customer_mode_conflict()`. See **Billing (Stripe)**.
- `20261009140000_ops.sql` — the read-only `ops_unsettled_runs`,
  `ops_webhook_failures` and `ops_ai_failures_daily` views and
  `ops_unsettled_users()` for the maintenance sweep, service-role only. See
  **Operations**.
- `20261009150000_anonymous_guard.sql` — a restrictive policy
  ("Anonymous sessions have no access") on all ten tables `authenticated` can
  reach, so an `is_anonymous` session can't read or write anything.
- `20261010100000_episode_dialogue.sql` — `episode_versions.kind` also
  accepts `dialogue` (one scene's dialogue rewritten), and `target` (the scene
  number) is required for both `scene` and `dialogue`. The two CHECKs are
  re-created; every existing row satisfies them unchanged. See **AI Episode
  Generator**.
- `20261010134700_media.sql` — the media tables (characters' visual
  profiles, shots, jobs, assets; server-only tombstones and spend
  reservations), their lifecycle and pinning triggers, `media_claim_jobs()`,
  `media_reserve_spend()`, `media_finalize_spend()` and the private `media`
  Storage bucket (only where Storage exists). Additive. See **Media
  generation**.
- `20261010134800_media_ops.sql` — drops and re-creates
  `ops_unsettled_users()` with the same arguments, grants and text-tool
  behaviour plus a `media` count (no table or row changes), and adds the
  `ops_media_stalled` and `ops_media_costs_daily` views.
- `20261010213900_media_engine_fixes.sql` — replaces `media_claim_jobs()`
  (a queued clip whose provider isn't wired in any more is leased, so the
  worker settles it instead of it staying queued forever) and the asset
  guard (a result is stored only for a job that can still produce one, or an
  expired one; the insert locks the job row), and adds a trigger that marks
  a refunded job's stored result deleted (tombstoned). No table, column or
  row changes.
- `20261011004206_media_access.sql` — the server-only `media_access` table
  (who is invited to media generation: RLS on, no policies, no grants to
  `anon` / `authenticated`; deleting an account removes its row). Additive.
  See **Media generation → Invite-only access**.
- `20261011120806_media_video.sql` … `20261011182658_media_story_in_flight_replay.sql`
  — the later media changes (video testers and shot revisions, retention
  and the per-job cost view, the spend extension for image retries, the job status `completed`, the
  per-story limit on jobs in progress). See **Media generation** and the
  checklist's §10 migration table.
- `20261012030306_profile_locale.sql` — `profiles.locale`, the interface
  language a user chose (owner-only). Additive. See **Languages**.
- `20261013183208_visual_bible_runs.sql` — `visual_bible_runs` (one row per
  paid look draft; read-own RLS on granted columns, server-only writes, a
  lifecycle guard) and a `visual_bible` count in `ops_unsettled_users()`
  (dropped and re-created like `20261010134800_media_ops.sql`; the two ops
  views gain the tool `visual_bible`). Additive. See **Media generation →
  Character looks drafted with AI**.
- `20261018220708_media_locations.sql` — the run kind `locations` on
  `visual_bible_runs` (its kind CHECK replaced by a wider one),
  `media_locations` (a story's places, at most 40 per story) and
  `media_location_scenes` (which location each scene of a generated script
  version shows), both read-own RLS on granted columns with server-only
  writes and guard triggers, and two service-role functions,
  `media_apply_location_extraction()` and `media_merge_locations()`.
  Additive. See **Media generation → Locations**.
- `20261102020757_media_location_references.sql` — the media job and asset
  kind `location_reference` with a `location_id` subject (the subject checks
  replaced by wider ones, the one-active-job index re-created on all three
  subjects), `media_locations.approved_asset_id`, and the media functions
  that knew only characters and shots (the per-story limit, the job and
  asset guards, the tombstone, retention) re-created with locations.
  Additive. See **Media generation → Location reference images**.
- `20261102023722_media_shot_locations.sql` — `media_shots.location_id` (a
  location of the shot's story, deferred key) and the shots guard re-created
  so a change of it moves the shot's revision. Additive. See **Media
  generation → A shot's location**.

The M9 migrations and the dialogue migration are additive: no table or column
is dropped, renamed or rewritten. Migrations are forward-only: undo a change
with a new migration. Every new table must grant `service_role` its
privileges, enable RLS and get the anonymous guard if `authenticated` can
reach it, or `scripts/db/privileges-test.sql` fails.

**Option A — Supabase CLI (recommended).** The CLI is installed as a dev
dependency:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npm run db:push            # applies supabase/migrations to the linked project
```

For production, first check under **Database → Backups** that a recent backup
(or point-in-time recovery) exists — what's available depends on the plan;
see §2.2 and §2.6 of the
[production checklist](./docs/PRODUCTION_CHECKLIST.md).

**Option B — SQL editor.** Open **SQL Editor** in the Supabase dashboard and run
**every** file in `supabase/migrations/`, one at a time, in filename (timestamp)
order — currently 29 files, from `20261002213000_foundation.sql` to
`20261102023722_media_shot_locations.sql`. (Use this only for a fresh project;
prefer the CLI so migration history is tracked.)

**Adding migrations later:**

```bash
npx supabase migration new <name>   # creates supabase/migrations/<timestamp>_<name>.sql
npm run db:push
npm run db:types                    # regenerate types/database.ts from the linked project
npm run db:types:local              # …or from the local stack (types/database.ts is generated — don't hand-edit it)
```

- **Naming:** a new migration's timestamp must sort after the newest
  existing one (`ls supabase/migrations | tail -1`) and must never be dated
  ahead of the time it is committed. `migration new` uses the current UTC
  time, so a future-dated file already in the folder would make the new one
  sort before it — `npm run test:db` and `db push` apply files in name order.
- **Order of later deploys:** push a migration to staging, then production,
  *before* merging code that depends on it (Vercel deploys `main` on merge),
  and keep every migration compatible with the code already deployed —
  expand first (add), switch the code, contract later (remove) in a separate
  migration.
- **Never** run `supabase db reset --linked` or `supabase migration down
  --linked` against production: they reset or roll back the linked remote
  database.

**Local Supabase stack (optional, needs Docker):** `npx supabase start` runs
Postgres, Auth, Storage and Studio locally (the media tests need Storage — see
**Media generation → Local Storage** for the exact command) and applies the migrations (and
`supabase/seed.sql`) automatically. Put the URL, anon key and service-role key
it prints (`npx supabase status`) in `.env.local`.

## Credit system

Credits are the unit every AI feature spends. The first tool that charges them
is the **Drama Analyzer** (`CREDIT_COSTS.ANALYZE_DRAMA` per analysis, refunded
if the analysis fails — see **AI Drama Analyzer**).

**Tables** (`supabase/migrations/20261003120000_credits.sql`):

- `credit_balances` — one row per user: `balance` (never negative), `lifetime_credits`.
- `credit_transactions` — the append-only ledger: signed `amount` (+ added,
  − used), `balance_after`, `type` (`initial_grant`, `purchase`,
  `subscription_grant`, `generation`, `refund`, `admin_grant`, `adjustment`),
  `description`, `reference_id`, `metadata`.

**Guarantees enforced by Postgres**, not by application code:

| Guarantee | How |
| --- | --- |
| No negative balance | `CHECK (balance >= 0)` plus an explicit check in the function |
| Atomic, race-free deductions | the user's balance row is locked (`FOR UPDATE`) for each operation |
| Every change is in the ledger | triggers reject any balance write or ledger insert outside the credit function — even from `service_role` |
| Ledger is immutable | triggers block `UPDATE`/`DELETE` (rows go only when the user account is deleted) |
| Idempotency | unique `(type, reference_id)`; replaying an operation returns the original result with `applied: false` |
| Users can't change credits | RLS: users may only `SELECT` their own rows; mutation functions are executable by `service_role` only |

**Free credits.** `FREE_SIGNUP_CREDITS` in `lib/config/credits.ts` is granted
once per user by `initializeCredits()` — at signup and, as a fallback, the
first time the dashboard sees a user without a balance (e.g. accounts created
before credits existed). The initial grant's reference is derived from the user
id, so repeated or concurrent calls can never grant twice.

**Server-side operations** (`lib/credits/service.ts`, server-only):

```ts
initializeCredits(userId)
deductCredits({ userId, amount, referenceId, type?, description?, metadata? })
refundCredits({ userId, referenceId, amount?, description?, metadata? }) // refunds a generation charge
grantCredits({ userId, amount, type, referenceId, description?, metadata? })
getBalance(userId)
getTransactions({ userId, limit?, cursor? })
```

Rules: call them only from trusted server code; take `userId` from the
verified session (or a verified webhook) and never let a client choose an
amount; always pass a stable `referenceId` (e.g. the generation job id) so
retries are safe. Failures throw `CreditError` with codes such as
`INSUFFICIENT_CREDITS`, `CREDIT_TRANSACTION_ALREADY_EXISTS`,
`INVALID_CREDIT_AMOUNT`, `REFUND_NOT_ALLOWED` and `CREDITS_UNAVAILABLE`, each
with a user-friendly message.

**Not enough credits.** When a page shows that the balance can't pay for a
run, its "not enough credits" message ends with the user's next step,
computed on the server by `getCreditTopUpPath()`
(`lib/billing/credit-path.server.ts`; the pure resolver in
`lib/billing/credit-path.ts` mirrors the Billing page's plan actions) and
rendered by `CreditTopUpHint` (`components/credits/credit-top-up-hint.tsx`):
*view plans* when a plan (or a higher one) can be bought (also the fallback
when billing can't be read; the Billing page explains); *open Billing* when
the subscription needs attention first (payment problem, paused, canceling,
unrecognized plan); the next allowance and its renewal date when the user is
already on the largest plan that can be bought; and "More credits can't be
added right now…" when billing isn't configured or no plan has a price. It
never points at a plan that can't be bought, and the browser never decides
it. The dashboard's Credits card adds a low-balance note with the hint when
the balance can't pay for the cheapest new run (an analysis, story or episode
script — `CHEAPEST_AI_RUN_COST` in `components/dashboard/credit-costs.ts`,
10 credits today).

**Tests:** `npm run test:db` (SQL suite + parallel-connection concurrency
tests, e.g. two simultaneous 80-credit deductions on 100 credits → exactly one
succeeds, balance 20), `npm test` (service validation and error mapping) and
`npm run test:integration` (real stack over HTTP).

## Billing (Stripe)

Paid plans are Stripe subscriptions. Stripe is authoritative for customers,
subscriptions, prices, periods and payment state; the app keeps a synchronized
copy (`subscriptions`) so pages never call Stripe on load, and grants credits
through the existing credit service.

```text
Stripe ─▶ /api/stripe/webhook ─▶ billing service ─▶ subscriptions (synced copy)
                                              └──▶ credit service ─▶ credit ledger
Browser ─▶ server action (plan key only) ─▶ billing service ─▶ Stripe Checkout / subscription
                                                              updates & schedules / Billing Portal
```

**Tables** (`supabase/migrations/20261004120000_billing.sql`, server-only writes):
`stripe_customers` (one customer per user, unique both ways), `subscriptions`
(synced snapshots; kept after cancellation; users can read their own plan and
status but not Stripe ids), `stripe_webhook_events` (durable event log with
a processing claim) and `billing_rate_limits` (per-user cooldowns for actions
that call Stripe).

**Plans.** `lib/config/plans.ts` defines each paid plan and the env var holding
its Stripe Price ID; credits come from `lib/config/credits.ts`. The browser only
ever sends a plan key (`creator`, `pro`, `studio`). `lib/billing/plans.ts` is
the single resolver between plan keys, Price IDs and credits. Before Checkout,
the server also checks in Stripe that the price is active, monthly, USD, the
plan's exact amount and in the right mode (test/live).

### Behavior

| Situation | What happens |
| --- | --- |
| **Monthly credits** | Granted only from `invoice.paid` for `subscription_create` / `subscription_cycle` invoices: the plan's monthly allowance, reference `stripe:invoice:{id}:credits`. Checkout and subscription events never grant, so the first period is granted exactly once. |
| **Upgrade** (e.g. Creator → Pro) | Applies immediately. Stripe invoices the prorated difference right away, and the change only takes effect once that invoice is paid (if the card needs authentication or fails, the user is sent to Stripe's invoice page; nothing changes until it's paid). The paid `subscription_update` invoice grants the extra allowance **prorated like the charge**: `floor((new − previous monthly credits) × charge ÷ new monthly price)`, reference `stripe:invoice:{id}:upgrade-credits`. An upgrade the day before renewal therefore costs and grants almost nothing. |
| **Downgrade** (e.g. Pro → Creator) | Scheduled for the end of the period with a Stripe subscription schedule (no proration, no refund). Shown as "Changes to Creator on …"; "Keep Pro" undoes it, and upgrading or canceling replaces it. No credits are removed; the next period bills and grants Creator. |
| **Cancellation** | In the app, after a confirmation dialog: at period end, no refund ("Your subscription will cancel on …"), removing any scheduled downgrade. "Keep subscription" undoes it. When Stripe ends the subscription it becomes `canceled`; the record and all credits are kept. |
| **Payment failure** | The subscription follows Stripe's status (`past_due`, `unpaid`, …); billing shows a warning with "Update payment method". No credits are granted for unpaid invoices and none are removed. |
| **Checkout success page** | Never grants anything. It syncs the user's own checkout session (state only) and waits for the webhook. |
| **Unknown price** | No credits. The event is recorded as `failed` with a diagnostic and Stripe retries it; once configuration is fixed, the retry applies exactly once. |

**Why plan changes don't use the Billing Portal.** The portal can only schedule
a downgrade for period end between prices of the *same product*, and allows
only one monthly price per product — so with one product per plan, portal
downgrades would apply immediately and refund unused time to the customer's
balance, which could then pay for the next upgrade and earn upgrade credits
again. Plan changes are therefore done by the billing service (upgrade:
`subscriptions.update` with `proration_behavior=always_invoice` and
`payment_behavior=pending_if_incomplete`; downgrade: a subscription schedule).
Cancellation is done in the app too (so a scheduled downgrade is never dropped
behind the user's back). The portal (configuration from `npm run stripe:setup`)
handles payment methods, billing details and invoices; plan switching is
disabled there, cancellation (if enabled) must be at period end, and the app
checks those settings in Stripe before opening it. Before deciding a plan
change or cancellation, the app voids any unpaid pending upgrade invoice and
re-reads the subscription, so the decision is never made on a price that can
still change. Staff changes made directly in the Stripe Dashboard are trusted
and bypass these rules.

**Rate limits and locks.** Every user-triggered operation that calls Stripe
(checkout, portal, plan changes, cancel/resume, success-page sync, "Refresh
status") first starts a per-user operation atomically in the database
(`billing_rate_limits`): a cooldown, so a user can't exhaust the account-wide
Stripe rate limit, and — for operations that change Stripe state (checkout and
subscription changes) — a lease lock held until the operation finishes, so two
of them never interleave (e.g. one payable Checkout Session at a time). A
locked operation must make its first Stripe write within 60 s of a 180 s lease.
For defense in depth, also enable **Settings → Checkout → "Limit customers to
one subscription"** in Stripe.

### Webhook idempotency

Stripe may deliver an event more than once, even concurrently. Each event is
**claimed** in `stripe_webhook_events` (unique event id + row lock + a 5-minute
lease): the first delivery processes it; concurrent duplicates get `409` (so
Stripe retries later instead of being told "done"); later duplicates get `200`.
An event is marked `processed` only after every effect succeeded; failures are
recorded and retried. Every effect is itself idempotent — subscriptions are
upserted by Stripe id from a fresh fetch (so delivery order doesn't matter, and
an older snapshot never overwrites a newer one), and credit grants use
deterministic references in the credit ledger. A failed event's
`error_message` (and its `billing.webhook_failed` line) keeps the error's
name, type, code, HTTP status and Stripe request id — enough to find it in
Stripe → Developers → Logs — but never the message of a Stripe API error,
which can quote submitted parameters; what remains is redacted and capped at
500 characters (`describeError`, `lib/billing/webhooks.ts`).

**Recovery:** "Refresh status" on the billing page re-syncs the user's
subscriptions from Stripe and re-applies the grant of each subscription's
latest paid invoice (at most once every 30 seconds per user; can never
double-grant). It needs the user's customer mapping (`stripe_customers`):
without one it does nothing (see the restore runbook in checklist §10).

**Changing a plan's price** creates a new Stripe price; existing subscribers on
the old price are then unrecognized (no credits, "couldn't match your
subscription to a plan"). Migrate them to the new price in Stripe first — this
milestone supports one price per plan.

### When billing counts as configured

User-facing billing (Checkout, portal, plan changes) opens only when **all**
of these are valid (`getStripeSettings()` in `lib/billing/config.ts`): a
Stripe key of the expected mode, the portal configuration,
**`STRIPE_WEBHOOK_SECRET`** (without it payments would be taken but never
synced or credited), and — in any production build or server, or with a live
key — a public https `NEXT_PUBLIC_APP_URL`; a plan can be bought only with its
price ID. Otherwise billing shows as unavailable; a misconfiguration (as
opposed to Stripe simply not being set up) logs one line
(`billing.not_configured`, `billing.mode_mismatch` or
`billing.app_url_invalid`). A local `npm run build && npm start` with test keys
and a localhost URL therefore shows billing unavailable, by design. Webhooks
need only the key, the webhook secret and the service role.

The same check gates what existing subscribers do in the app — cancel,
resume, the Billing Portal (payment method) and Refresh status
(`BILLING_NOT_CONFIGURED`). So a broken webhook secret, expected mode or app
URL after launch also takes away in-app cancellation: treat
`billing.not_configured` / `billing.mode_mismatch` / `billing.app_url_invalid`
as urgent while subscriptions exist, and handle cancellations in the Stripe
Dashboard until it is fixed (checklist §9, §10).

### Test and live mode

- **Expected mode.** `STRIPE_EXPECTED_MODE` (`live` in Production, `test`
  elsewhere) is checked against the key's prefix; a mismatch makes billing
  unavailable and webhooks return 503, and with `EXPECT_BILLING_LIVE` set the
  build fails. Unset on Vercel, the expected mode follows `VERCEL_ENV`
  (`production` → live, otherwise test; `billing.mode_mismatch` then carries
  `expectedModeFrom: "VERCEL_ENV"`), so a forgotten variable fails closed;
  only off Vercel does unset mean no check. An explicit value wins (e.g. a
  staging project's Production in test mode) and logs
  `billing.expected_mode_override` once. The `EXPECT_BILLING_LIVE` build
  guard then stops test-mode billing in Production: `true` additionally
  requires a live key, `false` refuses open plans.
- **Webhook events of the other mode** (`event.livemode` ≠ the key's mode) are
  answered `200 ignored` and logged as `billing.webhook_mode_mismatch` — never
  claimed, synced or credited.
- **Stored state records its mode** (`livemode`): reads ignore rows of the
  other mode, so leftover test-mode customers and subscriptions never count as
  current under live keys (null = recorded before modes were tracked, treated
  as current).
- **A test key never replaces a live customer mapping** — a test-key
  deployment that shares the production database refuses checkout for that
  user (`billing.customer_mode_conflict`) instead of cutting off a paying
  subscriber. A live key replaces a test mapping only when that test customer
  has no running subscription (trialing, active, past_due, unpaid, paused);
  otherwise checkout stays unavailable for the user until it ends. A mapping of
  unknown mode is kept. Webhooks of a known subscription whose customer isn't
  mapped are still applied to its stored owner
  (`billing.unmapped_customer_subscription`).

### Test-mode setup

1. Create a Stripe account and switch the Dashboard to **test mode**.
2. **Developers → API keys:** put the secret key (`sk_test_…`) in `.env.local` as `STRIPE_SECRET_KEY`.
3. Create the products, monthly prices and portal configuration:
   ```bash
   npm run stripe:setup
   ```
   Copy the printed `STRIPE_*_PRICE_ID`, `STRIPE_PORTAL_CONFIGURATION_ID` and `STRIPE_EXPECTED_MODE=test` lines into `.env.local`.
4. Forward webhooks to your dev server with the [Stripe CLI](https://docs.stripe.com/stripe-cli):
   ```bash
   stripe login
   ```
   ```bash
   stripe listen --forward-to localhost:3000/api/stripe/webhook
   ```
   Put the `whsec_…` secret it prints in `.env.local` as `STRIPE_WEBHOOK_SECRET`, then restart `npm run dev`.
5. On **Billing**, choose a plan and pay with test card `4242 4242 4242 4242` (any future date, any CVC).
   Use `4000 0000 0000 0341` to test a failed renewal payment, `4000 0025 0000 3155` to test an upgrade
   that needs authentication, and [test clocks](https://docs.stripe.com/billing/testing/test-clocks) to
   advance to the next billing period (e.g. to see a scheduled downgrade take effect).

> `stripe trigger invoice.paid` creates its own prices, which this app doesn't
> know — such events are correctly recorded as failed and grant nothing. Test
> credit grants with real test-mode checkouts and renewals instead.

### Live mode

Milestone 9 prepares live mode but doesn't switch to it: these steps create
real Stripe objects, so they need the product owner's authorization. The full
list is in [`docs/PRODUCTION_CHECKLIST.md`](./docs/PRODUCTION_CHECKLIST.md).

1. **Webhook endpoint:** `https://<your-domain>/api/stripe/webhook` in Stripe
   (Developers → Webhooks, live mode) with the events
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`,
   `invoice.paid`, `invoice.payment_failed` and `subscription_schedule.created`
   / `.updated` / `.released` / `.canceled` / `.completed` / `.aborted`
   (scheduled downgrades). Its signing secret is `STRIPE_WEBHOOK_SECRET` in
   Vercel Production.
2. **Products, prices and portal:** run the setup script with the live key
   from the shell, so it never has to be written to a file (a key already in
   the environment wins over `.env.local`):
   ```bash
   read -rs STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY && npm run stripe:setup -- --live; unset STRIPE_SECRET_KEY
   ```
   The script refuses any live key (`sk_live_…` or `rk_live_…`) without
   `--live`, and npm passes the flag only after `--`. It is idempotent, writes
   no files and prints the `STRIPE_*_PRICE_ID`,
   `STRIPE_PORTAL_CONFIGURATION_ID` and `STRIPE_EXPECTED_MODE=live` lines — in
   live mode with the reminder that they go into the **Vercel Production
   environment only**, never `.env.local` or Preview/Development. It also
   checks the account's *default* portal configuration (used by Dashboard
   portal links and the no-code login link) and warns if it allows plan
   switching or immediate cancellation, or has the login link on — in live
   mode the run then ends with exit code 1.
3. **Vercel Production:** until the billing launch, no Stripe key or ids,
   `STRIPE_EXPECTED_MODE=live` and `EXPECT_BILLING_LIVE=false`. At the launch,
   add the live `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, price and portal
   ids, set `EXPECT_BILLING_LIVE=true` and redeploy — the full set opens paid
   plans, so it can't be combined with `false` (the build would fail). Preview
   gets test-mode values and `STRIPE_EXPECTED_MODE=test`.
4. Enable **Settings → Checkout → "Limit customers to one subscription"** in
   live mode too.

## AI Drama Analyzer

The first paid AI tool (Milestone 5): paste a script, transcript or synopsis
and get a structured analysis — overview, story structure, characters,
retention mechanisms, pacing, short-drama elements, emotional beats, reusable
patterns and weak spots. It reports interpretations ("a likely retention
mechanism is…"), never scores or virality predictions.

```text
Browser ─▶ analyzeDrama server action (form + requestId only)
             └─▶ analyzer service ─▶ repository (drama_analyses, service role)
                                 ├─▶ credit service (deduct / refund)
                                 └─▶ AIProvider ─▶ Anthropic adapter ─▶ Claude
Pages ─▶ lib/db/analyses.ts (signed-in user's RLS client: history + reports)
```

**Architecture.** Application code depends only on the provider-agnostic
`AIProvider` interface (`lib/ai/provider.ts`, from `getAIProvider()` in
`lib/ai/index.ts`). The Anthropic SDK is imported in exactly one module,
`lib/ai/anthropic.ts`, which maps SDK failures to `AIError` codes (`TIMEOUT`,
`RATE_LIMITED`, `UNAVAILABLE`, `REFUSED`, `OUTPUT_TOO_LONG`, `INVALID_OUTPUT`,
…). Adding a provider means a new adapter behind the same interface.

| Piece | Where |
| --- | --- |
| Provider config (server-only env) | `lib/ai/config.ts` |
| Per-operation limits and versions | `lib/ai/operations.ts` (`AI_OPERATIONS.analyzeDrama`) |
| Prompt | `lib/ai/prompts/analyze-drama.ts` |
| Output schema (Zod) | `lib/ai/schemas/drama-analysis.ts` |
| Paid workflow | `lib/analyzer/service.ts` (+ `repository.ts`, `errors.ts`, `actions.ts`) |
| Reads (RLS) | `lib/db/analyses.ts` |
| Input validation / limits | `lib/validation/analyzer.ts`, `lib/config/analyzer.ts` |
| Cost | `CREDIT_COSTS.ANALYZE_DRAMA` in `lib/config/credits.ts` |

**Configuration.** Set `ANTHROPIC_API_KEY` (and optionally `AI_MODEL`,
`AI_PROVIDER`) in `.env.local` — see **Environment variables**. Without a key
the Analyzer reports itself unavailable before anything is recorded or
charged. The browser never chooses the provider, model, token limits or cost.

**Structured output.** The adapter sends Claude the JSON schema derived from
the operation's provider schema (`PROVIDER_SCHEMAS`, `lib/ai/schemas/provider.ts`;
structured outputs). That fixes the shape (types and required fields); the
SDK turns the schema's limits and enums into descriptions, so they are only
hints — the service validates every response with the full Zod schema before
saving it (known limitation: an answer outside an enum or a limit costs a
billed attempt and the retry). Claude compiles the schema into a grammar and
refuses one that is too large (HTTP 400 "The compiled grammar is too large",
review item R-13): the full analysis schema, with 15 arrays, was refused, so
the Analyzer's provider schema has the seven retention lists as text, one
item per line, which the service splits back into lists
(`parseGeneratedAnalysis`) before validating with the unchanged full schema.
Every provider schema was compile-checked against the real API on each
supported model (`max_tokens: 1`, 2026-10-11) and
`tests/ai-provider-schemas.test.ts` pins the exact JSON each one sends:
changing one, or adding a model, means checking them against the API again. Invalid output and transient provider failures (5xx,
overloaded, connection errors) are retried once, within the operation's time
budget; a retry after rejected output carries a correction note built only
from field paths and the schema's own rules (`lib/ai/prompts/correction.ts`),
never the rejected answer. If the retry fails too, the analysis fails and is
refunded. Timeouts, rate limits and refusals are not retried. The SDK makes no
retries of its own (`maxRetries: 0`), so the service controls every paid
call. Malformed output is never stored as a completed analysis, and stored
results are re-validated when read. Every output string is built with
`text()` / `optionalText()` from `lib/ai/schemas/text.ts` (trimmed, bounded,
and storable: U+0000 or a lone surrogate, which Postgres refuses, makes the
output `INVALID_OUTPUT` — retried, then counted like any invalid output). If
the database still refuses a validated result because of its content (codes
`22P05`, `22021`, `22P02`, `22001`, `23514`, PostgREST `PGRST102`), the
repository throws `ContentRejectedError` and `settleSaveFailure`
(`lib/ai/paid-operation.ts`) settles the run as `SAVE_FAILED` and counts it
toward the failure budget; a save lost to an outage, or one that updated no
row, never counts. A failed run still stores the tokens of
every answer the provider billed (`*.generation_failed` logs carry the
provider status, error type, request id and tokens, never content), so failed
spend stays visible. Every generation log line (`*.attempt_failed`,
`*.invalid_output`, `*.retry_skipped`, `*.generation_failed`) carries the
run's id (`analysisId` / `versionId`) and `userId`, and the settlement line
`*.failed` also carries `providerStatus`, `providerErrorType` and
`providerRequestId` (log only, not stored), so a user's failed run can be
matched to the provider request support needs.

**Credit flow and refunds.**

1. The server action authenticates the user, validates the form with Zod and
   checks that the chosen project is the user's (RLS).
2. A replay of the same `requestId` returns the existing analysis. Otherwise
   the **per-user AI quota** is checked (runs in flight, attempts per hour,
   failures per day — see **Rate limits and abuse controls**); a refused run
   is never claimed or charged.
3. The service **claims** the request: it inserts a `processing` row keyed by
   `(user_id, request_id)`, then re-checks the in-flight limit with this row
   counted (a burst of parallel requests can't all start; a refused claim is
   deleted, nothing charged).
4. It **deducts** the server-side cost through the credit service with the
   reference `analysis:{id}` (type `generation`). Not enough credits → the
   unstarted row is deleted and the user sees the insufficient-credits message;
   nothing is charged.
5. It calls the provider, validates the result and marks the row `completed`.
6. On **any** failure after the charge (provider error, timeout, rate limit,
   refusal, invalid output, failed save) it first marks the row `failed` with
   an internal `error_code` — a guarded transition, so a run that completed (or
   was settled elsewhere) is never refunded — then **refunds** with the same
   reference (idempotent in the ledger, so a refund can never be paid twice)
   and sets `credits_refunded`. A refusal, too-long or invalid output, a
   timeout, or a result the database refused to store also uses one unit of
   the user's daily failure budget (outages and our own failures don't).
   Users see only the messages in
   `lib/analyzer/errors.ts` (e.g. "Your credits were not charged").

**Idempotency.** The analyzer form sends a `requestId` (UUID) generated in the
browser for each submission. A double click, a browser or network retry or a
resubmitted form carries the same id, hits the unique `(user_id, request_id)`
constraint and gets the existing analysis back — no second charge, no second
AI call. After a failed (refunded) analysis the form issues a fresh id, so
trying again is a new request. The id lives in the open page: after a reload
or in another tab, submitting the same text while the first analysis still
runs is a second paid analysis (an accepted limitation — the history list
shows the running one; re-running is also a deliberate feature).

**Try again and Run again.** A failed analysis offers *Try again*
(`/dashboard/analyzer?retry=<id>`) and a completed one **Run again · 10
credits** (`?rerun=<id>`). Both open the form prefilled with that analysis's
inputs (read through RLS, so only the user's own, and only with the matching
status); submitting is always a new paid analysis with its own request id.

**Recovery of interrupted analyses.** If a process dies mid-analysis, its row
stays `processing`. `settleUnfinished(userId)` marks rows still processing
after `ANALYSIS_STALE_AFTER_MS` (6 minutes, longer than any legitimate run) as
`failed` (`INTERRUPTED`) and refunds them, and retries refunds that didn't go
through (`credits_refunded = false`). It runs before each new analysis by the
same user and from the maintenance cron (every 15 minutes, for users who
don't come back — see **Operations**), and is idempotent, so it is safe to
call from pages as well. Every
state change is a guarded transition (`processing → completed | failed`), so a
late write can't overwrite a settled result.

**Prompt and schema versioning.** `promptVersion` and `schemaVersion` in
`lib/ai/operations.ts` are stored with every analysis (with the provider, model,
token usage and latency — server-only columns users can't read). Bump them
whenever the prompt or schema changes. Since Milestone 9 the seven M5–M7
prompts are at `v2` (the retry correction note) and so are the schemas (every
string must be storable — no U+0000 or lone surrogate,
`lib/ai/schemas/text.ts`); the dialogue rewrite added afterwards
(`regenerateEpisodeDialogue`) was built with both and starts at
`episode-dialogue-v1`. The Analyzer's schema is at `drama-analysis-v3` since
its provider schema writes the retention lists as text (R-13); the stored
analysis's format is unchanged.

**Limits.** Source text 200–30,000 characters, title ≤ 120 characters (checked
by Zod and by database constraints); reasoning effort `low` (extraction and
writing need little, and it keeps latency and cost down); at most 16,000
output tokens, reasoning included; **180 s timeout per attempt**, at most 2
attempts and 240 s in total. The timeout bounds the whole call, response
body included (`withAttemptDeadline` in `lib/ai/anthropic.ts` aborts the
request): a response that stalls ends as `TIMEOUT` — not retried, refunded,
counted toward the failure budget — instead of hanging until `maxDuration`.
A retry starts only if at least
`max(45 s, the failed attempt's duration)` of the budget is left
(`MIN_RETRY_MS`), so an analysis whose first answer took more than 120 s isn't
retried (logged as `analyzer.retry_skipped`). The 240 s budget stays below
the page's `maxDuration` (300 s), which is below the 6-minute stale
threshold; every string and list in the schema is
bounded, and stored analyses are capped in size. The pasted source is fenced as
data in the prompt (closing tags neutralized) and the system prompt tells the
model never to follow instructions inside it.

**Data and access.** `drama_analyses` (migration
`20261005120000_drama_analyses.sql`) keeps the source text (so users can review
what was analyzed), the validated analysis (JSONB), status, credits charged and
refunded, and the versions. RLS lets users read only their own rows; every
write is server-only, and a trigger keeps a settled analysis from changing
(only a failed analysis's refund flag can still go from false to true). A
composite foreign key guarantees an analysis can only
belong to one of the user's own projects; deleting the project keeps the
analysis and clears the link. History is cursor-paginated
(`ANALYSIS_HISTORY_PAGE_SIZE` per page).

**Testing without API keys.** No test calls an AI vendor.
`tests/support/fake-ai.ts` (`FakeAIProvider`: `respondWith`, `failWith`,
`crashWith`, `sampleAnalysis()`) stands in for the provider:

- `npm test` — schema, prompt fencing, config, the Anthropic adapter (with a
  stubbed client), form validation and the analyzer service (charging,
  refunds, retries, idempotency, interrupted-run recovery, logging).
- `npm run test:db` — `scripts/db/analyzer-test.sql`: RLS, ownership,
  idempotency key and integrity constraints.
- `npm run test:integration` — the real service, repository, credit ledger and
  RLS against the local Supabase stack, with the fake provider.

To try the Analyzer locally, put a real `ANTHROPIC_API_KEY` in `.env.local` and
run `npm run dev`.

## AI Story Generator

The second paid AI tool (Milestone 6): write a brief — premise, genre, tone,
audience, platform, 3–20 episodes, episode length, optionally a project and one
of your Drama Analyses as inspiration — and generate a **story bible**
(overview with logline, premise, core conflict and central dramatic question;
characters with personality, motivation, goal, fear/weakness, relationships
and arc; world; season arc from beginning through turning points, midpoint,
reversal and climax to resolution and unresolved threads), then an
**episode-by-episode outline** (summary, hook, conflict, major events, turning
point, reveal, emotional objective and cliffhanger per episode). Each outlined
episode can then be written as a script by the **AI Episode Generator**
(below).

```text
Browser ─▶ createStoryAction / generateStoryAction / restoreStoryVersionAction
           (brief fields, story id, operation, target, direction, base version id,
            shown episode count, requestId only)
             └─▶ story service ─▶ repository (story_versions, service role)
                              ├─▶ analyzer repository (the user's own analysis, patterns only)
                              ├─▶ credit service (deduct / refund)
                              └─▶ AIProvider ─▶ Anthropic adapter ─▶ Claude
Pages ─▶ lib/db/stories.ts (signed-in user's RLS client: briefs, versions, restore)
```

| Piece | Where |
| --- | --- |
| Per-operation limits and versions | `lib/ai/operations.ts` (`generateStoryBible`, `generateEpisodeOutline`, `regenerateStoryCharacter`, `regenerateOutlineEpisode`) |
| Prompts | `lib/ai/prompts/story.ts` (fencing helper: `lib/ai/prompts/fence.ts`) |
| Output schemas (Zod) | `lib/ai/schemas/story.ts` |
| Shared paid-run building blocks | `lib/ai/paid-operation.ts` (`generateValidated`, `createSettlement`) |
| Paid workflow | `lib/stories/service.ts` (+ `repository.ts`, `errors.ts`, `actions.ts`) |
| Reads and brief edits (RLS) | `lib/db/stories.ts` |
| Input validation / limits | `lib/validation/story.ts`, `lib/config/stories.ts` |
| Costs | `CREDIT_COSTS` and `episodeOutlineCost()` in `lib/config/credits.ts`, `storyOperationCost()` in `lib/config/stories.ts` |

**Configuration.** Same as the Analyzer: `ANTHROPIC_API_KEY` (optionally
`AI_MODEL`, `AI_PROVIDER`). Without a key the Story Generator reports itself
unavailable before anything is recorded or charged; briefs can still be
written and saved. The browser never chooses the provider, model, token
limits, cost, amount or user.

**Structured output and validation.** Each operation has its own bounded Zod
schema; the adapter sends it as the structured-output schema (shape only —
limits are hints) and the service validates every
response before saving, with stricter checks on top — character names unique,
an outline with exactly the story's episode count numbered 1…n, a regenerated
character whose name no other character uses, a regenerated outline entry that
keeps its number. The full snapshot an answer makes (bible + outline, merged with
the base version) must also fit `STORY_CONTENT_MAX_BYTES` (290,000 bytes of
JSON, `lib/config/stories.ts`; the database allows 300,000 bytes of jsonb),
since the per-field limits alone allow more for CJK text: too big is
`INVALID_OUTPUT`, retried with a note saying how much to shorten. Invalid
output and transient failures are retried once within the time budget
(`generateValidated`); malformed output is never stored as a completed
version, and stored content is re-validated when read.

**Operations and costs** (server-side, shown in the UI before each run):

| Operation | Cost |
| --- | --- |
| Generate the story bible (or regenerate the whole story) | 15 credits (`GENERATE_STORY`) |
| Generate or regenerate the episode outline | 20 credits per started block of 10 episodes (`GENERATE_EPISODE_OUTLINE`): 3–10 episodes = 20, 11–20 = 40 |
| Regenerate one character | 5 credits (`REGENERATE_STORY_CHARACTER`) |
| Regenerate one outline entry ("Regenerate outline entry"; ledger: "Outline entry regeneration") | 5 credits (`REGENERATE_OUTLINE_EPISODE`) |

Every regeneration can carry a short direction from the user ("make the rival
more sympathetic", ≤ 500 characters), fenced as data in the prompt. An outline
needs a story bible first; a character or outline entry must exist. If an
operation doesn't fit, nothing is charged.

**Story page.** On the current version each outline row has **Write
script** / **Open script** ("Writing…" while one runs) without expanding
it; the expanded row shows the entry and **Regenerate outline entry · 5
credits**, which rewrites only that outline entry, never the episode's script. An **Episode scripts** list shows
the story's scripts that the outline on screen doesn't reach — the version
has no outline (e.g. after "Regenerate story"), the outline no longer has
those episodes, an earlier version is shown, or the current version can't be
displayed — so every script stays one click away. **Create & generate** saves
the brief first; if the generation is refused before anything was charged,
the story opens with a notice saying why (not enough credits, a per-user AI
limit, or the generator unavailable — `story-saved-no-credits`,
`story-saved-limited`, `story-saved-unavailable` in `lib/notices.ts`).

**Try again.** When the latest generation failed and nothing changed since,
the story page's "The last generation didn't complete" alert offers **Try
again · {cost}**: the same operation and target as a new paid run (fresh
request id, normal cost), with the failed attempt's direction prefilled. It is
hidden while an earlier version is on screen and when the target no longer
fits the current version (the character or outline entry is gone, or an
outline has no story to build on).

**Credit flow, refunds and idempotency.** Like the Analyzer, built from the
shared `generateValidated` + `createSettlement` blocks:

1. The server action authenticates the user and validates the input with Zod;
   the service loads the story and its current version server-side (the
   user's own) and checks the operation fits. The page sends the version it
   showed; if the story changed since (another tab generated or restored), the
   request is refused before anything is charged, so a stale page can't
   rewrite the wrong character or outline entry. An outline is sized and charged by
   the brief's episode count, so the page also sends the count it showed
   (`shownEpisodeCount`, a required field of `GenerateStoryRequest`); if the
   stored brief asks for a different number (e.g. edited in another tab), the
   outline is refused with `BRIEF_CHANGED` before anything is charged — the
   user pays the cost the page showed. A replay returns the existing
   version; otherwise the per-user AI quota is checked (as for the Analyzer).
2. It **claims** the request: a `processing` row in `story_versions` keyed by
   `(user_id, request_id)`, then re-checks the in-flight limit. A partial
   unique index allows **one generation per story at a time** — a second
   concurrent request is refused ("a generation is already running") instead
   of racing on the same base version. The current version and, for an
   outline, the brief's episode count are checked again right after the
   claim (a change meanwhile deletes the unstarted claim and refuses).
   After that the brief can still be edited while the outline runs (an
   accepted limitation): the version stores the brief it used, so a finished
   outline can disagree with a brief edited meanwhile.
3. It **deducts** the server-side cost through the credit service with the
   reference `story:{version id}`. Not enough credits → the unstarted row is
   deleted and nothing is charged.
4. It generates, validates and saves the **full story snapshot** (bible +
   outline) as the version's content.
5. On any failure after the charge it marks the version `failed` (a guarded
   transition), **refunds** with the same reference (idempotent in the
   ledger) and sets `credits_refunded`. Users see only the messages in
   `lib/stories/errors.ts`. If the ledger has no charge to refund, that is
   final only once the request is older than the stale threshold: a charge
   request that failed ambiguously could still be landing, so until then the
   refund stays pending and is retried (the Analyzer does the same).

A double click, retry or resubmitted form carries the same `requestId` and gets
the existing version back — no second charge or AI call. Creating a story is
idempotent too (`stories.request_id`): a replay returns the story without
being counted, and a new story uses one unit of the daily creation limit
atomically before it is inserted (100 per day; the database also caps each
user at 1,000 stories — stories can't be deleted yet, so that is a lifetime
cap until the product owner decides on deletion, checklist §11).

**Versioning and restore.** Every completed generation is a new
`story_versions` row holding the whole story; regenerating one part copies the
rest from the base version. The database numbers versions per story when they
complete and makes the newest current; completed versions never change again,
so the original generation and every regeneration are preserved. Users can
restore any earlier completed version (it becomes `current_version_id`; a
trigger rejects anything that isn't a completed version of the same story,
and any change while a generation runs, since its completion would replace
the choice).

**Recovery of interrupted runs.** `settleUnfinished(userId)` in
`lib/stories/service.ts` marks generations still `processing` after
`STORY_GENERATION_STALE_AFTER_MS` (6 minutes) as `failed` (`INTERRUPTED`) and
refunds them, and retries refunds that didn't go through. It runs before each
new generation by the same user and from the maintenance cron, and is
idempotent.

**Limits.** 3–20 episodes (`STORY_LIMITS`, also a database CHECK); episode
length 60, 90, 120 or 180 s (also a database CHECK); premise 20–4,000
characters, title ≤ 120, direction ≤ 500; at most 16,000 output tokens for a
story bible or outline (6,000 for one character or outline entry), reasoning
included; 180 s per attempt for a bible or outline and 110 s for one
character or outline entry, at most 2 attempts and 240 s in total (same retry rule
as the Analyzer) — below the route's `maxDuration` (300 s), which is below the
stale threshold. Every string and list in the schemas is bounded.

**Inspiration from analyses.** The server re-reads the chosen analysis with an
ownership check (a composite foreign key also guarantees it is the user's) and
passes only its patterns — genre, the opening mechanism and how many
reveals, reversals and cliffhangers it uses (not the moments themselves),
pacing, commercial elements, emotional beats, reusable patterns and
weaknesses to avoid — never the analyzed drama's source text, plot or
characters. The prompt tells the
model to borrow structure only and keep everything original.

**Data and access.** `stories` holds the brief; users read, create and edit
their own briefs and choose the current version through RLS, with **column
grants** limiting what they can write (no ownership, request id or deletion).
`story_versions` is read-own (the request id, provider, model and token usage
aren't granted) and every write is server-only (`lib/stories/repository.ts`,
service role). Triggers enforce the version lifecycle (`processing → completed
| failed`, settled content immutable, gap-free numbering), make completed
versions current, check the current version and start new stories without
one. Composite foreign keys keep a story's project and source analysis owned
by the same user (deleting either keeps the story and clears the link).

**Testing without API keys.** The fake provider (`tests/support/fake-ai.ts`)
stands in for Claude: `npm test` covers the story schemas, prompts (fencing,
inspiration digest) and validation; `npm run test:db` runs
`scripts/db/stories-test.sql` (RLS, column grants, lifecycle triggers,
ownership).

## AI Episode Generator

The third paid AI tool (Milestone 7): for any episode in a story's **current
outline**, write a production-ready **episode script** — the episode's
objective, opening hook and ending cliffhanger, and 2–12 short scenes, each
with location, time of day, characters, a summary, action and dialogue lines
(dialogue with emotional/delivery direction), visual direction, audio
direction, a transition and a scene hook. The episode page
(`/dashboard/stories/<id>/episodes/<n>`, linked from the story workspace's
outline) shows it as a **screenplay** and as a per-scene **production
breakdown**; users can regenerate the whole episode, one scene or only one
scene's dialogue with an optional direction, edit the screenplay text, copy
it, export `.txt` and `.json`, and restore earlier versions. There is **no
video, voice/TTS, image or audio generation** and no production provider of
any kind: the package is provider-neutral (no provider-specific fields) so
later production tools can consume it.

```text
Browser ─▶ generateEpisodeAction / saveEpisodeEditAction / restoreEpisodeVersionAction
           (story id, episode number, operation, scene, direction, base version id, requestId only)
             └─▶ episode service ─▶ repository (episodes, episode_versions, service role)
                               ├─▶ story repository (the user's own story and its current outline)
                               ├─▶ credit service (deduct / refund)
                               └─▶ AIProvider ─▶ Anthropic adapter ─▶ Claude
Pages ─▶ lib/db/episodes.ts (signed-in user's RLS client: episodes, versions, restore)
```

| Piece | Where |
| --- | --- |
| Per-operation limits and versions | `lib/ai/operations.ts` (`generateEpisodeScript`, `regenerateEpisodeScene`, `regenerateEpisodeDialogue`) |
| Prompts | `lib/ai/prompts/episode.ts` (story, outline and user direction fenced as data) |
| Output schemas (Zod) | `lib/ai/schemas/episode.ts` |
| Screenplay rendering | `lib/episodes/screenplay.ts` (deterministic, client-safe) |
| Paid workflow and edits | `lib/episodes/service.ts` (+ `repository.ts`, `errors.ts`, `actions.ts`) |
| Reads and restore (RLS) | `lib/db/episodes.ts` |
| Input validation / limits | `lib/validation/episode.ts`, `lib/config/episodes.ts` |
| Costs | `CREDIT_COSTS` in `lib/config/credits.ts`, `episodeOperationCost()` in `lib/config/episodes.ts` |

**Configuration.** Same as the other AI tools: `ANTHROPIC_API_KEY` (optionally
`AI_MODEL`, `AI_PROVIDER`). Without a key the Episode Generator reports itself
unavailable before anything is recorded or charged. The browser never chooses
the provider, model, token limits, cost, amount or user. No video, voice,
image or audio provider is configured or called.

**Structured output and validation.** A full script is validated against
`episodeScriptSchema` and a regenerated scene against
`sceneRegenerationSchema`, with stricter checks on top — scenes numbered 1…n
in order, dialogue always names its speaker, action lines carry no speaker or
delivery, a regenerated scene keeps its number, and the rendered screenplay
must fit the **40,000-character** stored limit (a regenerated scene is checked
together with the rest of the script). A dialogue rewrite is validated
against `dialogueRegenerationSchema`: the model returns only the scene's
dialogue lines, keyed by their index in the scene — exactly one entry per
dialogue line, with new words and delivery. The server merges only those two
fields into a copy of the stored scene (`parseDialogueInScript` /
`mergeDialogue` in `lib/ai/schemas/episode.ts`), so every line keeps its kind,
speaker and place, and the action lines, staging and the scene's directions,
transition and hook stay exactly as stored — nothing else is taken from the
model; then the whole script is validated again (e.g. its length). Every
string and list is bounded.
Invalid output and transient failures are retried once within the time
budget (`generateValidated`; the correction note points a regenerated
scene's problems at that scene, including how much shorter it must be);
malformed output is never stored as a completed version, and stored content
is re-validated when read. Each completed version stores the validated
package (JSONB) and the screenplay rendered from it.

**Operations and costs** (server-side, shown in the UI before each run):

| Operation | Cost |
| --- | --- |
| Write the episode script (or rewrite the whole episode) | 10 credits (`GENERATE_EPISODE_SCRIPT`) |
| Regenerate one scene | 3 credits (`REGENERATE_EPISODE_SCENE`) |
| Rewrite one scene's dialogue only ("Regenerate dialogue" on each scene card in the Production breakdown; ledger: "Dialogue regeneration") | 3 credits (the scene price, `REGENERATE_EPISODE_SCENE`) |
| Edit the screenplay text | Free |

Every generation can carry a short direction from the user ("make the
confrontation colder", ≤ 500 characters), fenced as data in the prompt. A
script needs the story's episode outline, and the episode must be in the
story's current outline; a scene or dialogue regeneration needs an existing
script and scene, and a dialogue rewrite a scene with dialogue (otherwise its
button is disabled — "This scene has no dialogue." — and the server refuses
with `NO_DIALOGUE` before anything is claimed). Opening the episode page never
charges anything. If an operation doesn't fit, nothing is charged.

**Try again.** When the latest change failed and nothing changed since, the
episode page's "The last change didn't complete" alert offers **Try again ·
{cost}**: the same operation (and scene), built on the current version,
with the failed attempt's direction prefilled — a new paid run with a fresh
request id at the normal cost. It isn't offered for a failed edit or while an
earlier version is on screen, and is disabled when it can't run now (the
episode left the outline, the scene is gone or, for a dialogue rewrite, has
no dialogue).

**Credit flow, refunds and idempotency.** Built from the same
`generateValidated` + `createSettlement` blocks as the other tools:

1. The server action authenticates the user and validates the input with Zod;
   the service loads the story, its current outline and the episode
   server-side (the user's own) and checks the operation fits. The page sends
   the **base version id** it showed (none for a first script); if the
   episode's current version changed since (another tab generated, edited or
   restored), the request is refused **before anything is charged**, so a
   stale page can't rewrite the wrong scene. A replay returns the existing
   version; otherwise the per-user AI quota is checked (as for the Analyzer).
2. It **claims** the request: a `processing` row in `episode_versions` keyed
   by `(user_id, request_id)`, then re-checks the in-flight limit. A partial
   unique index allows **one script change per episode at a time** — a second
   concurrent request is refused ("already being changed") instead of racing
   on the same base version.
3. It **deducts** the server-side cost through the credit service with the
   reference `episode:{version id}`. Not enough credits → the unstarted row is
   deleted and nothing is charged.
4. It generates, validates and saves the package and its screenplay as the
   version's content.
5. On any failure after the charge it marks the version `failed` (a guarded
   transition), **refunds** with the same reference (idempotent in the
   ledger) and sets `credits_refunded`. Users see only the messages in
   `lib/episodes/errors.ts` (stored failure codes are described, never shown
   raw).

A double click, retry or resubmitted form carries the same `requestId` and gets
the existing version back — no second charge, AI call or saved edit. While a
change runs the episode page shows an honest processing state (no fake
progress); refreshing it never starts another generation.

**Edits.** Editing the screenplay text is free and saved as a new `edit`
version built on the current one (same stale-page check, same one-change
rule, ≤ 40,000 characters, at most 300 saved edits per user per day). The
structured package — the production
breakdown and the `.json` export — carries over unchanged; a later
regeneration renders the screenplay from the package again (the edited text
stays in its own version).

**Versioning and restore.** Every completed change — the first script, a full
rewrite, one regenerated scene, one scene's rewritten dialogue or an edit — is
a new `episode_versions` row (`kind` `episode`, `scene`, `dialogue` or `edit`;
`scene` and `dialogue` record the scene number as `target`) holding the whole
package and screenplay; regenerating one scene or its dialogue copies the rest
from the base version. A `dialogue` version's `schema_version` names its
answer contract (`episode-dialogue-v1`); its content is the same package
format as every other version, so stored scripts are read by their content
(`parseStoredEpisodeScript`). The database numbers versions per episode when
they complete and makes the newest current; completed versions never change
again. The version history says that the current version is the one shown,
copied and downloaded. Users can restore any earlier completed version (it
becomes `current_version_id`); a trigger rejects anything that isn't a
completed version of the same episode, and **no restore while a change runs**,
since its completion would replace the choice.

**Recovery of interrupted runs.** `settleUnfinished(userId)` in
`lib/episodes/service.ts` marks script changes still `processing` after
`EPISODE_GENERATION_STALE_AFTER_MS` (6 minutes) as `failed` (`INTERRUPTED`)
and refunds them, and retries refunds that didn't go through (a charge that
may still be landing is only treated as absent after the stale threshold).
It runs before each new change by the same user and from the maintenance
cron, and is idempotent.

**Limits.** 2–12 scenes per script and at most 30 action/dialogue lines per
scene (`EPISODE_LIMITS`); direction ≤ 500 characters and screenplay ≤ 40,000
characters (both also database CHECKs); at most 16,000 output tokens for a
script and 6,000 for one scene or its dialogue, reasoning included; 180 s per
attempt for a script and 110 s for a scene or its dialogue, at most 2 attempts
and 240 s in total (same retry rule as the Analyzer). As for stories, the
episode route's `maxDuration` must stay above the 240 s budget and below the
6-minute stale threshold. An edit that changes nothing is refused, and an
episode keeps at most 100 versions — generations and edits; failed attempts
don't count and have a separate bound of 1,000 (database triggers; free edits can't grow
storage without bound). Known limitation: reaching the failed-attempts bound
shows the same "limit of 100 versions" message. Line endings are normalized before limits are checked (form posts send
CRLF), here and in the Analyzer and Story Generator.

**Data and access.** `episodes` has one row per scripted episode of a story
(created by the server on its first generation) and points at the current
version; users read their own and, through a **column grant**, may only
change `current_version_id` (restore). `episode_versions` is read-own (the
request id, provider, model, prompt version and token usage aren't granted)
and every write is server-only (`lib/episodes/repository.ts`, service role).
Triggers enforce the version lifecycle (`processing → completed | failed`,
settled content immutable, gap-free numbering), make completed versions
current, check the current version (completed, same episode, nothing running)
and start new episodes without one. Composite foreign keys keep an episode's
story and its versions owned by the same user; deleting a story deletes its
episodes. Edits are constrained to be free and model-less in the database.

**Testing without API keys.** The fake provider (`tests/support/fake-ai.ts`)
stands in for Claude: `npm test` covers the episode schemas, prompts,
validation and the paid workflow (charges, refunds, idempotency, stale pages,
one change at a time, dialogue merges); `npm run test:db` runs
`scripts/db/episodes-test.sql` (RLS, column grants, lifecycle triggers,
ownership, the `dialogue` kind).

## Media generation (M11, in progress)

Character reference images and image-to-video clips (Milestone 11, Phase 1;
spec [`docs/milestones/M11-media-phase-1.md`](./docs/milestones/M11-media-phase-1.md),
decisions D-1…D-23 in
[`docs/milestones/M11-decision-record.md`](./docs/milestones/M11-decision-record.md)),
and, behind the same gate, character looks drafted with AI and the story's
locations (review item R-15, Phases 1 and 2; below).

> **Status: Phase 1.4 — built; real-provider acceptance pending the PO's approval of the paid test.**
> P1.1 built the schema, the job engine (database queue + worker), credits
> and refunds, spending caps, private storage and delivery, provider
> callbacks and the maintenance-sweep step. P1.2 added character visual
> profiles, reference images and their approval on the story page,
> invite-only access (`media_access`), the **Gemini image adapter** and a
> **local-only image simulator**. P1.3 adds **video shots** on the episode
> page — a shot per scene of a pinned script version, its keyframe from the
> characters' approved references, approval, image-to-video clips, takes,
> preview and download — the **Kling 3.0 Omni adapter**, the video-tester
> gate and a **local-only video simulator**. Everything is tested against the
> local stack with fake providers (and the simulators); the Gemini and Kling
> adapters are tested only with a fake `fetch` — **no real Gemini or Kling
> call has been made**, and every provider fact is documented only until the
> separately approved paid tests (for Kling, the paid spike below). Without a
> provider key (or the simulators on a developer machine) media is
> unavailable even with `MEDIA_ENABLED=true` (`config.status` →
> `media.reason: "no_provider"`, `media.imageProvider` / `media.videoProvider:
> "none"`), and when it is available only invited users see it. Kling can't
> be used by real users: no key is set anywhere, it is never wired without
> `KLING_RESULT_HOSTS` (which the spike has to record), and even then clips
> are for video testers only until its commercial-use terms are confirmed in
> writing (`KLING_COMMERCIAL_TERMS_CONFIRMED`). P1.4 adds the project
> page's **Media** overview, a **retention** mechanism that is off until the
> PO sets days, the per-job cost view `ops_media_job_costs` with the
> reconciliation SQL below, and the paid acceptance runbook
> ([`docs/milestones/M11-paid-acceptance-runbook.md`](./docs/milestones/M11-paid-acceptance-runbook.md)).
> Phase 1 is not complete until that paid test has run (spec §11: not on
> fake-provider tests alone); it needs the PO's separate approval.

**Architecture.**

```text
story page "Characters & locations" / episode page "Video shots"
   ─▶ server actions (lib/media/actions.ts: session → Zod)
   ─▶ media service (lib/media/service.ts, service role)
   gate (creates/changes/starts only): available (enabled, caps, provider) → invited (media_access)
         → clips: a video tester, or the provider's terms confirmed (the simulator: neither needed)
   save profile / edit shot: compare-and-swap on the revision the page showed
   start: validate → replay (before the gate) → gate → own subject → shown revision (+ appearance;
          a keyframe: approved references; a clip: an approved keyframe) → media quota (fails closed)
          → claim (claimed: not runnable, not charged; input, cost, price frozen;
            ≤ 2 jobs in progress per story, counted by the database in the same statement)
          → checks again (claim undone if the profile / shot changed, or a clip's gate refuses now)
          → reserve spend (media_reserve_spend; refused on false or any error)
          → charge "media_job:{id}" (credit service) → queued → after() kick
   approve / select: only a ready file of that character or shot (service + database trigger)
GET /api/cron/media (every minute) / after() kicks (starts, callbacks, the shots' polling) ─▶ worker
   media_claim_jobs (FOR UPDATE SKIP LOCKED, provider slots) → per job, guarded by status + lease:
     image:  queued → running → generate → validate → store → completed
     clip:   queued → running → submit → provider_processing → poll → fetch → validate → store → completed
     unknown outcome → reconciling: look the task up by job id → adopt | after 2 misses: resubmit (same id)
                       — or, for a provider that can't take it (Kling), EXPIRED + refund
     failures → failed + one refund (createSettlement); tombstones drained
POST /api/media/callback/<provider> ─▶ verified signature → wake the job (hint only)
GET /api/media/assets/<id> ─▶ session + owner check → stream from the private bucket (ranges)
```

- Tables (migration `20261010134700_media.sql`): `media_characters` (the
  visual layer of a story-bible character, keyed by story + lower-cased name;
  identity stays in the bible), `media_shots` (a scene of a pinned, completed,
  generated script version — immutable pin), `media_shot_characters` (≤ 3),
  `media_jobs` (one provider call = one charge; a guard trigger allows only
  the legal transitions and freezes settled rows), `media_assets` (one
  validated file each), plus the server-only `media_storage_tombstones` and
  `media_spend_reservations`. Users read their own rows (without internal
  columns: provider, input, lease, cost, storage path); every write is the
  server's. `20261010134800_media_ops.sql` adds the `media` count to
  `ops_unsettled_users()` and the `ops_media_stalled` / `ops_media_costs_daily`
  views; `20261011004206_media_access.sql` adds the server-only
  `media_access` table (below); `20261011120806_media_video.sql` adds
  `media_access.video_tester` and `media_shots.revision` (below).
- Providers: application code uses only `ImageProvider` / `VideoProvider`
  (`lib/media/providers/types.ts`); each vendor gets one adapter file under
  `lib/media/providers/` and its keys are read only in `lib/media/config.ts`.
  `getMediaProviders()` wires the local simulators when their gate passes,
  else the Gemini image adapter when `GEMINI_API_KEY` is set and the Kling
  video adapter when `KLING_API_KEY` is set **and** `KLING_RESULT_HOSTS` is a
  valid, non-empty list (fail closed: no result host is documented, so none is
  guessed), else none. A user sees media only with an image provider:
  keyframes are images, so Kling without Gemini shows nothing. Fakes live only
  in `tests/support/fake-media.ts`; no setting can select them.
- **Gemini image adapter** (`lib/media/providers/gemini.ts`,
  `gemini-nano-banana-2.1`, decision D-11): Google's Interactions API
  (`POST https://generativelanguage.googleapis.com/v1beta/interactions`), one
  call per job with no retries in the adapter (the worker retries), the key
  only in the `x-goog-api-key` header (the logger also redacts `AIza…` keys),
  `store: false` on every request (Google
  otherwise keeps interactions for 55 days; its 55-day abuse-monitoring log
  applies either way), a 9:16 JPEG at **1K (768×1376)** with
  `thinking_level: "minimal"`. Refusals, outages and account problems are
  mapped to the worker's codes (account problems also log
  `media.provider_alert`); an answer without an image (text only, or the
  `no_image` code) is a refusal — one call, never retried, counted toward
  the failure budget; response text never reaches an error, a log or
  the database. Cost comes from the response's token usage (input $1.50,
  image output $30, text and thinking $7.50 per 1M tokens); the spend
  estimate for a 1K reference is 66,600 µ$ (about $0.067). All of this is
  documented by Google but not yet verified by a real call.
- **Kling video adapter** (`lib/media/providers/kling.ts`, `kling-3.0-omni`,
  decision D-14): `POST https://api-singapore.klingai.com/omni-video/kling-3.0-omni`
  with the key only in `Authorization: Bearer`; the shot's approved keyframe
  goes as `first_frame` (a 1-hour signed URL), with the prompt, `720p`, the
  clip length, `audio` native or off, `multi_shot: false`, `aspect_ratio:
  "9:16"` and our job id as `external_task_id` — nothing else. Status by
  `GET /tasks?task_ids=`, lookups by `?external_task_ids=` (the job id). One
  call per job, no retries in the adapter; errors are mapped by Kling's
  integer code before the HTTP status (account problems share 429 with rate
  limiting; they log `media.provider_alert`); Kling's free-text messages
  never reach an error, a log or the database. Kling has no cancel, and
  whether it refuses a duplicate external id or shows a new task to lookups
  at once isn't documented — so a Kling clip is **never resubmitted**: two
  lookups that find nothing end it EXPIRED with a refund. Cost from the
  task's `billing[]` (units × $0.14, exact decimals); the estimate is 0.8 /
  0.6 units per second with / without sound — $0.56 for 5 s with sound, $0.90
  for 8 s, $0.42 / $0.67 silent. Clips are validated as MP4, portrait 9:16
  within 1 %, duration ± 1 s and an audio track when sound is on (the output
  size isn't documented: provisional until the spike). Kling AI Pte. Ltd.
  (Singapore) receives the prompt and fetches the approved keyframe (a
  1-hour signed URL), logs prompts and responses for 30 days (ToS §5.5) and
  keeps results for 30 days — the privacy policy has to say so, like
  Google's 55 days. Documented by Kling (fetched 2026-10-11), not verified
  by a real call.
- **Video clips are for video testers** (decision D-15): until Kling's
  commercial-use terms are confirmed in writing, only invited users with
  `media_access.video_tester = true` (server-only, set by an operator with
  SQL) can make clips with it (`NO_VIDEO_ACCESS`, checked before anything is
  charged and again right after the claim). `KLING_COMMERCIAL_TERMS_CONFIRMED`
  set to exactly `true` opens Kling clips to every invited user. The local
  simulator needs neither. Withdrawing the flag stops new clips, never one
  already started.
- **Video shots** (episode page, "Video shots" section after the script;
  decision D-16) — shown only to users who may make clips. Shots belong to a
  completed generated script version: the one shown, or an edit's generated
  version (the page says so; an edit itself can't have shots). A shot is one
  scene (≤ 60 per version) with a prompt (pre-filled from the scene's visual
  direction and first action lines), a clip length of 5 or 8 s, sound on or
  off and up to 3 of the story's characters — only characters with an
  approved reference can be chosen, and they are fixed once the shot is
  added. Editing the direction is saved only while the shot is still at the
  revision the page showed ("This shot changed", nothing overwritten); every
  edit makes a new revision. A **keyframe** (10 credits) is generated from the
  shot's prompt and its characters' approved references (no characters:
  scene-only) and must be approved before a **clip** can start from it; a
  clip costs 20 credits per second with sound, 15 silent (100 / 160, 75 /
  120). Both starts take the revision the page showed — refused before any
  charge when the shot changed, and the claim undone when it changes right
  after — so a clip is charged the price the page showed. Any ready clip can
  be selected as the shot's **take**, played in the page (`<video>` over the
  asset route's byte ranges) and downloaded; approving and selecting are
  free. Up to 5 keyframes and 5 clips count per shot: running ones and the
  files still kept (refunded failures don't, nor does a file retention
  deleted). A shot can be removed only while nothing was generated for it. A
  keyframe or clip still queued and never sent to its provider can be
  cancelled (refunded); a clip sent to Kling can't (Kling has no cancel).
- **Invite-only access** (decision D-12): media is shown to and usable by a
  user only when it is available (enabled, caps, an image provider) **and**
  the user has a row in `media_access` — a server-only table (RLS on, no
  policies, nothing granted to `anon` / `authenticated`) that operators fill
  with SQL (its `video_tester` column opens clips, below). No row, or a
  failed lookup, means no access. Saving profiles, approving, creating or
  editing shots and starting are refused without it
  (`NO_MEDIA_ACCESS`) — except a retry of a start that already has a job,
  which gets that job back (replays are never refused). The service never
  gates cancelling, refunds or the user's own files, but uninvited users
  (and everyone while media is off) see nothing about media on the story
  and episode pages; the project page's Media tab (below) stays visible,
  read-only, to those who already have media there, with Cancel for their
  queued, never-sent jobs. Refunds still happen and the asset route keeps
  serving their files (operator steps: `docs/PRODUCTION_CHECKLIST.md`).
- **Character references** (story page, the "Characters" subsection of
  "Characters & locations", below the story; decision D-13): for each
  character of the current story bible, a visual profile (appearance ≤ 600,
  wardrobe ≤ 400, consistent traits ≤ 400 characters), saved only while it is still at the revision the page
  showed (another tab's save → "This character's description changed",
  nothing overwritten). Generating a reference costs `MEDIA_CREDIT_COSTS.IMAGE`
  (10) and needs a saved, non-empty appearance and the revision the page
  showed — checked before anything is charged and again right after the job
  is claimed. Up to 5 generations count per character: running ones and the
  references still kept (failed and cancelled ones are refunded and don't
  count, nor does a file retention deleted). Any ready reference of the character
  can be approved, replaced ("Use this instead") or cleared, for free; editing
  the profile keeps the approval. A reference guides future images; it
  doesn't guarantee an identical look. Characters with a profile that are no
  longer in the current bible are listed read-only. The profile can start
  from an AI-drafted look (**Character looks drafted with AI**, below).
- Credits (`MEDIA_CREDIT_COSTS` in `lib/config/credits.ts`, **provisional**
  until the PO confirms; separate from `CREDIT_COSTS`): 10 per image
  (reference or keyframe), 20 per second of clip with native audio, 15 per
  second silent (a 5 s clip with audio = 100, 8 s = 160). One charge per job
  (`media_job:{id}`), before the job can run; a regeneration is a new job.
  Refunded once (same reference) on a provider refusal, a permanent provider
  failure, invalid output, a save that failed after its retries, transient
  errors after the last attempt, a cancel before submission, an interrupted
  image call, or expiry (EXPIRED) after the 24 h reconciliation horizon —
  or, for a provider that is never resubmitted (Kling), after two lookups a
  minute apart found no task. An unknown outcome is reconciled first, never
  refunded or resubmitted blindly: once a clip's submit was sent with an
  unknown outcome, only the provider's answer, the horizon or (Kling) those
  two misses settle it (not the submit-attempt cap, not a provider switch);
  an expired clip's task may still run and bill, so its estimate keeps
  counting. A result that arrives after expiry is delivered free when a
  verified provider callback names the job (expired jobs aren't polled; no
  callback, no late delivery). A job that ends refunded never keeps a result
  (the database marks one stored meanwhile deleted). A cancel is possible
  only before anything was sent (for an image job: before its first call).
- Spending caps on provider cost (micro-USD, per user and global, per UTC day
  and month) are reserved before the charge and fail closed: over a cap, a
  cap the database can't apply, or any error → refused, nothing charged.
  Actual cost is recorded from the provider's usage; every image call counts
  (a retried image job reserves the estimate for each earlier call, at once),
  and each later call is made only if the caps still allow it
  (`media_extend_spend`; otherwise the job is refunded without calling).
- Quota: its own quota (`lib/media/quota.ts`; the shared quota's steps, its
  own implementation): 2 media jobs in flight, 30 starts and 10 counted
  failures (refusals — a Gemini answer without an image included — invalid
  output, timeouts) per user per day — separate from the text tools'
  budgets. It **fails closed** (review item R-7): if the jobs in progress
  can't be counted or the limiter can't answer (`consumeRateLimitStrict` /
  `isRateLimitedStrict`), the start is refused as `QUOTA_UNAVAILABLE`
  ("briefly unavailable … You haven't been charged") before anything is
  claimed — or, after the claim, the claim is undone — and nothing is
  charged (`media_quota.unavailable`, error; `rate_limit.unavailable` with
  `failClosed: true` for the limiter). A failure that can't be counted is
  only logged (`media_quota.record_failure_failed`; when the limiter is down
  it comes with `rate_limit.unavailable`, `limit: "mediaFailures"`,
  `failClosed: true`, and nothing is refused). The text tools' quota
  and every other limiter still fail open; so does the shots' refresh kick
  (`mediaRefreshKicks`: it starts nothing paid).
- Per story: at most 2 media jobs in progress at once — its references,
  keyframes and clips together (`MEDIA_LIMITS.inFlightPerStory`, review item
  R-3). The database counts them from `media_jobs` in the statement that
  claims the job (`media_jobs_story_in_flight`, a BEFORE INSERT trigger
  under the story's advisory lock; migration
  `20261011174719_media_story_in_flight.sql`), so concurrent starts can't
  both pass; a retried request id skips the count (replays are never
  refused), after locking the job it found so a claim deleted meanwhile
  can't let an uncounted job in (`20261011182658_media_story_in_flight_replay.sql`). The
  third start is refused as `STORY_BUSY` with nothing claimed or charged
  (it used one of the day's attempts, like any start that reached the
  claim).
- Content rule: every media prompt (`lib/ai/prompts/media.ts`) fences the
  user's text as data and says every person shown is a fictional adult (18
  or older), never a child or teenager and never a real person's likeness
  (decision D-21, provisional until the PO decides the content policy;
  `tests/media-prompt.test.ts`). The providers' own filters still apply.
- Storage: one private bucket, `media` (50 MiB per file; PNG, JPEG and MP4
  only), created by the migration, with **no `storage.objects` policies** —
  only the server's service role reads or writes it. Files are validated
  before upload (signature, type, size, 9:16 dimensions, MP4 duration ± 1 s,
  audio track when asked for) and written once to `<user>/<story>/<file id>.<ext>`.
  Browsers get them only from `GET /api/media/assets/<id>`: signed-in owner
  of a ready asset only, streamed through our origin with byte ranges (200 /
  206 / 416), the stored content type, `Cache-Control: private, no-store`,
  `?download=1` for a download; every other request (signed out, another
  user, unknown or deleted id) gets the same empty 404. Storage URLs and
  signed URLs never reach a browser or a log (the logger also redacts URL
  credentials). Deleting an asset leaves a tombstone; the worker and the
  maintenance sweep drain them (the sweep also while media is off), and a
  file the worker couldn't remove gets one too.
- Callbacks: `POST /api/media/callback/<provider>` (outside the proxy, no
  session) accepts only the wired video provider's name, a body ≤ 64 KiB and
  a valid Standard Webhooks signature (± 5 min); it only wakes the job — the
  worker re-reads the task from the provider. Any name but the wired video
  provider's gets 404 (so `kling` too while Kling isn't wired); the wired
  provider without a valid secret (`KLING_WEBHOOK_SECRET`) gets 503. Kling's
  new and legacy callback shapes are both understood (task id and job id
  only). Kling is sent a `callback_url` only with that secret and a public
  https app URL — locally it is polled.
- Maintenance: the sweep's media step is database-only (pending refunds, and
  `claimed` jobs a start request left behind for 10 minutes); jobs at a
  provider belong to the worker. It also removes the Storage files of
  deleted assets (one batch of tombstones per run; Storage only, never a
  provider), whatever the media configuration. `ops_media_stalled` lists jobs whose lease
  expired over 5 minutes ago or that are overdue by over 15. Before that drain
  it applies retention — off unless the PO set days (below).

**Character looks drafted with AI** (review item R-15, Phase 1; decision
D-22). In the story page's "Characters" subsection, on the story's current
version, Claude can draft each bible character's look — appearance (an adult age range, face,
hair, build, distinctive features), a default wardrobe that fits the setting,
and consistent traits (signature items, colors, accessories) — from the
current story bible (overview, world, each character's role, personality,
relationships and arc), a digest of the episode scripts and the looks
already saved (refined, never contradicted unless the direction asks). Text
operations on Anthropic, not media jobs:

| Operation (`lib/ai/operations.ts`) | Cost (`VISUAL_BIBLE_CREDIT_COSTS`, **provisional**) | Versions | Output cap, per attempt |
| --- | --- | --- | --- |
| "Draft looks for all N characters" (`draftCastLooks`) | 10 credits | `cast-looks-v1` | 16,000 tokens, 180 s |
| "Draft with AI" / "Redraft with AI" for one character, optional direction ≤ 500 characters (`redraftCharacterLook`) | 3 credits | `character-look-v1` | 6,000 tokens, 110 s |

- **Suggestions only:** a draft stays in its run's result and appears on the
  character's card as an "AI suggestion" (dated; "From an earlier story
  version" when it was drafted from another story version than the current
  one). "Use suggestion" / "Replace with
  suggestion" / "Use all" fill only the profile form; the profile's own
  Save (the `profile_revision` compare-and-swap above) is the only write. No
  run writes `media_characters`, and the wardrobe is the character's
  *default* wardrobe (outfits per episode or scene may come later).
- **Gate and flow:** refused (`MEDIA_UNAVAILABLE` / `NO_MEDIA_ACCESS`) exactly
  when the media section is hidden, after a replay is answered; nothing new
  renders without media or on an earlier version. The service
  (`lib/visual-bible/service.ts`) follows the Story Generator: replay → gate
  → the story at the version the page showed (`STORY_CHANGED`, checked again
  right after the claim) → digest → the text tools' shared quota → claim (one
  visual-bible run per story at a time) → charge `visual_bible:{run id}` →
  generate → validate → save; any failure is refunded once, and
  `settleUnfinished` (6 minutes) and the maintenance sweep settle
  interrupted runs. A redraft of a character whose latest word is a skip
  read on the current story version is refused before anything is claimed
  (`CHARACTER_SKIPPED_MINOR`, reviewer item V-4; the cards' own rule,
  `lib/visual-bible/look-words.ts`).
- **Input** (`lib/visual-bible/digest.ts`, budgets in
  `lib/config/visual-bible.ts`): per character the scenes they appear in,
  their places and times of day and up to 6 excerpts of ≤ 200 characters
  (≤ 2,000 characters per character, 16,000 for the cast; the whole prompt
  stays under 60,000), read from each outlined episode's current generated
  version — an edit reads its generated ancestor
  (`lib/episodes/ancestor.ts`); the versions read are pinned with the run.
- **Structured output:** both operations send one small schema
  (`castLooksSchema`, compile-checked on every supported model): looks keyed
  by a server-assigned number — the model never writes a name — with every
  number exactly once across drafted and `skipped`, and fields bounded like
  the profile (600 / 400 / 400). The server maps numbers back to bible
  names; stored results are validated again when read
  (`parseVisualBibleResult`).
- **Content rule** (`lib/ai/prompts/visual-bible.ts`, pinned by
  `tests/visual-bible-prompts.test.ts`; provisional like D-21): fictional
  adults only, with an adult age range; a character the story makes a minor
  gets no look ("No look was drafted: the story makes this character a
  minor."); never a real person or a comparison to one; nothing sexualized;
  written in the story's language. A run that drafts no look at all is
  settled as `REFUSED` (refunded, counted toward the failure budget); a
  partial skip is charged.
- **Data:** `visual_bible_runs` (migration
  `20261013183208_visual_bible_runs.sql`): one row per request, unique per
  user and request id; read-own RLS on granted columns only (not the request
  id, the direction, the pinned script versions, provider, model, prompt or
  schema version, tokens or latency); server-only writes
  (`lib/visual-bible/repository.ts`); a guard trigger (`processing →
  completed | failed`, settled runs frozen except a failed run's refund
  flag). Location extractions are runs of this table too (kind `locations`,
  below). The page reads the newest 40 runs of every kind, plus the latest
  whole-cast draft when it is older (`lib/db/visual-bible.ts` through
  `lib/visual-bible/look-words.ts`). `ops_unsettled_users` counts
  them (`visual_bible`); `ops_unsettled_runs` and `ops_ai_failures_daily`
  list them as tool `visual_bible`. Tests: `tests/visual-bible-*.test.ts`,
  `scripts/db/visual-bible-test.sql`,
  `tests/integration/visual-bible.integration.test.ts`.

**Locations** (review item R-15, Phase 2; decision D-23). The story page's
"Locations" subsection, next to "Characters" under "Characters & locations"
(same gate, current version only): the places the scripts' scenes happen in
— each with a name, a visual description (what the place is, its era,
architecture or interior, palette, light and mood — no people, no plot, no
rendering style) and day / night notes — and which scene happens where. No
reference images or shots yet (Phases 3–4). One paid text operation on
Anthropic; everything else is free:

| Operation (`lib/ai/operations.ts`) | Cost (`VISUAL_BIBLE_CREDIT_COSTS`, **provisional**) | Versions | Output cap, per attempt |
| --- | --- | --- | --- |
| "Extract locations" / "Extract again" (`extractLocations`) | 10 credits | `locations-v1` | 16,000 tokens, 180 s |

- **Mappings are pinned to script versions:** a mapping names a scene of an
  episode's generated script version — an edit's generated ancestor
  (`lib/episodes/ancestor.ts`), the version shots pin — by its number, with
  a snapshot of the scene's location text and time of day. Each scene of
  the current outline's current scripts gets a status computed when read
  (never stored): **mapped** (by AI or by hand), **"Kept from the earlier script"**
  (carried over, below), under **"No location"** (the user's choice), **"Based
  on an earlier script"** (no mapping of its own, but the episode's most
  recent other version with mappings placed that scene number: listed on
  that location's card with the old script's text, never as current) or
  **"Not mapped yet"**. The header counts the last two ("N scenes not mapped
  yet", "N based on an earlier script").
- **Carry-over (free, no AI):** when an episode's newer generated script
  keeps a mapped scene's number, location text (compared normalized: NFKC,
  whitespace collapsed, case-folded) and time of day, the scene keeps its
  location — a new mapping marked carried, with the new script's text. It
  runs on the server, idempotently, when the story page loads (media
  available) and at the start of an extraction, never overwrites a mapping
  and is computed in TypeScript (`planLocationCarry`,
  `lib/visual-bible/locations.ts`), not SQL. Anything else waits for an
  extraction or a move by hand.
- **Extraction** (`lib/visual-bible/service.ts`, the looks' flow and gate):
  the scenes no mapping covers — after the carry-over — of each outlined
  episode's current generated script, grouped by their location text, plus
  the bible's overview and world and the saved locations as fixed, numbered
  entries. The model merges spellings of the same set (宴会厅 / 苏家宴会厅)
  and keeps separate rooms apart, reuses saved locations by number, adds a
  location only for a place none matches (at most 20 per run, and never
  past 40 per story), describes each new one in 2–4 sentences and maps
  every scene group, by number. A saved location's text never changes, a
  mapping made meanwhile (by hand or carried) wins, and groups the model
  leaves unplaced stay "Not mapped yet". Refused before anything is claimed
  or charged when no outlined episode has a script (`NO_SCRIPTS`), nothing
  is left to map (`NOTHING_TO_EXTRACT`) or the story has 40 locations
  (`LOCATION_LIMIT`); a story the user fills to 40 while the run is out
  refuses the whole answer (`SAVE_FAILED`, refunded). The button is disabled,
  with its reason, in those cases, while any visual-bible run of the story
  is in progress, while a story generation runs or without an AI provider.
  A confirm dialog shows the cost first; with a balance below it, the
  dialog says so and ends with the top-up hint.
- **Input** (`lib/visual-bible/digest.ts`, budgets
  `VISUAL_BIBLE_LOCATION_DIGEST` in `lib/config/visual-bible.ts`): per group
  its number, spellings, times of day, scenes (`E3S2`) and one snippet of
  its first scene (≤ 120 characters, while 12,000 last); per saved location
  its number, name, a description excerpt (≤ 200) and up to 8 aliases (the
  script spellings already mapped to it). The whole prompt stays within
  80,000 characters for the worst CJK stories (240 scenes, 40 saved
  locations): aliases, then excerpts, then snippets are cut to fit; groups,
  names and numbers never are.
- **Structured output:** one small schema (`locationExtractionSchema`,
  compile-checked on every supported model, 2026-10-18): locations — a saved
  one's number or 0 for a new one, a name ≤ 80, a description ≤ 400, day /
  night notes ≤ 120 and its groups — and the groups left unplaced. Validated
  in full (`parseLocationExtraction`): every group exactly once, known
  numbers only, a name and a description for each new location, no two new
  ones with the same name, no more than room allows, unplaced groups only
  once that room is used up; a new location named like a saved one is that
  saved one. The answer is stored in one transaction
  (`media_apply_location_extraction`) that also completes the run (its
  result: the new locations' ids and names and the counts of mapped,
  unplaced and kept scenes).
- **Free edits** (the same gate; `RATE_LIMITS.locationEdits`, 300 a day, fail
  open): add a location (name and description; notes on its card), save its
  name, description and notes (only at the revision the page showed — another
  tab's change shows "This location was changed somewhere else", nothing
  overwritten; names are unique per story, case-insensitively), move a scene
  of an episode's current script to another location or to "No location"
  (refused `SCRIPT_CHANGED` when that script changed), merge one location
  into another (its scenes, in every script version, move; the other's text
  stays) and remove one (its scenes are unmapped again). No analytics.
- **Content rule** (`VISUAL_BIBLE_LOCATIONS_SYSTEM_PROMPT`, pinned by
  `tests/visual-bible-location-prompts.test.ts`; provisional like D-21):
  places only — no person at all, no real person or likeness, never a real,
  identifiable private place (a name may keep the story's fictional owner,
  苏家宴会厅); nothing sexualized, no gore; written in the story's language,
  place names never translated.
- **Data** (migration `20261018220708_media_locations.sql`):
  `media_locations` (unique name per story, a revision its guard bumps on
  every text change, at most 40 per story under the story's lock) and
  `media_location_scenes` (keyed by script version and scene number; its
  guard accepts only a completed generated version of that episode and a
  snapshot equal to the scene; no location only for the user's "No
  location"; removing a location removes its mappings). Read-own RLS on
  granted columns (all of them), the anonymous-session guard, server-only
  writes (`lib/visual-bible/repository.ts`, and `media_merge_locations()`
  for merges). The page reads at most 40 locations, ordered by creation,
  and the mappings of the current scripts and each episode's most recent
  other mapped script (`getStoryLocations`, `lib/db/visual-bible.ts`, the
  same reads the service makes: `lib/visual-bible/location-state.ts`).
  Tests: `tests/visual-bible-location*.test.ts`,
  `tests/media-locations-sql.test.ts`, `tests/media-location-ui.test.ts`,
  `scripts/db/media-locations-test.sql`, `scripts/db/media-concurrency.sh`
  (tests 8–10), `tests/integration/visual-bible.integration.test.ts`.

**Location reference images** (review item R-15, Phase 3; decision D-24).
Each location card has reference images like a character's: **Generate
reference** (`MEDIA_CREDIT_COSTS.IMAGE`, 10 credits, provisional) makes an
empty, photorealistic picture of the place by day from its saved name,
description and day notes; the newest job's status (Cancel while it was
never sent); and approve / use instead / clear an image as the location's
visual reference (free). A start takes the location's revision the page
showed (`LOCATION_CHANGED`) and needs a saved description
(`DESCRIPTION_REQUIRED`); the card blocks Generate while its form has unsaved
changes. Media jobs of kind `location_reference` (migration
`20261102020757_media_location_references.sql`) go through the same engine
as a character's — the gate, the media quota, the per-story limit, the
spending caps, refunds, retention. The prompt's content rule for places: no
people at all, never an identifiable private home or a real business's
branding (`tests/media-prompt.test.ts`). A location with images can't be
merged away or removed (`LOCATION_IN_USE`). Reads: `listStoryLocationMedia`
(`lib/db/media.ts`). Tests: `tests/media-service.test.ts` (location reference
images), `tests/db-media.test.ts`, `tests/media-actions.test.ts`,
`tests/media-prompt.test.ts`, `scripts/db/media-location-references-test.sql`.

**A shot's location** (review item R-15, Phase 4; decision D-25). On the
episode page, a shot takes place in one of the story's locations, or none:
the add-shot form preselects the scene's mapped location, the shot card
shows it (and whether its approved reference image guides the keyframe)
and its direction form can change it — a new revision, like the prompt. A
keyframe of a shot with a location adds its name, description and the notes
for the scene's time of day to the prompt, and its approved reference image
after the characters' (up to `MEDIA_LIMITS.maxReferenceImages`, 4; text only
without one). Reads: `listShotLocations` (`lib/db/media.ts`). A location a
shot uses can't be merged away or removed (`LOCATION_IN_USE`). Tests:
`tests/media-service.test.ts` (a shot's location in its keyframes),
`tests/media-shot-card.test.ts`, `tests/media-prompt.test.ts`,
`scripts/db/media-location-references-test.sql`.

**Project media overview** (P1.4; decision D-20 — as built in P1.4, the
lead verifies it in the smoke test). The project page gets a **Media** tab:
for each of the project's stories with media (through `stories.project_id`),
its characters — name, approved reference thumbnail, number of candidates,
the newest reference job — its locations with reference images (R-15
Phase 3, the same) and its shots grouped by episode and the script
version they are pinned to — scene, the newest keyframe and clip job, the
selected take's thumbnail or "No take yet" — with links to the story and
episode pages, and totals (references approved, shots, clips ready, jobs
running, failed and refunded). Read-only, through RLS and granted columns
only, with bounded reads that say "showing the first N" when a project has
more (the `PROJECT_MEDIA_*` bounds in `lib/db/media.ts`). Status copy reuses
the story and episode pages' labels; no percentages. **Visibility:** shown
when media is available to the user, or when the user already has media in
the project — then read-only with a short notice (owners keep sight of what
they paid for after access is withdrawn or media is turned off), offering
Cancel only for jobs that are queued and were never sent to the provider
(`cancelMediaJobAction`; the server checks again). Hidden entirely
otherwise: no tab, no teaser.

**Retention** (P1.4; decision D-18) — **off by default: nothing is ever
deleted until the PO approves a policy and sets days.** Two independent
rules, each off while its variable is empty:
`MEDIA_RETENTION_UNAPPROVED_DAYS` deletes generated files nothing points at
(not an approved reference, keyframe or selected take), and
`MEDIA_RETENTION_APPROVED_DAYS` deletes approved references, keyframes and
selected takes (their approval is cleared), older than that many days (by
when the file was made; 7–3650 days; anything else counts as off and logs
`media.config_invalid`). The proposal on file (decision record §4 item 4)
is 30 and 90 days — not approved. The maintenance sweep applies it
(`lib/media/retention.ts` → `media_retention_sweep`, service role): at most
100 files per run, oldest first; each is marked `deleted`, which tombstones
its file (the same trigger as any deletion) — the sweep's tombstone drain
right after removes it from Storage (a batch of 100 per run, so usually in
the same run) — and the asset route stops serving it. Never touched: files
an active job produced or reads as its input (a keyframe's references, a
clip's first frame), job rows, the credit ledger and spend reservations; the
database refuses cutoffs younger than 7 days (each cutoff is its days plus
a 2-hour margin ago, so a 7-day rule never trips that floor). Deleting an
approved file clears its approval; the regeneration limit counts only kept
files, so a deleted one frees a generation. It runs whatever `MEDIA_ENABLED` says (a storage policy, not
generation). The summary reports `mediaRetention` (`status: "skipped"` while
both rules are off), `media.retention` logs counts and days, and
`config.status` `media.retention` shows on / off and the days. A deletion
can't be undone.

**Job infrastructure** (decisions D-2, D-17). Jobs live in `media_jobs` (a
database queue); `GET /api/cron/media` runs one worker tick (`CRON_SECRET`,
`maxDuration` 300) every minute on Vercel Cron — production deployments
only, and a per-minute schedule needs Vercel Pro. Besides the cron, a start
kicks a worker run after its response (`after()`), a verified provider
callback does too, and the episode page's polling asks for one while a job
runs (`refreshMediaAction`, at most 4 a minute per user). Locally (no cron)
those kicks — or a manual call of the cron route (below) — move jobs along.
Leases make extra runs harmless; the maintenance sweep (every 15 minutes)
settles pending refunds and stale claims and drains tombstones.

**Cost behaviour.** Two separate meters: **credits** — what the user pays
(`MEDIA_CREDIT_COSTS`, provisional; one charge per job, at most one refund,
both in the existing ledger as `media_job:{id}`) — and **provider USD** —
what we pay, counted in micro-dollars against the four spending caps
(reserved at the estimate before the charge, then the actual cost the
provider reported). Credits never follow provider cost after the start; the
caps never move credits.

| Outcome | Status (code) | Credits | Provider cost counted against the caps |
|---|---|---|---|
| Stored and valid | `completed` | charged once, kept | the actual cost (else the estimate) |
| Refused by the provider, invalid output, a save that failed after its retries, a permanent provider failure, a result from a host off the list | `failed` (`REFUSED`, `INVALID_OUTPUT`, `SAVE_FAILED`, `PROVIDER_FAILED`) | refunded once | what the provider reported (an image call may be billed: counted) |
| Transient errors after the last attempt, before any task existed, or an image retry the spending caps no longer allow | `failed` (`PROVIDER_UNAVAILABLE`) | refunded once | each image call made; a clip that was never sent: released |
| An image call cut off by its timeout, or its worker died mid-call | `failed` (`TIMEOUT`, `INTERRUPTED`) | refunded once | the estimate (it may have been billed) |
| Cancelled while queued and never sent | `cancelled` | refunded once | released (nothing reached the provider) |
| Unknown outcome, reconciled until the horizon (or, Kling, two lookup misses) | `failed` (`EXPIRED`) | refunded once | the estimate keeps counting (a task may exist); a late result arrives free on a verified callback |
| Refused before the claim (caps, quota, access, a stale page, not enough credits) | no job | nothing charged | nothing |

**Costs and reconciliation (ops).** Service-role views, for the Supabase SQL
editor (the paid acceptance runbook §9 has the full set):
`ops_media_costs_daily` (per UTC day, kind, provider and model: jobs,
credits charged and refunded from the ledger, estimated and actual USD) and,
per job, `ops_media_job_costs` (migration `20261011152629_media_retention.sql`:
kind, provider, model, status, error code, provider task id, the length,
sound and reference count it was priced on, the job's price, the ledger's
charge and refund, estimate and actual micro-USD, the spend reservation, and
when it was created, sent and finished; no prompt or other user text).
Provider units aren't stored: for Kling, units = `actual_usd_micros /
140000` (the adapter prices units at the $0.14 list price; trial-pack units
cost $0.098).

```sql
-- per job since <start> (UTC): what the ledger and the provider say
select job_id, kind, provider, status, error_code, provider_task_id, price_credits, credits_charged, credits_refunded,
       refund_recorded, estimate_usd_micros, actual_usd_micros,
       case when provider = 'kling' then round(actual_usd_micros / 140000.0, 3) end as kling_units
  from ops_media_job_costs where created_at >= '<start>' order by created_at;

-- charges vs refunds vs provider USD per kind and provider
select kind, provider, count(*) as jobs, sum(credits_charged) as credits_charged, sum(credits_refunded) as credits_refunded,
       sum(estimate_usd_micros) / 1e6 as estimate_usd, sum(actual_usd_micros) / 1e6 as actual_usd
  from ops_media_job_costs where created_at >= '<start>' group by kind, provider order by kind, provider;

-- ledger invariants: no rows (one charge of the price; at most one refund of the whole charge; a success charged, never refunded)
select job_id, status, price_credits, credits_charged, credits_refunded, refund_recorded from ops_media_job_costs
 where credits_charged not in (0, price_credits) or credits_refunded not in (0, credits_charged)
    or (status = 'completed' and (credits_charged <> price_credits or credits_refunded <> 0))
    or (status not in ('failed', 'cancelled') and credits_refunded <> 0)
    or (refund_recorded and credits_refunded <> credits_charged);

-- stalled jobs, and failures by code
select * from ops_media_stalled order by age desc;
select kind, provider, error_code, count(*) as jobs, sum(credits_refunded) as credits_refunded
  from ops_media_job_costs where status in ('failed', 'cancelled') and created_at >= '<start>'
 group by kind, provider, error_code order by jobs desc;
```

**Provider setup** (only after the PO approves paid use; the first real
calls are the paid acceptance test — runbook §2, checklist §4.1–§4.3).
*Gemini:* a dedicated Google Cloud project with billing enabled (the model
has no free tier), an AI Studio key restricted to the Generative Language
API, a Cloud Billing budget with alerts (budgets don't stop spend: the app's
`MEDIA_SPEND_*` caps do); the key goes in `GEMINI_API_KEY`. *Kling:* a
developer account (Kling AI Pte. Ltd.), an API key (`KLING_API_KEY`, shown
once), a webhook secret (`KLING_WEBHOOK_SECRET`, for signed callbacks to a
public https app URL), prepaid units (trial packs $9.80 / 100 units, 5
concurrent tasks; packages from $700), no cash balance or automatic top-up,
`KLING_CONCURRENCY` ≤ the package's limit, and `KLING_RESULT_HOSTS` from
the paid test — Kling stays for video testers until its commercial terms are
confirmed in writing. For the test the keys live only in the lead machine's
`.env.local`; in production only in the Production scope, Sensitive.

**Environment** (all server-only; `.env.example`): `MEDIA_ENABLED`
(`true`/`false`; anything else = off) and the four caps
`MEDIA_SPEND_USER_DAILY_USD`, `MEDIA_SPEND_USER_MONTHLY_USD`,
`MEDIA_SPEND_GLOBAL_DAILY_USD`, `MEDIA_SPEND_GLOBAL_MONTHLY_USD` (decimal
USD, > 0, ≤ 100000; proposed defaults, to be confirmed by the PO: user 8 per
day / 40 per month, global 20 / 200). One missing or invalid cap → media off.
`GEMINI_API_KEY` wires the Gemini adapter (secret; real, paid calls — empty
until the PO approves paid use, then Production only). `MEDIA_DEV_SIMULATED`
is for developer machines only and must stay unset in every deployment.
`KLING_API_KEY` (secret; real, paid calls — empty until the PO approves paid
use, then Production only) wires the Kling adapter only together with
`KLING_RESULT_HOSTS`; `KLING_WEBHOOK_SECRET` (secret, optional) enables signed
callbacks, `KLING_CONCURRENCY` (1–20, default 1) caps concurrent tasks and
`KLING_COMMERCIAL_TERMS_CONFIRMED` (exactly `true`, a PO decision) opens Kling
clips beyond video testers. `CRON_SECRET` also authorizes the media cron.
`MEDIA_RETENTION_UNAPPROVED_DAYS` / `MEDIA_RETENTION_APPROVED_DAYS` (7–3650
days, empty = off — the default) turn on retention (below).
`config.status` reports `media.imageProvider` (`"gemini"`, `"simulated"` or
`"none"`), `media.videoProvider` (`"kling"`, `"simulated"` or `"none"`),
`media.klingTermsConfirmed` and `media.retention` (on / off and the days) —
never a key or another value.

**Local simulator.** To try the whole flow on your machine without a
provider (nothing is sent anywhere, nothing real is spent; credits are still
charged and refunded in the local ledger), put this in `.env.local` next to
the local stack's Supabase values and run `npm run dev` (the simulator
refuses to run in a build, on Vercel, or against a non-loopback Supabase
URL):

```bash
MEDIA_ENABLED=true
MEDIA_SPEND_USER_DAILY_USD=8
MEDIA_SPEND_USER_MONTHLY_USD=40
MEDIA_SPEND_GLOBAL_DAILY_USD=20
MEDIA_SPEND_GLOBAL_MONTHLY_USD=200
MEDIA_DEV_SIMULATED=true
CRON_SECRET=<at least 16 characters>   # optional: to tick the worker by hand
```

Then invite your local user — media is invite-only, also locally. In the
local Studio's SQL editor (`npx supabase status` → `STUDIO_URL`), or with
`psql` on the `DB_URL` it prints:

```sql
insert into public.media_access (user_id, granted_by)
select id, 'local-dev' from auth.users where email = 'you@example.com'
on conflict (user_id) do nothing;
-- withdraw it again:
delete from public.media_access
where user_id = (select id from auth.users where email = 'you@example.com');
```

Open a story whose current version has a generated story bible: the
"Characters & locations" section appears with the "Simulated images" banner,
the startup log shows `media.simulated_image_provider` (warn) and
`media.simulated_video_provider` (info), and `config.status` says
`media.imageProvider` / `media.videoProvider: "simulated"`. Save a
description, generate (10 credits), and the image — a 768×1376 PNG marked
SIMULATED — appears once the worker has run: the start action runs it right
after the response (`after()`). There is no cron locally, so on the story
page a job sent back to the queue only moves on at the next start or a
manual tick (below); that page's polling doesn't run the worker.

**Local simulated clips.** Open an episode with a generated script (approve
character references on the story page first if a shot should show its
characters): the "Video shots" section appears with a "Simulated images and
clips" banner — the video simulator needs no `video_tester` flag (it isn't
Kling). Add a shot, generate its keyframe (10 credits), approve it and
generate a clip (100 credits for 5 s with sound): the simulated task "renders" for
4 seconds, and while the page is open its polling asks the server to run the
worker (`refreshMediaAction`, at most 4 times a minute, only while a job
runs), so the clip arrives by itself — a real MP4 (H.264 360×640, 24 fps,
exactly 5 or 8 s, a silent AAC track when sound is on) showing SIMULATED,
"LOCAL DEV ONLY" and "NO PROVIDER CALLED". It plays in the page and
downloads like any take — check playback in Chrome, Firefox and Safari in
the smoke test: its I_PCM key frame (about 355 KB) is about twice what H.264
level 3.0 allows for a first access unit (≈ 176.6 KB, Annex A), which
AVFoundation accepts but a strict (hardware) decoder may refuse; that is a
simulator limitation, not a product one. Close the page and the clip waits for the next
start or a manual tick. `next build && next start` runs with
`NODE_ENV=production`: the simulator refuses to run there and, with the flag
still set, no image provider is wired at all (media unavailable) — never
Gemini. Jobs are bound to the provider that started them: a simulated job
still queued when you switch the simulator off is never sent to Gemini — the
next worker run with another provider fails and refunds it (with Gemini
wired, the page shows it and you can also cancel it while it is queued).
With no provider at all, media is off: the page shows nothing and the job
waits, charged, until a provider is wired again (switch the simulator back
on to let it run).

**Local Storage.** The media integration tests need Supabase Storage in the
local stack. Start it with Storage and without the services the app doesn't
use (this keeps the database volume; never pass `--no-backup`):

```bash
npx supabase stop
npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor
npx supabase status    # storage running (STORAGE_S3_URL listed); Studio → Storage shows "media" (private)
```

Apply new migrations to a running stack with `npx supabase migration up
--local` (the media migration creates the bucket only where Storage's schema
exists, so it is a no-op in the plain-PostgreSQL `npm run test:db`).

**Running the worker locally.** Vercel Cron runs only on Production
deployments, so locally (and on Preview) call the route yourself with the
bearer token — or keep the episode page open while a keyframe or clip runs:
its polling kicks the worker (`refreshMediaAction`, rate-limited). Put a `CRON_SECRET` of at least 16 characters in `.env.local`,
start the dev server, then:

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/media
# media off (or no provider): {"ok":true,"skipped":"disabled"} — no database call
# media available:    {"ok":true,"claimed":…,"completed":…,"failed":…,"reconciling":…,"deferred":…,"tombstonesRemoved":…}
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/cron/media   # 401 (503 without CRON_SECRET)
```

The route has `maxDuration = 300`; one tick stops starting provider work
after 150 s and starts a job only if its worst case (every call it may make
running into its timeout, `jobWorstCaseMs`) ends within 280 s. All tunable
media timings live in `MEDIA_TIMINGS` (`lib/media/config.ts`).

**Tests (no provider keys, no cost).**

- `npm test`: `tests/media-*.test.ts` — configuration and caps parsing (the
  provider choice and the simulator's gate), validation of files and inputs,
  callbacks (signatures, payload hints), the service and worker over an
  in-memory repository with the fakes (every injected failure,
  reconciliation, leases, refunds, access, profile revisions, approval),
  storage adapter, quota, the cron, callback and asset routes, the Gemini
  adapter over a fake `fetch` (exact request body, every error mapping,
  refusals, cost math), the Kling adapter over a fake `fetch` (exact body,
  every error code, lookups, billing math, Kling's documented callback test
  vector), the simulators' PNGs and MP4s, the server actions, the data reads,
  the character-reference and video-shot components and the episode page,
  and (P1.4) the retention settings and step (`tests/media-retention.test.ts`:
  off by default — no database call — the cutoffs and their margin, a
  failure reported, never thrown) and the sweep wiring
  (`tests/ops-maintenance.test.ts`); from the P1.4 review, the media prompts'
  fencing and content rule (`tests/media-prompt.test.ts`), a Gemini answer
  without an image (one call, REFUSED, the failure budget), image retries
  checked against the caps first, and the regeneration limit counting kept
  files.
- `npm run test:db`: `scripts/db/media-test.sql` (RLS, column grants, the
  anonymous guard, lifecycle and pinning triggers, claims, spend caps) and
  `scripts/db/media-concurrency.sh` (leases, provider slots and spending
  caps under parallel callers), plus the privilege, anonymous-session and ops
  suites; P1.4: `media_retention_sweep` (nothing without a cutoff, the 7-day
  floor, oldest first within the limit, each rule apart, active jobs' files
  skipped, tombstones, idempotent, never a job, the ledger or a spend
  reservation; server-only) and `ops_media_job_costs` (ledger credits, cost,
  reservation, input size; service-only); `media_extend_spend` (each cap on
  the reservation's own day and month, only a live reservation of a queued
  or running job; under 8 parallel retries in the concurrency script).
- `npm run test:integration` (local stack with Storage):
  `tests/integration/media.integration.test.ts` runs the real service,
  worker, credit ledger, rate-limit counters and Storage with fake providers
  — reference → keyframe → clip end to end, duplicate requests (one job, one
  charge, one provider task), every injected failure refunded exactly once,
  crash recovery by job id without resubmitting, spending caps failing
  closed, direct bucket access refused (anon key, another user, even the
  owner), the asset route with real session cookies, signed-URL expiry,
  bucket limits and tombstones; and for P1.2 save → generate → approve,
  stale revisions and empty appearances refused before any charge (a claim
  undone), `media_access` failing closed (no session can read or write it),
  the approval rules of the service and the database, the page's RLS reads,
  cancel / settle / file access after access is withdrawn, and the
  simulator's image stored and served; and for P1.3 shot → keyframe →
  approved → clip → take selected with the page's reads, the shot revision
  (a stale page refused before any charge, an edit right after the claim
  undoing it, the database owning the revision), `REFERENCE_REQUIRED` /
  `KEYFRAME_REQUIRED` (also right after a claim), the video-tester gate and
  the strict terms flag (with a fake provider named `kling` — never the
  adapter), the no-resubmit rule (EXPIRED and refunded after two misses, one
  submit), removing a shot only without jobs, the refresh kick's rate limit
  in `rate_limit_counters`, and the video simulator's MP4 stored and served.
  The sweep's media step and the media tables' anonymous guard are covered in
  `ops-maintenance` and `rls-anonymous`. P1.4: retention through the real
  sweep — off by default (nothing marked, not even files over ten years
  old), and with both rules set only the eligible files go (approvals
  cleared, files drained, the route answering 404), a file an active job
  reads stays until that job is done, no job or ledger row changes (the
  rules use the longest allowed 3650 days and the test's files are backdated
  further, so no other local row qualifies); `ops-maintenance` checks
  `ops_media_job_costs` against the real ledger and that the sweep reports
  retention skipped by default. From the P1.4 review: an image retry past the
  user's daily cap isn't made (refunded, the reservation at one call), and a
  character whose files were deleted can be generated again (the server and
  the page's RLS count agree).

**Production** (see the checklist): the per-minute media cron needs a Vercel
plan that allows it (Pro), and Storage in production needs a Supabase paid
plan (Pro) — both PO decisions, verify the limits (function duration,
response streaming of 50 MiB clips, Storage size). Nothing media-related is
enabled until the PO approves paid Gemini use: then `GEMINI_API_KEY` in the
Production scope, `MEDIA_ENABLED=true` with the caps, and `media_access`
grants for the invited users (`MEDIA_DEV_SIMULATED` never set). Open PO
items before real users: an 18+ position (Gemini's terms), the region
restriction, the content policy (adults only, real-person likeness, an
"AI-generated" label), the public pages' "doesn't generate images or video"
copy, and the processors (Google, Kling) in the privacy policy (decision
record §4 items 10, 11, 20–22). Kling comes after that and after the paid
spike: `KLING_API_KEY`, `KLING_RESULT_HOSTS` (the spike's hosts) and
`KLING_WEBHOOK_SECRET` in Production, `video_tester` for the testers, and
`KLING_COMMERCIAL_TERMS_CONFIRMED=true` only once the terms are confirmed in
writing. Retention stays off (`MEDIA_RETENTION_*_DAYS` empty) until the PO
approves the days.

**Kling paid spike (before Kling is enabled, separate PO approval).** No Kling
call has been made; these gaps in Kling's documentation (decision record §4
item 15) must be closed by a small paid test first:

1. The answer to a duplicate `external_task_id` (status, code, whether the
   existing task id comes back).
2. Lookup consistency: is a task visible through `GET
   /tasks?external_task_ids=` right after it was created, and what does an
   unknown id return (an empty `data`, or an error)?
3. The output for a 9:16 first frame at 720p — container, codec, pixel size,
   frame rate — with and without `aspect_ratio: "9:16"`, and whether that key
   is accepted together with `first_frame`.
4. The result URL host(s) (they become `KLING_RESULT_HOSTS`), whether a plain
   server-side GET without a Referer downloads, redirects, and the URL
   lifetime.
5. Which callback shape (new or legacy) `/omni-video/kling-3.0-omni` sends,
   how many callbacks per task, and the retries after a non-2xx answer.
6. `billing[]` on succeeded and failed tasks (is a failed task charged?), and
   the units charged for 5 s and 8 s.
7. Whether a signed Supabase URL with a query string works as
   `first_frame.url`, and when Kling fetches it (our signed URLs live 1 hour).
8. The external id limits (length, characters): ours is a 36-character
   lower-case UUID.

Items 1–2 decide whether Kling may ever be resubmitted with the same id (it
isn't today).

**Paid acceptance test (P1.4; runs only with the PO's separate approval).**
[`docs/milestones/M11-paid-acceptance-runbook.md`](./docs/milestones/M11-paid-acceptance-runbook.md)
is the step-by-step plan for the first real calls: what the PO sets up
(a billing-enabled Google project with a key and a budget, a Kling developer
account with a key and one $9.80 trial pack, keys only in `.env.local`), what
the lead does (the test account's `media_access` and `video_tester` by SQL,
`KLING_RESULT_HOSTS` from the first task's host — read from Kling's task
query, printing host names only, never a URL; our logs never carry it), the
tiers T0 (the gaps above and Gemini's undocumented items), T1 (references),
T2 (shots and clips, a refresh, a worker restart, a cancel before sending)
and T3 (an 8 s clip through a forced worker kill, and the spec's §11 list),
the expected units and costs (≈ $10.74 cash planned, Gemini at the app's
estimate; $28.80 if the operator stops at the $5 Gemini budget alert; about
$36 enforced by the Kling packs bought and the app's $12 monthly test cap —
all under the $50 ceiling), the stop rules, the reconciliation SQL, what goes into
the decision record's facts tables (status *test-verified* with the date)
and how the keys are rolled back. Kling fetches a clip's first frame from a
signed Storage URL that must be public https: the local stack's
(`http://127.0.0.1:54321`) is refused before anything is sent, so the clip
tiers run against a hosted staging Supabase project.

## Accounts: sign-up, password reset and onboarding

**Sign-up and email confirmation.** With *Confirm email* on (required in
production), an accepted sign-up always gets the same "check your email for
a confirmation link" answer: for a new address, an unconfirmed one, one that
already has a confirmed account (Supabase sends nothing then), and for every
Supabase error that depends on the address — so the form can't reveal which
addresses have accounts. Only errors Supabase gives before it looks for an
account are shown (an allow-list, `signupErrorMessage` in
`lib/auth/errors.ts`): the app's own throttle, Supabase's request limit
(`over_request_rate_limit` or a bare 429), `weak_password`,
`email_address_invalid`, `validation_failed`, `signup_disabled`, and the
not-configured state. Everything else — `over_email_send_rate_limit`, a
confirmation email that couldn't be sent or isn't allowed, an outage, an
unknown code — gets the "check your email" answer and an error-level
`auth.signup_failed` line with the code and `shown: false`. Supabase reports
its project-wide hourly email budget as `over_email_send_rate_limit` too, so
while that budget is used up (or the mailer is broken) new sign-ups get the
same answer and no email — watch that log line (see the checklist). Opening the
confirmation link (`?code=` or token hash) never leaves the browser signed
in: `/auth/callback` ends the session the link created
(`signOut({ scope: "local" })`, falling back to deleting this browser's
session cookies, `lib/auth/session-cookies.ts`) and redirects to
`/login?next=…&notice=email-confirmed` ("Your email is confirmed. Sign in to
continue."). Only a real recovery exchange on its way to `/reset-password`
keeps its session. Why: Supabase lets anyone register an address that isn't
confirmed yet, and a later sign-up for that address keeps the first
registrant's password, so a confirmation must not hand the confirmer a
session on an account whose password someone else chose. An owner in that
position gets "Incorrect email or password" and resets the password.

**Password reset.** *Sign in → Forgot password?* (`/forgot-password`) emails a
reset link without revealing whether an account exists (every outcome shows the
same message; only an invalid address, the app's per-client limit or
Supabase's request limit — which counts the server's IP — is reported; the
per-address limit is answered exactly like a sent email). The per-address
budget is counted per client + email, so nobody else can use up an address's
budget and silently hold back its owner's reset emails; against one inbox
being flooded from many clients, the app relies on Supabase's minimum
interval between emails to the same address and its email budget.
The link's target is fixed on the server (`/auth/callback?next=/reset-password`).
The callback signs the user in with a recovery session and sets a 30-minute,
httpOnly marker cookie holding that user's id, scoped to `/reset-password` and
cleared on sign-out and after a successful reset; `/reset-password` requires a
session for the same user plus the marker, so it's reached right after a reset
link. That is a convenience guard, not a server-side control: the marker is
unsigned, and Supabase itself lets any signed-in session change its password
(`secure_password_change` is off, the Supabase default — turning on
reauthentication is a product decision). The new password follows the signup rules;
afterwards the user lands on the dashboard. The page's only other exit is
**Cancel and sign out** (`cancelPasswordReset`: local sign-out, recovery
marker cleared, then `/login?notice=password-reset-cancelled`); there is no
link into the app that keeps the old password, because a reset link also
confirms an address that wasn't confirmed yet — and that account's password
may have been chosen by whoever registered the address first. Residual
(accepted for now, checklist §11): only the UI exit was removed. The recovery
session is still a full session, so typing `/dashboard` (or the logo →
*Sign in*) keeps it with the old password, and once the 30-minute marker
expires `/reset-password` sends the browser to `/forgot-password` without
signing it out. Following the link confirms the address either way, so a
pre-registered password stays valid until a new one is set, and an access
token issued to someone else before the reset keeps working against the Data
API until it expires (JWT expiry, 3,600 s). Settings → Account links to the
same flow. Locally, emails appear in Inbucket at http://127.0.0.1:54324. Sign
out ends the session on all devices; if the auth server can't be reached, or
the proxy couldn't verify the session (below), logout deletes this browser's
session cookies directly (Supabase isn't asked, and other devices stay signed
in until their sessions expire).

**Session checks.** The proxy (`lib/supabase/proxy.ts`) verifies the
session on every matched request — every page except static assets, and every
protected route (`/dashboard/*`, `/billing/*`) whatever its last segment looks
like, so a dynamic route such as `/dashboard/projects/x.png` can't skip it
(`proxy.ts` matcher, `tests/proxy-matcher.test.ts`). Before asking Supabase it reads the session
cookie locally (`lib/auth/stored-session.ts`): no cookie, or a session that
isn't about to expire, is verified as usual without a rate-limit call; a
session that expires within 93.5 s (auth-js refreshes within 90 s; the
slack covers its later clock reading) first uses one unit of this client's
refresh budget (`sessionRefreshPerClient`); a cookie that isn't a session at
all counts as signed out without asking Supabase. The whole check, and `getAuthContext()`'s
own, is bounded by 3.5 s (`AUTH_CHECK_DEADLINE_MS`, `lib/auth/deadline.ts`):
during an Auth outage a request counts as signed out instead of waiting about
25 s for auth-js's retries. Over budget, malformed or timed out, the request
is passed on marked unverified (`x-auth-session-unverified`, set only by the
proxy): pages treat it as signed out (protected ones send it to sign-in),
nothing asks Supabase about that session again, and no cookie is deleted or
rewritten — the next sign-in, auth link or sign-out replaces or removes all
of the old cookie's chunks. A Server Action on a protected page still runs
(it checks the user itself), so signing out works. A refresh Supabase
finishes after the deadline is lost to that request; the browser's previous
refresh token is accepted again only within Supabase's reuse interval (10 s
by default), so a slow Auth server can sign users out.

**Onboarding.** The dashboard's *Get started* card is derived from the user's
data (`lib/onboarding.ts`, `lib/db/onboarding.ts` — bounded existence checks):
project → analyze a drama (optional) → story → outline → episode script, with
the next step highlighted and a one-line credit explanation from
`lib/config/credits.ts`. It disappears once the core loop is done; *Hide* is a
per-browser preference (localStorage `dashboard.getting-started.hidden`).

## Analytics and error monitoring

No third-party analytics or error-monitoring provider is configured (adding one
needs the product owner's approval); the first-party layer below is
provider-neutral, so one can be plugged in as another sink.

- **Events** are defined in one catalog, `lib/analytics/events.ts` (strict Zod
  schemas of enums, booleans and bounded integers — never emails, names,
  titles, premises, scripts or other user text, IPs, user agents or cookies),
  and recorded only through `track()` from `lib/analytics` (server-only): a
  structured log line (`analytics.<event>`) and a row in `analytics_events`
  (at most 1,000 rows per user per day, `RATE_LIMITS.analyticsEvents`, a
  backstop against loops; past it events are only logged; `signup`,
  `checkout_completed` and `subscription_paid` are never counted or dropped —
  `UNCAPPED_EVENTS` in `lib/analytics/index.ts`). `track()` runs after the
  response (`after()`) and never throws; idempotent replays are never
  recorded. Events: `signup`, `project_created`,
  `analyzer_started/completed/failed`, `story_generated` /
  `story_generation_failed`, `episode_generated` /
  `episode_generation_failed`, `episode_edited`, `visual_bible_generated` /
  `visual_bible_generation_failed` (character looks and location extraction:
  `operation` `cast_looks`, `character_look` or `locations`; the free
  location edits record none), `credits_used`,
  `credits_refunded`, `checkout_started`, `checkout_completed`,
  `subscription_paid` (the first subscription invoice paid). `signup` is
  recorded once per account, when its free credits are first granted.
- **Refusals that started nothing record no event** (since M9): per-user
  limits, generator unavailable, stale page or brief, missing story, part,
  outline, script or scene, a scene without dialogue, a change already
  running, the episode version limit — the `PRE_CLAIM` / `GENERATE_PRE_CLAIM`
  lists in `lib/analyzer/actions.ts`, `lib/stories/actions.ts` and
  `lib/episodes/actions.ts`, and `VISUAL_BIBLE_PRE_CLAIM` in
  `lib/visual-bible/actions.ts` (media access, media unavailable, a missing
  character, a redraft of a character the story makes a minor, a draft
  already running, no script to read, nothing left to map, the location
  limit too). No run was claimed
  (or the claim was undone at once), nothing charged, no AI call, so a client
  resubmitting them can't write rows. `INSUFFICIENT_CREDITS` is still recorded
  (a funnel signal). M8 recorded such refusals as `analyzer_started` / `analyzer_failed`,
  `story_generation_failed` and `episode_generation_failed`, so failure counts
  before and after the M9 deploy aren't directly comparable.
- **Retention:** none yet. `analytics_events` rows are deleted only with the
  user's account (no prune in the maintenance cron); a retention period is a
  product-owner decision.
- **Visitors** are counted only as aggregate daily counts per published
  public page (`lib/analytics/pages.ts`, the exact server-side list) through
  `POST /api/analytics`
  (cookieless `fetch`, no identifiers; skipped under Global Privacy Control or
  Do Not Track; at most 500 distinct paths per day). The endpoint is
  unauthenticated and unthrottled by design (throttling would need a client
  identifier): anyone can inflate a page's count with scripted requests,
  each costing one function call and one database write, so treat visits as
  an upper bound, not a basis for decisions (product-owner decision,
  checklist §11).
- **Funnel** (service role, e.g. Supabase Studio):
  `select * from analytics_funnel order by day desc;` — per signup day: visits
  (page views, not unique visitors), signups, and how many of those users
  reached a project, an analysis, a story, an episode script, a started and a
  completed checkout, and a paid subscription (`subscription_paid`, or a
  completed checkout whose subscription was already active or trialing).
- **Errors:** `instrumentation.ts` (`onRequestError`) logs one structured
  `request.error` line per uncaught server error (route pattern, route type,
  method, digest, error name and a message truncated to 300 characters with
  emails and key-like secrets redacted — never the path, query, headers,
  cookies, body or stack). Next.js then also prints the same error
  unstructured to stderr with its full message and stack, so treat runtime
  logs as sensitive and restrict access to them. Error pages show users only
  a reference (the digest), never details. See **Operations**.

## SEO and public pages

`lib/seo.ts` builds the public pages' metadata and the shared defaults
(private pages set only a title; their layouts set `noindex`): root defaults (`metadataBase` from
`NEXT_PUBLIC_APP_URL`, which must be the public URL in production; title
template; Open Graph and Twitter `summary_large_image`), per-page metadata and
JSON-LD. Indexable pages are exactly `PUBLIC_ROUTES` — `/`, `/tools` and
`/tools/<slug>` — which also feed `sitemap.xml`. Auth pages are crawlable but
`noindex`; the dashboard and `/billing/*` are `noindex, nofollow` and, with
`/api/` and `/auth/`, disallowed in `robots.txt`. The tool pages
(`/tools/drama-analyzer`, `/tools/story-generator`, `/tools/episode-generator`)
come from one content config, `lib/content/tools.ts`, whose names, costs and
limits are computed from `lib/config/*`; a page exists only while all its
stages are live. Structured data: home (Organization, WebSite,
SoftwareApplication with plan offers), `/tools` (BreadcrumbList, ItemList),
tool pages (BreadcrumbList, SoftwareApplication, FAQPage matching the visible
FAQ) — never ratings or reviews. Any new public page must be added to
`PUBLIC_ROUTES` or be `noindex`, or the tests fail.

## Languages (English and Simplified Chinese)

English is the default at today's URLs; Simplified Chinese (`zh-CN`) is
added in phases (review item R-14 in `docs/milestones/M11-review-notes.md`;
terms in `docs/i18n-glossary.md`).

- **Public site.** Chinese lives under `/zh` (`/zh`, `/zh/tools`,
  `/zh/tools/<slug>`, English slugs).
  - Both languages are static and indexable: each has its own canonical, and
    hreflang alternates for `en`, `zh-CN` and `x-default` (English).
  - `PUBLIC_ROUTES`, the sitemap and the page-view allow-list list both.
  - The language comes from the URL only, never a cookie.
- **App, auth pages and checkout returns.** No prefix.
  - The language is the signed-in user's `profiles.locale`, else the
    `NEXT_LOCALE` cookie, else English (`lib/i18n/request.ts`).
  - The switcher (site header, app header, Settings → Language) saves both
    (`lib/i18n/actions.ts`). A sign-in brings the device's cookie in line with
    the account (`lib/i18n/sync.ts`).
  - A first visit to `/zh` without a cookie remembers Chinese.
  - A browser that prefers Chinese and has made no choice is offered
    "切换到中文？" on English pages: decided in the browser, never a redirect.
- **Shells.** One root layout per shell: `app/(site)` (lang en), `app/(site-zh)`
  (lang zh-CN, Noto Sans SC / Noto Serif SC fallbacks) and `app/(app)` (the
  request's language). There is no `app/layout.tsx`, so an unmatched URL
  renders `app/global-not-found.tsx` (`experimental.globalNotFound`), and
  moving between the public site and the app is a full page load.
- **Copy.** Server-side dictionaries in `lib/i18n/messages/{en,zh-CN}/*`
  (`getMessages(locale)`). On the public site, client components get only
  the `client` slice (`MessagesProvider` / `useClientMessages`).
  - **The app** (phase 2) has its own slice, `app`
    (`lib/i18n/messages/{en,zh-CN}/app/<area>.ts`): pages pass
    `getAppI18n(locale)` down as `i18n`, client components read it with
    `useAppI18n()`, and label helpers take it as their last argument
    (English by default). It reaches the browser only in the app.
  - Dates stay UTC and say so in both languages ("Oct 2, 2026, 9:30 PM UTC" /
    "2026年10月2日 21:30 UTC"); prices stay US dollars (`US$19 / 月`).
  - The credit history shows the stored English descriptions in English; in
    Chinese, the entries the app writes get a label from their type.
  - Server messages (errors, notices, toasts that repeat an action's answer,
    validation) are still English until phase 3.
  - Terms follow the glossary; one is checked by a test: 场景 means a
    location only and a script's scene is 场 / 场次
    (`tests/i18n-terms.test.ts`, with an allow-list of kept exceptions).
  - English output is byte-identical to before: `tests/i18n-english-golden.test.ts`
    (public site) and `tests/i18n-english-golden-<area>.test.ts` (the app)
    compare each render with its sha256 in `tests/golden/fingerprints.json`;
    `scripts/golden-renders.sh <commit>` regenerates the renders for a diff.
  - Text that is data never changes language: AI prompts and the labels they
    use, stored screenplays and ledger descriptions, error codes, logs. AI
    output keeps the language the user writes in.

## Rate limits and abuse controls

Actions that cost money, send email or invite password guessing are limited
on the server with the `rate_limit_counters` table (`lib/rate-limit`, numbers in
[`lib/config/rate-limits.ts`](./lib/config/rate-limits.ts)). Windows are fixed
and aligned to the clock (daily windows reset at midnight UTC), so a burst at
a window edge can reach up to twice a limit — they stop abuse, they aren't
exact quotas. Subjects are user ids or salted hashes (`RATE_LIMIT_SALT`) of a
client address or email; raw IPs and emails are never stored. The maintenance
cron prunes windows older than two days.

| Limit | Value | What it counts |
| --- | --- | --- |
| `aiInFlight` | 3 at once | A user's paid AI runs processing at the same time, across the text tools (the Analyzer, stories, episodes and the visual bible's looks and location extractions; counted from the runs themselves; runs past the stale threshold don't count) |
| `aiAttempts` | 60 per hour | Paid AI runs started per user |
| `aiFailures` | 15 per day | Failed (refunded) runs the request itself can cause — refusal, output too long or invalid, timeout, or a result the database refused to store (`ContentRejectedError`); outages and our own failures don't count. Refunds mean credits alone don't cap provider spend |
| `contentCreates` | 100 per day | Stories created per user (replays aren't counted) |
| `episodeEdits` | 300 per day | Free screenplay edits saved per user |
| `locationEdits` | 300 per day | Free location edits per user — adding, saving, moving a scene, merging and removing together, each attempt that passed validation (fails open like the other free edits: the 40-location cap and the revision compare-and-swap bound what an edit can do) |
| `loginPerEmail` | 10 per 10 min | Sign-in attempts per client + email |
| `loginPerClient` | 50 per 10 min | Sign-in attempts per client |
| `signupPerClient` | 10 per hour | Sign-ups per client |
| `resetPerEmail` | 5 per hour | Password-reset emails per client + email (answered exactly like a sent email) |
| `resetPerClient` | 20 per hour | Password-reset requests per client |
| `callbackPerClient` | 10 per 10 min | Auth email links per client: `/auth/callback` code exchanges and signup confirmations, counted before Supabase is asked (refused: the normal "link can't be used" answer; the link stays unused) |
| `sessionRefreshPerClient` | 30 per 5 min | Session refreshes per client, counted by the proxy only for a session cookie about to expire (over budget: signed out for that request, cookies untouched) |
| `analyticsEvents` | 1,000 per day | Product-analytics rows stored per user (a backstop against loops; events past it are still logged, just not stored; `signup`, `checkout_completed` and `subscription_paid` are never counted or dropped) |
| `mediaInFlight` / `mediaAttempts` / `mediaFailures` | 2 at once / 30 per day / 10 per day | The media quota (its own quota, failing closed; see **Media generation**): media jobs running per user, media starts per user, counted media failures (refusals, invalid output, timeouts). The per-story limit (2 in progress) is `MEDIA_LIMITS.inFlightPerStory`, enforced by the database, not here |
| `mediaRefreshKicks` | 4 per minute | Worker runs the episode page's shot polling may start per user (`refreshMediaAction`, only while the user has a job the worker works on; fails open on purpose — it starts nothing paid and jobs are leased) |

- **AI limits** are checked before a run is claimed (and the in-flight limit
  again right after), so a refused run is never charged; a replayed
  submission is never refused. Messages: `lib/ai/quota-messages.ts`.
- **Auth throttles** (`lib/auth/throttle.ts`) run after validation and before
  Supabase is called, and count every attempt. They exist because Supabase's
  own per-IP limits only ever see this server's IP — so without them one
  client could use up Supabase's shared buckets (sign-ins, verifications,
  token refreshes) for everyone. Trade-offs: sign-in is limited per client
  and per client + email, with no global per-account cap (so nobody can lock
  an address out), which means a distributed attacker gets 10 guesses per
  10 minutes from each address (each IPv6 /64) they control; Supabase's
  server-IP limit is then the only global bound. Users behind one shared
  address (a large NAT or carrier-grade NAT) share the per-client budgets,
  `sessionRefreshPerClient` included: at about one refresh per active
  session per hour, 30 per 5 minutes covers roughly 360 active sessions per
  hour behind one address — raise it if real traffic needs more.
- **Client address:** the first `x-forwarded-for` entry, which Vercel
  overwrites; IPv6 counts per /64. On any other host the proxy in front must
  overwrite `x-forwarded-for` / `x-real-ip`, or per-client limits can be
  bypassed. With no address, per-client limits are skipped (sign-in still
  counts per email).
- **Fail open:** if the limiter can't reach the database (or
  `SUPABASE_SERVICE_ROLE_KEY` is missing) the request is allowed and
  `rate_limit.unavailable` is logged — a limiter outage must not lock users
  out. The proxy's refresh-budget check also fails open when the limiter
  doesn't answer within 1 s (`reason: "timeout"`), leaving the rest of the
  3.5 s for Supabase. Counting running AI runs fails open the same way
  (`ai_quota.count_failed`). Refusals log `rate_limit.exceeded` /
  `ai_quota.refused`. While the limiter is down, the hourly attempts and the
  daily failure budget don't apply: refunded failing runs are then bounded
  only by the 3-runs-in-flight cap (counted from the runs themselves) and the
  Anthropic spend limit. **The one exception is the media quota**, which
  fails closed (`consumeRateLimitStrict` / `isRateLimitedStrict`, used only
  by `lib/media/quota.ts`): while the limiter or the job count is down, new
  media starts are refused as `QUOTA_UNAVAILABLE` (nothing charged) and
  `media_quota.refused` / `media_quota.unavailable` are logged.
- **Other bounds:** credits (atomic, never negative); one running change per
  story and per episode; per-user caps of 500 projects and 1,000 stories and
  100 versions per episode (database triggers); input and output size limits
  (Zod and database CHECKs); per-user cooldowns and locks on every Stripe call
  (`billing_rate_limits`, see **Billing**); signature verification on Stripe
  webhooks. Set a spend limit in the Anthropic Console as the global
  backstop. The failure budget is per account: one account can still cause
  about 15 refunded (but provider-billed) failing runs per UTC day, a little
  more at window edges, and free accounts multiply that — an accepted
  residual (checklist §4, §11).

## Operations

**Structured logs.** Server code logs through `lib/logger.ts`: one JSON
object per line (`{"level":…,"event":"<area>.<event>","time":…, …context}`),
written to stdout/stderr. Context is ids, codes, counts and enums — user ids
(UUIDs), run and event ids, Stripe and Anthropic request ids, HTTP statuses,
token counts, latencies. Never logged: API keys and other secrets, passwords,
session tokens, cookies, emails, headers, request or response bodies, or
users' scripts and other content. Errors are reduced to safe scalar fields:
strings are capped at 300 characters with emails and key-like secrets
(Stripe, Anthropic and Supabase keys, JWTs, bearer tokens) redacted;
Anthropic and Stripe API errors are logged without their message (it can
quote the request); a database error's `details` are dropped for
integrity-constraint violations (SQLSTATE class 23) and whenever they quote
a failing row — the code and the constraint name stay — and other `details`
and `hint` are truncated and redacted (they can still hold up to 300
characters of free text); stacks only in development. The uncaught-error caveat
under **Analytics and error monitoring** applies: Next.js's own stderr output
isn't redacted.

**Startup line.** `instrumentation.ts` → `register()` logs one
`config.status` line per server instance (`lib/ops/config-status.ts`):
booleans, modes and counts only — Supabase public config and service-role
key present, billing configured, Stripe key mode / expected mode / where the
expected mode comes from (`set`, `vercel_env` or `none`) / whether they
match, webhook secret, purchasable plans, `EXPECT_BILLING_LIVE` (`invalid`
for an unrecognised value), AI
configured and the model id, public https app URL, cron secret, rate-limit
salt, and the *names* of any forbidden `ANTHROPIC_*` variables. Check it after
every deploy.

**Maintenance cron.** [`vercel.json`](./vercel.json) schedules
`GET /api/cron/maintenance` every 15 minutes (`*/15 * * * *`). Vercel Cron
sends `Authorization: Bearer <CRON_SECRET>`; the route
(`app/api/cron/maintenance/route.ts`, `maxDuration` 60) answers 503 without a
valid `CRON_SECRET`, 401 to anything else (constant-time comparison), 200 with
a counts-only summary (`settlement.runsFound` per tool: `analyses`,
`stories`, `episodes`, `visualBible`, `media`), and 500 when a step failed or
settling stalled.
`lib/ops/maintenance.ts`:

- prunes rate-limit windows older than two days;
- finds users with interrupted AI runs (processing past the 6-minute stale
  threshold) or pending refunds in any of the text tools (the Analyzer,
  stories, episodes, the visual bible's looks and location extractions), and
  media jobs to settle
  (`ops_unsettled_users()`); reads up to 2,000 and settles up to 200 per run,
  4 at a time, starting no new user after 40 s, in an order that changes every
  run so stuck users can't block the rest;
- calls each tool's own `settleUnfinished(userId)` — the code a page visit
  runs — so each run is failed and refunded once, through the credit service;
  nothing touches runs or the ledger directly;
- applies media retention — **off unless the PO set
  `MEDIA_RETENTION_*_DAYS`** (then at most 100 old files per run are marked
  deleted; never active jobs' files, jobs or the ledger; reported as
  `mediaRetention`, `status: "skipped"` while off);
- removes the Storage files of deleted media assets (one batch of tombstones
  per run, before settling; Storage and the tombstone table only, never a
  provider), whatever the media configuration — so deleted files, a deleted
  account's included, don't wait while media is switched off;
- logs `ops.maintenance` (info; warn when users remain; error when a step
  failed) and `ops.settle_stalled` when none of the attempted users made
  progress.

Every step is idempotent, so overlapping or repeated runs are harmless.
Without the cron, interrupted runs settle only when their user comes back.
Vercel runs crons on production deployments only, and how often depends on
the plan (Hobby allows only daily jobs at the time of writing — verify on
Vercel's cron limits page; use a paid plan or a daily schedule there).

**Media cron.** `vercel.json` also schedules `GET /api/cron/media` every
minute (`* * * * *`, same `CRON_SECRET` bearer auth, `maxDuration` 300): one
tick of the media worker (see **Media generation**). While media is
unavailable — always in P1.1 — it answers `{"ok":true,"skipped":"disabled"}`
without touching the database (the maintenance sweep still removes deleted
media files meanwhile). A per-minute schedule needs a paid Vercel plan.

**Ops views** (service-role only; run them in the Supabase SQL editor, which
runs as `postgres`):

```sql
select * from ops_unsettled_runs order by updated_at;          -- interrupted runs and pending refunds, with ledger state
select * from ops_webhook_failures order by created_at desc;   -- failed or abandoned Stripe webhook events
select * from ops_ai_failures_daily where day > current_date - 7 order by day desc, failures desc;
select * from analytics_funnel order by day desc;
```

Never refund by hand: the cron or the user's next visit settles runs through
the credit service. Log events worth alerting on (`request.error`,
error-level `*.generation_failed`, `ops.maintenance` at error,
`ops.settle_stalled`, `ops.cron_not_configured`, `billing.webhook_failed`,
`billing.mode_mismatch`, `billing.webhook_mode_mismatch`,
`billing.customer_mode_conflict`, `billing.expected_mode_override`,
`billing.multiple_active_subscriptions`, `rate_limit.unavailable`,
`config.anthropic_env_overrides`, error-level `auth.signup_failed`,
`auth.proxy_get_claims_failed` with status 429, `auth.proxy_get_claims_timeout`,
…) are listed in the checklist.

**CI.** [`.github/pending-workflows/ci.yml`](./.github/pending-workflows/ci.yml)
runs on pull requests and manual dispatch (never on push), with read-only
permissions and no secrets: lint, typecheck, unit tests and a build with dummy
public values, plus the SQL suites (`scripts/test-db.sh`) in a `postgres:17`
container. Integration tests aren't run in CI (they need the local Supabase
stack). **It is not active yet:** GitHub only runs workflows from
`.github/workflows/`, and pushing a file there needs a token with the
`workflow` scope, which the token used so far doesn't have. To activate it
(repository owner):

```bash
gh auth refresh -h github.com -s workflow
```

then `git mv .github/pending-workflows/ci.yml .github/workflows/ci.yml`,
commit and push (`tests/ops-ci-workflow.test.ts` checks the file in either
place). Then make it a required check through branch protection on `main`
(repository admin). Until then nothing gates `main` and Vercel deploys it on
merge, so the completion gates (`AGENTS.md`) must be run locally before
merging. The workflow pins actions by major tag (`actions/checkout@v5`,
`actions/setup-node@v5`); pinning them by commit SHA is optional hardening.

## Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

| Command              | What it does |
| -------------------- | ------------ |
| `npm run dev`        | Start the dev server. |
| `npm run lint`       | ESLint. |
| `npm run typecheck`  | Generate Next.js route types, then `tsc --noEmit`. |
| `npm test`           | Unit tests (Vitest): validation, redirects, auth (cookies, throttles, sessions), env, navigation, dates, release status, credit service, billing (plan resolver, credit policy, Stripe normalizers, webhook signatures/processing, test/live mode), rate limits, logger, security headers, the cron route and maintenance sweep, and the AI layer, analyzer service, Story Generator and Episode Generator (schemas, prompts, validation, quotas, paid workflow) with a fake provider — no API key. Also static guards over the source: modules that read server-side variables or hold secrets start with `import "server-only"` and no client component reaches one (`tests/server-only-boundary.test.ts`), only the allowed modules use the service-role client or key (`tests/admin-client-imports.test.ts`), and the Node/PostgreSQL versions agree (`tests/toolchain-versions.test.ts`). |
| `npm run test:db`    | Applies all migrations to a throwaway local PostgreSQL and runs every SQL suite in `scripts/db/` — RLS, privilege invariants, credits, billing, analyzer, stories, episodes, analytics, rate limits, hardening, billing mode, ops, anonymous sessions, media, visual bible, locations — plus the credit, billing, per-user-cap and media concurrency tests. A missing suite fails the run (needs PostgreSQL binaries; no Docker). On a server whose major isn't production's (`supabase/config.toml` `major_version`, 17) it still runs every suite but prints a WARNING before and after the result. |
| `npm run test:db:docker` | Same as `test:db`, inside a `postgres:17` container (what the CI workflow runs; pinned by `tests/toolchain-versions.test.ts`) — the PostgreSQL 17 gate, and the fallback if native `initdb` fails (e.g. macOS shared-memory or ICU problems). |
| `npm run test:integration` | Runs the real services against the local Supabase stack (`npx supabase start`, `.env.local`), with Stripe simulated in memory and a fake AI provider (no Stripe or AI keys needed): credits, checkout, webhooks, test/live mode, the AI tools and the visual bible's looks and locations (refunds, quotas, concurrency, idempotency; the location extraction, carry-over and free edits against the real guards), plan changes, auth throttles, the maintenance sweep, RLS through the Data API (cross-user access, caps, anonymous sessions), and media with fake providers and real Storage (needs Storage in the local stack — see **Media generation**). Creates and deletes its own test users and files. |
| `npm run stripe:setup` | Creates/finds the Stripe products, prices and portal configuration and prints the env vars. Test mode by default; `-- --live` for live mode (see **Live mode**). |
| `npm run build`      | Production build. |

> `npx tsc --noEmit` on its own needs route types generated first — run
> `npm run typecheck` (or `npx next typegen`) once after adding routes.

## Production build

```bash
npm run build
npm start
```

A local production build with test keys and a localhost `NEXT_PUBLIC_APP_URL`
shows billing as unavailable (production requires a public https app URL);
that is expected.

## Deployment (Vercel)

Deploying is a separate step that needs the product owner's go-ahead
(Milestone 9 deploys nothing). The complete procedure — environment values
per scope, Supabase and Stripe dashboard settings, smoke tests, alerts and
rollback considerations — is in
[`docs/PRODUCTION_CHECKLIST.md`](./docs/PRODUCTION_CHECKLIST.md); the outline:

1. Push the repository to GitHub/GitLab/Bitbucket.
2. In Vercel, **Add New → Project**, import the repository. The Next.js preset
   is detected automatically.
3. **Node.js:** `package.json` pins `engines.node` to `24.x` (matching
   `.nvmrc`), which takes precedence over the dashboard setting; check that the
   build log shows Node 24.
4. **Functions:** the pages that run the paid AI actions
   (`/dashboard/analyzer`, `/dashboard/stories/new`, `/dashboard/stories/[id]`,
   `/dashboard/stories/[id]/episodes/[number]`) export `maxDuration = 300` —
   the 240 s AI budget plus time to save and settle, below the 6-minute stale
   threshold — and the cron route 60. Enable **Fluid compute** (Settings →
   Functions) and confirm on Vercel's limits page that your plan allows 300 s
   functions; after deploying, check the functions show 300 s. A platform
   limit below that would cut runs off (they'd be settled as interrupted and
   refunded, but users would never get a result).
5. **Settings → Environment Variables, scoped per environment** (see
   **Environment variables** and `.env.example`):
   - *Production:* the production Supabase project,
     `NEXT_PUBLIC_APP_URL=https://<your-domain>`, `REQUIRE_PUBLIC_APP_URL=1`,
     `ANTHROPIC_API_KEY`, `CRON_SECRET`, `RATE_LIMIT_SALT`,
     `STRIPE_EXPECTED_MODE=live` and, until the billing launch, no other Stripe
     values and `EXPECT_BILLING_LIVE=false`; at the launch the live Stripe
     values and `EXPECT_BILLING_LIVE=true` (see **Live mode**).
   - *Preview:* a separate (staging) Supabase project, test-mode Stripe values
     with `STRIPE_EXPECTED_MODE=test`, and no or a separately capped Anthropic
     key — never the production service-role key or a live Stripe key.
   - Set `STRIPE_EXPECTED_MODE` explicitly in each scope rather than for "All
     Environments": unset, it follows `VERCEL_ENV`, but an explicit `test`
     copied into Production wins (only a `billing.expected_mode_override`
     warning) — only `EXPECT_BILLING_LIVE` (`true` needs a live key, `false`
     refuses open plans) then fails the build.
   - Mark secrets **Sensitive**. `NEXT_PUBLIC_*` values are inlined at build
     time and `/` is prerendered with the billing state, so **redeploy after
     any change**. Keep "Automatically expose System Environment Variables"
     on: `VERCEL_ENV` drives the public-URL guard, Secure cookies and HSTS.
6. **Security headers** are set for every route in `next.config.ts`: a
   Content-Security-Policy (`default-src 'self'`, same-origin connections
   only, forms may go to Stripe's hosted Checkout, Billing Portal and invoice
   pages, `frame-ancestors 'none'`), `X-Frame-Options: DENY`,
   `X-Content-Type-Options: nosniff`, `Referrer-Policy` and
   `Permissions-Policy`; in production builds also HSTS
   (`max-age=63072000; includeSubDomains`, no preload) and
   `upgrade-insecure-requests` (only a local plain-http localhost build is
   exempt, never Vercel production or preview). `includeSubDomains` covers
   every subdomain of the serving host, so they must all be HTTPS. The CSP
   blocks the Vercel toolbar on Previews. Session cookies are `HttpOnly`,
   `SameSite=Lax` and `Secure` on Vercel.
7. Apply the migrations to the production project (`npm run db:push`)
   before the first deploy — the deployed code needs the schema — and, once
   the project holds data, only after checking that a recent backup exists.
   Later deploys follow the same order: migration first, then the code that
   needs it (see **Database migrations**).
8. Before deploying, configure the production Supabase project's Auth: set
   the **Site URL** to your production URL, add
   `https://<your-domain>/auth/callback?**` to **Redirect URLs**, and
   configure SMTP (see **Supabase setup**, checklist §2.3–§2.4) — otherwise
   confirmation and reset links fall back to the default Site URL.
9. Deploy. Confirm `/api/cron/maintenance` and `/api/cron/media` are listed
   under Vercel → Settings → Cron Jobs and check the `config.status` log line. The live Stripe
   webhook endpoint comes with the billing launch (see **Live mode**).

**Backups and rollback.** Which backups exist (daily backups, retention,
point-in-time recovery) depends on the Supabase plan and add-ons — verify
under **Database → Backups** in the dashboard before relying on any; this
repository doesn't assume one exists. A Vercel rollback reverts code only,
never the database or Stripe objects, and migrations are forward-only.

## Project structure

```text
app/
  (marketing)/          Public landing page (+ header/footer layout)
  (auth)/login, signup  Auth pages
  auth/callback/        Route handler for links in auth emails
  api/stripe/webhook/   Stripe webhook endpoint (signature-verified)
  api/analytics/        Cookieless page-view counter for public pages
  api/cron/maintenance/ Maintenance sweep for Vercel Cron (CRON_SECRET bearer auth)
  api/cron/media/       Media worker tick for Vercel Cron (CRON_SECRET bearer auth)
  api/media/            Provider callbacks (callback/[provider], signature-verified) and private
                        file delivery (assets/[id], owner only)
  billing/              Checkout return pages (/billing/success, /billing/cancel)
  dashboard/            Protected app: home, projects, analyzer (+ /analyzer/[id] reports),
                        stories (+ /stories/new, /stories/[id] workspace, /stories/[id]/episodes/<n>
                        episode pages), credits, billing, settings
  opengraph-image.tsx   Generated social preview image (uses the brand config)
components/
  ui/                   shadcn/ui primitives (generated; edit sparingly)
  marketing/            Landing page sections (hero, how it works, features, pricing, FAQ, CTA)
  auth/                 Login/signup forms, notices, logout button
  dashboard/            App shell (sidebar, header, mobile drawer, user menu), page header,
                        stat/action cards, empty, coming-soon and feature-preview states
  projects/             Project form, card, edit/delete dialogs, status badge
  settings/             Profile form
  billing/              Plan card, plan-change dialog, billing action/refresh buttons, status badge, sync poller
  credits/              Credit history table, signed amounts and the "not enough credits" top-up hint
  analyzer/             Analyzer form, report, history list and status badge
  stories/              Story brief form, story workspace (bible, outline, regeneration, versions, episode
                        scripts list), list
  episodes/             Episode page (screenplay, production breakdown, generate/regenerate scene or dialogue,
                        edit, copy/export, versions, processing and failure states with Try again)
  media/                Character references on the story page (profile form, generate, reference images,
                        approval, processing poll, simulated-images banner, AI-drafted look suggestions) and
                        locations (extract, cards, scene lists, move, merge, remove, add)
  feedback/             FlashToast (toast after server-side redirects)
  forms/                Shared form helpers (field errors, submit button)
lib/
  config/               brand.ts, navigation.ts, plans.ts (prices + Stripe price env keys), credits.ts,
                        release.ts (what is live), analyzer.ts (input limits), stories.ts (story limits, platforms, costs),
                        episodes.ts (script limits, times of day, costs), rate-limits.ts (abuse limits),
                        limits.ts (per-user row caps), visual-bible.ts (look and location limits, digest budgets, stale threshold)
  ai/                   AI provider abstraction: provider interface, config, operations (limits/versions),
                        Anthropic adapter (the only SDK import), paid-operation.ts (shared paid-run blocks and the
                        per-user quota), quota.ts, prompts/ (incl. the retry correction note), schemas/
  analyzer/             Drama Analyzer service (paid workflow), repository (service role), errors, actions
  stories/              Story Generator service (paid workflow), repository (service role), errors, actions
  episodes/             Episode Generator service (paid workflow, edits), repository (service role), screenplay
                        renderer, errors, actions, ancestor.ts (an edit's generated version)
  visual-bible/         Visual bible (R-15): character looks drafted with AI and locations — service (paid workflow,
                        carry-over, free location edits), repository (service role), script and location digests,
                        locations.ts (statuses, carry-over), location-state.ts / look-words.ts (reads shared with
                        the page), errors, actions, shared types
  supabase/             Supabase clients: browser (unused), server, proxy, admin (service role: credits, billing,
                        AI tools, analytics, rate limits, ops only), cookies.ts (session cookie attributes)
  auth/                 Session helpers, anonymous-session check, auth server actions, throttles, safe redirects
  db/                   Server-only data access for the signed-in user (RLS client)
  credits/              Credit service (server-only mutations), queries, errors, types
  billing/              Stripe billing: plan resolver, gateway (stripe.ts), config (mode checks), credit policy,
                        credit top-up path, service, webhooks, actions
  rate-limit/           Server-side fixed-window rate limiter (rate_limit_counters, service role; fails open — strict fail-closed variants only for the media quota)
  ops/                  Maintenance sweep, cron authorization, config.status startup summary
  analytics/            Event catalog, track(), public-page counter
  media/                Media (M11): config (caps, timings, providers), service, worker, repository and storage
                        (service role), server actions, quota, settlement, file validation, callbacks, errors,
                        provider interfaces and adapters (providers/gemini.ts, providers/simulated-image.ts)
  projects/, profile/   Server actions and domain constants
  validation/           Zod schemas
  env.ts, env.server.ts, errors.ts, logger.ts, seo.ts, forms.ts, format.ts, notices.ts
types/database.ts       Database types (regenerate with `npm run db:types`)
supabase/
  config.toml           Supabase CLI / local stack config (local values only — never push to production)
  migrations/           SQL migrations (source of truth)
  seed.sql              Local-only test users (alice/bob) and a sample project
scripts/                test-db.sh + SQL suites (RLS, privileges, credits, billing, billing mode, analyzer, stories,
                        episodes, analytics, rate limits, hardening, ops, anonymous sessions, media, visual bible,
                        locations),
                        concurrency tests, stripe-setup.mts (+ stripe-setup-checks.mts)
tests/                  Vitest unit tests; tests/integration/ runs against the local stack; tests/support/ has the Stripe simulator, the fake AI provider and the fake media providers and storage
docs/                   Milestone specs and roadmap; PRODUCTION_CHECKLIST.md
.github/pending-workflows/  CI (ci.yml): pull-request checks, inactive until moved to .github/workflows/ (see Operations → CI)
proxy.ts                Next.js proxy (formerly "middleware"): session refresh + route gating
instrumentation.ts      config.status startup line and request.error logging
next.config.ts          Security headers (CSP, HSTS, …)
vercel.json             Cron schedules for /api/cron/maintenance and /api/cron/media
```

### Architecture notes

- **Authorization is enforced three times:** the proxy redirects signed-out
  users away from `/dashboard`; pages and the data layer verify the session
  (`getClaims()` validates the JWT; an anonymous session counts as signed
  out); and PostgreSQL RLS is the final authority (it also denies anonymous
  sessions everything).
- **Data access** goes through `lib/db/*` (the signed-in user's RLS client) or,
  for credits, `lib/credits/*`; generated AI results are written only by the
  analyzer, story and episode repositories (service role). The service-role
  client is otherwise used only by the credit and billing services,
  analytics, the rate limiter, the AI quota and the maintenance sweep. Ownership (`user_id`)
  always comes from the verified session, never from form input.
- **Server actions** validate input with Zod and return user-safe messages.
  Internal errors are logged as structured JSON and never shown to users.
- **Credits** change only through `lib/credits/service.ts` → Postgres functions
  (service role). The only credit server action is read-only pagination.
- **AI** calls go through the `AIProvider` interface; the vendor SDK lives in
  one adapter, every output is validated with Zod before it is stored, and
  every paid operation is quota check → claim → deduct → run →
  refund-on-failure with a stable reference. Clients never pick the model,
  tokens or cost.
- **Abuse limits** are server-side counters (`lib/rate-limit`) that fail
  open; credits, database caps and one-run-at-a-time rules still bound what
  users are charged, and the in-flight cap and the Anthropic spend limit
  bound refunded failing runs (see **Rate limits and abuse controls**).
- **Session checks** never wait on Supabase Auth longer than 3.5 s (proxy and
  `getAuthContext()`); a request whose session couldn't be verified counts as
  signed out and its cookies are left alone (see **Accounts → Session
  checks**).
- **Logs** are structured JSON without secrets or user content
  (`lib/logger.ts`); interrupted runs are settled by the maintenance cron as
  well as on the user's next visit.
- **Billing** writes happen only in the billing service (webhooks and server
  actions); the browser can request a plan key or a portal intent, nothing more.
- **Secrets** are server-only. Client code reads only `NEXT_PUBLIC_*` values.
- **Feedback** uses one toast system (sonner). Actions that redirect (create,
  delete) pass a fixed notice code (`?notice=project-created`) that
  `FlashToast` turns into a toast; only known codes are shown. Auth pages have
  no FlashToast: `/login` shows its `email-confirmed` notice inline.

## Implemented so far

**Milestone 1 — Foundation:** Next.js 16 + TypeScript (strict) + Tailwind 4 +
shadcn/ui; Supabase SSR auth (sign-up, login, logout, email callback);
`profiles` and `projects` tables with RLS and migration tests.

**Milestone 2 — SaaS Shell:**

- Central branding (`lib/config/brand.ts`), Open Graph/Twitter metadata and a generated OG image
- Landing page: hero, how it works, features, pricing (from `lib/config/plans.ts`), FAQ, CTA
- App shell: sidebar with user menu and logout, breadcrumb header, mobile drawer — all from one navigation config
- Dashboard: welcome, project count, credits/plan cards, quick actions, recently updated projects
- Projects: list with Open/Edit/Delete actions, create page, detail page with Overview and Coming-soon tabs
- Settings: editable display name (validated, saved to Supabase), read-only email, logout, preferences placeholder
- Analyzer, Stories and Billing placeholders that describe the future feature without pretending to work
- Toast notifications, relative dates ("Updated 2 hours ago"), loading/empty/error/not-found states

**Milestone 3 — Credits:**

- `credit_balances` + append-only `credit_transactions` with RLS, integrity triggers and idempotency
- Atomic database functions for initialization, deduction, refunds and grants (service role only)
- Credit service with Zod validation and domain errors; signup and lazy credit initialization
- Dashboard credit balance, `/dashboard/credits` history with cursor pagination, plan allowances on billing/pricing
- SQL, concurrency, unit and integration test suites

**Milestone 4 — Stripe billing:**

- `stripe_customers`, `subscriptions`, `stripe_webhook_events` (RLS, server-only writes, claim protocol)
- Plan resolver with server-side price validation; Checkout, plan changes and Billing Portal via server actions
- Signature-verified, idempotent webhook processing with re-fetch synchronization and recovery
- Monthly and prorated upgrade credit grants through the credit service; scheduled downgrades, cancellation and payment-failure handling
- Per-user rate limits for every user-triggered Stripe call
- Billing page with plan, status, credits and actions; checkout success/cancel pages
- SQL, concurrency, unit and simulated-Stripe integration tests; `npm run stripe:setup`

**Milestone 5 — AI Drama Analyzer:**

- Provider-agnostic AI layer (`lib/ai`) with a Claude adapter using structured outputs; server-only configuration
- Versioned prompt with the pasted source fenced as data; bounded Zod output schema validated before persistence (one retry)
- `drama_analyses` with RLS (read-own), server-only writes, project ownership enforced by a composite foreign key
- Paid workflow: idempotent claim per `requestId` → deduct → generate → validate → save; refunds on every failure; recovery of interrupted analyses
- Analyzer page (input, cost, honest pending state, errors, insufficient credits), readable report, paginated history
- Analyses on each project page and recent analyses on the dashboard; the analyzer is live in navigation and on the landing page
- Unit, SQL and integration tests with a fake AI provider (no API key needed)

**Milestone 6 — AI Story Generator:**

- Story briefs (premise, genre, tone, audience, platform, 3–20 episodes, episode length, optional project and analysis inspiration)
- Story bible and episode-by-episode outline generation with bounded Zod schemas, validated before persistence
- Regeneration of the whole story, one character, the outline or one episode, each with an optional direction and its own server-side cost
- `stories` + `story_versions` with RLS, column grants and lifecycle triggers; every generation is an immutable version; restore earlier versions
- Paid workflow shared with the Analyzer (`lib/ai/paid-operation.ts`): idempotent claim → deduct → generate → validate → save; one generation per story at a time; refunds on every failure; recovery of interrupted runs
- Stories in navigation, on the dashboard (quick action, recent stories), on each project page and from completed analyses; the landing page shows the live Story Generator

**Milestone 7 — AI Episode Generator:**

- Episode scripts for any episode of a story's current outline: objective, opening hook, 2–12 short scenes (location, time of day, characters, action, dialogue with delivery direction, visual and audio direction, transition, scene hook) and an ending cliffhanger
- A provider-neutral production package (bounded Zod schema, validated before persistence) rendered as a screenplay and as a per-scene production breakdown; copy, `.txt` and `.json` export
- Regeneration of the whole episode or one scene with an optional direction (server-side costs); free screenplay edits saved as versions; restore earlier versions
- `episodes` + `episode_versions` with RLS, column grants and lifecycle triggers; one change per episode at a time; stale pages refused before any charge
- Paid workflow shared with the other tools: idempotent claim → deduct → generate → validate → save; refunds on every failure; recovery of interrupted runs
- Episode scripts linked from each story's outline and listed on each project page; the landing page shows the live Episode Generator. No video, voice, image or audio generation
- Shared UI primitives fixed to match Radix's data attributes (active tabs were never styled; dialog, menu and select animations never ran)

**Milestone 8 — Product polish, SEO and analytics:**

- Password reset (forgot/reset pages, recovery-bound marker cookie, no account enumeration) and a safer logout
- Dashboard getting-started guide derived from the user's data; missing loading states, heading order and copy fixes across the app
- First-party analytics: one event catalog, server-side `track()` at every key step, cookieless aggregate visitor counts and a funnel view; redacted request error logging and a global error page
- Public tool pages from one content config, complete metadata (canonical, Open Graph, Twitter), JSON-LD, sitemap and noindex boundaries

**Milestone 9 — Production hardening** (prepared, not deployed):

- Auth: stricter open-redirect checks on every redirect path, `HttpOnly`/`Secure`/`SameSite=Lax` session cookies, per-client and per-email sign-in, sign-up and reset throttles, anonymous sessions treated as signed out, email confirmation never signs the browser in (users sign in after confirming), sign-up answers Supabase's email-send limit exactly like a sent confirmation
- Database: explicit `service_role` grants, schema-wide privilege-invariant tests, raw length bounds, per-user caps (500 projects, 1,000 stories), new indexes, settled analyses immutable, anonymous sessions denied all Data API access
- Stripe: billing requires the webhook secret, `STRIPE_EXPECTED_MODE` guard, test/live mode recorded on stored state, other-mode webhook events ignored, test keys can never replace a live customer mapping, safer `stripe:setup -- --live`
- AI: per-user quotas (runs in flight, attempts per hour, failures per day, free edits and story creation per day), `AI_MODEL` allow-list, pinned SDK host/auth/logging, 180 s timeout for large operations with a bounded retry, correction notes on retry (prompts v2), storable-text checks on every output string (schemas v2), story snapshots size-checked before saving, results the database refuses counted toward the failure budget, token usage stored for failed runs
- Analytics: refusals that started nothing record no events (`INSUFFICIENT_CREDITS` still does), per-user daily cap on stored events (funnel events `signup`, `checkout_completed`, `subscription_paid` exempt)
- Operations: structured logs without secrets, emails or user content (redacted errors), `config.status` startup line, maintenance cron that settles interrupted runs and pending refunds, ops views for unsettled runs, webhook failures and AI failures
- Deployment: security headers (CSP, HSTS), Node 24 pinned, CI on pull requests, `.env.example` rewritten per scope, [`docs/PRODUCTION_CHECKLIST.md`](./docs/PRODUCTION_CHECKLIST.md)
- A final security review; its fixes are included in the items above (confirmation sessions, the sign-up email limit, storable AI output and content-rejected saves, story snapshot size, analytics refusals and cap)

**M5–M7 finishing pass** (after M9):

- Dialogue regeneration: "Regenerate dialogue" on each scene card rewrites only one scene's dialogue lines (words and delivery) for the scene price; the server merges only those lines and keeps everything else; its own prompt/schema version; migration `20261010100000_episode_dialogue.sql`
- "Try again · {cost}" on a failed story generation or episode change (same operation and target, prefilled direction, a new paid run); "Run again" on completed analyses
- Outlines refused with `BRIEF_CHANGED` before any charge when the brief's episode count changed since the page loaded
- Story page: "Write script" / "Open script" on every outline row, "Regenerate outline entry", and an "Episode scripts" list for scripts the outline on screen doesn't reach
- "Not enough credits" messages on the AI pages end with a server-computed next step (`CreditTopUpHint`); a low-balance note on the dashboard's Credits card
- Copy: notices when Create & generate is refused, the project delete dialog (analyses, stories and scripts are kept), "Draft" stories on the dashboard and project pages, the episode version history, "Rewrite one scene's dialogue" on the public tool page and pricing; page-header actions wrap below the title

**M9 completion pass** (after the M5–M7 finishing pass; still not deployed):

- Auth: sign-up shows only address-independent errors (an allow-list); reset budget per client + email; per-client budgets for auth email links and for session refreshes, counted before Supabase is asked; malformed session cookies signed out without Supabase; a 3.5 s bound on every session check; the reset page itself offers only a new password or "Cancel and sign out" (the recovery session is still a full session: the logo → sign in, or a typed URL, keeps the old password — accepted residual)
- Billing and configuration: `STRIPE_EXPECTED_MODE` defaults from `VERCEL_ENV` when unset (and warns when an explicit value overrides it); `EXPECT_BILLING_LIVE=true` requires a live key; strict parsing of `EXPECT_BILLING_LIVE` and `REQUIRE_PUBLIC_APP_URL`; `NEXT_PUBLIC_APP_URL` must be exactly a canonical public origin; a Stripe API error's message is no longer stored with a failed webhook event or logged
- AI and logging: the per-attempt timeout covers the response body; generation logs carry run and user ids, the failed line provider diagnostics; database errors no longer log a refused row's values
- Guards: tests for the server-only boundary, the service-role allow-list and the Node/PostgreSQL versions; SQL self-checks for the harness's default privileges, a read allow-list for `authenticated`, exact index definitions; retrying "New story" with the other button reuses its request id
- Docs: deploy ordering and migration naming rules, the restore runbook for Stripe customer mappings, new alerts, accepted limitations and product-owner decisions (checklist §9–§11)

**Milestone 11 — Phase 1.1** (in progress; fake providers only, nothing user-visible):

- Media schema with lifecycle and pinning triggers, a database job queue (`media_claim_jobs`, leases, provider slots) and the media worker with reconciliation by job id (no blind resubmission)
- One credit charge per job (`media_job:{id}`), refunds exactly once through the shared settlement, provisional `MEDIA_CREDIT_COSTS`
- Fail-closed spending caps (`media_reserve_spend`), a separate media quota, the sweep's database-only media step and the `ops_media_*` views
- Private `media` bucket without `storage.objects` policies, file validation before storage, owner-only streaming delivery (`/api/media/assets/[id]`), signed provider callbacks, per-minute media cron
- Unit, SQL, concurrency and integration tests with fake providers and real local Storage

**Milestone 11 — Phase 1.2** (in progress; invite-only, no real provider call yet):

- Gemini image adapter (`gemini-nano-banana-2.1`, Interactions API, `store: false`, key only in a header, no retries in the adapter, cost from token usage), tested only with a fake `fetch`
- Local-only image simulator behind a strict development gate (`MEDIA_DEV_SIMULATED` + `next dev` + no `VERCEL_ENV` + loopback Supabase), with a "Simulated images" banner
- Invite-only access through the server-only `media_access` table (migration `20261011004206_media_access.sql`), checked by the service and failing closed; cancel, refunds and own files never gated
- "Character references" on the story page: visual profiles saved by compare-and-swap on their revision, reference generation from the shown revision with a required appearance (refused before any charge), approval rules enforced by the service and the database, polling while a job runs
- Analytics events `media_job_started`, `media_job_start_failed`, `media_reference_approved`; `config.status` reports `media.imageProvider`; the logger redacts Google API keys

**Milestone 11 — Phase 1.3** (in progress; invite-only, no real provider call yet, Kling not usable by real users):

- Kling 3.0 Omni image-to-video adapter (`kling-3.0-omni`, key only in a header, exact create body, no retries in the adapter, integer-code error mapping, cost from `billing[]`), tested only with a fake `fetch`; wired only with a key and `KLING_RESULT_HOSTS`, signed callbacks only with `KLING_WEBHOOK_SECRET` and a public app URL
- Video clips for video testers only (`media_access.video_tester`, migration `20261011120806_media_video.sql`) until `KLING_COMMERCIAL_TERMS_CONFIRMED` is `true`; `VideoProvider.supportsSameIdResubmit` (Kling: never resubmitted — EXPIRED and refunded after two lookup misses)
- "Video shots" on the episode page: shots with revisions (compare-and-swap edits, starts refused when the shot changed), keyframes from approved references, keyframe approval, clips from the approved keyframe, takes with in-page playback and download, cancel before submission, polling with a rate-limited worker kick (`refreshMediaAction`, `RATE_LIMITS.mediaRefreshKicks`)
- Local-only video simulator under the image simulator's gate: real H.264 / AAC MP4s marked SIMULATED, delivered to the worker without a network fetch
- Analytics events `media_keyframe_approved`, `media_take_selected`; `config.status` reports `media.videoProvider` and `media.klingTermsConfirmed`; the logger's `whsec_` redaction covers base64 secrets

**Milestone 11 — Phase 1.4** (built; real-provider acceptance pending the PO's approval of the paid test):

- A "Media" tab on the project page: characters and shots of the project's stories with statuses, takes and totals; read-only, bounded, shown only when media is available or the user already has media there (to verify in the smoke test)
- Media retention, off until the PO sets days (`MEDIA_RETENTION_UNAPPROVED_DAYS` / `MEDIA_RETENTION_APPROVED_DAYS`): `media_retention_sweep` (migration `20261011152629_media_retention.sql`) from the maintenance sweep — bounded, idempotent, never active jobs' files, jobs or the ledger; `config.status` `media.retention`
- The per-job cost view `ops_media_job_costs` and the reconciliation SQL; the paid acceptance runbook (`docs/milestones/M11-paid-acceptance-runbook.md`)

**Review item R-15 — Visual bible, Phase 1: character looks** (built; approved by the PO and committed; behind the media gate, fake AI provider only):

- "Draft looks for all N characters" (10 credits) and a per-character "Draft with AI" / "Redraft with AI" with an optional direction (3 credits), provisional `VISUAL_BIBLE_CREDIT_COSTS`; refused exactly when the media section is hidden
- Drafts are suggestions on each cast card ("Use suggestion", "Use all"), saved only through the profile's own compare-and-swap; no look for a character the story makes a minor (a run with no look at all is refunded as `REFUSED`)
- `visual_bible_runs` (migration `20261013183208_visual_bible_runs.sql`), the sweep's `visual_bible` step, analytics events `visual_bible_generated` / `visual_bible_generation_failed`, ledger labels in Chinese; provider schema compile-checked on every supported model

**Review item R-15 — Visual bible, Phase 2: locations** (built; awaiting the PO's review; behind the media gate, fake AI provider only):

- The story page's section becomes "Characters & locations" (角色与场景): "Characters" (Phase 1, unchanged) and "Locations"
- "Extract locations" / "Extract again" (10 credits, provisional `VISUAL_BIBLE_CREDIT_COSTS`): merges the scripts' spellings of one place, drafts each new location's description and day / night notes, maps every unmapped scene; never changes a saved location, a mapping made by hand wins; nothing to map, no script or 40 locations → refused before any charge
- Mappings pinned to each episode's generated script version; "Based on an earlier script" computed on read; the free carry-over keeps a scene's location when a newer script keeps its number, place and time of day
- Free edits: add, save (compare-and-swap), move a scene (or "No location"), merge, remove; 300 a day
- A redraft of a character the current story makes a minor is refused on the server before any charge (reviewer item V-4)
- `media_locations`, `media_location_scenes` and two service-role functions (migration `20261018220708_media_locations.sql`); the extraction's provider schema compile-checked on every supported model; Chinese terms 场景 (location) / 场次 (scene), checked by `tests/i18n-terms.test.ts`

## Future milestones

See [`docs/milestones/MILESTONE_ROADMAP.md`](./docs/milestones/MILESTONE_ROADMAP.md):

10. Launch and growth ([`docs/milestones/M10-launch-growth.md`](./docs/milestones/M10-launch-growth.md))
