# Dramora (working title: ShortDrama AI)

**AI-powered short drama intelligence and production.**

A SaaS that helps short-form creators analyze what makes short dramas work and
turn their own ideas into structured, episodic stories. The long-term product
vision and architecture are described in [`PROJECT_SPEC.md`](./PROJECT_SPEC.md).

> **Status:** Milestone 3 — Credits. Authentication, the application shell,
> projects, profile settings and the credit system (balance, ledger, history)
> work today. AI features and paid billing are planned for later milestones and
> are clearly marked "Coming soon" in the app.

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
| `SUPABASE_SERVICE_ROLE_KEY`     | Yes      | **Never**          | Secret key that bypasses RLS. Used **only** by the credit service (`lib/credits/service.ts`) to call the credit database functions. Without it the app runs but shows credits as unavailable. Never prefix it with `NEXT_PUBLIC_`. Local stack: `npx supabase status` → `SERVICE_ROLE_KEY`. |
| `NEXT_PUBLIC_APP_URL`           | Prod     | Yes                | Public base URL of the app, used to build links in auth emails. Defaults to `http://localhost:3000`. **Must be set in production.** |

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
   - **Redirect URLs:** add `http://localhost:3000/auth/callback` and, later,
     `https://<your-domain>/auth/callback`.
4. **Authentication → Sign In / Providers → Email:**
   - *Confirm email* **on** (recommended): users must click the link in the
     confirmation email before they can sign in.
   - *Confirm email* **off**: users are signed in immediately after sign-up
     (convenient for local testing).
5. Optional but recommended — **Authentication → Emails → Confirm signup**:
   change the link to use the token-hash flow so confirmation works even when
   the email is opened in a different browser:
   ```html
   <a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=email&next=/dashboard">Confirm your email</a>
   ```
   The default template also works (it uses the `?code=` flow, handled by the
   same route).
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

**Option A — Supabase CLI (recommended).** The CLI is installed as a dev
dependency:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npm run db:push            # applies supabase/migrations to the linked project
```

**Option B — SQL editor.** Open **SQL Editor** in the Supabase dashboard and run
**every** file in `supabase/migrations/`, one at a time, in filename (timestamp)
order — currently `20261002213000_foundation.sql`, then
`20261003120000_credits.sql`. (Use this only for a fresh project; prefer the CLI
so migration history is tracked.)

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

Credits are the unit every AI feature will spend. The system is infrastructure
only in this milestone: **nothing charges credits yet**.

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
| `npm test`           | Unit tests (Vitest): validation, redirect safety, env handling, navigation, date formatting, credit service (validation, error mapping, logging, pagination). |
| `npm run test:db`    | Applies all migrations to a throwaway local PostgreSQL and runs the RLS, credit and credit-concurrency suites (needs PostgreSQL binaries; no Docker). |
| `npm run test:db:docker` | Same as `test:db`, inside a `postgres:18` container — use it if native `initdb` fails (e.g. macOS shared-memory limits). |
| `npm run test:integration` | Runs the real credit service against the local Supabase stack (`npx supabase start`, `.env.local`): concurrency, idempotency and RLS over HTTP. Creates and deletes its own test users. |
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
   credits — never as a `NEXT_PUBLIC_` variable) and `NEXT_PUBLIC_APP_URL`
   (`https://<your-domain>`).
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
  dashboard/            Protected app: home, projects, analyzer*, stories*, credits, billing*, settings
  opengraph-image.tsx   Generated social preview image (uses the brand config)
components/
  ui/                   shadcn/ui primitives (generated; edit sparingly)
  marketing/            Landing page sections (hero, how it works, features, pricing, FAQ, CTA)
  auth/                 Login/signup forms, notices, logout button
  dashboard/            App shell (sidebar, header, mobile drawer, user menu), page header,
                        stat/action cards, empty, coming-soon and feature-preview states
  projects/             Project form, card, edit/delete dialogs, status badge
  settings/             Profile form
  billing/              Plan card (pricing section + billing page)
  credits/              Credit history table and signed amounts
  feedback/             FlashToast (toast after server-side redirects)
  forms/                Shared form helpers (field errors, submit button)
lib/
  config/               brand.ts, navigation.ts, plans.ts, credits.ts (amounts & formatting)
  supabase/             Supabase clients: browser, server, proxy, admin (service role, credits only)
  auth/                 Session helpers, auth server actions, safe redirects
  db/                   Server-only data access for the signed-in user (RLS client)
  credits/              Credit service (server-only mutations), queries, errors, types
  projects/, profile/   Server actions and domain constants
  validation/           Zod schemas
  env.ts, errors.ts, logger.ts, forms.ts, format.ts, notices.ts
types/database.ts       Database types (regenerate with `npm run db:types`)
supabase/
  config.toml           Supabase CLI / local stack config
  migrations/           SQL migrations (source of truth)
  seed.sql              Local-only test users (alice/bob) and a sample project
scripts/                test-db.sh + SQL suites (RLS, credits) and the credit concurrency test
tests/                  Vitest unit tests; tests/integration/ runs against the local stack
proxy.ts                Next.js proxy (formerly "middleware"): session refresh + route gating
```

\* placeholder pages for unreleased features, clearly marked "Coming soon".

### Architecture notes

- **Authorization is enforced three times:** the proxy redirects signed-out
  users away from `/dashboard`; pages and the data layer verify the session
  (`getClaims()` validates the JWT); and PostgreSQL RLS is the final authority.
- **Data access** goes through `lib/db/*` (the signed-in user's RLS client) or,
  for credits, `lib/credits/*`. Ownership (`user_id`) always comes from the
  verified session, never from form input.
- **Server actions** validate input with Zod and return user-safe messages.
  Internal errors are logged as structured JSON and never shown to users.
- **Credits** change only through `lib/credits/service.ts` → Postgres functions
  (service role). The only credit server action is read-only pagination.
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

## Future milestones

See [`PROJECT_SPEC.md` § 54](./PROJECT_SPEC.md) for the full plan:

4. Stripe · 5. AI Analyzer · 6. Story Generator ·
7. Episode Generator · 8. Polish (SEO, analytics) · 9. Production
