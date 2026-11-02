# Production checklist

What it takes to run Dramora (working title: ShortDrama AI — the product name
lives in [`lib/config/brand.ts`](../lib/config/brand.ts)) in production on
Vercel + Supabase + Stripe + Anthropic, and how to check each step. Written for
Milestone 9; media generation (Milestone 11, Phase 1 — invite-only
character references and video shots with a Gemini image adapter and a Kling
video adapter that have never made a real call; off until the PO approves
paid use) adds the Storage bucket, the media cron, the media settings, the
`media_access` invitations, the Gemini items (§4.1) and the Kling items
(§4.2).

This is a to-do list, not a record: nothing has been deployed to production,
and live Stripe, production SMTP and database backups have not been set up or
verified.

- Placeholders: `<domain>` is the production host, `<staging-domain>` the fixed
  host for Preview deployments, `<project-ref>` a Supabase project ref.
- **PO** marks a Product Owner decision, account access or credential. They are
  collected in [§11](#11-product-owner-decisions-and-credentials).
- Reference: [`.env.example`](../.env.example) (every variable, annotated),
  [`README.md`](../README.md) (local setup, billing behavior),
  [`AGENTS.md`](../AGENTS.md) (rules configuration must not break).

## Order of work

1. Settle the decisions in §11 and create the accounts.
2. Staging: Supabase staging project (§2), Stripe test mode (§3.1), Vercel
   Preview on `<staging-domain>` (§5), smoke tests (§8).
3. Production with paid plans closed: production Supabase project with SMTP,
   Vercel Production variables with `EXPECT_BILLING_LIVE=false`, domain (§7),
   smoke tests.
4. Billing launch (PO-authorized): live Stripe (§3.2, §6),
   `EXPECT_BILLING_LIVE=true`, redeploy, smoke tests.

---

## 1. Environment variables

How values are read:

- `NEXT_PUBLIC_*` are inlined into the server and browser bundles at build time.
- Everything else is read on the server at runtime — but `/` is prerendered
  with the Stripe state and `EXPECT_BILLING_LIVE` baked in, and Vercel applies
  variable changes only to new deployments.
- So after adding, changing or rotating **any** variable: redeploy (a new
  build, not a promote of an old one) and re-run the smoke tests.

| Variable | Kind | Production | Preview | Differs? |
| --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | public | production project URL | staging project URL | yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | production anon / `sb_publishable_…` key | staging key | yes |
| `NEXT_PUBLIC_APP_URL` | public | `https://<domain>` | `https://<staging-domain>` | **must** |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | production service_role / `sb_secret_…` | staging key | **must** |
| `STRIPE_SECRET_KEY` | secret | `sk_live_…` / `rk_live_…` (at billing launch) | `sk_test_…` / `rk_test_…` | **must** |
| `STRIPE_WEBHOOK_SECRET` | secret | `whsec_…` of the live endpoint | `whsec_…` of the test endpoint | **must** |
| `STRIPE_CREATOR_PRICE_ID`, `STRIPE_PRO_PRICE_ID`, `STRIPE_STUDIO_PRICE_ID` | server-only | live `price_…` | test `price_…` | **must** |
| `STRIPE_PORTAL_CONFIGURATION_ID` | server-only | live `bpc_…` | test `bpc_…` | **must** |
| `STRIPE_EXPECTED_MODE` | server-only | `live`, set explicitly in the Production scope | `test` | **must** |
| `ANTHROPIC_API_KEY` | secret | production workspace key | separate low-limit key, or unset | yes |
| `AI_PROVIDER` | server-only, optional | unset (= `anthropic`) | unset | — |
| `AI_MODEL` | server-only, optional | unset (= default model) | unset | — |
| `CRON_SECRET` | secret, production-only | ≥ 16 random characters | not needed (crons don't run on Preview); if set, a different value | **must** |
| `RATE_LIMIT_SALT` | secret | random | a different random value | yes |
| `EXPECT_BILLING_LIVE` | build guard, production-only | `false` until billing launch, then `true` | unset | — |
| `REQUIRE_PUBLIC_APP_URL` | build guard | `1` (or `true`) | optional `1` | — |
| `MEDIA_ENABLED` | server-only | `false` (unset) until the **PO** approves paid Gemini use (§4.1) | `false` (media tests on staging need a Gemini key: separate approval) | — |
| `GEMINI_API_KEY` | secret, production-only | unset; after the **PO** approves paid use, the key of the dedicated billing-enabled Google project (§4.1), Sensitive | unset (unless separately approved, with its own capped key) | yes |
| `KLING_API_KEY` | secret, production-only | unset; only after the **PO** approves paid use (the paid spike first) **and** Kling's commercial-use terms are confirmed in writing (§4.2), Sensitive | unset (unless separately approved, with its own key) | yes |
| `KLING_RESULT_HOSTS` | server-only | the result hosts the paid spike recorded (§4.2); empty = Kling not wired in | same as Production if Kling is used there | — |
| `KLING_WEBHOOK_SECRET` | secret | the `whsec_…` secret of the Kling account (§4.2), Sensitive | unset, or the Preview account's own | yes |
| `KLING_CONCURRENCY` | server-only, optional | ≤ the account's package limit (trial 5, 180-day packages 20); unset = 1 | unset | — |
| `KLING_COMMERCIAL_TERMS_CONFIRMED` | server-only, **PO** | unset until the terms are confirmed in writing, then exactly `true` | unset | — |
| `MEDIA_DEV_SIMULATED` | dev only | **unset** | **unset** (also in the Development scope) | — |
| `MEDIA_SPEND_USER_DAILY_USD`, `MEDIA_SPEND_USER_MONTHLY_USD`, `MEDIA_SPEND_GLOBAL_DAILY_USD`, `MEDIA_SPEND_GLOBAL_MONTHLY_USD` | server-only | **PO** caps in USD (proposed 8 / 40 per user, 20 / 200 global) | lower caps | yes |
| `MEDIA_RETENTION_UNAPPROVED_DAYS`, `MEDIA_RETENTION_APPROVED_DAYS` | server-only, **PO** | **unset** until the PO approves a retention policy, then the approved days (7–3650; proposal on file: 30 / 90) | unset (or the same days, if the PO wants staging pruned too) | — |

- **Development scope in Vercel:** optional. Local development uses
  `.env.local` (copied from `.env.example`) with the local Supabase stack and
  Stripe test keys. If you use the Development scope (`vercel env pull`,
  `vercel dev`), give it test values like Preview (`STRIPE_EXPECTED_MODE=test`).
  Never put production values there or in `.env.local`.
- **Set by the platform, don't set by hand:** `NODE_ENV`, `VERCEL_ENV`,
  `NEXT_RUNTIME`.
- **Parsing:** `EXPECT_BILLING_LIVE` and `REQUIRE_PUBLIC_APP_URL` are trimmed
  and case-insensitive. `EXPECT_BILLING_LIVE` accepts `true` / `false`; any
  other non-empty value fails the build. `REQUIRE_PUBLIC_APP_URL` is on for
  `1` / `true` and any unrecognised value, off when unset or `0` / `false`.
  `NEXT_PUBLIC_APP_URL` must be exactly the origin (§7).
- **`STRIPE_EXPECTED_MODE` unset on Vercel** follows `VERCEL_ENV`
  (`production` → `live`, `preview` / `development` → `test`) and fails
  closed on a mismatch; only off Vercel (local, CI) does unset mean no check.
  An explicit value always wins — so never set `test` for "All
  Environments": Production would accept a test key with only a
  `billing.expected_mode_override` warning, stopped only by
  `EXPECT_BILLING_LIVE`. Set it per scope.
- **Must stay unset everywhere deployed:** `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_CUSTOM_HEADERS`, `ANTHROPIC_LOG` (the
  Anthropic SDK reads them implicitly; `config.status` lists any that are set),
  `ALLOW_REMOTE_INTEGRATION`, and any `NEXT_PUBLIC_` copy of a secret.
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is not used (hosted Checkout only).
- **Development/test only:** `ALLOW_REMOTE_INTEGRATION` and
  `SUPABASE_JWT_SECRET` (integration tests), `TEST_DB_PORT` and `PG_BIN`
  (`scripts/test-db.sh`). Supabase CLI credentials (access token, database
  password) are for the CLI only, never app variables.

What happens when a value is wrong:

| Problem | Effect |
| --- | --- |
| Supabase URL / anon key missing | Nobody can sign in; `/dashboard` redirects to `/login`. |
| `SUPABASE_SERVICE_ROLE_KEY` missing | Credits unavailable (`credits.not_configured`), AI tools fail, webhook and cron return 503, rate limits fail open. |
| `NEXT_PUBLIC_APP_URL` not exactly a public https origin (also `https://x.app?`, `https://x.app#`, `:443`, upper case, a trailing dot) | Paid plans stay closed (`billing.app_url_invalid`); the build fails when `VERCEL_ENV=production` or `REQUIRE_PUBLIC_APP_URL` is on. Unset on Preview: auth email links point at localhost. |
| Stripe key of the wrong mode for `STRIPE_EXPECTED_MODE` (or, unset on Vercel, for its `VERCEL_ENV` default) | Billing off, webhooks 503 (`billing.mode_mismatch`, with `expectedModeFrom: "VERCEL_ENV"` when derived); with `EXPECT_BILLING_LIVE` set, the build fails. |
| `STRIPE_EXPECTED_MODE` set to a mode other than `VERCEL_ENV`'s default (e.g. `test` in Production) | Allowed (a staging project's Production may run in test mode), logged once as `billing.expected_mode_override` (warn). Only `EXPECT_BILLING_LIVE` fails such a Production build once paid plans open (`true`: not a live key; `false`: plans open). |
| `STRIPE_WEBHOOK_SECRET` missing or malformed | Paid plans stay closed (`billing.not_configured`), webhooks 503 (`billing.webhook_not_configured`), and existing subscribers lose in-app cancel, resume, the portal and Refresh status (§10). Wrong but well-formed value: 400 (`billing.webhook_invalid_signature`). |
| `EXPECT_BILLING_LIVE=true` but paid plans not open, or open with a test key (or `false` but open) | The build fails. |
| `EXPECT_BILLING_LIVE` neither `true` nor `false` (e.g. `yes`, `1`) | The build fails; `config.status` reports `"invalid"`. |
| `REQUIRE_PUBLIC_APP_URL` with a typo | Counts as on (fails closed). |
| `CRON_SECRET` missing or shorter than 16 characters | Both crons return 503 (`ops.cron_not_configured`, `job: "maintenance"` / `"media"`). |
| `MEDIA_ENABLED` not `true` / `false` | Media off; `media.config_invalid` (warn, names only). |
| A media spending cap missing or invalid (not a plain decimal, ≤ 0, > 100000) | Media off — fails closed (`config.status` `media.spendCapsConfigured: false`; `media.config_invalid` when one is invalid, or when media is enabled without caps). |
| `GEMINI_API_KEY` not a plausible key (whitespace inside, under 20 characters) | Ignored: no image provider (`media.config_invalid` `invalid_gemini_key`; `config.status` `media.imageProvider: "none"`, `media.reason: "no_provider"` when media is enabled). |
| `GEMINI_API_KEY` wrong, revoked, without billing or out of quota | Starts are charged as usual, then each job fails after its retries and is refunded (`PROVIDER_UNAVAILABLE`); `media.provider_alert` (error) names the HTTP status and Google's error code. |
| `MEDIA_DEV_SIMULATED` set in a deployment (anything but unset, empty or `false`) | No image provider at all — fails closed, `GEMINI_API_KEY` included (the simulator runs only under `next dev` without `VERCEL_ENV` against a loopback Supabase URL, and asking for it never falls through to paid Gemini calls): `media.config_invalid` (error, once) `simulated_outside_dev` for `true`, `invalid_simulated_flag` for any other value, with `geminiKeyIgnored`; `config.status` `media.imageProvider: "none"`. Unset it and redeploy. |
| A user without a `media_access` row (or the lookup fails) | No media for that user: the story and episode pages show nothing about it and every start, save or approval is refused (`NO_MEDIA_ACCESS`; `media.access_check_failed` when the lookup errors). |
| `KLING_API_KEY` not plausible (whitespace inside, over 512 characters) | Ignored: no video provider (`media.config_invalid` `invalid_kling_key`; `config.status` `media.videoProvider: "none"`). |
| `KLING_API_KEY` set but `KLING_RESULT_HOSTS` empty or invalid | Kling isn't wired in at all — fails closed (`media.config_invalid` `kling_no_result_hosts` / `invalid_kling_result_hosts`; `media.videoProvider: "none"`); no clips, the callback route answers 404 for `kling`. |
| A Kling result host missing from `KLING_RESULT_HOSTS` | Every clip from that host fails after generation (`media.result_url_refused`, `PROVIDER_FAILED`) and is refunded — while Kling may still bill it. Fix the list and redeploy. |
| `KLING_API_KEY` wrong, revoked, out of units or IP-blocked | Starts are charged as usual, then each clip fails after its submit retries and is refunded (`PROVIDER_UNAVAILABLE`); `media.provider_alert` (error) names the HTTP status and Kling's integer error code. |
| `KLING_WEBHOOK_SECRET` unset, malformed, or `NEXT_PUBLIC_APP_URL` not a public https origin | No `callback_url` is sent: clips are only polled (the per-minute cron); a malformed secret logs `media.config_invalid` `invalid_kling_webhook_secret`, a valid one with a non-public app URL `kling_callback_url_not_public`. Without a valid secret the callback route answers 503. A late result after expiry is then never delivered. |
| `KLING_CONCURRENCY` not an integer 1–20 | 1 slot (`media.config_invalid` `invalid_kling_concurrency`). Above the package limit Kling refuses submits (1303): clips wait and retry, then fail refunded. |
| `KLING_COMMERCIAL_TERMS_CONFIRMED` anything but exactly `true` (e.g. `TRUE`, `yes`) | Not confirmed: Kling clips stay for `video_tester` users only (`media.config_invalid` `invalid_kling_terms_flag`; `config.status` `media.klingTermsConfirmed: false`). |
| `MEDIA_RETENTION_UNAPPROVED_DAYS` / `MEDIA_RETENTION_APPROVED_DAYS` unset (the default) | Retention off: nothing is ever deleted by age; the maintenance summary reports `mediaRetention.status: "skipped"`, `config.status` `media.retention.enabled: false`. |
| A retention value that isn't a whole number 7–3650 | That rule is off (never a deletion on a bad value): `media.config_invalid` `invalid_retention_days` (names only). |
| An invited user who isn't a video tester (Kling's terms not confirmed) | No clips: the episode page shows no "Video shots" section, and clip starts are refused before any charge (`NO_VIDEO_ACCESS`). Character references still work. |
| `ANTHROPIC_API_KEY` missing | AI tools show as unavailable; nothing is charged. |
| `AI_PROVIDER` / `AI_MODEL` not allowed | AI tools disabled (`ai.config_invalid`). |

Checks:

- [ ] Every variable set per scope as in the table.
- [ ] Secrets marked **Sensitive** in Vercel: `SUPABASE_SERVICE_ROLE_KEY`,
      `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY`,
      `CRON_SECRET`, `RATE_LIMIT_SALT` — and, once set, `GEMINI_API_KEY`,
      `KLING_API_KEY`, `KLING_WEBHOOK_SECRET`.
- [ ] Preview never gets the production service-role key or a live Stripe key.
- [ ] `CRON_SECRET` and `RATE_LIMIT_SALT` generated per environment, e.g.
      `openssl rand -hex 32`.
- [ ] "Automatically expose System Environment Variables" stays on in Vercel
      (`VERCEL_ENV` drives the production guards).
- [ ] Production builds only run on Vercel from Git. `next build` loads
      `.env.local`, so a build on a developer machine would bake local values in.
- [ ] After each deploy, the `config.status` log line matches §9.

## 2. Supabase

### 2.1 Plan and projects

- [ ] **PO** Production project on a paid plan. Free projects are paused after
      a period of inactivity and have lower limits; a paused database takes the
      whole app down. Check in the dashboard what the chosen plan includes
      (backups, PITR, compute, limits).
- [ ] **PO** A separate staging project for Preview. Preview must not use the
      production database. (Migration `20261009131000_billing_mode_conflict`
      makes a test-mode deployment that shares a live database fail closed
      instead of overwriting live customer mappings — a safety net, not a setup.)
- [ ] Production region close to the users; Vercel functions in the same
      region (§5).
- [ ] Nothing else to configure for the database connection: the app talks to
      Supabase only through supabase-js over HTTPS (Data API and Auth), not a
      Postgres connection string.
- [ ] **PO** Storage for media (M11): production needs a Supabase paid plan
      (Pro) — check the plan's Storage size, egress and per-file upload limit
      (the bucket allows 50 MiB clips; the project's global file size limit
      must not be lower).
- [ ] One Storage bucket only: `media`, created by migration
      `20261010134700_media` — private (`public = false`), file size limit
      52428800 (50 MiB), allowed types `image/png`, `image/jpeg`, `video/mp4`.
      Check under Storage → Buckets after pushing; don't create it by hand,
      don't make it public and don't add policies on `storage.objects` (only
      the server's service role touches files; browsers get them through
      `/api/media/assets/<id>`). Expect no rows:
  ```sql
  select policyname from pg_policies where schemaname = 'storage' and tablename = 'objects';
  ```

### 2.2 Migrations

Staging first, then production:

```bash
npx supabase login
npx supabase link --project-ref <project-ref>   # asks for the database password
npx supabase migration list                      # local vs remote history
npx supabase db push --dry-run                   # what would be applied
npm run db:push                                  # supabase db push
npx supabase migration list                      # every local migration now has a remote entry
```

- [ ] A recent backup (or PITR) exists in the dashboard before pushing to
      production (§2.6).
- [ ] Never pass `--include-seed` (`supabase/seed.sql` creates local test
      accounts) and never run `supabase config push`: `supabase/config.toml`
      has localhost URLs and email confirmations off. Configure Auth in the
      dashboard (§2.3).
- [ ] Never run `supabase db reset --linked` or
      `supabase migration down --linked` against production: they reset or
      roll back the linked remote database.
- [ ] History shows 29 migrations, `20261002213000` … `20261102023722`
      (`20261012030306_profile_locale`: the interface-language column, R-14;
      additive, deploy it before the i18n code;
      `20261013183208_visual_bible_runs`: the AI look drafts' runs, R-15
      Phase 1; additive, deploy it before the visual-bible code;
      `20261018220708_media_locations`: locations and scene mappings, R-15
      Phase 2; additive, deploy it before the locations code;
      `20261102020757_media_location_references`: location reference images,
      R-15 Phase 3; additive, deploy it before the location-images code;
      `20261102023722_media_shot_locations`: a shot's location, R-15 Phase 4;
      additive, deploy it before the shot-locations code). In the SQL
      editor:
      `select version from supabase_migrations.schema_migrations order by version;`
- [ ] No CHECK constraint was left `NOT VALID`. `20261009120000_hardening`
      validates its new checks and, instead of failing, leaves one `NOT VALID`
      with a warning when existing rows violate it. Expect no rows:
  ```sql
  select conrelid::regclass as table_name, conname
  from pg_constraint
  where connamespace = 'public'::regnamespace and not convalidated;
  ```
- [ ] The migrations apply cleanly from an empty database: `npm run test:db`
      applies all of them to a throwaway cluster and runs the SQL suites. It
      prints a WARNING (and still passes) when the native server isn't
      PostgreSQL 17; `npm run test:db:docker` is the PostgreSQL 17 gate (the
      inactive CI workflow runs the same).
- [ ] Database → Advisors → Performance lists 18 `auth_rls_initplan`
      warnings, one per "Anonymous sessions have no access" policy (10 from
      `20261009150000_anonymous_guard`, 5 on the media tables from
      `20261010134700_media`, 1 on `visual_bible_runs` from
      `20261013183208_visual_bible_runs`, 2 on `media_locations` and
      `media_location_scenes` from `20261018220708_media_locations`). They
      are expected: the policy
      already wraps the check in a `select`, which Postgres evaluates once per
      query, but the linter doesn't recognize that form. Don't edit the
      policies in the dashboard — `scripts/db/privileges-test.sql` requires
      them identical on every table; change them only with a migration.

Later deploys:

- [ ] A migration goes to staging, then production, **before** the code that
      depends on it is merged to `main` (Vercel deploys `main` on merge).
- [ ] Every migration stays compatible with the code already deployed:
      expand first (add), switch the code, contract later (remove) in a
      separate migration.
- [ ] A new migration's timestamp sorts after the newest existing one
      (`ls supabase/migrations | tail -1`) and is never dated ahead of the
      time it is committed: migrations are applied in name order, and
      `db push` won't apply one that sorts before a version the remote
      already has without `--include-all`.

### 2.3 Auth settings (dashboard)

URL configuration:

- [ ] **Site URL** = `NEXT_PUBLIC_APP_URL` exactly (`https://<domain>`;
      staging: `https://<staging-domain>`).
- [ ] **Redirect URLs:** `https://<domain>/auth/callback?**`. The app sends
      `…/auth/callback?next=/dashboard` (sign-up) and
      `…/auth/callback?next=/reset-password` (reset), built from
      `NEXT_PUBLIC_APP_URL`. No localhost entries in the production project.

Sign-in and providers:

- [ ] Email provider on, **Confirm email** on.
- [ ] Minimum password length 8 (the app's rule, `lib/validation/auth.ts`).
      Anyone can call Supabase Auth directly with the public anon key, skipping
      the app's form checks and throttles, so Supabase's own settings are the
      floor for direct calls.
- [ ] Anonymous sign-ins off (the app treats anonymous sessions as signed out
      and `20261009150000_anonymous_guard` blocks them in RLS, but keep them
      off). Manual linking off. Phone and social providers off — the app
      supports email + password only.
- [ ] CAPTCHA protection off: the app doesn't send CAPTCHA tokens, so turning
      it on would break sign-in, sign-up and reset. Adding CAPTCHA is a code
      change.
- [ ] Secure password change: off today (the Supabase default; README →
      Accounts). Turning it on is a **PO** decision; re-test the reset flow on
      staging if it changes.
- [ ] Sessions: refresh-token rotation on, JWT expiry 3600 s (as in
      `supabase/config.toml`).

Rate limits:

- [ ] Every Supabase Auth call runs on the Vercel server, so Supabase's per-IP
      limits (sign-ins/sign-ups, token refreshes, token verifications) count
      the server's IPs, shared by all users. Size them for total traffic. The
      per-client limits are the app's throttles (`lib/auth/throttle.ts`,
      numbers in `lib/config/rate-limits.ts`): sign-in, sign-up, reset, auth
      email links (`callbackPerClient`) and session refreshes of expiring
      cookies (`sessionRefreshPerClient`), each counted before Supabase is
      called. Trade-off: the same Supabase limits are what slow down direct
      API abuse.
- [ ] **Token refreshes:** a refresh Supabase refuses with 429 signs that user
      out (`auth.proxy_get_claims_failed` with status 429 — alert on it, §9).
      Each active session refreshes about once per JWT expiry (3,600 s), so
      set the limit (per 5 minutes) to at least twice (peak active sessions
      per hour ÷ 12).
- [ ] Known trade-offs (README → Rate limits and abuse controls): sign-in has
      no global per-account cap (so nobody can lock an address out), so a
      distributed attacker gets 10 guesses per 10 minutes per client address
      they control; and users behind one large NAT share the per-client
      budgets — `sessionRefreshPerClient` (30 per 5 min) covers roughly 360
      active sessions per hour behind one address. Raise it in
      `lib/config/rate-limits.ts` if `auth.proxy_refresh_throttled` shows up
      for real users.
- [ ] Optional, unverified: whether hosted Supabase Auth can be told the real
      client address for server-side calls (so its per-IP limits count
      clients). Not used today; evaluate on staging before relying on it.
- [ ] Once SMTP is set up, set the email rate limit above the expected
      sign-up + reset emails per hour, with headroom. Supabase reports the
      used-up hourly budget with the same code as its per-address limit
      (`over_email_send_rate_limit`), and both forms answer that exactly like a
      sent email (no account enumeration): while the budget is used up, new
      sign-ups and reset requests are told the email was sent and get nothing.
      Watch `auth.signup_failed` / `auth.password_reset_request_failed` with
      that code (§9).
- [ ] The app's reset budget is per client + email (nobody else can use up
      an address's budget), so what stops one inbox being flooded from many
      clients is Supabase's minimum interval between emails to the same
      address (`max_frequency` in the local `config.toml`) and the email
      budget. Check the hosted value in the Auth settings.

### 2.4 Email

- [ ] **PO** Production SMTP provider configured (Authentication → Emails →
      SMTP Settings) **before launch**. Supabase's built-in email is for
      testing: a very low hourly limit and, per Supabase's docs at the time of
      writing, delivery only to the project's team members — verify. Without
      SMTP, real users get no confirmation or reset emails.
- [ ] Sender address on your own domain, with the DNS records (SPF/DKIM) the
      provider asks for.
- [ ] Templates: the repo has none (`supabase/templates/` doesn't exist) and
      the defaults work — links go through Supabase and land on
      `/auth/callback?code=…` (PKCE).
  - [ ] **Reset password:** keep the default. Reset links are bound to the
        browser that asked for them; opened elsewhere they land on
        `/forgot-password?error=link_expired`.
  - [ ] **Confirm signup** (optional): the token-hash template in README →
        Supabase setup, so confirmation works in any browser. It must use
        `type=signup` exactly; the callback refuses other token-hash types
        (`app/auth/callback/route.ts`).
- [ ] Send yourself a confirmation and a reset email from the production
      project: links point to `https://<domain>/auth/callback?…`.

### 2.5 Keys

- [ ] Anon/publishable key → `NEXT_PUBLIC_SUPABASE_ANON_KEY` (safe in the
      browser; RLS enforces access).
- [ ] Service-role/secret key → `SUPABASE_SERVICE_ROLE_KEY`, in Vercel only.
      It bypasses RLS. The app reads it through `lib/env.server.ts` →
      `lib/supabase/admin.ts` (server-only modules) and as the rate-limit salt
      fallback when `RATE_LIMIT_SALT` is unset (`lib/rate-limit`);
      `tests/admin-client-imports.test.ts` pins who may read it or use the
      admin client.
- [ ] Never put the production key in a developer's `.env.local`, and never
      combine it with `ALLOW_REMOTE_INTEGRATION=1`: the integration tests
      create and delete users.
- [ ] Prefer the newer secret keys (`sb_secret_…`), which can be rotated one
      at a time. Rotating a legacy `service_role` JWT means rotating the
      project's JWT secret, which also replaces the anon key (a rebuild — it's
      inlined) and signs everyone out; read Supabase's docs first.
- [ ] After any rotation: update Vercel, redeploy, re-run the smoke tests.

### 2.6 Backups and recovery

- [ ] **PO** Check in the dashboard (Database → Backups) what the plan
      provides: backups, retention, point-in-time recovery. Availability
      depends on the plan. Nothing in this repository creates or verifies
      backups.
- [ ] **PO** Decide the acceptable data loss (RPO) and downtime (RTO), and
      practise one restore (e.g. into a new project) before launch.
- [ ] Restores don't cover Stripe: see §10.

## 3. Stripe

### 3.1 Test mode (local and Preview)

- [ ] Test-mode secret key (`sk_test_…`, or a restricted `rk_test_…` that
      allows every call in `lib/billing/stripe.ts`).
- [ ] `npm run stripe:setup` with the test key in `.env.local`. It is
      idempotent and writes no files:
  - finds or creates one product + monthly USD price per paid plan (lookup
    key e.g. `creator_monthly_usd_1900`, amounts from `lib/config/plans.ts`);
  - finds (by metadata tag) or creates the app's Billing Portal
    configuration: payment methods, billing details and invoices; cancellation
    at period end without proration; plan switching off;
  - checks the account's **default** portal configuration (used by Dashboard
    portal links and the login link) and warns if it is unsafe;
  - prints the `STRIPE_*_PRICE_ID`, `STRIPE_PORTAL_CONFIGURATION_ID` and
    `STRIPE_EXPECTED_MODE=test` lines for `.env.local` and Vercel Preview.
- [ ] Test webhook endpoint `https://<staging-domain>/api/stripe/webhook` (§6);
      its `whsec_…` goes in Preview's `STRIPE_WEBHOOK_SECRET`.
- [ ] Locally: `stripe listen --forward-to localhost:3000/api/stripe/webhook`
      (that secret is for development only).

### 3.2 Live mode (Production, PO-authorized)

Creates live Stripe objects (no charges by itself). Don't do it without
explicit PO authorization.

- [ ] **PO** Stripe account activated for live payments.
- [ ] Create the live prices and portal configuration without writing the key
      to a file:
  ```bash
  read -rs STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY && npm run stripe:setup -- --live; unset STRIPE_SECRET_KEY
  ```
  - It refuses a live key without `--live`, and `--live` must come after `--`
    so npm passes it on. A key in the shell wins over `.env.local`.
  - In live mode it exits with an error when the default portal configuration
    allows plan switching, cancels other than at period end, or has the login
    link active. Fix it under Settings → Billing → Customer portal (live mode)
    and run it again.
  - The printed values go in Vercel **Production only** — never `.env.local`
    or Preview.
- [ ] Live webhook endpoint (§6); its secret goes in Production's
      `STRIPE_WEBHOOK_SECRET`.
- [ ] Production: live `STRIPE_SECRET_KEY`, `STRIPE_EXPECTED_MODE=live`, the
      three price IDs, the portal ID, the webhook secret and
      `EXPECT_BILLING_LIVE=true`, then redeploy. The build fails if paid plans
      don't open or the key's mode is wrong.
- [ ] Key rotation: roll the key in Stripe, update Vercel, redeploy.

### 3.3 Account settings (both modes)

- [ ] Billing Portal — in the app's configuration **and** the default one:
      never enable plan switching or immediate/prorated cancellation. Plan
      changes happen in the app; portal downgrades would be refunded and let
      users farm upgrade credits (`AGENTS.md`). The app re-checks its
      configuration in Stripe before opening the portal
      (`billing.portal_misconfigured`).
- [ ] Settings → Checkout: **Limit customers to one subscription** on
      (defense in depth; README → Billing).
- [ ] **PO** Customer emails: the app sends no billing emails. Stripe's
      receipts, failed-payment and renewal emails are the only ones; choose
      which to enable.
- [ ] **PO** Failed payments: the retry schedule and what happens after the
      last retry (cancel, mark unpaid or leave past due). The app mirrors
      Stripe's status, shows "Update payment method" and grants no credits for
      unpaid invoices.
- [ ] **PO** Tax: the code doesn't enable Stripe Tax (no `automatic_tax` on
      Checkout). Collecting tax needs a code change.
- [ ] Don't change a plan's price in Stripe without migrating its subscribers
      first: an unknown price grants no credits (README → Billing).
- [ ] A custom Checkout domain would have to be added to the CSP
      `form-action` in `next.config.ts`.

## 4. AI provider (Anthropic)

- [ ] **PO** Production API key in a dedicated workspace; Production scope
      only, Sensitive.
- [ ] **PO** Monthly spend limit and usage notifications in the Anthropic
      Console — the only global cap on AI spend. Keep prepaid credit or
      auto-reload: an exhausted balance makes every run fail (charged, then
      refunded).
- [ ] Preview: a separate key with a small spend limit, or no key (the tools
      show as unavailable; nothing is charged).
- [ ] Model: leave `AI_MODEL` unset → `claude-sonnet-5-5`. The only accepted
      values are `SUPPORTED_MODELS` in `lib/ai/config.ts` (`claude-sonnet-5-5`,
      `claude-opus-5-5`, `claude-fable-5-1`); anything else disables the tools.
      Credit prices assume `claude-sonnet-5-5` ($2 / $10 per million input /
      output tokens, as noted in `lib/ai/config.ts` — verify current pricing).
      Opus costs twice as much per token, Fable five times and needs an org
      with 30-day data retention: switching is a **PO** pricing decision.
      Clients can never choose the model.
- [ ] The org's rate-limit tier for the model fits the expected concurrency.
      A provider 429 reaches users as a "busy" message and is not retried.

Per-user limits (`lib/config/rate-limits.ts`; counted in `rate_limit_counters`,
except runs processing at once, which are counted from the runs themselves):

| Limit | Value |
| --- | --- |
| AI runs started (all text tools, the visual bible's looks included) | 60 per hour |
| AI runs that failed (refunded, but the provider still bills) | 15 per day |
| AI runs processing at once | 3 |
| Free screenplay edits | 300 per day |
| Free location edits (add, save, move a scene, merge, remove) | 300 per day |
| Stories created | 100 per day |
| Sign-in | 10 per client + email and 50 per client, per 10 min |
| Sign-up | 10 per client per hour |
| Password-reset emails | 5 per client + email and 20 per client, per hour |
| Auth email links used (`/auth/callback`) | 10 per client per 10 min |
| Session refreshes of an expiring cookie (proxy) | 30 per client per 5 min |
| Analytics events stored (past it only logged; `signup`, `checkout_completed`, `subscription_paid` never counted or dropped) | 1,000 per day |

The database also caps 500 projects and 1,000 stories per user, and 100 kept
versions per episode. The limiter fails open (`rate_limit.unavailable`):
credits and the one-run-at-a-time rules still bound what users are charged,
but not refunded failing runs. (Media is the exception: its quota fails
closed, §4.1.) Residual exposure (accepted, **PO**, §11):

- The failure budget is per account: one account can drive about 15
  refunded, provider-billed failing runs per UTC day, a few more at window
  edges (fixed windows; the budget is checked when a run starts), and free
  accounts — also created directly through Supabase's API — multiply that.
- While `rate_limit_counters` is unavailable, the hourly attempts and the
  daily failure budget don't apply: only the 3-runs-in-flight cap (counted
  from the runs themselves) and the Anthropic spend limit remain.

Timeouts (`lib/ai/operations.ts`):

| Setting | Value |
| --- | --- |
| Per attempt — analysis, story bible, outline, episode script, the cast's looks, a location extraction (≤ 16,000 output tokens); covers the whole call, response body included | 180 s |
| Per attempt — character, outline entry, scene, a scene's dialogue, one character's look (≤ 6,000 output tokens) | 110 s |
| Deadline for all attempts (at most 2; retry only on invalid output or provider unavailable; SDK retries off) | 240 s |
| `maxDuration` of the four AI pages (`/dashboard/analyzer`, `/dashboard/stories/new`, `/dashboard/stories/[id]`, `/dashboard/stories/[id]/episodes/[number]`) | 300 s |
| A run still processing after this is settled as interrupted (failed + refunded) | 6 min |

- [ ] The Vercel plan and Fluid compute setting allow 300 s functions (check
      Vercel's current limits). If the platform cuts functions off earlier,
      long runs die mid-flight: they are refunded 6+ minutes later, but the
      provider still bills the tokens.
- [ ] **PO** `TIMEOUT` counts toward the daily failure budget, but provider
      throughput hasn't been measured: a maximal 16,000-token answer needs
      about 90 output tokens/s to finish within 180 s, while the SDK's own
      sizing for non-streaming calls assumes about 36 tokens/s. Long answers
      (e.g. CJK text) or a provider slowdown may then time out — billed,
      refunded, not retried, counted — and pause honest users. Measure output tokens per second on staging
      (`output_tokens` / `latency_ms` of completed runs in `drama_analyses`,
      `story_versions`, `episode_versions`, `visual_bible_runs`; a retried
      run's latency covers both attempts), then decide: keep, lower
      `maxOutputTokens` (and the schema limits), move large operations to
      streaming, or stop counting `TIMEOUT`.
- [ ] Known limitation: the SDK turns enum and length constraints into
      descriptions, so the provider doesn't enforce them. Zod validation and
      the correction retry catch violations, but each costs a billed attempt,
      and a repeat counts toward the failure budget.

Worst-case cost (**PO** decision). Upper bounds from the caps in code, output
tokens only, at $10 per million — not expected values:

| Operation | Credits | Max output (2 attempts) | Max output cost | Per credit |
| --- | --- | --- | --- | --- |
| Drama analysis | 10 | 32,000 tokens | $0.32 | $0.032 |
| Story bible | 15 | 32,000 | $0.32 | $0.021 |
| Episode outline (≤ 10 / ≤ 20 episodes) | 20 / 40 | 32,000 | $0.32 | $0.016 / $0.008 |
| Episode script | 10 | 32,000 | $0.32 | $0.032 |
| Character / outline entry | 5 | 12,000 | $0.12 | $0.024 |
| Scene / a scene's dialogue | 3 | 12,000 | $0.12 | $0.040 |
| Cast looks (every character; provisional, `VISUAL_BIBLE_CREDIT_COSTS`) | 10 | 32,000 | $0.32 | $0.032 |
| One character's look redrafted (provisional) | 3 | 12,000 | $0.12 | $0.040 |
| Location extraction (provisional) | 10 | 32,000 | $0.32 | $0.032 |

Plan revenue per credit before Stripe fees: Creator $19 / 1,000 = $0.019,
Pro $49 / 3,000 ≈ $0.016, Studio $99 / 7,500 ≈ $0.013; the 100 free signup
credits earn nothing. Input tokens add $2 per million on top (analysis sources
up to 30,000 characters; regenerations send the surrounding story; a look
draft's prompt — the whole bible plus a script digest — stays under 80,000
characters; a location extraction's does too for the worst CJK stories, but
text made mostly of characters JSON escapes can exceed it, decision record
D-23). Failed runs
are refunded but still billed by the provider, up to 15 per user per day.

- [ ] **PO** Measure real usage on staging (token columns, §9) and decide
      whether to keep the credit costs (`lib/config/credits.ts`), output caps
      (`lib/ai/operations.ts`), free credits and plan prices.

### 4.1 Media (M11): Gemini images and invite-only access

Media stays off in every deployment until the **PO** approves paid Gemini use.
No real Gemini call has been made: the facts below are documented by Google
(decision record §3a, read 2026-10-11), not verified by a call.

- [ ] **PO** Paid use approved (the first real calls are the separately
      approved paid acceptance test). Then a key (`AIza…`) of a dedicated,
      billing-enabled Google project (the model has no free tier), in the
      Production scope only, Sensitive. Preview and Development get no key
      unless separately approved, with their own capped key.
- [ ] **PO** A budget and spend cap on that Google project: the app's
      `MEDIA_SPEND_*` caps bound spend by its own estimates (66,600 µ$ per 1K
      reference with the default allowances); Google's cap is the backstop.
      Google's rate limits are per project (spend-based tiers: Tier 1 allows
      $10 per 10 minutes; per-model numbers only in AI Studio).
- [ ] `MEDIA_DEV_SIMULATED` unset in every scope (Production, Preview,
      Development). The simulator can't run on Vercel (`VERCEL_ENV` is set and
      builds run with `NODE_ENV=production`), and a set flag there turns the
      image provider off entirely (fail closed, the Gemini key ignored):
      `config.status` must show `media.imageProvider: "gemini"` once the key
      is set, never `"simulated"` — `"none"` with a key set means the flag
      is set (the same for `media.videoProvider` and Kling, §4.2).
- [ ] `store: false`: every request opts out of Google's interaction storage
      (otherwise 55 days on the paid tier); `tests/media-gemini.test.ts` pins
      the request body. Google still keeps prompts and outputs for 55 days for
      abuse monitoring (flagged content may be reviewed by people) — the
      privacy policy (§11) has to say so.
- [ ] **PO** 18+: Gemini's terms require users to be 18 or older and the
      service not to be used in an app directed at, or likely to be used by,
      minors. Decide the app's position (sign-up attestation, terms) before
      inviting real users.
- [ ] **PO** Regions: the service may be used only from Google's available
      regions, and the caller's location counts — run the functions in a
      listed region (e.g. the US). Users in the EEA, Switzerland and the UK
      may be served only with paid services. Whether end users must be
      restricted is a PO / legal decision.
- [ ] Every generated image carries Google's SynthID watermark: never strip
      it or present images as made by a person (Prohibited Use Policy). The
      adapter never sends tools or grounding.
- [ ] Invitations: only users with a `media_access` row can use media (no
      row, or a failed lookup, = no access). Grant and revoke in the SQL
      editor (service role); users can't read or write the table:
  ```sql
  insert into public.media_access (user_id, granted_by)
  values ('<user uuid>', '<operator initials or ticket id>')   -- never an email (≤ 80 characters)
  on conflict (user_id) do nothing;
  delete from public.media_access where user_id = '<user uuid>';   -- revoke
  select user_id, granted_at, granted_by from public.media_access order by granted_at;   -- audit
  ```
      Revoking stops new work at once (only a retry of a start that was
      already charged still gets its job back). The story and episode pages
      then show the user nothing about media; the project page's **Media**
      tab stays visible to them, read-only, in projects where they already
      have media (decision D-20): their thumbnails, job statuses and Cancel
      for their queued, never-sent jobs (refunded at once). The service never
      gates cancelling, settling or reading their files: their queued and
      running jobs still run and are stored (or fail and are refunded by the
      worker or the maintenance sweep), and their files stay served to them
      by the asset route (`/api/media/assets/<id>`, owner only) — as the
      tab's thumbnails, or by direct URL. Granting access again shows
      everything again. To refund a revoked user's never-sent jobs without
      waiting for them to cancel, cancel them as in the media kill switch
      (§10), adding `and user_id = '<user uuid>'` (each job is refunded at
      most once, whoever cancels it).
- [ ] Media limits (decision record D-6; review items R-3 and R-7): per
      user 2 jobs in progress, 30 starts and 10 counted failures per UTC day
      (`RATE_LIMITS.media*`); per story 2 jobs in progress, references,
      keyframes and clips together (`MEDIA_LIMITS.inFlightPerStory`, enforced
      by the database when a job is claimed — `media_jobs_story_in_flight`,
      migrations `20261011174719_media_story_in_flight` and
      `20261011182658_media_story_in_flight_replay` — refused as
      `STORY_BUSY`, nothing charged; `media.story_busy` at warn). The media
      quota **fails closed**, unlike the text tools': while
      `rate_limit_counters` or the job count can't be read, every new media
      start is refused as `QUOTA_UNAVAILABLE` ("briefly unavailable … You
      haven't been charged"; `media_quota.unavailable`) — replays of charged
      starts are still answered. A limiter outage therefore pauses new media
      starts (not the text tools, not running jobs, refunds or the worker).
      The shots' refresh kick (`mediaRefreshKicks`) stays fail-open: it
      starts nothing paid.
- [ ] **PO** Content policy before inviting real users (decision record D-21,
      §4 item 20): adult AI-designed characters only and scenes with minor
      characters refused (Gemini: 18+ users, not an app directed at minors;
      Kling §8.2.7), no real person's likeness without consent (Kling §3.7,
      §8.3), and an in-app "AI-generated" label (Kling ToS §4.5). Today only
      the provisional prompt rule exists (every person a fictional adult,
      never a child or teenager, never a real person's likeness;
      `tests/media-prompt.test.ts`): nothing refuses a scene, labels a file or
      guides the profile form.
- [ ] AI-drafted character looks (review item R-15 Phase 1, decision record
      D-22) follow the media gate: the story page's "Draft looks for all N
      characters" (10 credits) and a card's "Draft with AI" / "Redraft with
      AI" (3 credits; both provisional, `VISUAL_BIBLE_CREDIT_COSTS`) are
      refused exactly when the media section is hidden, so they are off
      wherever media is. They are Anthropic text runs (§4: the text tools'
      quota and failure budget), not media jobs — no Gemini call, no
      spending cap. A draft is only a suggestion until the user saves the
      profile. The prompt carries the content rule adapted to text (minors
      get no look; a run that drafts none is refunded as `REFUSED`;
      `tests/visual-bible-prompts.test.ts`) — part of the content-policy
      decision above.
- [ ] Locations (review item R-15 Phase 2, decision record D-23) follow the
      same gate: "Extract locations" (10 credits, provisional,
      `VISUAL_BIBLE_CREDIT_COSTS`) and the free location edits (add, save,
      move a scene, merge, remove; 300 a day) are refused exactly when the
      media section is hidden. The extraction is an Anthropic text run like
      the looks (§4), not a media job; it never changes a saved location and
      a scene placed by hand always wins. Its prompt carries a content rule
      for places (no person at all, no real person or identifiable private
      place; `tests/visual-bible-location-prompts.test.ts`) — part of the
      content-policy decision above.
- [ ] Location reference images (review item R-15 Phase 3, decision record
      D-24) are media jobs (`location_reference`, `MEDIA_CREDIT_COSTS.IMAGE`,
      provisional) under every media rule above: the gate, the media quota,
      the per-story limit, the spending caps (each is a Gemini call), refunds
      and retention. Their prompt asks for the empty place with a stricter
      content rule (no people at all, no identifiable private place;
      `tests/media-prompt.test.ts`) — part of the content-policy decision
      above. A location with images can't be merged away or removed.
- [ ] **PO** Public copy before `MEDIA_ENABLED=true` with invited users in
      production (§4 item 21): the public pages say the product doesn't
      generate images or video (`lib/content/tools.ts`, the FAQ, the episodes
      showcase caption; `tests/seo-content.test.ts` pins them). Approve updated
      copy and the test changes, or confirm the invite-only beta wording.
- [ ] **PO** After the paid test, confirm or change the provisional defaults:
      1K references (768×1376), thinking level "minimal", the estimate's token
      allowances (2,000 text / 4,000 thinking) and `MEDIA_CREDIT_COSTS.IMAGE`
      (10 credits).

### 4.2 Media (M11 P1.3): Kling video clips and video testers

Kling stays unusable for real users in every deployment: no Kling call has
been made, every Kling fact is documented only (decision record §3b, fetched
2026-10-11), and the gaps below must be closed by the separately approved
paid spike first. Clips also need the Gemini image adapter (§4.1): keyframes
are images, and without an image provider users see no media at all.

- [ ] **PO** The paid Kling spike approved and run (decision record §4 item
      15; README → Media generation → Kling paid spike): duplicate
      `external_task_id` answer, lookup consistency, the output format for a
      9:16 first frame, the result hosts, the callback shape, `billing[]` on
      succeeded and failed tasks, a signed URL as `first_frame`, external id
      limits.
- [ ] **PO** Kling's commercial-use terms (resale / incorporation of the
      service, labelling, consent) confirmed in writing (decision D-1).
- [ ] Kling's data handling is in the privacy policy (§11), like Google's
      (§4.1): Kling AI Pte. Ltd. (Singapore) is a processor; it receives the
      prompt and the user's approved keyframe (Kling fetches it through a
      1-hour signed URL), logs prompts and responses for 30 days (ToS §5.5 —
      re-read the exact wording first) and keeps generated results on its
      servers for 30 days (decision record §4 item 22).
- [ ] If the spike shows that Kling bills a **failed** task (`billing[]` on a
      failed task, §4 item 15 (6)), failed clips (`PROVIDER_FAILED`) must
      count toward the media failure budget before real users get clips — a
      code change (decision D-4); today they don't.
- [ ] `KLING_API_KEY` (Kling console → API Keys; shown once): only after the
      PO approves paid use **and** the terms are confirmed in writing;
      Production scope only, Sensitive. If the PO approves a key earlier
      (the spike, a tester group), clips stay limited to video testers until
      the terms flag is set. Set a spend limit on the Kling account (the app's
      caps bound spend by its own estimates: $0.56 per 5 s clip with sound,
      $0.90 per 8 s, at the $0.14 list price per unit).
- [ ] `KLING_RESULT_HOSTS`: exactly the result host(s) the spike saw (no
      wildcard, no guess). Without it Kling isn't wired in at all
      (`config.status` `media.videoProvider: "none"`); with a host missing,
      clips from it fail after Kling may have billed them.
- [ ] `KLING_WEBHOOK_SECRET`: create it in the Kling console (Basic Settings →
      Webhook → Create Webhook Secret), set it Sensitive, and make sure
      `NEXT_PUBLIC_APP_URL` is the public https origin: tasks then call back
      to `https://<domain>/api/media/callback/kling` (signature checked).
      Kling's console can send a test callback (one every 6 seconds); signed
      with that secret, it matches no job and is answered 200. Without the secret, clips are only
      polled and a late result after expiry is never delivered. On a
      standard rotation both secrets are valid for 7 days: update this one
      and redeploy within that window (an emergency rotation invalidates the
      old one at once — callbacks fail with 400 until the redeploy).
- [ ] `KLING_CONCURRENCY` ≤ the account's package limit (trial packs 5,
      180-day packages 20; unset = 1).
- [ ] Video testers: until the terms flag is set, only invited users with
      `media_access.video_tester = true` can make Kling clips. Set and clear
      it in the SQL editor (service role); users can't read or write it:
  ```sql
  update public.media_access set video_tester = true  where user_id = '<user uuid>';   -- make a tester (needs an invitation row, §4.1)
  update public.media_access set video_tester = false where user_id = '<user uuid>';   -- withdraw
  select user_id, granted_by, video_tester from public.media_access where video_tester order by granted_at;   -- audit
  ```
      Withdrawing it stops new clips at once (refused before any charge,
      and again right after a claim); clips already started still run and
      are stored or refunded.
- [ ] `KLING_COMMERCIAL_TERMS_CONFIRMED`: unset until the terms are confirmed
      in writing, then exactly `true` (lower case; anything else counts as not
      confirmed and logs `media.config_invalid`). Check `config.status`
      `media.klingTermsConfirmed: true` after the redeploy.
- [ ] Kling has no cancel: once a clip is sent it runs to the end (or the 24 h
      reconciliation horizon). A Kling clip is never resubmitted: an unknown
      submit outcome that two lookups can't find ends EXPIRED and refunded
      (`media.resubmit_unsupported`), even if Kling did create (and bill)
      the task — watch `ops_media_costs_daily` against Kling's own usage
      page after the first clips.
- [ ] **PO** After the spike, confirm or change the provisional P1.3
      defaults (decision record §4 item 16): the clip validation (portrait
      9:16 ± 1 %, duration ± 1 s, an audio track when sound is on), the
      default audio mode, the tester gate and `MEDIA_CREDIT_COSTS` for clips.

### 4.3 Media (M11 P1.4): the paid acceptance test, retention, the project overview

- [ ] **PO** The paid acceptance test approved and run as written in
      `docs/milestones/M11-paid-acceptance-runbook.md` ($50 cash ceiling:
      ≈ $10.74 planned — one Kling trial pack $9.80 plus an estimated $0.94
      of Gemini (an estimate, not a maximum: the test measures the tokens) —
      $28.80 worst case if the operator stops at the $5 Gemini budget alert,
      and about $36 enforced: Kling ≤ the two packs bought, Gemini ≤ the
      app's $12 monthly global test cap plus calls in flight; its stop rules;
      the facts it records). Phase 1
      isn't complete before it (spec §11). Provider setup is the runbook's §2:
      a dedicated billing-enabled Google project with a restricted key and a
      $5 budget; a Kling developer account with a key, one trial pack and no
      cash balance or automatic top-up; keys only in the lead machine's
      `.env.local` for the test (never Vercel), deleted afterwards (§11 there).
- [ ] **PO** A hosted staging Supabase project for that test (§11 below
      lists one): Kling fetches the first frame from a signed Storage URL,
      which must be public https — the local stack's `http://127.0.0.1` URLs
      are refused before anything is sent. Migrations applied there (§2.2),
      `media` bucket present, Auth allowing `http://localhost:3000/**`.
- [ ] Afterwards: the runbook's record copied into the decision record
      (facts → *test-verified* with the date), `KLING_RESULT_HOSTS` taken
      from it, the test keys revoked, the tester's `video_tester` withdrawn.
- [ ] **Retention stays off** (`MEDIA_RETENTION_UNAPPROVED_DAYS` /
      `MEDIA_RETENTION_APPROVED_DAYS` unset in every scope) until the **PO**
      approves a policy (decision record D-18; proposal on file: unapproved
      30 days, approved 90). Once set, the maintenance sweep deletes at most
      100 old files per run (marked `deleted` → tombstoned → removed from
      Storage by the drain right after, usually in the same run; approvals
      of deleted files cleared),
      never a file an active job produced or reads, never a job or a ledger
      row — and a deletion can't be undone except from a database backup
      (Storage objects are gone). A file is deleted once it is older than its
      days plus a 2-hour margin (so a 7-day rule never trips the database's
      7-day floor). Deleting an approved file clears its approval (the user
      approves another before the next keyframe or clip), and frees one of
      the subject's 5 counted generations (the limit counts kept files only,
      decision D-18). Check `config.status` `media.retention` after the
      redeploy and the first runs' `mediaRetention` counts.
- [ ] Project page "Media" tab (decision D-20): shown only to users who may
      use media or who already have media in the project (then read-only,
      Cancel only for never-sent queued jobs); nobody else sees a tab.
      Smoke-test both cases (an invited user; the same user after the
      invitation is withdrawn) and a third, uninvited user without media
      (no tab).

## 5. Deployment (Vercel)

Project settings:

- [ ] **PO** Vercel plan. The 15-minute maintenance cron and the per-minute
      media cron need a plan that allows them (Pro; Hobby only allows daily
      cron jobs), the AI pages and the media routes need 300 s functions, and
      Vercel's terms limit Hobby to non-commercial use — verify on Vercel's
      pricing and limits pages. Also verify that a function may stream a
      50 MiB response (`/api/media/assets/<id>` streams clips through the app).
- [ ] Import the Git repository; Next.js preset; build command
      `npm run build`; dependencies from `package-lock.json`; no output
      directory override.
- [ ] Node.js **24.x** (`.nvmrc`; `package.json` pins `engines.node` to
      `24.x`). Set Project Settings → Node.js Version to 24.x to match.
- [ ] Production branch `main`; `dev` deploys as Preview. Assign
      `<staging-domain>` to the `dev` branch. Previews of other branches share
      the Preview variables, so their links go to `<staging-domain>`
      (optionally scope Preview variables to `dev`).
- [ ] Fluid compute on. After a deploy, Deployment → Functions shows 300 s for
      the four AI pages.
- [ ] Function region = the Supabase project's region (Settings → Functions).
- [ ] Deployment Protection: Previews are protected by default, which also
      blocks Stripe's test webhooks. Either set up Vercel's Protection Bypass
      for Automation (the bypass secret then sits in the webhook URL's query
      string — treat that URL as a secret) or test webhooks locally with
      `stripe listen`.
- [ ] Cron: `vercel.json` schedules `GET /api/cron/maintenance` every 15
      minutes. Vercel runs crons only for production deployments and sends
      `Authorization: Bearer <CRON_SECRET>`. The sweep settles interrupted AI
      runs and pending refunds of users who don't come back and prunes
      rate-limit counters; without it they settle only when the user returns.
      It needs `CRON_SECRET` and `SUPABASE_SERVICE_ROLE_KEY`.
- [ ] Media cron: `vercel.json` also schedules `GET /api/cron/media` every
      minute (`maxDuration` 300; same bearer auth). It runs the media worker;
      while media is unavailable it answers `{"ok":true,"skipped":"disabled"}`
      without a database call. Crons run only on Production deployments, and
      a per-minute schedule needs a paid plan (**PO**: Vercel Pro) — on
      Preview and locally, jobs move on with the start and refresh kicks
      (`after()`, `refreshMediaAction`) or a media tick run by hand
      (README → Media generation → Running the worker locally).
- [ ] Media routes: `POST /api/media/callback/<provider>` is excluded from
      the proxy (no session; signature-verified) and answers 404 for every
      name but the wired video provider's (`kling` once Kling is wired in;
      503 while it has no valid `KLING_WEBHOOK_SECRET`);
      `GET /api/media/assets/<id>` runs through the proxy and serves only the
      signed-in owner's files.
- [ ] CI (lint, typecheck, unit tests, build with dummy values, database
      tests on PostgreSQL 17) runs on pull requests. It is committed inactive
      at `.github/pending-workflows/ci.yml`: **PO**/repo owner runs
      `gh auth refresh -h github.com -s workflow`, moves it to
      `.github/workflows/ci.yml` and pushes (README → Operations → CI), then
      makes both jobs required checks on `main` (branch protection). Until
      then nothing gates `main` and Vercel deploys it regardless: run the
      completion gates locally before every merge. Optional: pin the actions
      by commit SHA instead of `@v5`.

Deploy steps:

1. [ ] Staging Supabase project ready, migrations pushed (§2).
2. [ ] Preview variables set (§1), `<staging-domain>` assigned (§7).
3. [ ] Push `dev` → Preview deployment → Preview smoke tests (§8).
4. [ ] Production Supabase project ready: migrations, Auth, SMTP (§2).
5. [ ] Production variables with paid plans closed: no Stripe key or IDs,
       `STRIPE_EXPECTED_MODE=live`, `EXPECT_BILLING_LIVE=false`,
       `REQUIRE_PUBLIC_APP_URL=1`, `CRON_SECRET`, `RATE_LIMIT_SALT`,
       `ANTHROPIC_API_KEY`.
6. [ ] Domain (§7).
7. [ ] **PO** authorizes the production deployment (merge to `main`).
8. [ ] Production smoke tests (§8).
9. [ ] **PO** authorizes the billing launch: §3.2 and §6, redeploy, billing
       smoke tests.

Later deploys: migrations reach staging and production before the code that
needs them is merged, and stay compatible with the code already deployed
(§2.2).

HSTS: production and Preview responses send
`Strict-Transport-Security: max-age=63072000; includeSubDomains` (two years, no
preload; `next.config.ts`). Browsers then refuse plain HTTP for that host and
**all its subdomains** for two years. If `<domain>` is the apex, every
subdomain must serve HTTPS. Hard to undo — **PO** decision.

## 6. Webhook setup

- [ ] Endpoint URL `https://<domain>/api/stripe/webhook` on the canonical host
      (the one that serves without a redirect; Stripe counts a redirect as a
      failed delivery). One endpoint per environment: test mode for
      `<staging-domain>`, live mode for `<domain>`.
- [ ] Events from your account (not connected accounts).
- [ ] API version `2026-09-30.endive` — `STRIPE_API_VERSION` in
      `lib/billing/stripe.ts`, so event payloads match what the code parses.
- [ ] Exactly the 12 events in `HANDLED_EVENT_TYPES` (`lib/billing/webhooks.ts`):
  - `checkout.session.completed`
  - `customer.subscription.created`, `customer.subscription.updated`,
    `customer.subscription.deleted`
  - `invoice.paid`, `invoice.payment_failed`
  - `subscription_schedule.created`, `.updated`, `.released`, `.canceled`,
    `.completed`, `.aborted`
- [ ] Signing secret → `STRIPE_WEBHOOK_SECRET` (`whsec_…`) in the matching
      Vercel scope, then redeploy.
- [ ] The route needs no session (the proxy skips it) and verifies the
      signature on the raw body. Responses: 200 processed / duplicate /
      ignored; 400 missing or bad signature; 409 the same event is being
      processed (Stripe retries); 500 failed (recorded; Stripe retries); 503
      not configured. An event of the other mode is acknowledged but never
      processed (`billing.webhook_mode_mismatch`).
- [ ] Verify: the endpoint's deliveries in the Stripe Dashboard are 2xx,
      `ops_webhook_failures` is empty, and recent events are `processed`:
  ```sql
  select event_type, status, attempts, error_message, created_at
  from stripe_webhook_events order by created_at desc limit 20;
  ```
  `error_message` holds the error's name, type, code, HTTP status and Stripe
  request id (look it up under Developers → Logs) — never the message of a
  Stripe API error, which can quote submitted parameters.
- [ ] Don't test credit grants with `stripe trigger invoice.paid`: it creates
      prices the app doesn't know, so the event is correctly recorded as
      failed. Use real test-mode checkouts.

## 7. Domain setup

- [ ] **PO** Domain added in Vercel (Settings → Domains) with the DNS records
      Vercel asks for; Vercel issues the certificate.
- [ ] Pick the canonical host (apex or `www`) and redirect the other one to it.
- [ ] `NEXT_PUBLIC_APP_URL` = the canonical origin: `https://`, no path, no
      trailing slash. `isPublicHttpsUrl` (`lib/env.ts`) accepts only a value
      that is exactly its own origin, so it rejects http, paths, query strings
      and fragments (even an empty `?` or `#`), credentials, an explicit
      `:443`, upper-case or non-punycode hosts, empty labels (a trailing dot),
      localhost, IP addresses, single-label hosts and `.localhost` / `.local`
      / `.localdomain` / `.internal` / `.test` / `.invalid` / `.example` /
      `.arpa` / `.onion` / `.alt` names. Rebuild after changing it (it's
      inlined).
- [ ] Supabase Site URL and Redirect URLs use the same origin (§2.3).
- [ ] Stripe webhook endpoint on the same host (§6).
- [ ] SMTP sender domain records in place (§2.4).
- [ ] `<staging-domain>` set up the same way with the staging values.
- [ ] Changing the domain later means updating all of these: Vercel variable +
      rebuild, Supabase URL configuration, Stripe endpoint, sender domain.

## 8. Smoke tests

### Preview (staging, Stripe test mode)

- [ ] Sign up with a real mailbox → confirmation email → link →
      `/login?next=%2Fdashboard&notice=email-confirmed` showing "Your email is
      confirmed. Sign in to continue.", **signed out** (no
      `sb-<ref>-auth-token` cookie) → sign in → dashboard with 100 credits.
      Confirming must never sign the browser in (README → Accounts).
- [ ] Sign up again with the same address: the same "check your email"
      answer as the first time.
- [ ] Log out; log in with a wrong password (error), then the right one; log
      out.
- [ ] Forgot password → email → link in the same browser → `/reset-password`
      → new password → dashboard. The link fails if opened again.
- [ ] Another reset link: `/reset-password` has no link to the dashboard;
      **Cancel and sign out** lands on `/login` with "Password reset
      cancelled, and you're signed out…", with no `sb-<ref>-auth-token`
      cookie left.
- [ ] Create a project. Create a story with **Save** (free).
- [ ] Run the Drama Analyzer on a short sample (10 credits; real spend on the
      Preview key) → result page. The ledger shows −10 `generation` with
      reference `analysis:<id>`; the logs show `analyzer.completed` with
      token counts.
- [ ] Generate the story bible (15 credits).
- [ ] Generate the outline (20 credits for up to 10 episodes; the cost shown is
      the one charged — after editing the brief's episode count in another
      tab, the old page is refused with "Your brief changed…" and nothing is
      charged). Write one episode's script (10 credits) from its outline row.
- [ ] Dialogue regeneration: on the episode page's Production breakdown,
      **Regenerate dialogue · 3 credits** on a scene with dialogue. Only that
      scene's spoken lines and their delivery change (action, speakers,
      staging and directions stay); the version history shows "Regenerated
      dialogue in scene N"; the ledger shows −3 `generation`, description
      "Dialogue regeneration", reference `episode:<version id>`. A scene
      without dialogue has the button disabled.
- [ ] Try again (when a run has failed on staging): the story page's "The
      last generation didn't complete" and the episode page's "The last
      change didn't complete" alerts offer **Try again · {cost}**, prefilled with
      the failed attempt's direction. It starts a new paid run (a new ledger
      entry with a new reference) and is hidden while an earlier version is
      on screen.
- [ ] Billing → Creator → Checkout with `4242 4242 4242 4242` → back on
      `/billing/success`. Webhook deliveries are 2xx; the plan shows as active;
      the ledger shows +1,000 `subscription_grant` with reference
      `stripe:invoice:<id>:credits`.
- [ ] Manage billing opens the portal: no plan switching, cancellation at
      period end. Cancel in the app → "Your subscription will cancel on …" →
      Keep subscription.
- [ ] Optional: a Preview deployment without `ANTHROPIC_API_KEY` shows the AI
      tools as unavailable and charges nothing.

Ledger check for a test user (SQL editor):

```sql
select type, amount, balance_after, reference_id, created_at
from credit_transactions
where user_id = '<user-uuid>'
order by seq desc
limit 10;
```

### Production

```bash
D=https://<domain>
curl -s $D/robots.txt                          # Sitemap: https://<domain>/sitemap.xml; Disallow /dashboard, /billing/, /api/, /auth/
curl -s $D/sitemap.xml | grep -o '<loc>[^<]*</loc>'   # only https://<domain>/… URLs, never localhost
curl -sI $D/ | grep -iE '^(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy|x-powered-by):'
curl -s -o /dev/null -w '%{http_code}\n' -X POST $D/api/stripe/webhook   # 400 (503: service-role key or Supabase URL missing)
curl -s -o /dev/null -w '%{http_code}\n' $D/api/cron/maintenance         # 401 (503: CRON_SECRET missing or too short)
curl -s -o /dev/null -w '%{http_code}\n' $D/api/cron/media               # 401 (503: CRON_SECRET missing or too short)
curl -s -H "Authorization: Bearer $CRON_SECRET" $D/api/cron/media        # {"ok":true,"skipped":"disabled"} while media is off
curl -s -o /dev/null -w '%{http_code}\n' -X POST $D/api/media/callback/kling   # 404 while Kling isn't wired in (503 wired without KLING_WEBHOOK_SECRET; 400 with it: unsigned)
curl -s -o /dev/null -w '%{http_code}\n' $D/api/media/assets/00000000-0000-4000-8000-000000000000   # 404 (signed out)
```

- [ ] Headers: `Content-Security-Policy` (ending in `upgrade-insecure-requests`),
      `Strict-Transport-Security: max-age=63072000; includeSubDomains`,
      `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
      `Referrer-Policy: strict-origin-when-cross-origin`,
      `Permissions-Policy: camera=(), microphone=(), geolocation=()`; no
      `X-Powered-By`.
- [ ] No secrets in the browser bundles (spot check of the chunks `/` loads;
      expect no output):
  ```bash
  for f in $(curl -s $D/ | grep -oE '/_next/static/[^"]+\.js' | sort -u); do
    curl -s "$D$f" | grep -qE 'sk_live_|rk_live_|sk_test_|whsec_|sk-ant-|sb_secret_|service_role' && echo "check $f"
  done
  ```
- [ ] Sign-up, confirmation, login, logout and password reset with a real
      mailbox (proves SMTP and the Auth URLs). The confirmation link ends
      signed out on `/login?next=%2Fdashboard&notice=email-confirmed`, as on
      Preview.
- [ ] After login, the `sb-<ref>-auth-token` cookies are HttpOnly, Secure and
      SameSite=Lax.
- [ ] Dashboard shows a credit balance; no `credits.not_configured` in the
      logs.
- [ ] Before billing launch: Billing shows paid plans as unavailable and `/`
      shows them as not open.
- [ ] **PO**-approved (real spend): one short Drama Analyzer run, checked as on
      Preview.
- [ ] `config.status` line as expected (§9).
- [ ] Vercel → Settings → Cron Jobs lists the maintenance and media jobs; a
      maintenance run logs `ops.maintenance` with `"ok":true`.
- [ ] The ops views (§9) return no unexpected rows.

### After the billing launch

- [ ] `config.status`: `billingConfigured: true`, `stripeKeyMode: "live"`,
      `stripeModeOk: true`, `webhookSecret: true`, `purchasablePlans: 3`.
- [ ] `/` and Billing show the paid plans as open.
- [ ] **PO only:** a real purchase creates a real subscription and charge.
      Do one only with explicit approval, on a PO-owned card, and cancel it
      afterwards.

## 9. Monitoring and operations

Logs:

- [ ] The server writes one JSON object per line
      (`{"level","event","time",…}`) to stdout/stderr; on Vercel they show up
      in the runtime logs (filter by `event`). Vercel keeps runtime logs only
      briefly (plan-dependent). **PO**: a log drain for history and alerts is a
      third-party provider and needs approval (`AGENTS.md`); no
      error-monitoring provider is configured.
- [ ] Error pages show users only a digest; the matching `request.error` line
      has the route pattern, method and that digest. Right after it, Next.js
      prints the raw error with its stack (`instrumentation.ts`), so treat
      runtime logs as sensitive and limit who can read them.

`config.status` — logged once per server instance at startup
(`instrumentation.ts` → `lib/ops/config-status.ts`). Booleans, counts and modes
only, never values. Expected in Production:

| Field | Before billing launch | After |
| --- | --- | --- |
| `nodeEnv` / `vercelEnv` | `production` / `production` | same |
| `supabasePublicConfig`, `serviceRoleKey` | `true` | `true` |
| `billingConfigured` | `false` | `true` |
| `stripeKeyMode` | `none` | `live` |
| `stripeExpectedMode` / `stripeModeOk` | `live` / `true` | `live` / `true` |
| `stripeExpectedModeSource` | `set` (`vercel_env` means `STRIPE_EXPECTED_MODE` is missing) | `set` |
| `webhookSecret` | `false` | `true` |
| `purchasablePlans` | `0` | `3` |
| `expectBillingLive` (`invalid` fails the build) | `false` | `true` |
| `aiConfigured` / `aiModel` | `true` / `claude-sonnet-5-5` | same |
| `appUrlPublicHttps`, `requirePublicAppUrl` | `true` | `true` |
| `cronSecret`, `rateLimitSalt` | `true` | `true` |
| `anthropicEnvOverrides` | `[]` | `[]` |
| `media` | `{ enabled: false, reason: "disabled" or "no_provider", spendCapsConfigured, providers: "none", imageProvider: "none", videoProvider: "none", klingTermsConfirmed: false }` until the PO approves paid Gemini use | then `{ enabled: true, reason: null, spendCapsConfigured: true, providers: "configured", imageProvider: "gemini", videoProvider: "none", klingTermsConfirmed: false }`; `videoProvider: "kling"` only after §4.2, `klingTermsConfirmed: true` only once the terms are confirmed in writing — **never** `"simulated"`; `retention: { enabled: false, unapprovedDays: null, approvedDays: null }` until the PO approves retention days, then exactly those days |

Events worth an alert:

| Event | Meaning |
| --- | --- |
| `request.error` | Uncaught server error. |
| `billing.webhook_failed`, `billing.webhook_not_configured`, `billing.webhook_invalid_signature`, `billing.webhook_mode_mismatch` | Webhooks failing or misconfigured. |
| `billing.mode_mismatch`, `billing.not_configured`, `billing.app_url_invalid`, `billing.price_misconfigured`, `billing.portal_misconfigured`, `billing.customer_mode_conflict` | Billing closed by a configuration problem. **Urgent once subscriptions exist:** `billing.not_configured`, `billing.mode_mismatch` and `billing.app_url_invalid` also take away in-app cancel, resume, the portal and Refresh status (§10). |
| `billing.expected_mode_override` | `STRIPE_EXPECTED_MODE` is set to a mode other than `VERCEL_ENV`'s default (e.g. `test` in Production). Fine for a staging project; in the real Production, fix it. |
| `billing.multiple_active_subscriptions` | A user has more than one running subscription in this mode (e.g. one created in the Stripe Dashboard): both are billed and credited, and the app shows only the newest. Cancel and refund one in the Stripe Dashboard. |
| `credits.not_configured` | Service-role key missing. |
| `analyzer.*`, `stories.*`, `episodes.*`, `visual_bible.*` with `.refund_failed`, `.settle_refund_failed`, `.mark_failed_failed`, `.charge_failed` | Credit settlement problems (the sweep retries refunds). |
| `analyzer.failed`, `stories.failed`, `episodes.failed`, `visual_bible.failed` (spikes) | Provider, key or validation problems. |
| `ops.maintenance` (error), `ops.settle_stalled`, `ops.cron_not_configured`, `ops.maintenance_unavailable`, `ops.maintenance_crashed` | Maintenance sweep failing. |
| `rate_limit.unavailable` | Limiter failing open — except with `failClosed: true`: one of the media quota's strict calls. Read it with the media line logged next to it: with `media_quota.unavailable` (`check: "attempts"` or `"failures"`; `limit: "mediaAttempts"` always is this case) new media starts are refused; with `media_quota.record_failure_failed` (`limit: "mediaFailures"`, logged when a failed job is counted) nothing is refused — only that failure's count toward the user's daily budget was lost. |
| `ai.config_invalid`, `config.anthropic_env_overrides` | AI configuration problems. |
| `auth.signup_failed` / `auth.password_reset_request_failed` with code `over_email_send_rate_limit` (more than a trickle) | Supabase's email budget is likely used up: users are told to check their email but get none (§2.3). |
| `auth.signup_failed` at error level (`shown: false`), any code | A sign-up error that depends on the address (email budget, a mailer that fails or rejects the recipient, an outage) was answered like a sent confirmation: users get no email. |
| `auth.proxy_get_claims_failed` with status 429 / code `over_request_rate_limit` | Supabase's token-refresh limit (shared by every user through the server's IPs) is used up: users are being signed out (§2.3). |
| `auth.proxy_get_claims_timeout`, `auth.get_claims_timeout` | Supabase Auth didn't answer within 3.5 s: requests count as signed out (Auth incident). A slow limiter doesn't cause this: the refresh-budget check has its own 1 s bound and fails open, logged as `rate_limit.unavailable` (`limit: "sessionRefreshPerClient"`, `reason: "timeout"`). `stage: "rate_limit"` would only mean the event loop stalled. |
| `auth.proxy_refresh_throttled`, `auth.callback_throttled` (spikes) | A client used up its refresh or auth-link budget: abuse, or a large shared address (NAT) that needs a higher limit (§2.3). |
| `auth.callback_sign_out_failed` | Ending a confirmation's session failed; the callback deleted the browser's session cookies instead (the session stays valid on the server until it expires). |
| Rows in `ops_media_stalled` (check every few minutes once media is on) | A media job whose lease expired more than 5 minutes ago (`lease_expired`: worker crashed, or no worker runs) or that is overdue by more than 15 minutes (`overdue`: the media cron isn't running, provider slots are exhausted, or the provider isn't configured). Never settle by hand: fix the cron or provider; the worker reconciles by job id. |
| `media.worker_failed`, `media.worker_crashed`, `media.worker_unavailable`, `media.claim_failed`, `media.job_crashed`, `ops.cron_not_configured` with `job: "media"` | The media worker can't run (database, service role, configuration). |
| `media.refund_failed`, `media.settle_refund_failed`, `media.mark_failed_failed`, `media.mark_refunded_failed`, `media.charge_failed`, `media.settle_failed`, `media.settle_lookup_failed` | Media credit settlement problems (the sweep retries refunds). |
| `media.spend_check_failed`, `media.spend_refused` (spikes), `media.spend_finalize_failed`, `media.spend_release_failed`, `media.config_invalid` | Spending caps unavailable (fails closed: every start refused), reached, or misconfigured. |
| `media_quota.unavailable` (error), `media_quota.refused` with `reason: "QUOTA_UNAVAILABLE"`, `media_quota.record_failure_failed` | The media quota can't count the user's jobs in progress or reach the limiter (`check`: `in_flight`, `failures` or `attempts`): it fails closed — every new media start is refused, nothing charged — until the database or `rate_limit_counters` is back. `record_failure_failed` (with `rate_limit.unavailable` `limit: "mediaFailures"`, `failClosed: true` when the limiter was down) refuses nothing: a failed job's count toward the failure budget was lost (logged only). |
| `media.task_store_failed`, `media.submit_ambiguous`, `media.reconciling`, `media.resubmit`, `media.resubmit_unsupported`, `media.lookup_failed`, `media.expired` | Unknown provider outcomes being reconciled by job id; `media.expired` means a clip was refunded without a terminal answer from the provider: `reason: "horizon"` after the 24 h horizon, or `reason: "absent_no_resubmit"` right after `media.resubmit_unsupported` — the two-miss case of a provider that is never resubmitted (Kling), minutes after an ambiguous submit, while its task may still be running and billing (its estimate keeps counting; compare with the provider's usage page). Either way a late result is still delivered free — `media.late_delivered` — but only when a verified provider callback names the job: expired jobs aren't polled, so without a configured callback secret, or with a lost callback, a late result is never delivered. |
| `media.failed`, `media.provider_error`, `media.provider_crashed`, `media.output_invalid`, `media.result_url_refused`, `media.save_failed`, `media.interrupted` (spikes) | Provider refusals or outages, invalid files, results from off-list hosts, storage write failures. |
| `media.asset_file_missing`, `media.asset_unservable`, `media.asset_stream_failed`, `media.asset_lookup_failed`, `media.tombstones_remove_failed`, `media.tombstones_lookup_failed`, `media.orphan_remove_failed`, `media.orphan_tombstone_failed`, `ops.media_tombstones_failed` | Delivery or Storage inconsistencies (a ready asset without its file, Storage unavailable, files of deleted assets not cleaned up yet — tombstones are retried every worker tick and every maintenance run; `media.orphan_tombstone_failed` means a file without an asset row may be left behind). |
| `media.callback_not_configured`, `media.callback_rejected` (spikes), `media.callback_failed` | Provider callbacks without a secret, with bad signatures, or failing. |
| `media.provider_alert` | A provider account itself is failing — Gemini (key invalid or blocked, billing, quota, model access) or Kling (`provider: "kling"`: key, arrears, units exhausted, access, IP allow-list, platform policy; the integer `errorCode` says which): every job of that provider fails and is refunded until it is fixed in the provider's console. |
| `media.provider_call` at warn (spikes), `media.provider_no_image`, `media.provider_oversize` | Gemini or Kling refusals, outages or unusable answers (statuses, integer codes, request ids, task statuses and token / unit counts only; never response text). `media.provider_no_image`: Gemini answered without an image — settled as a refusal (counted toward the user's failure budget, refunded), never retried. |
| `media.retry_spend_refused` (warn), `media.retry_spend_failed` (error) | An image job's next call wasn't made: the spending caps no longer allowed one more estimate (or couldn't be checked, or no caps are set) — the job was refunded as `PROVIDER_UNAVAILABLE`. Many of them: the caps are nearly used up. |
| `media.video_terms_check_failed`, `media.shot_update_failed`, `media.shot_remove_failed`, `media.shot_pointer_save_failed`, `media.shot_recheck_failed` | Shot writes or the video-terms check failing (the terms check fails closed: clips tester-only). |
| `media.worker_kick_failed` with `source: "refresh"` (spikes), `media.refresh_action_failed` | The episode page's polling can't kick the worker; clips still move on with the cron. |
| `media.episode_availability_failed`, `media.episode_settle_failed`, `media.episode_shots_failed`, `media.episode_characters_failed`, `media.episode_pin_script_failed`, `media.list_shots_failed`, `media.list_shot_characters_failed`, `media.list_shot_assets_failed`, `media.list_shot_jobs_failed`, `media.active_jobs_failed`, `media.*_action_failed` (spikes) | The episode page's "Video shots" reads or the media actions failing (database or service errors): the section shows an error or nothing, the action a generic message; a failed read charges nothing. |
| `media.access_check_failed`, `media.availability_failed` | Invitations (or media's availability) can't be checked: users are treated as not invited and see no media — fails closed. |
| `media.simulated_image_provider`, `media.simulated_video_provider` | The local simulators are wired in. Must never appear in a deployment. |
| `media.retention_failed`, `ops.media_retention_failed`, `ops.maintenance` with `mediaRetention.status: "failed"` | Retention (only when the PO set days) couldn't run; the run fails (500) and the next one retries. Nothing was deleted by the failed call. |
| `media.retention` (info) with counts, `mediaRetention.more: true` for many runs | Retention is deleting files (only with PO-approved days): `more` means each run's batch of 100 was full and older files are still due. |
| `media.project_availability_failed`, `media.project_overview_failed` | The project page's Media tab couldn't check access or read the project's media (the tab is hidden, or shows that it couldn't be read). |

Ops views (service role only; the Supabase SQL editor can read them):

```sql
select * from ops_unsettled_runs order by age desc limit 50;      -- interrupted runs / pending refunds
select * from ops_webhook_failures order by created_at desc limit 50;   -- failed or abandoned webhook events
select * from ops_ai_failures_daily where day > current_date - 7 order by day desc, failures desc;
select * from analytics_funnel order by day desc limit 14;
select * from ops_media_stalled order by age desc limit 50;                 -- media jobs stuck at a worker or provider
select * from ops_media_costs_daily where day > current_date - 7 order by day desc;   -- jobs, credits and provider USD per day
select * from ops_media_job_costs where created_at > now() - interval '1 day' order by created_at desc;   -- per job: ledger charge/refund, provider cost, task id
```

- [ ] `ops_media_costs_daily`: compare estimated and actual provider cost
      (micro-USD) with the providers' consoles once media is on; credits
      charged vs refunded per kind and provider.
- [ ] `ops_media_job_costs` (per job): reconcile single jobs with the
      provider consoles by `provider_task_id`; Kling units = `actual_usd_micros
      / 140000` (the adapter prices units at the $0.14 list price). The
      ledger invariants must return no rows (also in README → Media
      generation → Costs and reconciliation, and the paid acceptance
      runbook §9):
  ```sql
  select job_id, status, price_credits, credits_charged, credits_refunded, refund_recorded
    from ops_media_job_costs
   where credits_charged not in (0, price_credits) or credits_refunded not in (0, credits_charged)
      or (status = 'completed' and (credits_charged <> price_credits or credits_refunded <> 0))
      or (status not in ('failed', 'cancelled') and credits_refunded <> 0)
      or (refund_recorded and credits_refunded <> credits_charged);
  ```

- [ ] `ops_unsettled_runs`: runs processing for more than 6 minutes or failed
      with the refund pending (tools `analyzer`, `stories`, `episodes`,
      `visual_bible`; credit references `analysis:` / `story:` / `episode:` /
      `visual_bible:{run id}`). The cron or the user's next visit settles
      them — never refund by hand.
- [ ] `ops_webhook_failures`: `failed` (Stripe retries; or resend from the
      Dashboard) or `abandoned` (lease expired mid-processing; the next
      delivery takes over).
- [ ] Cron runs: each logs `ops.maintenance` (info when ok, warn when users
      were left for the next run, error when a step failed — the route then
      returns 500 so Vercel marks the run failed). `settlement.runsFound`
      counts the runs to settle per tool: `analyses`, `stories`, `episodes`,
      `visualBible` (since R-15) and `media`.
- [ ] Analytics: since M9, refusals that started nothing (per-user limits,
      generator unavailable, stale page, missing target, a change already
      running, the episode version limit) record no `analyzer_started` /
      `analyzer_failed` / `story_generation_failed` /
      `episode_generation_failed` rows; M8 recorded such refusals. Compare
      failure counts across the M9 deploy with that in mind. The funnel view
      uses completion events and isn't affected. Stored events are capped at
      1,000 per user per day (§4); `analytics_events` has no retention yet
      (§11). Visits come from an unauthenticated, unthrottled endpoint and can
      be inflated at will: an upper bound only (§11).
- [ ] AI cost: compare token totals with Anthropic Console usage weekly
      (also in the `*.completed` logs):
  ```sql
  select 'analyzer' as tool, count(input_tokens) as runs_with_usage, sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens
    from drama_analyses where created_at > now() - interval '7 days'
  union all
  select 'stories', count(input_tokens), sum(input_tokens), sum(output_tokens)
    from story_versions where created_at > now() - interval '7 days'
  union all
  select 'episodes', count(input_tokens), sum(input_tokens), sum(output_tokens)
    from episode_versions where created_at > now() - interval '7 days'
  union all
  select 'visual_bible', count(input_tokens), sum(input_tokens), sum(output_tokens)
    from visual_bible_runs where created_at > now() - interval '7 days';
  ```

## 10. Rollback and recovery

Code:

- [ ] Vercel Instant Rollback serves a previous production build as-is: its
      build-time values (`NEXT_PUBLIC_*`, the prerendered `/`) are the ones it
      was built with. Afterwards Vercel stops promoting new production
      deployments automatically until you promote one — check Deployments.
- [ ] A bad variable: fix it and redeploy.

Kill switches (each needs a redeploy):

- [ ] **AI:** unset `ANTHROPIC_API_KEY`. The tools (the story page's AI look
      drafts included) show as unavailable and nothing more is charged. Runs cut off mid-flight become eligible for
      settlement after 6 minutes and are failed and refunded by the next
      maintenance run (every 15 minutes, or daily on a Vercel plan that only
      allows daily crons) or the user's next visit — until then
      `ops_unsettled_runs` still lists them as processing.
- [ ] **Billing pause:** unset `STRIPE_PORTAL_CONFIGURATION_ID` and set
      `EXPECT_BILLING_LIVE=false`. Checkout, plan changes, cancel/resume,
      Refresh status and the portal become unavailable (handle cancellations in
      the Stripe Dashboard meanwhile); webhooks keep syncing and granting,
      since they need only the key and the webhook secret.
- [ ] **Media:** set `MEDIA_ENABLED=false` (or unset a spending cap). New
      starts are refused before any charge and the media cron skips its ticks
      entirely, so jobs already at a provider don't move until media is back
      on (then they are reconciled by job id) — and neither do jobs that were
      queued (charged) but not yet sent: they stay charged and run when media
      is back on. Meanwhile the story and episode pages show nothing about
      media; the project page's **Media** tab still lists each owner's media
      read-only (decision D-20) and lets them cancel their queued, never-sent
      jobs (refunded at once). AI look drafts are refused too (they follow the
      media gate). The maintenance sweep still retries pending media refunds,
      settles abandoned claims and removes the Storage files of deleted
      assets (deleted accounts included). To stop spend at the provider
      itself, also revoke or cap the provider key in its console.
      If media stays off, refund the never-sent jobs (the rule `cancelJob`
      applies; a job a worker holds or that may have reached the provider is
      left alone) in the SQL editor — the next maintenance run refunds each
      cancelled job once (`ops_unsettled_users` lists it). It works alongside
      the users' own Cancel: both apply the same rule, and the ledger refunds
      each `media_job:{id}` at most once:
  ```sql
  with cancelled as (
    update public.media_jobs set status = 'cancelled'
     where status = 'queued' and submitted_at is null
       and (kind = 'video_clip' or attempts = 0)
       and (lease_owner is null or lease_expires_at < now())
    returning id
  )
  select public.media_finalize_spend(id, null, true) from cancelled;   -- releases their spend reservations
  ```
- [ ] **Kling only** (images keep working): unset `KLING_API_KEY` (or
      `KLING_RESULT_HOSTS`) and redeploy — `config.status`
      `media.videoProvider: "none"`, and the "Video shots" section disappears.
      A queued clip never sent is then failed and refunded at the next worker
      tick (`PROVIDER_UNAVAILABLE`); a clip already sent is no longer polled
      and ends `EXPIRED` (refunded) at its 24 h horizon — Kling may still
      finish and bill it (it has no cancel), and its result is never
      delivered. To open clips only to testers again instead, unset
      `KLING_COMMERCIAL_TERMS_CONFIRMED`.
- [ ] **Retention:** unset `MEDIA_RETENTION_UNAPPROVED_DAYS` and
      `MEDIA_RETENTION_APPROVED_DAYS` and redeploy — the next maintenance run
      reports `mediaRetention.status: "skipped"` and deletes nothing more.
      Files it already deleted are gone (their Storage objects were removed;
      only the asset rows, marked `deleted`, remain).
- [ ] Never pause billing by removing `STRIPE_SECRET_KEY` or
      `STRIPE_WEBHOOK_SECRET`: webhooks would return 503 and renewals would go
      uncredited until resent.

Billing configuration broken after launch (`billing.not_configured`,
`billing.mode_mismatch`, `billing.app_url_invalid`, or webhooks answering
400/503):

- [ ] Every user-facing billing action is closed, including what existing
      subscribers need — cancel, resume, the portal (payment method) and
      Refresh status. Fix the variable and redeploy.
- [ ] Meanwhile, handle cancellation and payment-method requests in the
      Stripe Dashboard (the portal's no-code login link stays off, §3.2).
- [ ] Afterwards, resend the webhook events that failed (§6) and check
      `ops_webhook_failures`.

Database:

- [ ] Migrations are forward-only (no down migrations). Fix mistakes with a
      new migration. Rolling the code back doesn't roll the schema back.
- [ ] The M9 migrations and `20261010100000_episode_dialogue` are additive, so
      older code should keep working against them — this has not been tested;
      try a rollback on staging first. Code from before the dialogue migration
      doesn't know the `dialogue` kind (its version labels have no case for it),
      so test that rollback once dialogue versions exist.

| Migration | Changes | Can it fail on existing data? |
| --- | --- | --- |
| `20261009110000_rate_limits` | New `rate_limit_counters` table + functions | No. |
| `20261009120000_hardening` | Explicit grants; revokes; new CHECKs (raw text lengths, offered episode lengths); per-user caps (500 projects, 1,000 stories); indexes; settled analyses immutable; failed attempts no longer count toward the episode version cap | No: CHECKs are added `NOT VALID` and a violated one stays `NOT VALID` with a warning (check §2.2). Existing rows that violate one can't be updated until fixed. Caps apply to new inserts only. The indexes are built without `CONCURRENTLY` (brief write lock; fine on small tables). |
| `20261009130000_billing_mode` | Nullable `livemode` columns (no backfill), mode guard trigger, functions | No (metadata-only column add). |
| `20261009131000_billing_mode_conflict` | Function bodies only | No. |
| `20261009140000_ops` | Three read-only views + `ops_unsettled_users()` | No. |
| `20261009150000_anonymous_guard` | Restrictive RLS policies: anonymous sessions get no access | No; accounts are unaffected. |
| `20261010100000_episode_dialogue` | Re-creates two CHECKs on `episode_versions`: `kind` also accepts `dialogue`; `target` required for `scene` and `dialogue` | No: every existing row (`episode`, `scene`, `edit`) satisfies both. The checks are validated when added: `ALTER TABLE` locks `episode_versions` while it scans it (fine on small tables). |
| `20261010134700_media` | New media tables, triggers and functions; the private `media` bucket (inserted into `storage.buckets`, or updated to private with the limits if a bucket `media` exists) | No for the tables. A bucket named `media` created by hand would be made private and limited — check none exists first. |
| `20261010134800_media_ops` | Drops and re-creates `ops_unsettled_users()` (same arguments, grants and text-tool behaviour, plus a `media` column); two new views | No (no table or row changes). A maintenance run during the migration fails its lookup once (`ops.unsettled_lookup_failed`). Code from before it reads the extra column harmlessly. |
| `20261010213900_media_engine_fixes` | Replaces `media_claim_jobs()` (queued clips of a provider that isn't wired in are leased, for the worker to settle) and the media asset guard (results only for active or expired jobs; the insert locks the job row); new trigger drops a refunded job's stored result (marked deleted, tombstoned) | No (function bodies and one trigger; no table or row changes). |
| `20261011004206_media_access` | New server-only `media_access` table (RLS on, no policies, `service_role` grants only; rows deleted with their account) | No. Empty after the migration: nobody has media until an operator grants access (§4.1). |
| `20261011120806_media_video` | Adds `media_access.video_tester` (`not null default false`) and `media_shots.revision` (`not null default 1`, owner-readable); re-creates the shots guard (`create or replace`) with the revision rule | No (columns with defaults; existing users aren't video testers, existing shots are at revision 1). Code from before it ignores both columns; code after it needs them (a start reads the revision), so apply it before deploying P1.3. |
| `20261011152629_media_retention` | New `media_retention_sweep()` (service role only), a partial index on ready `media_assets` (`media_assets_retention_idx`) and the `ops_media_job_costs` view (service role, select only) | No (no table, column or row changes; nothing runs on its own). The index is built without `CONCURRENTLY` (a brief write lock on `media_assets`). The app calls the sweep only when `MEDIA_RETENTION_UNAPPROVED_DAYS` / `MEDIA_RETENTION_APPROVED_DAYS` are set (off by default), so apply it before setting either. |
| `20261011162753_media_spend_extend` | New `media_extend_spend()` (service role only): an image job's next provider call is made only if the spending caps still allow one more estimate | No (one function; no table, column or row changes). The P1.4 worker calls it before every image retry and, on any error — the function missing included — refunds the job instead of calling (`media.retry_spend_failed`), so apply it before deploying P1.4 or image retries stop. |
| `20261011173042_media_job_completed` | Renames the job success status `succeeded` → `completed` (review item R-1): drops and re-adds the three `media_jobs` CHECKs that spell it (`media_jobs_status_check`, `media_jobs_succeeded_no_error` → `media_jobs_completed_no_error`, `media_jobs_output_on_success`); replaces `media_jobs_guard()` (`create or replace`); drops and re-creates `ops_media_costs_daily` with its `succeeded` column renamed `completed` (same position, `security_invoker`, comment and grants); renames existing rows `succeeded` → `completed`, with the `media_jobs_guard` and `media_jobs_set_updated_at` triggers disabled for that one UPDATE only (the rows keep `updated_at` and every other column) | No: every `succeeded` row meets the new checks (a row the UPDATE missed would fail the migration instead of staying behind). It holds an ACCESS EXCLUSIVE lock on `media_jobs` until the migration's transaction ends: media reads and writes wait meanwhile (short on small tables). **Not compatible in either direction:** code from before it writes `succeeded`, which the new guard and checks refuse (P0001, hint `media_job_transition`) — every finishing job would fail its save (`SAVE_FAILED`) and be refunded after the provider had already charged — and code after it writes `completed`, which the old checks refuse. Deploy it together with the code that writes `completed`: if media is on, turn it off (`MEDIA_ENABLED=false`, §10) for the push and the deploy so no job finishes in between, then back on. Never roll the app back to code from before it. SQL that reads `ops_media_costs_daily.succeeded` must read `completed`. |
| `20261011174719_media_story_in_flight` | New BEFORE INSERT trigger `media_jobs_story_in_flight` (and its function, not callable through the API): a claim is refused (P0001, hint `media_story_in_flight`) when its story already has 2 jobs in progress; replays of a request id skip the count | No (no table, column or row changes; existing jobs are untouched — it only counts them for new claims). Code from before it answers such a refusal as `START_FAILED` (nothing claimed or charged); the code with it says `STORY_BUSY`. |
| `20261011182658_media_story_in_flight_replay` | Replaces `media_jobs_story_in_flight()` (`create or replace`: same trigger, limit and refusal): the replay check locks the job it finds (`FOR KEY SHARE`), so a request id reused on a full story while the claim that had it is being deleted is counted (and refused) instead of slipping in uncounted | No (function body only; no table, column or row changes). A replay of a live claim now holds off that claim's delete until the replay's statement ends; the worker's status and lease updates never wait for it. Code from before or after it is unaffected. |
| `20261012030306_profile_locale` | Adds `profiles.locale` (nullable, `en` or `zh-CN`; the interface language a user chose, R-14) and a column-level UPDATE grant to `authenticated` (the owner's row only, through RLS) | No (nullable, no default, no backfill). Code from before it ignores the column; the i18n code reads and writes it, so apply it first. |
| `20261013183208_visual_bible_runs` | New `visual_bible_runs` table (the AI look drafts' runs, R-15 Phase 1: read-own RLS on granted columns, `service_role` grants, the anonymous-session guard, a lifecycle guard trigger, one processing run per story); drops and re-creates `ops_unsettled_users()` (same arguments, grants and other tools' behaviour, plus a `visual_bible` column); replaces `ops_unsettled_runs` and `ops_ai_failures_daily` (`create or replace`, same columns and grants) with the tool `visual_bible` | No (a new table; no existing table, column or row changes). A maintenance run during the migration waits or fails its lookup once (`ops.unsettled_lookup_failed`). Code from before it reads the extra column harmlessly; the visual-bible code needs the table, so apply it first. |
| `20261018220708_media_locations` | Replaces `visual_bible_runs_kind_check` with a wider one (adds the kind `locations`; drop and re-add, validated: a scan of `visual_bible_runs`); new `media_locations` and `media_location_scenes` tables (locations and scene mappings, R-15 Phase 2: read-own RLS on granted columns, `service_role` grants, the anonymous-session guard, guard triggers, at most 40 locations per story) and two service-role functions, `media_apply_location_extraction()` and `media_merge_locations()` | No: every existing run is `cast_looks` or `character_look`, which the new check allows; the tables are new and empty. Code from before it never writes the new kind or reads the new tables; the locations code needs them, so apply it first. |
| `20261102020757_media_location_references` | Location reference images (R-15 Phase 3): `media_jobs` and `media_assets` gain `location_id` (nullable), their kind and subject checks are replaced with wider ones (drop and re-add, validated: a scan of both tables), new foreign keys and indexes; `media_locations` gains `approved_asset_id`; `media_jobs_one_active_idx` is re-created under the same name in the migration's transaction (now on `coalesce(character_id, shot_id, location_id)`); `media_locations_guard()`, `media_jobs_guard()`, `media_jobs_story_in_flight()`, `media_assets_guard()`, `media_assets_tombstone()` and `media_retention_sweep()` are replaced (`create or replace`, the same triggers, owners and grants) with the location added; column grants | No: every existing job and asset is of an old kind with its subject, which the new checks allow; the new columns are null. While the index is re-created inside the transaction, new claims wait for it. Code from before it never writes the new kind or columns; the location-images code needs them, so apply it first. |
| `20261102023722_media_shot_locations` | A shot's location (R-15 Phase 4): `media_shots` gains `location_id` (nullable) with a deferred composite key to `media_locations (id, story_id)` and an index; `media_shots_guard()` is replaced (`create or replace`, the same trigger) so a change of the location moves the revision; a column grant | No: the column is new and null for every shot. Code from before it never writes it; the shot-locations code needs it, so apply it first. |

None of them should fail on a database built from the earlier migrations; they
would only fail if objects with the same names had been created by hand. Run
`supabase db push --dry-run` first.

Restores:

- [ ] A database restore (backup or PITR, whatever the plan provides) loses
      everything written after the restore point: sign-ups (`auth.users` is in
      the same database), projects, AI results, ledger entries and the webhook
      event log. Stripe keeps its own state.
- [ ] Before resending anything, restore the customer mappings. Every
      Stripe customer the app creates has `metadata.user_id`. List the
      customers created in Stripe since the restore point; for each whose
      user still exists (`select id from auth.users where id = '<uuid>'`)
      and has no row in `stripe_customers`, re-create the mapping in the SQL
      editor:
  ```sql
  select * from save_stripe_customer('<user-uuid>', '<cus_…>', <true for live | false for test>);
  ```
  An event resent while its customer is unmapped is recorded as processed
  (`ignored: unmapped customer`) and grants nothing — a later resend of it is
  only a duplicate — and Refresh status does nothing without a mapping
  (`no_account`).
- [ ] Then resend the Stripe events since the restore point from the
      Dashboard, oldest first. The event log was restored too, so each applies
      once (credit grants use deterministic references). Users can also use
      Billing → **Refresh status**: it re-syncs their subscriptions and
      re-applies the grant of each subscription's latest paid invoice only
      (can't double-grant), so earlier invoices since the restore point need
      their resent events.
- [ ] Accounts created after the restore point are gone, but their Stripe
      customers and subscriptions aren't — reconcile those by hand (cancel and
      refund in Stripe).
- [ ] Check for duplicate subscriptions: a user whose mapping was lost and who
      subscribes again gets a second Stripe customer and a second active
      subscription (the app reuses a customer only through its own mapping, or
      Stripe's 24-hour idempotency key). In Stripe, look for two customers
      with the same `metadata.user_id`; cancel and refund one.
      `billing.multiple_active_subscriptions` (§9) catches only two
      subscriptions mapped to the same user. Re-linking such customers in
      code is not implemented (accepted residual risk).

Stripe webhooks after an app outage:

- [ ] Stripe retries failed deliveries automatically (for up to about three
      days in live mode). Processing is idempotent, so retries and resends are
      safe.
- [ ] After a longer outage, or a wrong webhook secret (400s): fix it,
      redeploy, then resend the failed events from the Dashboard and check
      `ops_webhook_failures`.
- [ ] AI provider outages need no replay: failed runs are refunded
      automatically.

## 11. Product Owner decisions and credentials

Decisions:

- [ ] Hosting plans: Vercel plan (cron frequency, 300 s functions, commercial
      use), Supabase paid plan for production, a second Supabase project for
      staging.
- [ ] Production domain (apex or `www`) and staging domain.
- [ ] Chinese brand name (review item R-14, reviewer G-2): the Chinese public
      pages (`/zh`) and the app in Chinese show the placeholder `[品牌名]`
      (`getBrand("zh-CN")`, `lib/config/brand.ts`) in titles, headings and
      copy. Don't ship `/zh` publicly until the name is decided; then replace
      the placeholder and revisit the Chinese social image (it reuses the
      English one). Also before shipping Chinese: the PO reads the Chinese
      copy marked `// PO-REVIEW` in `lib/i18n/messages/zh-CN` (billing,
      refund and "not charged" sentences among them).
- [ ] Production SMTP provider and sender address.
- [ ] Backups/PITR level, acceptable data loss and downtime, a restore drill.
- [ ] Pricing vs worst-case AI cost (§4), the 100 free signup credits (direct
      sign-ups through Supabase's API bypass the app's throttles; Supabase's
      per-IP limits and email confirmation are what slow them down), and the
      per-user caps (500 projects, 1,000 stories).
- [ ] Story deletion or archiving: stories can't be deleted today (no
      `DELETE` grant or policy), so 1,000 stories is a lifetime cap and the
      limit message offers no way out. Deletion needs a policy plus a decision
      on what happens to versions and episode scripts.
- [ ] AI failure budget (§4): accept the per-account residual (about 15
      refunded, provider-billed failing runs per account per day; only the
      in-flight cap while the limiter is down), and decide whether `TIMEOUT`
      keeps counting once throughput is measured on staging.
- [ ] Stripe: authorization to go live and to run
      `npm run stripe:setup -- --live`; tax; failed-payment policy; customer
      emails.
- [ ] Auth: secure password change; CAPTCHA (a code change). Recovery
      sessions: the reset page no longer offers a way into the app with the
      old password, but the recovery session is still a full session
      (`/dashboard` by URL keeps it, and an expired marker doesn't sign out —
      README → Accounts). Confining it to `/reset-password` is not
      implemented; with the unconfirmed-user sweep below and secure password
      change, it is what would close the pre-registration residual.
- [ ] HSTS `includeSubDomains` scope (§5).
- [ ] Log retention, a log drain or an error-monitoring provider.
- [ ] Analytics retention: `analytics_events` has no retention or prune
      (rows go only with the user's account; the maintenance cron prunes only
      rate-limit counters). Decide how long to keep events — enforcing it is
      a code change.
- [ ] Anonymous visit counts: `POST /api/analytics` is unauthenticated and
      unthrottled by design (cookieless, no identifiers, so there is nothing
      to throttle by): anyone can inflate a page's visits, each request costs
      one function call and one database write, and only the number of
      distinct paths is bounded (500 per day). Accept visits as an upper bound,
      or add a Vercel Firewall rate rule on that path.
- [ ] Optional: a sweep that deletes unconfirmed users older than the
      confirmation link's expiry (Email OTP expiration in the Auth settings).
      Not implemented. Until an address is confirmed, whoever registered it
      first holds it with a password they chose; the owner can still confirm
      and reset (README → Accounts). Deleting users is irreversible, so it
      needs a PO decision.
- [ ] Email budget: SMTP provider limits and Supabase's email rate limit sized
      for peak sign-ups + resets (§2.3).
- [ ] Legal pages: the app has no terms of service, privacy policy or refund
      policy. Decide what must exist before taking payments. With media, the
      privacy policy names its processors and their retention: Google (§4.1:
      55-day abuse-monitoring log) and Kling AI Pte. Ltd., Singapore (§4.2:
      prompts and responses logged 30 days, results kept 30 days, the
      keyframe fetched by Kling).
- [ ] Authorization for the production deployment, and for any smoke test
      with real spend (AI runs, a live purchase).
- [ ] Media (M11, `docs/milestones/M11-decision-record.md` §4): media credit
      costs (`MEDIA_CREDIT_COSTS`, provisional: 10 per image, 20 / 15 credits
      per second of clip with / without audio) and the four spending caps;
      default clip audio mode; retention days for unapproved and approved
      media (the mechanism is built and off: `MEDIA_RETENTION_*_DAYS`, §4.3);
      Vercel Pro (per-minute cron) and Supabase Pro (Storage); the paid
      acceptance test ($50 ceiling, `docs/milestones/M11-paid-acceptance-runbook.md`)
      and its staging Supabase project — each needs separate approval.
- [ ] Media with Gemini (§4.1): paid use and the production key, the 18+
      position, the region restriction, and who gets `media_access`.
- [ ] Media content policy and public copy (§4.1; decision record §4 items
      20–21): adults only / scenes with minors refused, real-person likeness
      and consent, an "AI-generated" label; and the public pages' "doesn't
      generate images or video" statements before invited users get media in
      production.
- [ ] **Kling written-terms gate:** Kling stays disabled for real users
      until its commercial-use terms (resale / incorporation of the service,
      labelling, consent) are confirmed in writing (decision D-1). No Kling
      key in any deployed environment before that, and none before the paid
      spike (§4.2); `KLING_COMMERCIAL_TERMS_CONFIRMED=true` only after the
      written confirmation. Until then any Kling key the PO approves (e.g. for
      the spike) opens clips only to `media_access.video_tester` users.
- [ ] Media with Kling (§4.2): the paid spike, the result hosts, who is a
      video tester, and the provisional P1.3 defaults (decision record §4
      items 15–17).
- [ ] Visual bible looks (review item R-15 Phase 1, decision record D-22 and
      §4 item 23): the provisional prices (`VISUAL_BIBLE_CREDIT_COSTS`: 10 to
      draft every character's look, 3 to redraft one, 10 for Phase 2's
      location extraction), the content rule for looks (minors get no look;
      a run that drafts none is refunded as `REFUSED`) and the proposed
      Chinese terms (`docs/i18n-glossary.md`; the copy is marked
      `// PO-REVIEW`).

Accepted limitations (recorded in the M9 completion pass; revisit before
launch):

- [ ] The brief can be edited while an outline runs; the version stores the
      brief it used, so a finished outline can disagree with the edited brief.
- [ ] The Analyzer's request id lives in the open page: after a reload or in
      another tab, resubmitting the same text while it runs is a second paid
      analysis.
- [ ] Creating a project isn't idempotent: a retried create after a lost
      response makes a duplicate (free, capped at 500, deletable).
- [ ] An episode's 1,000-failed-attempts bound shows the same message as its
      100-version limit.
- [ ] Enum and length constraints are hints to the provider, not enforced by
      it (§4).
- [ ] When the proxy couldn't verify a session (malformed cookie, refresh
      budget used up, Supabase Auth past 3.5 s), logout and the reset page's
      Cancel only delete this browser's cookies: the session isn't revoked on
      the server, and other devices stay signed in.
- [ ] After a database restore, a user whose customer mapping was lost isn't
      re-linked automatically (the runbook in §10 does it by hand).

Credentials (never in the repository; entered only in Vercel, Supabase or the
CLI prompt):

- [ ] Supabase production and staging projects: URL, anon/publishable key,
      service-role/secret key; database password for `supabase link`.
- [ ] SMTP credentials (entered in the Supabase dashboard).
- [ ] Stripe: test keys and test webhook secret (staging); after activation,
      live secret key and live webhook secret (Production).
- [ ] Anthropic: production key in a dedicated workspace with a spend limit;
      optionally a capped staging key.
- [ ] Generated per environment: `CRON_SECRET`, `RATE_LIMIT_SALT`.
- [ ] Access: Vercel project, domain DNS, GitHub admin (branch protection with
      CI as a required check).
