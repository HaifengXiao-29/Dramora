# Dramora

**AI-powered short drama intelligence and production.**

Dramora helps short-form creators analyze what makes short dramas work and turn
their own ideas into structured, episodic stories. The long-term product vision
and architecture are described in [`PROJECT_SPEC.md`](./PROJECT_SPEC.md).

> **Status:** Milestone 1 — Foundation. Authentication, the dashboard shell and
> project management work today. AI features, credits and billing are planned
> for later milestones and are clearly marked as "Coming in the next release"
> in the app.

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
| `SUPABASE_SERVICE_ROLE_KEY`     | No (M1)  | **Never**          | Secret key that bypasses RLS. Not used in Milestone 1; reserved for trusted server jobs (e.g. Stripe webhooks) later. Never prefix it with `NEXT_PUBLIC_`. |
| `NEXT_PUBLIC_APP_URL`           | Prod     | Yes                | Public base URL of the app, used to build links in auth emails. Defaults to `http://localhost:3000`. **Must be set in production.** |

If the Supabase variables are missing, the app still runs: public pages work,
the dashboard redirects to `/login`, and the auth pages explain what to
configure (in development) instead of crashing.

## Supabase setup

1. Create a project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. **Project Settings → API** (or the **Connect** dialog): copy the **Project URL**
   and the **anon / publishable** key into `.env.local`.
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

The first migration creates:

- `profiles` — one row per auth user, created automatically by a database
  trigger on sign-up (same transaction, no race conditions).
- `projects` — a user's short-drama productions (`status` defaults to `draft`).
- Row Level Security on both tables: users can only read and modify their own
  rows. The `anon` role has no access; ownership and email columns cannot be
  changed by users.

**Option A — Supabase CLI (recommended).** The CLI is installed as a dev
dependency:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npm run db:push            # applies supabase/migrations to the linked project
```

**Option B — SQL editor.** Open **SQL Editor** in the Supabase dashboard, paste
the contents of `supabase/migrations/20261002213000_foundation.sql`, and run it.
(Use this only for a fresh project; prefer the CLI so migration history is
tracked.)

**Adding migrations later:**

```bash
npx supabase migration new <name>   # creates supabase/migrations/<timestamp>_<name>.sql
npm run db:push
npm run db:types                    # regenerate types/database.ts from the linked project
```

**Local Supabase stack (optional, needs Docker):** `npx supabase start` runs
Postgres, Auth and Studio locally and applies the migrations automatically.
Use the URL and anon key it prints in `.env.local`.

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
| `npm test`           | Unit tests (Vitest): validation, redirect safety, env handling. |
| `npm run test:db`    | Applies all migrations to a throwaway local PostgreSQL and runs the RLS test suite (needs `initdb`/`pg_ctl`/`psql` on `PATH`; no Docker). |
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
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `NEXT_PUBLIC_APP_URL`
   (`https://<your-domain>`). Add `SUPABASE_SERVICE_ROLE_KEY` only when a later
   milestone needs it, and never as a `NEXT_PUBLIC_` variable.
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
  dashboard/            Protected app: home, projects, analyzer*, stories*, billing, settings
components/
  ui/                   shadcn/ui primitives (generated; edit sparingly)
  marketing/            Landing page sections
  auth/                 Login/signup forms and notices
  dashboard/            Shell, navigation, page header, empty/coming-soon states
  projects/             Project form, cards, edit/delete dialogs
  forms/                Shared form helpers (field errors, submit button)
lib/
  supabase/             Supabase clients: browser, server, proxy (session refresh)
  auth/                 Session helpers, auth server actions, safe redirects
  db/                   Server-only data access (the only place that queries tables)
  projects/             Project server actions and domain constants
  validation/           Zod schemas
  env.ts, errors.ts, logger.ts, forms.ts, format.ts, site.ts
types/database.ts       Database types (regenerate with `npm run db:types`)
supabase/
  config.toml           Supabase CLI / local stack config
  migrations/           SQL migrations (source of truth)
scripts/                test-db.sh + SQL fixtures for RLS tests
tests/                  Vitest unit tests
proxy.ts                Next.js proxy (formerly "middleware"): session refresh + route gating
```

\* placeholder pages, marked "Coming in the next release".

### Architecture notes

- **Authorization is enforced three times:** the proxy redirects signed-out
  users away from `/dashboard`; pages and the data layer verify the session
  (`getClaims()` validates the JWT); and PostgreSQL RLS is the final authority.
- **Data access** goes through `lib/db/*` only. Ownership (`user_id`) always
  comes from the verified session, never from form input.
- **Server actions** validate input with Zod and return user-safe messages.
  Internal errors are logged as structured JSON and never shown to users.
- **Secrets** are server-only. Client code reads only `NEXT_PUBLIC_*` values.

## Current milestone — 1: Foundation

Implemented:

- Next.js 16 + TypeScript (strict) + Tailwind 4 + shadcn/ui foundation and design system
- Landing page (hero, how it works, core features, CTA, footer)
- Email/password sign-up, login, logout, email confirmation callback
- Protected dashboard shell (sidebar, mobile navigation, user menu)
- Dashboard home (welcome, credits placeholder, project count, recent activity, quick actions)
- Projects: list, create, view, edit, delete — with loading, empty and error states
- Project detail page with Overview (live) and Analysis / Story / Episodes placeholders
- Settings (account info) and Billing (Free plan, 0 credits) pages
- `profiles` and `projects` tables with RLS, sign-up trigger, migration tests

## Future milestones

See [`PROJECT_SPEC.md` § 54](./PROJECT_SPEC.md) for the full plan:

2. SaaS Shell · 3. Credits · 4. Stripe · 5. AI Analyzer · 6. Story Generator ·
7. Episode Generator · 8. Polish (SEO, analytics) · 9. Production
