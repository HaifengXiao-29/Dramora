# ShortDrama AI — Milestone Roadmap

## Purpose

This document defines the overall implementation sequence for ShortDrama AI.

Detailed requirements are defined in the individual milestone specifications under:

`docs/milestones/`

The roadmap provides architectural context and execution order. It should not duplicate the detailed requirements of each milestone.

---

# Milestone Sequence

## M1 — Foundation

Status: COMPLETE

Core application foundation:

* Next.js application
* TypeScript
* Tailwind / shadcn/ui
* Supabase
* Authentication
* Projects
* Database / RLS
* Basic application architecture

---

## M2 — SaaS Shell

Status: COMPLETE

Core SaaS application experience:

* dashboard
* navigation
* settings
* project management
* responsive layout
* centralized branding
* application states
* initial SEO infrastructure

---

## M3 — Credits

Status: COMPLETE

Credit infrastructure:

* credit balances
* immutable credit ledger
* credit service
* atomic deductions
* grants
* refunds
* idempotency
* RLS
* credit UI
* concurrency protection

Credits are authoritative for all AI usage.

---

## M4 — Stripe Billing

Status: COMPLETE (commit 7ee4159)

Billing infrastructure:

* Stripe customers
* subscriptions
* checkout
* billing portal
* webhooks
* subscription synchronization
* recurring credit grants
* payment failure handling
* cancellation
* billing security
* webhook idempotency

Stripe is authoritative for external billing state.

The existing Credit Service remains authoritative for credit mutations.

The M4 specification was delivered in conversation; the implemented behavior
is documented in README.md ("Billing (Stripe)").

---

## M5 — AI Drama Analyzer

Status: COMPLETE (commit 3a0cfe1) — verified with a fake AI provider; the
first real Claude run needs `ANTHROPIC_API_KEY` (see README.md, "AI Drama Analyzer").

Specification:

`docs/milestones/M5-ai-analyzer.md`

Purpose:

Build the first core AI capability.

Users can submit short-drama text/script/transcript and receive structured analysis covering:

* story structure
* characters
* conflict
* pacing
* retention mechanisms
* hooks
* reversals
* cliffhangers

Establish the reusable server-side AI architecture.

---

## M6 — Story Generator

Status: COMPLETE (commit 19ab5dc) — verified with a fake AI provider; the
first real Claude run needs `ANTHROPIC_API_KEY` (see README.md, "AI Story Generator").

Specification:

`docs/milestones/M6-story-generator.md`

Purpose:

Transform a concept or analysis into a structured short-drama story.

Core outputs:

* story premise
* characters
* story arc
* episode outline
* hooks
* cliffhangers

Introduce reusable story/version structures.

---

## M7 — Episode Generator

Status: COMPLETE (commit 0e35272) — episode scripts and production breakdowns with the existing
AI provider; no video, voice or image providers (not authorized; the package is
provider-neutral). Verified with a fake AI provider; real runs need
`ANTHROPIC_API_KEY` (see README.md, "AI Episode Generator").

Specification:

`docs/milestones/M7-episode-generator.md`

Purpose:

Transform structured story/episode outlines into production-ready episode scripts and production data.

Core capabilities:

* scene generation
* dialogue
* action
* visual direction
* episode hooks
* generation jobs
* regeneration
* provider abstraction where external AI media providers are used

Do not unnecessarily lock the product to a specific video/audio provider.

### M5–M7 finishing pass (commit 46d1547)

Follow-up work on M5–M7, done after M9: no new tools and no media providers.
Details in README.md (the three AI tool sections and "Credit system").

* dialogue regeneration: rewrite only one scene's dialogue (words and
  delivery) for the scene price; the server merges only the dialogue lines;
  own prompt/schema version (`episode-dialogue-v1`); additive migration
  `20261010100000_episode_dialogue.sql` (`episode_versions.kind` `dialogue`)
* "Try again · {cost}" on a failed story generation or episode change (same
  operation and target, prefilled direction, a new paid run); "Run again" on
  completed analyses
* outline cost safety: the page sends the episode count it showed; an
  outline whose brief count changed since is refused with `BRIEF_CHANGED`
  before anything is charged
* story page: script actions on every outline row, "Regenerate outline
  entry", an "Episode scripts" list for scripts the outline doesn't reach
* "not enough credits" messages on the AI pages end with a server-computed
  next step (`CreditTopUpHint`, `getCreditTopUpPath()`); low-balance note on
  the dashboard
* copy and layout: Create & generate notices, project delete dialog, "Draft"
  stories, episode version history, pricing and the public Episode Generator
  page, wrapping page-header actions

---

## M8 — Product Polish / SEO / Analytics

Status: COMPLETE (commit d52a085) — password reset, onboarding guide,
UX/accessibility fixes, first-party analytics (event catalog, funnel view,
cookieless aggregate visits), structured server-error logging (one
`request.error` line with the message truncated and emails redacted; Next.js
also prints the full error to stderr, so runtime logs are not PII-free), SEO
infrastructure and public tool pages. No third-party analytics or monitoring
provider (needs product-owner approval).

Specification:

`docs/milestones/M8-polish-seo-analytics.md`

Purpose:

Turn the functional product into a measurable and polished SaaS.

Areas:

* onboarding
* UX consistency
* analytics
* SEO
* accessibility
* responsive QA
* performance
* error monitoring

Do not introduce major new product capabilities.

---

## M9 — Production Hardening

Status: COMPLETE (commit 0933963) — server-side rate limits (auth throttles,
per-user AI quotas, content and edit limits), database hardening (explicit
service-role grants, length bounds, per-user row caps, anonymous-session guard,
schema-wide privilege tests), Stripe test/live mode separation
(`STRIPE_EXPECTED_MODE`, `livemode` on stored billing rows), a maintenance cron
that settles interrupted AI runs and pending refunds across users
(`CRON_SECRET`), ops views, redacted structured logging with a `config.status`
startup line, security headers/CSP, a pull-request CI workflow, a rewritten
`.env.example` and the production checklist (`docs/PRODUCTION_CHECKLIST.md`).
A final security review was done and its fixes landed: email confirmation
never leaves the browser signed in (users sign in after confirming), sign-up
answers Supabase's email-send limit exactly like a sent confirmation, AI output
strings must be storable (schemas v2) and results the database refuses count
toward the failure budget, story snapshots are size-checked before saving, and
refusals that started nothing record no analytics (a cutover against M8 data),
with a per-user daily cap on stored events. The review added two
product-owner decisions: analytics retention and an optional cleanup of
unconfirmed users (checklist §11). Nothing has been deployed. Live Stripe mode, production email (SMTP) and
database backups/PITR are not verified: backups depend on the Supabase plan and
must be checked in the Supabase dashboard. The 15-minute cron schedule needs a
Vercel plan that allows it (product-owner decision).

Specification:

`docs/milestones/M9-production.md`

Purpose:

Prepare the application for production deployment.

Areas:

* production environment
* Supabase
* migrations
* RLS audit
* authentication audit
* Stripe production readiness
* AI provider readiness
* rate limiting
* abuse prevention
* observability
* deployment configuration
* recovery documentation

Production deployment itself requires explicit Product Owner authorization.

### M9 completion pass

What a re-verification of M9 after the M5–M7 finishing pass found, and how
it was closed. Every code fix has a regression test shown to fail without
it. Still nothing is deployed, and live Stripe, SMTP, backups and CI remain
unverified or inactive. Details in README.md and
`docs/PRODUCTION_CHECKLIST.md`.

Closed:

* auth: sign-up shows only address-independent errors (allow-list; the rest
  answer like a sent confirmation); the reset budget counts per client +
  email; per-client budgets for auth email links and for refreshing an
  expiring session cookie, counted before Supabase is asked; malformed
  session cookies count as signed out without Supabase; every session check
  (proxy, `getAuthContext()`) is bounded by 3.5 s, and an unverified request
  is marked for the code behind the proxy instead of having its cookies
  touched; every protected route passes through the proxy whatever its last
  segment (matcher test); the reset page itself offers only a new password
  or "Cancel and sign out" (the recovery session is still a full session —
  accepted limitation below)
* billing/config: `STRIPE_EXPECTED_MODE` defaults from `VERCEL_ENV` when
  unset (an explicit override warns); `EXPECT_BILLING_LIVE=true` needs a live
  key; `EXPECT_BILLING_LIVE` / `REQUIRE_PUBLIC_APP_URL` parsed strictly;
  `NEXT_PUBLIC_APP_URL` must be exactly a canonical public origin; Stripe
  error messages kept out of webhook logs and `error_message`; integration
  tests for webhook redelivery after a failed completion and for the billing
  functions' and columns' privileges
* AI/logging: the per-attempt timeout covers the response body (`TIMEOUT`);
  run and user ids on generation logs, provider diagnostics on the failed
  line; refused rows never logged from database errors; failure-budget codes
  pinned by tests
* guards: tests for the server-only boundary, the service-role allow-list
  and the Node/PostgreSQL versions (lockfile engines `24.x`); a PostgreSQL
  major warning in `scripts/test-db.sh`; SQL self-check of the harness's
  default privileges, a read allow-list for `authenticated`, exact index
  definitions; the new-story request id no longer depends on the button
* docs: deploy ordering, migration naming and remote-reset warnings; the
  restore runbook for Stripe customer mappings; alerts for refresh 429s,
  auth timeouts, override and duplicate-subscription events; sizing guidance

Accepted limitations (checklist §11): brief edits during an outline run; an
Analyzer resubmit after a reload is a new paid run; project creation isn't
idempotent; the failed-attempts bound shares the version-limit message;
provider-side enum/length constraints are hints only; an unverified session
is signed out only in this browser; no automatic re-link of Stripe customers
after a restore; the recovery session is still a full session (only the UI
exit was removed).

Product Owner decisions (checklist §4, §11): `TIMEOUT` counting until
throughput is measured on staging; the per-account failure-budget residual;
anonymous visit counts as an upper bound; story deletion; confining recovery
sessions / secure password change; plus the earlier M9 decisions.

---

## M10 — Launch / Growth Infrastructure

Status: NOT STARTED

Specification:

`docs/milestones/M10-launch-growth.md`

Purpose:

Prepare the product for public launch.

Areas:

* public user journey
* landing page
* pricing presentation
* analytics funnel
* SEO launch readiness
* sharing infrastructure
* feedback
* operational visibility
* final security review
* launch checklist

This milestone prepares launch infrastructure but does not assume or guarantee business outcomes.

---

## M11 — AI Media Production, Phase 1

Status: IN PROGRESS — authorized by the Product Owner on 2026-10-10, Phase 1
only, ahead of M10. Built with fake providers and local simulators and pushed
to `origin/dev`: P1.0a docs and P1.1 job engine (5e84c1e), P1.2 character
references (b72e2e5), P1.3 shots and clips (889db71), P1.4 overview, retention
(off) and hardening (215c2d5). Not complete: the paid provider spike / real
acceptance (P1.0 paid spike, `docs/milestones/M11-paid-acceptance-runbook.md`)
is NOT authorized yet and needs the PO's separate approval. Kling is not enabled
for users until its commercial-use terms are confirmed in writing.

Specification:

`docs/milestones/M11-media-phase-1.md` (decisions:
`docs/milestones/M11-decision-record.md`)

Purpose:

Character reference images and real image-to-video clips from an exact episode
script version, with persistent background jobs, exactly-once refunds through
the existing credit ledger, and private media.

Scope override: for character references and image-to-video only, this
overrides `PROJECT_SPEC.md` §49. TTS, subtitles, music, editing and assembly
stay out (M12 — not authorized).

---

# Dependency Graph

The intended dependency chain is:

M1
↓
M2
↓
M3
↓
M4
↓
M5
↓
M6
↓
M7
↓
M8
↓
M9
↓
M11 Phase 1 (authorized ahead of M10, 2026-10-10)
↓
M10

Later milestones may read future specifications for architectural context, but should not implement future milestone functionality prematurely.

---

# Milestone Completion Rule

A milestone is considered complete only after:

1. Required functionality is implemented.
2. Existing functionality remains intact.
3. Relevant tests pass.
4. Security/RLS review passes where applicable.
5. Lint passes.
6. Typecheck passes.
7. Production build passes.
8. Git diff has been reviewed.
9. Changes are committed.
10. Changes are pushed to `origin/dev`.

The next milestone may begin only after these conditions are satisfied.

---

# Product Architecture Principles

The following principles apply throughout the roadmap:

### Authentication

Authenticated user identity comes from the server-side session.

Never trust a client-provided user ID.

### Database

User-owned data must be protected by RLS.

Use existing database access conventions.

### Credits

All credit mutations go through:

`lib/credits/service.ts`

AI features must never directly modify credit tables.

### Billing

Stripe is authoritative for external billing state.

Stripe webhook processing is authoritative for subscription/payment events.

Billing logic must not directly mutate credits.

Credit grants must use the existing Credit Service.

### AI

AI providers are server-side integrations.

Clients must not choose arbitrary:

* models
* token limits
* costs
* provider credentials

AI output must be validated before persistence.

### Idempotency

Retryable operations must have stable references.

This includes:

* credit operations
* Stripe webhooks
* AI generation jobs
* long-running production operations

### Security

Never expose:

* service-role keys
* Stripe secret keys
* webhook secrets
* AI provider secrets

to the browser.

---

# Scope Discipline

Each milestone should implement the smallest production-safe scope necessary to satisfy its specification.

Do not implement future milestone functionality early merely because it is technically possible.

Do not add unrelated dependencies or infrastructure without a clear requirement.

When a future requirement affects architecture, it may be considered during design, but implementation should remain within the current milestone.

---

# Current Execution

Claude Code should determine the actual current milestone by inspecting:

* repository state
* git history
* existing implementation
* tests
* database migrations
* milestone status

Do not assume that a milestone is complete solely because this roadmap says `COMPLETE`.

The repository is the source of truth for implementation state.
