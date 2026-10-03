# Dramora (working title: ShortDrama AI)

**AI-powered short drama intelligence and production.**

A SaaS that helps short-form creators analyze what makes short dramas work and
turn their own ideas into structured, episodic stories and scene-by-scene
episode scripts. The long-term product vision and architecture are described
in [`PROJECT_SPEC.md`](./PROJECT_SPEC.md).

> **Status:** Milestone 8 — product polish, SEO and analytics. Authentication
> (with password reset), the application shell with a getting-started guide,
> projects, profile settings, credits, Stripe subscriptions (Checkout, Billing
> Portal, webhooks, monthly credit grants) and three paid AI tools — the Drama
> Analyzer, the Story Generator (story bible and episode-by-episode outline)
> and the Episode Generator (scene-by-scene episode scripts with a production
> breakdown) — work today, with first-party product analytics and public tool
> pages. There is no video, voice, image or audio generation.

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
| Testing       | Vitest (unit), plain SQL against PostgreSQL (RLS)             |
| Hosting       | Vercel (app) + Supabase (database/auth)                       |

## Requirements

- **Node.js 22 or newer** (developed on Node 24 LTS — see `.nvmrc`).
  The Supabase client libraries require Node ≥ 22.
- **npm 10+** (ships with Node).
- A **Supabase** project (free tier is fine).
- Optional: **PostgreSQL 15+** binaries (`initdb`, `pg_ctl`, `psql`) to run the
  database tests locally, or **Docker** to run the full local Supabase stack.

```bash
nvm install    # reads .nvmrc
nvm use
```

## Installation

```bash
npm install
cp .env.example .env.local
```

Then fill in `.env.local` (see below) and apply the database migration.

## Environment variables

| Variable                        | Required | Exposed to browser | Description |
| ------------------------------- | -------- | ------------------ | ----------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Yes      | Yes                | Your Supabase project URL, e.g. `https://abcd1234.supabase.co`. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes      | Yes                | The project's public client key — the legacy **anon** key or the newer **publishable** key (`sb_publishable_…`). Safe to expose: all data access is enforced by Row Level Security. |
| `SUPABASE_SERVICE_ROLE_KEY`     | Yes      | **Never**          | Secret key that bypasses RLS. Used **only** by server-only services: the credit service (`lib/credits/service.ts`) to call the credit database functions, the billing service, and the persistence of the AI tools (`lib/analyzer/repository.ts`, `lib/stories/repository.ts`, `lib/episodes/repository.ts`). Without it the app runs but shows credits as unavailable. Never prefix it with `NEXT_PUBLIC_`. Local stack: `npx supabase status` → `SERVICE_ROLE_KEY`. |
| `NEXT_PUBLIC_APP_URL`           | Prod     | Yes                | Public base URL of the app, used to build links in auth emails and Stripe return URLs. Defaults to `http://localhost:3000`. **Must be set in production.** |
| `STRIPE_SECRET_KEY`             | Billing  | **Never**          | Stripe secret key (`sk_test_…` in development). Without it, paid plans show as unavailable. |
| `STRIPE_WEBHOOK_SECRET`         | Billing  | **Never**          | Webhook signing secret (`whsec_…`) from `stripe listen` or the Dashboard endpoint. |
| `STRIPE_CREATOR_PRICE_ID` / `STRIPE_PRO_PRICE_ID` / `STRIPE_STUDIO_PRICE_ID` | Billing | No (server-only) | Stripe Price IDs for the paid plans (`npm run stripe:setup` prints them). |
| `STRIPE_PORTAL_CONFIGURATION_ID` | Billing | No (server-only)   | Billing Portal configuration (`bpc_…`) from `npm run stripe:setup`. Required: the app verifies in Stripe that plan switching is off and cancellation is at period end before opening the portal. |
| `ANTHROPIC_API_KEY`             | AI tools | **Never**          | Anthropic API key (`sk-ant-…`). Read only by `lib/ai/config.ts`. Without it the Drama Analyzer, the Story Generator and the Episode Generator show as unavailable and nothing is charged; tests never need it. |
| `AI_PROVIDER`                   | No       | No (server-only)   | AI provider adapter. Defaults to `anthropic` (the only adapter today). |
| `AI_MODEL`                      | No       | No (server-only)   | Model id used for every AI operation. Defaults to `DEFAULT_MODEL` in `lib/ai/config.ts`. Clients can never choose it. |

If the Supabase variables are missing, the app still runs: public pages work,
the dashboard redirects to `/login`, and the auth pages explain what to
configure (in development) instead of crashing.

## Supabase setup

1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. **Project Settings → API** (or the **Connect** dialog): copy the **Project URL**,
   the **anon / publishable** key and the **service_role / secret** key into
   `.env.local` (`SUPABASE_SERVICE_ROLE_KEY` is required for credits).
3. **Authentication → URL Configuration**:
   - **Site URL:** `http://localhost:3000` (your production URL once deployed).
   - **Redirect URLs:** add `http://localhost:3000/auth/callback?**` and,
     later, `https://<your-domain>/auth/callback?**` (the callback carries a
     `?next=` path, e.g. for password reset).
4. **Authentication → Sign In / Providers → Email:**
   - *Confirm email* **on** (recommended): users must click the link in the
     confirmation email before they can sign in.
   - *Confirm email* **off**: users are signed in immediately after sign-up
     (convenient for local testing).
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
   already signed in. The residual risk of any cross-browser confirmation
   link remains: a signed-out browser that opens someone else's confirmation
   link is signed into that new account — the app always shows which account
   is signed in. Keep the default **Reset password** template: reset links use
   the browser-bound `?code=` flow on purpose, so they must be opened in the
   browser that asked for them (otherwise the user lands on
   `/forgot-password?error=link_expired`).
6. Apply the database migration (next section).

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

**Option A — Supabase CLI (recommended).** The CLI is installed as a dev
dependency:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npm run db:push            # applies supabase/migrations to the linked project
```

**Option B — SQL editor.** Open **SQL Editor** in the Supabase dashboard and run
**every** file in `supabase/migrations/`, one at a time, in filename (timestamp)
order — currently `20261002213000_foundation.sql`,
`20261003120000_credits.sql`, `20261004120000_billing.sql`,
`20261005120000_drama_analyses.sql`, `20261006120000_stories.sql`, then
`20261007120000_episodes.sql`. (Use this only for a fresh project; prefer
the CLI so migration history is tracked.)

**Adding migrations later:**

```bash
npx supabase migration new <name>   # creates supabase/migrations/<timestamp>_<name>.sql
npm run db:push
npm run db:types                    # regenerate types/database.ts from the linked project
npm run db:types:local              # …or from the local stack (types/database.ts is generated — don't hand-edit it)
```

**Local Supabase stack (optional, needs Docker):** `npx supabase start` runs
Postgres, Auth and Studio locally and applies the migrations (and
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
deterministic references in the credit ledger.

**Recovery:** "Refresh status" on the billing page re-syncs the user's
subscriptions from Stripe and re-applies grants for their latest paid invoices
(at most once every 30 seconds per user; can never double-grant).

**Changing a plan's price** creates a new Stripe price; existing subscribers on
the old price are then unrecognized (no credits, "couldn't match your
subscription to a plan"). Migrate them to the new price in Stripe first — this
milestone supports one price per plan.

### Test-mode setup

1. Create a Stripe account and switch the Dashboard to **test mode**.
2. **Developers → API keys:** put the secret key (`sk_test_…`) in `.env.local` as `STRIPE_SECRET_KEY`.
3. Create the products, monthly prices and portal configuration:
   ```bash
   npm run stripe:setup
   ```
   Copy the printed `STRIPE_*_PRICE_ID` and `STRIPE_PORTAL_CONFIGURATION_ID` lines into `.env.local`.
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

**Production:** add an endpoint `https://<your-domain>/api/stripe/webhook` in
Stripe (Developers → Webhooks) with the events `checkout.session.completed`,
`customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed` and
`subscription_schedule.created` / `.updated` / `.released` / `.canceled` /
`.completed` / `.aborted` (scheduled downgrades);
use its signing secret as `STRIPE_WEBHOOK_SECRET`. Run `npm run stripe:setup`
with the live key (`--live`) and set the live price/portal ids in Vercel.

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

**Structured output.** The adapter constrains Claude to the JSON schema
derived from the Zod schema (structured outputs), and the service validates
every response with that Zod schema before saving it. Invalid output and
transient provider failures (5xx, overloaded, connection errors) are retried
once, within the operation's time budget; if the retry fails too, the analysis
fails and is refunded. Timeouts, rate limits and refusals are not retried. The
SDK makes no retries of its own, so the service controls every paid call.
Malformed output is never stored as a completed analysis, and stored results
are re-validated when read.

**Credit flow and refunds.**

1. The server action authenticates the user, validates the form with Zod and
   checks that the chosen project is the user's (RLS).
2. The service **claims** the request: it inserts a `processing` row keyed by
   `(user_id, request_id)`.
3. It **deducts** the server-side cost through the credit service with the
   reference `analysis:{id}` (type `generation`). Not enough credits → the
   unstarted row is deleted and the user sees the insufficient-credits message;
   nothing is charged.
4. It calls the provider, validates the result and marks the row `completed`.
5. On **any** failure after the charge (provider error, timeout, rate limit,
   refusal, invalid output, failed save) it first marks the row `failed` with
   an internal `error_code` — a guarded transition, so a run that completed (or
   was settled elsewhere) is never refunded — then **refunds** with the same
   reference (idempotent in the ledger, so a refund can never be paid twice)
   and sets `credits_refunded`. Users see only the messages in
   `lib/analyzer/errors.ts` (e.g. "Your credits were not charged").

**Idempotency.** The analyzer form sends a `requestId` (UUID) generated in the
browser for each submission. A double click, a browser or network retry or a
resubmitted form carries the same id, hits the unique `(user_id, request_id)`
constraint and gets the existing analysis back — no second charge, no second
AI call. After a failed (refunded) analysis the form issues a fresh id, so
trying again is a new request.

**Recovery of interrupted analyses.** If a process dies mid-analysis, its row
stays `processing`. `settleUnfinished(userId)` marks rows still processing
after `ANALYSIS_STALE_AFTER_MS` (6 minutes, longer than any legitimate run) as
`failed` (`INTERRUPTED`) and refunds them, and retries refunds that didn't go
through (`credits_refunded = false`). It runs before each new analysis by the
same user and is idempotent, so it is safe to call from pages as well. Every
state change is a guarded transition (`processing → completed | failed`), so a
late write can't overwrite a settled result.

**Prompt and schema versioning.** `promptVersion` and `schemaVersion` in
`lib/ai/operations.ts` are stored with every analysis (with the provider, model,
token usage and latency — server-only columns users can't read). Bump them
whenever the prompt or schema changes.

**Limits.** Source text 200–30,000 characters, title ≤ 120 characters (checked
by Zod and by database constraints); reasoning effort `low` (extraction and
writing need little, and it keeps latency and cost down); at most 16,000
output tokens, reasoning included; 110 s timeout per attempt, at most 2
attempts and 240 s in total — below the page's `maxDuration` (300 s), which is
below the 6-minute stale threshold; every string and list in the schema is
bounded, and stored analyses are capped in size. The pasted source is fenced as
data in the prompt (closing tags neutralized) and the system prompt tells the
model never to follow instructions inside it.

**Data and access.** `drama_analyses` (migration
`20261005120000_drama_analyses.sql`) keeps the source text (so users can review
what was analyzed), the validated analysis (JSONB), status, credits charged and
refunded, and the versions. RLS lets users read only their own rows; every
write is server-only. A composite foreign key guarantees an analysis can only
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
           (brief fields, story id, operation, target, direction, requestId only)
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
schema; the adapter constrains Claude to it and the service validates every
response before saving, with stricter checks on top — character names unique,
an outline with exactly the story's episode count numbered 1…n, a regenerated
character whose name no other character uses, a regenerated episode that keeps
its number. Invalid output and transient failures are retried once within the
time budget (`generateValidated`); malformed output is never stored as a
completed version, and stored content is re-validated when read.

**Operations and costs** (server-side, shown in the UI before each run):

| Operation | Cost |
| --- | --- |
| Generate the story bible (or regenerate the whole story) | 15 credits (`GENERATE_STORY`) |
| Generate or regenerate the episode outline | 20 credits per started block of 10 episodes (`GENERATE_EPISODE_OUTLINE`): 3–10 episodes = 20, 11–20 = 40 |
| Regenerate one character | 5 credits (`REGENERATE_STORY_CHARACTER`) |
| Regenerate one outline episode | 5 credits (`REGENERATE_OUTLINE_EPISODE`) |

Every regeneration can carry a short direction from the user ("make the rival
more sympathetic", ≤ 500 characters), fenced as data in the prompt. An outline
needs a story bible first; a character or episode must exist. If an
operation doesn't fit, nothing is charged.

**Credit flow, refunds and idempotency.** Like the Analyzer, built from the
shared `generateValidated` + `createSettlement` blocks:

1. The server action authenticates the user and validates the input with Zod;
   the service loads the story and its current version server-side (the
   user's own) and checks the operation fits. The page sends the version it
   showed; if the story changed since (another tab generated or restored), the
   request is refused before anything is charged, so a stale page can't
   rewrite the wrong character or episode.
2. It **claims** the request: a `processing` row in `story_versions` keyed by
   `(user_id, request_id)`. A partial unique index allows **one generation per
   story at a time** — a second concurrent request is refused ("a generation
   is already running") instead of racing on the same base version.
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
idempotent too (`stories.request_id`).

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
new generation by the same user and is idempotent.

**Limits.** 3–20 episodes (`STORY_LIMITS`, also a database CHECK); premise
20–4,000 characters, title ≤ 120, direction ≤ 500; at most 16,000 output
tokens for a story bible or outline (6,000 for one character or episode),
reasoning included; 110 s per attempt, at most 2 attempts and 240 s in total
— below the route's `maxDuration` (300 s), which is below the stale threshold.
Every string and list in the schemas is bounded.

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
breakdown**; users can regenerate the whole episode or one scene with an
optional direction, edit the screenplay text, copy it, export `.txt` and
`.json`, and restore earlier versions. There is **no video, voice/TTS, image or
audio generation** and no production provider of any kind: the package is
provider-neutral (no provider-specific fields) so later production tools can
consume it.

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
| Per-operation limits and versions | `lib/ai/operations.ts` (`generateEpisodeScript`, `regenerateEpisodeScene`) |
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
together with the rest of the script). Every string and list is bounded.
Invalid output and transient failures are retried once within the time
budget (`generateValidated`); malformed output is never stored as a completed
version, and stored content is re-validated when read. Each completed version
stores the validated package (JSONB) and the screenplay rendered from it.

**Operations and costs** (server-side, shown in the UI before each run):

| Operation | Cost |
| --- | --- |
| Write the episode script (or rewrite the whole episode) | 10 credits (`GENERATE_EPISODE_SCRIPT`) |
| Regenerate one scene | 3 credits (`REGENERATE_EPISODE_SCENE`) |
| Edit the screenplay text | Free |

Both generations can carry a short direction from the user ("make the
confrontation colder", ≤ 500 characters), fenced as data in the prompt. A
script needs the story's episode outline, and the episode must be in the
story's current outline; a scene regeneration needs an existing script and
scene. Opening the episode page never charges anything. If an operation
doesn't fit, nothing is charged.

**Credit flow, refunds and idempotency.** Built from the same
`generateValidated` + `createSettlement` blocks as the other tools:

1. The server action authenticates the user and validates the input with Zod;
   the service loads the story, its current outline and the episode
   server-side (the user's own) and checks the operation fits. The page sends
   the **base version id** it showed (none for a first script); if the
   episode's current version changed since (another tab generated, edited or
   restored), the request is refused **before anything is charged**, so a
   stale page can't rewrite the wrong scene.
2. It **claims** the request: a `processing` row in `episode_versions` keyed
   by `(user_id, request_id)`. A partial unique index allows **one script
   change per episode at a time** — a second concurrent request is refused
   ("already being changed") instead of racing on the same base version.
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
rule, ≤ 40,000 characters). The structured package — the production
breakdown and the `.json` export — carries over unchanged; a later
regeneration renders the screenplay from the package again (the edited text
stays in its own version).

**Versioning and restore.** Every completed change — the first script, a full
rewrite, one regenerated scene or an edit — is a new `episode_versions` row
holding the whole package and screenplay; regenerating one scene copies the
other scenes from the base version. The database numbers versions per episode
when they complete and makes the newest current; completed versions never
change again. Users can restore any earlier completed version (it becomes
`current_version_id`); a trigger rejects anything that isn't a completed
version of the same episode, and **no restore while a change runs**, since
its completion would replace the choice.

**Recovery of interrupted runs.** `settleUnfinished(userId)` in
`lib/episodes/service.ts` marks script changes still `processing` after
`EPISODE_GENERATION_STALE_AFTER_MS` (6 minutes) as `failed` (`INTERRUPTED`)
and refunds them, and retries refunds that didn't go through (a charge that
may still be landing is only treated as absent after the stale threshold).
It runs before each new change by the same user and is idempotent.

**Limits.** 2–12 scenes per script and at most 30 action/dialogue lines per
scene (`EPISODE_LIMITS`); direction ≤ 500 characters and screenplay ≤ 40,000
characters (both also database CHECKs); at most 16,000 output tokens for a
script and 6,000 for one scene, reasoning included; 110 s per attempt, at most
2 attempts and 240 s in total. As for stories, the episode route's
`maxDuration` must stay above the 240 s budget and below the 6-minute stale
threshold. An edit that changes nothing is refused, and an episode keeps at
most 100 versions (a database trigger; free edits can't grow storage without
bound). Line endings are normalized before limits are checked (form posts send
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
one change at a time); `npm run test:db` runs `scripts/db/episodes-test.sql`
(RLS, column grants, lifecycle triggers, ownership).

## Accounts: password reset and onboarding

**Password reset.** *Sign in → Forgot password?* (`/forgot-password`) emails a
reset link without revealing whether an account exists (every outcome shows the
same message; only an invalid address or the per-IP rate limit is reported).
The link's target is fixed on the server (`/auth/callback?next=/reset-password`).
The callback signs the user in with a recovery session and sets a 30-minute,
httpOnly marker cookie holding that user's id, scoped to `/reset-password` and
cleared on sign-out and after a successful reset; `/reset-password` requires a
session for the same user plus the marker, so it's reached right after a reset
link. That is a convenience guard, not a server-side control: the marker is
unsigned, and Supabase itself lets any signed-in session change its password
(`secure_password_change` is off, the Supabase default — turning on
reauthentication is a product decision). The new password follows the signup rules;
afterwards the user lands on the dashboard. Settings → Account links to the
same flow. Locally, emails appear in Inbucket at http://127.0.0.1:54324. Sign
out ends the session on all devices; if the auth server can't be reached,
logout deletes this browser's session cookies directly (other devices stay
signed in until their sessions expire).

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
  structured log line (`analytics.<event>`) and a row in `analytics_events`.
  `track()` runs after the response (`after()`) and never throws; idempotent
  replays are never recorded. Events: `signup`, `project_created`,
  `analyzer_started/completed/failed`, `story_generated` /
  `story_generation_failed`, `episode_generated` /
  `episode_generation_failed`, `episode_edited`, `credits_used`,
  `credits_refunded`, `checkout_started`, `checkout_completed`,
  `subscription_paid` (the first subscription invoice paid). `signup` is
  recorded once per account, when its free credits are first granted.
- **Visitors** are counted only as aggregate daily counts per published
  public page (`lib/analytics/pages.ts`, the exact server-side list) through
  `POST /api/analytics`
  (cookieless `fetch`, no identifiers; skipped under Global Privacy Control or
  Do Not Track; at most 500 distinct paths per day).
- **Funnel** (service role, e.g. Supabase Studio):
  `select * from analytics_funnel order by day desc;` — per signup day: visits
  (page views, not unique visitors), signups, and how many of those users
  reached a project, an analysis, a story, an episode script, a started and a
  completed checkout, and a paid subscription (`subscription_paid`, or a
  completed checkout whose subscription was already active or trialing).
- **Errors:** `instrumentation.ts` (`onRequestError`) logs one PII-free
  `request.error` line (route pattern, method, digest, truncated message);
  error pages show users only a reference (the digest), never details.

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
| `npm test`           | Unit tests (Vitest): validation, redirects, env, navigation, dates, release status, credit service, billing (plan resolver, credit policy, Stripe normalizers, webhook signatures/processing) and the AI layer, analyzer service, Story Generator and Episode Generator (schemas, prompts, validation, paid workflow) with a fake provider — no API key. |
| `npm run test:db`    | Applies all migrations to a throwaway local PostgreSQL and runs the RLS, credit, billing, analyzer, stories, episodes and concurrency suites (needs PostgreSQL binaries; no Docker). |
| `npm run test:db:docker` | Same as `test:db`, inside a `postgres:18` container — use it if native `initdb` fails (e.g. macOS shared-memory limits). |
| `npm run test:integration` | Runs the real credit, billing and analyzer services against the local Supabase stack (`npx supabase start`, `.env.local`), with Stripe simulated in memory and a fake AI provider (no Stripe or AI keys needed): checkout, webhooks, analyses, refunds, concurrency, idempotency, plan changes and RLS. Creates and deletes its own test users. |
| `npm run stripe:setup` | Creates/finds the Stripe products, prices and portal configuration (test mode) and prints the env vars. |
| `npm run build`      | Production build. |

> `npx tsc --noEmit` on its own needs route types generated first — run
> `npm run typecheck` (or `npx next typegen`) once after adding routes.

## Production build

```bash
npm run build
npm start
```

## Deployment (Vercel)

1. Push the repository to GitHub/GitLab/Bitbucket.
2. In Vercel, **Add New → Project**, import the repository. The Next.js preset
   is detected automatically.
3. **Settings → Environment Variables:** add `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (required for
   credits — never as a `NEXT_PUBLIC_` variable), `NEXT_PUBLIC_APP_URL`
   (`https://<your-domain>`), `ANTHROPIC_API_KEY` for the Drama Analyzer,
   the Story Generator and the Episode Generator (optionally `AI_MODEL`), and
   the Stripe variables for billing.
4. **Settings → General → Node.js Version:** 22.x or newer.
5. Deploy. Then, in Supabase **Authentication → URL Configuration**, set the
   **Site URL** to your production URL and add
   `https://<your-domain>/auth/callback` to **Redirect URLs**.
6. Run `npm run db:push` against the production project before (or right
   after) the first deploy.

## Project structure

```text
app/
  (marketing)/          Public landing page (+ header/footer layout)
  (auth)/login, signup  Auth pages
  auth/callback/        Route handler for links in auth emails
  api/stripe/webhook/   Stripe webhook endpoint (signature-verified)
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
  credits/              Credit history table and signed amounts
  analyzer/             Analyzer form, report, history list and status badge
  stories/              Story brief form, story workspace (bible, outline, regeneration, versions), list
  episodes/             Episode page (screenplay, production breakdown, generate/regenerate, edit,
                        copy/export, versions, processing and failure states)
  feedback/             FlashToast (toast after server-side redirects)
  forms/                Shared form helpers (field errors, submit button)
lib/
  config/               brand.ts, navigation.ts, plans.ts (prices + Stripe price env keys), credits.ts,
                        release.ts (what is live), analyzer.ts (input limits), stories.ts (story limits, platforms, costs),
                        episodes.ts (script limits, times of day, costs)
  ai/                   AI provider abstraction: provider interface, config, operations (limits/versions),
                        Anthropic adapter (the only SDK import), paid-operation.ts (shared paid-run blocks), prompts/, schemas/
  analyzer/             Drama Analyzer service (paid workflow), repository (service role), errors, actions
  stories/              Story Generator service (paid workflow), repository (service role), errors, actions
  episodes/             Episode Generator service (paid workflow, edits), repository (service role), screenplay
                        renderer, errors, actions
  supabase/             Supabase clients: browser, server, proxy, admin (service role: credits, billing, analyzer,
                        stories, episodes only)
  auth/                 Session helpers, auth server actions, safe redirects
  db/                   Server-only data access for the signed-in user (RLS client)
  credits/              Credit service (server-only mutations), queries, errors, types
  billing/              Stripe billing: plan resolver, gateway (stripe.ts), credit policy, service, webhooks, actions
  projects/, profile/   Server actions and domain constants
  validation/           Zod schemas
  env.ts, errors.ts, logger.ts, forms.ts, format.ts, notices.ts
types/database.ts       Database types (regenerate with `npm run db:types`)
supabase/
  config.toml           Supabase CLI / local stack config
  migrations/           SQL migrations (source of truth)
  seed.sql              Local-only test users (alice/bob) and a sample project
scripts/                test-db.sh + SQL suites (RLS, credits, billing, analyzer, stories, episodes), concurrency tests, stripe-setup.mts
tests/                  Vitest unit tests; tests/integration/ runs against the local stack; tests/support/ has the Stripe simulator and the fake AI provider
proxy.ts                Next.js proxy (formerly "middleware"): session refresh + route gating
```

### Architecture notes

- **Authorization is enforced three times:** the proxy redirects signed-out
  users away from `/dashboard`; pages and the data layer verify the session
  (`getClaims()` validates the JWT); and PostgreSQL RLS is the final authority.
- **Data access** goes through `lib/db/*` (the signed-in user's RLS client) or,
  for credits, `lib/credits/*`; generated AI results are written only by the
  analyzer, story and episode repositories (service role). Ownership (`user_id`) always comes from the
  verified session, never from form input.
- **Server actions** validate input with Zod and return user-safe messages.
  Internal errors are logged as structured JSON and never shown to users.
- **Credits** change only through `lib/credits/service.ts` → Postgres functions
  (service role). The only credit server action is read-only pagination.
- **AI** calls go through the `AIProvider` interface; the vendor SDK lives in
  one adapter, every output is validated with Zod before it is stored, and
  every paid operation is deduct → run → refund-on-failure with a stable
  reference. Clients never pick the model, tokens or cost.
- **Billing** writes happen only in the billing service (webhooks and server
  actions); the browser can request a plan key or a portal intent, nothing more.
- **Secrets** are server-only. Client code reads only `NEXT_PUBLIC_*` values.
- **Feedback** uses one toast system (sonner). Actions that redirect (create,
  delete) pass a fixed notice code (`?notice=project-created`) that
  `FlashToast` turns into a toast; only known codes are shown.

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
- First-party analytics: one event catalog, server-side `track()` at every key step, cookieless aggregate visitor counts and a funnel view; PII-free request error logging and a global error page
- Public tool pages from one content config, complete metadata (canonical, Open Graph, Twitter), JSON-LD, sitemap and noindex boundaries

## Future milestones

See [`docs/milestones/MILESTONE_ROADMAP.md`](./docs/milestones/MILESTONE_ROADMAP.md)
(and [`PROJECT_SPEC.md` § 54](./PROJECT_SPEC.md) for Milestone 9):

9. Production · 10. Launch and growth
