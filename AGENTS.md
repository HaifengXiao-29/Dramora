<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project conventions

- Product spec and milestone plan: `PROJECT_SPEC.md`. Implement one milestone at a time.
- Node 24 (`.nvmrc`); Supabase libraries need Node >= 22.
- Next.js 16: request interception lives in `proxy.ts` (not `middleware.ts`); `cookies()`, `params` and `searchParams` are async.
- Query tables only through `lib/db/*` (server-only, user's RLS client) or the service-role modules `lib/credits/*`, `lib/billing/*`, `lib/analyzer/repository.ts`, `lib/stories/repository.ts`, `lib/episodes/repository.ts`, `lib/analytics/index.ts`, `lib/rate-limit/*` and `lib/ops/maintenance.ts`. The service-role client (`createAdminClient()`, `lib/supabase/admin.ts`, server-only) is created only by those modules, the three AI services, `lib/ai/quota.ts` and the Stripe webhook route, which hand it to the repositories. Take ownership from the session, never from input. RLS is the final authority.
- Validate every server action input with Zod (`lib/validation/*`). Show users only messages from `lib/errors.ts`, `lib/auth/errors.ts`, `lib/auth/password-errors.ts`, `lib/credits/errors.ts`, `lib/billing/errors.ts`, `lib/analyzer/errors.ts`, `lib/stories/errors.ts` or `lib/episodes/errors.ts`.
- Schema changes go in a new file under `supabase/migrations/`, then `npm run db:types:local` (types/database.ts is generated — never hand-edit). Add RLS tests to `scripts/db/rls-test.sql` (credits: `scripts/db/credits-test.sql`; analyses: `scripts/db/analyzer-test.sql`; stories: `scripts/db/stories-test.sql`; episodes: `scripts/db/episodes-test.sql`). A new suite goes in `scripts/db/<area>-test.sql` (concurrency: `scripts/db/*.sh`) and must be wired into `scripts/test-db.sh` as a required `run_suite` (`tests/db-test-script.test.ts` enforces it). `scripts/db/privileges-test.sql` checks every object: new tables need RLS, explicit `service_role` grants and, when `authenticated` can reach them, the restrictive anonymous-session guard.
- Next.js memoizes identical GET fetches within one render: a Supabase read after a write in the same request must opt out (`.abortSignal(new AbortController().signal)`), see `lib/db/credits.ts`.
- Product name/copy only via `lib/config/brand.ts`; navigation only via `lib/config/navigation.ts`; plans via `lib/config/plans.ts`.
- User feedback: `toast` from `sonner` for in-place actions; `withNotice()` + FlashToast after redirects. Never build buttons for unreleased features that appear to work — disable them or link to the placeholder page.
- Credits: mutate only via `lib/credits/service.ts` (server-only) → the credit DB functions. Never update `credit_balances` or insert/delete `credit_transactions` directly (triggers reject it), and never expose a client path that grants credits or lets a user choose an amount or user id.
- Every credit change is a ledger entry; deductions are atomic in the database; balances can never go negative. Pass a stable `referenceId` (job id, Stripe event id, admin action id) for anything retryable. Credit amounts and costs come from `lib/config/credits.ts`.
- Stripe: the browser sends only a plan key or portal intent. Never accept price IDs, amounts, credit amounts, currencies or Stripe customer IDs from clients; map plan ↔ price ↔ credits only through `lib/billing/plans.ts`. Never trust Stripe metadata for credits.
- Stripe webhooks are authoritative. Never grant credits from Checkout success pages or redirects. Webhook processing must stay idempotent (event claim + idempotent effects); grant credits only via the credit service with deterministic references (`lib/billing/credit-policy.ts`).
- Stripe calls go through `BillingGateway` (`lib/billing/stripe.ts` is the only `stripe` import). Never expose `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` (server-only modules) and never let users write billing tables.
- Plan changes happen in the billing service (upgrade now via pending update, downgrade at period end via subscription schedule), never in the Billing Portal: never enable portal plan switching or immediate/prorated cancellation — refunded downgrades would let users farm upgrade credits. Upgrade credits must stay prorated like the charge.
- Every user-triggered operation that calls Stripe must start its per-user operation first (`begin()` / `runExclusive()` in the billing service); operations that change Stripe state run under the lease lock and decide only on a fresh Stripe read with no pending update.
- Stripe mode guard — never relax it: `STRIPE_EXPECTED_MODE` pins each deployment's mode (a key of the other mode turns billing off and webhooks answer 503); stored customers and subscriptions carry `livemode` and only rows of the current mode count (`isCurrentStripeMode`, the repository's mode filters); webhook events of the other mode are ignored; a live customer mapping is never replaced from test mode (`save_stripe_customer`).
- AI: application code depends only on the `AIProvider` interface (`lib/ai/provider.ts`, obtained via `getAIProvider()`); the provider SDK (`@anthropic-ai/sdk`) is imported only in `lib/ai/anthropic.ts`, and `ANTHROPIC_API_KEY`/AI config is read only in `lib/ai/config.ts` (server-only).
- AI output is untrusted: validate it with its Zod schema (`lib/ai/schemas/*`) before persisting or rendering it; malformed output is never stored as a success. Bound every string/list in the schema, and build every output string with `text()`/`optionalText()` from `lib/ai/schemas/text.ts` (rejects U+0000 and lone surrogates, which Postgres can't store → `INVALID_OUTPUT`). Check anything else the database would refuse during validation too (e.g. `STORY_CONTENT_MAX_BYTES`).
- Prompts live in `lib/ai/prompts/*` (never in UI or route code) and fence user-supplied text as data. Prompt and schema versions live in `lib/ai/operations.ts` — bump them whenever a prompt or schema changes; they are stored with every result.
- AI model, token limits, timeouts, retries and costs come only from server config (`lib/ai/config.ts`, `lib/ai/operations.ts`, `lib/config/credits.ts`). Never let a client pick the model, provider, tokens, cost, amount or user id.
- Every paid AI operation: claim the request idempotently (client `requestId`, unique per user) → deduct via the credit service with a stable reference (e.g. `analysis:{id}`, `story:{version id}`, `episode:{version id}`) → generate → validate → save; on any failure first record it with a guarded `processing → failed` transition, then refund with the same reference (never refund a run that completed). Retries and the time budget belong to the service (adapters make no retries; the budget stays below the route's `maxDuration`). Build every paid AI operation from the shared blocks in `lib/ai/paid-operation.ts` — `generateValidated` (bounded retry inside the time budget, then validation) and `createSettlement` (guarded fail → refund → mark refunded) — rather than a hand-rolled copy. Repositories report failed writes through `repositoryError()` (content rejections — `CONTENT_REJECTION_CODES` — become `ContentRejectedError`), and a validated result that wasn't saved is settled with `settleSaveFailure`, which counts it toward the failure budget only for a content rejection (never for an outage or a no-row save). Interrupted runs must be recoverable (see `settleUnfinished()` in `lib/analyzer/service.ts`, `lib/stories/service.ts` and `lib/episodes/service.ts`). Tests use `tests/support/fake-ai.ts`, never a real API key.
- Every new paid AI run also passes the shared per-user quota (`createAIQuota` in `lib/ai/paid-operation.ts`; production instance `getAIQuota()` in `lib/ai/quota.ts`): `admit()` after the replay lookup and before claiming (runs in flight across all tools, the daily failure budget, hourly attempts), `confirm()` right after the claim (over the limit → undo the claim), and `createSettlement` gets the quota so counted failures use the budget. A refused run is never claimed or charged; replays are never refused. Messages come from `lib/ai/quota-messages.ts`.
- Maintenance sweep: `GET /api/cron/maintenance` (Vercel Cron, `vercel.json`; only `Authorization: Bearer <CRON_SECRET>`, 503 without a valid secret) runs `lib/ops/maintenance.ts`, which prunes rate-limit counters, then finds users with unsettled runs across all paid tools (`ops_unsettled_users`) and calls each tool's own `settleUnfinished(userId)`. It never touches runs or the ledger directly; keep every step idempotent, and add a new paid tool to `ops_unsettled_users` and the sweep.
- Paid AI operations (and free edits) that change an existing versioned result take the base version id the page showed and refuse — before claiming or charging anything — when the current version has changed (stale page, e.g. another tab); allow one running change per story/episode (partial unique index), and never let users restore a version while a change runs.
- A paid run whose size or cost follows stored brief fields also takes the values the page showed and refuses on a mismatch before claiming or charging (and again right after the claim, undoing it): the outline's `shownEpisodeCount` (required in `GenerateStoryRequest`) → `BRIEF_CHANGED`. Users are charged only the cost the page showed.
- Regenerating part of a result merges the model's answer into the stored base on the server and validates the whole result again. A dialogue rewrite takes only lines keyed by index and replaces only their words and delivery (`parseDialogueInScript` / `mergeDialogue`, `lib/ai/schemas/episode.ts`) — never trust the model to keep speakers, action, staging or directions.
- A page's "not enough credits" copy (balance below the shown cost) ends only with `CreditTopUpHint` (`components/credits/credit-top-up-hint.tsx`) fed by `getCreditTopUpPath()` (`lib/billing/credit-path.server.ts`), computed on the server and passed down as a prop — never decided in the browser, never a hand-written link to a plan that can't be bought.
- Analytics: record product events only through `track()` from `lib/analytics` (server-only), with names and properties from the catalog in `lib/analytics/events.ts` — add new events there, never ad-hoc names. Properties are typed enums, booleans or integers only: never emails, names, titles, premises, scripts or other user text, IPs, user agents or cookies. Take `userId` from the session or a verified webhook; don't record idempotent replays (`outcome.replayed`, credit `applied: false`, already-processed webhooks) or refusals that started nothing (the `PRE_CLAIM` / `GENERATE_PRE_CLAIM` lists in the tools' `actions.ts`; `INSUFFICIENT_CREDITS` is still recorded). Stored rows are capped per user per day (`RATE_LIMITS.analyticsEvents`) except `UNCAPPED_EVENTS` (`lib/analytics/index.ts`: only events that can't loop). `track()` never throws and runs after the response; tests mock `@/lib/analytics`.
- Anonymous traffic is only counted per published public page (`lib/analytics/pages.ts` is the exact server-side list; `lib/analytics/paths.ts` the browser pre-filter; via `POST /api/analytics`, cookieless; GPC/DNT respected). Analytics tables, `analytics_funnel` and `increment_analytics_count` are service-role only (SQL tests: `scripts/db/analytics-test.sql`). No third-party analytics or error-monitoring provider without product-owner approval — it would plug in as a sink in `lib/analytics/index.ts` and/or in `instrumentation.ts`.
- Rate limits: numbers only in `lib/config/rate-limits.ts`, enforced on the server through `lib/rate-limit` (server-only, `rate_limit_counters` via service-role functions). Subjects are user ids (`userSubject`) or salted hashes (`hashSubject`) — never raw IPs or emails. The limiter fails open with a `rate_limit.unavailable` log, so credits and the one-run rules must still bound cost. Auth throttles (`lib/auth/throttle.ts`) are consumed before Supabase Auth is called.
- Logging: server code logs only through `logger` (`lib/logger.ts`; one JSON line per `<area>.<event>`; errors go in `context.error`, which is reduced to safe fields), never `console.*`. Pass ids, codes, counts and enums — never secrets, tokens, passwords, emails, prompts, user text or raw Anthropic/Stripe error bodies.
- Errors: `instrumentation.ts` logs one redacted `request.error` line (emails and key-like secrets redacted, message truncated); Next.js also prints the full error to stderr, so runtime logs are sensitive. Error pages show users only the digest, never messages or stacks. `register()` logs `config.status` (`lib/ops/config-status.ts`): booleans and modes only, never values.
- Environment: document every variable the code reads in `.env.example` with placeholders only (`tests/ops-env-example.test.ts`). Server-only secrets are read only in server-only modules and never get a `NEXT_PUBLIC_` name.
- Security headers and the CSP live in `next.config.ts` (`tests/security-headers.test.ts`): adding a third-party origin (script, connection, or a form target such as a custom Stripe Checkout domain) means updating the CSP there. The browser Supabase client stays unused (the CSP doesn't allow the Supabase origin).
- SEO: public pages' metadata, the shared defaults (`socialCards()`, auth-page robots) and JSON-LD come from `lib/seo.ts`; private pages set only a title and their layouts set `noindex`. Indexable pages are exactly `PUBLIC_ROUTES` (feeds the sitemap); every other page must be `noindex` (tests enforce it). Public tool pages come from `lib/content/tools.ts`, with names, costs and limits computed from `lib/config/*` (example quantities such as "ten episodes" are fixed; the tool count is pinned by a test) — no ratings/reviews in structured data.
- Auth: password reset goes through `/forgot-password` (never reveal whether an account exists) → `/auth/callback?code=…&next=/reset-password` (PKCE only; fixed on the server) → `/reset-password`, which requires the recovery marker cookie (`lib/auth/recovery.ts`, set only for a real recovery exchange). The marker is a UX guard, not a server-side control (Supabase's `secure_password_change` is off — changing it is the product owner's call). Token-hash links are accepted only as `type=signup` confirmations (GoTrue's `email` type also accepts recovery/magic-link hashes) and never while the browser is signed in. A confirmation (code or token hash) never leaves the browser signed in: `/auth/callback` signs that session out (`scope: "local"`, cookie fallback `lib/auth/session-cookies.ts`) and redirects to `/login?next=…&notice=email-confirmed`; only a real recovery exchange to `/reset-password` keeps its session (GoTrue keeps the first registrant's password for an unconfirmed address, so confirming must not hand over that account). Sign-up answers `over_email_send_rate_limit` exactly like a sent confirmation (no enumeration). Redirect targets are same-origin paths only (`safeRedirectPath`).
- Before finishing: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:db`, `npm run build` (and `npm run test:integration` when the local stack is running).

# Autonomous Milestone Execution

Claude Code is the implementation agent for this project.

The user is the Product Owner.

`PROJECT_SPEC.md` and the milestone specifications are the source of truth for product requirements. Existing code and database state are the source of truth for what has already been implemented.

## Milestone execution

Implement milestones sequentially.

Before starting a milestone:

1. Inspect the current repository state.
2. Inspect git status and current branch.
3. Read the relevant section of `PROJECT_SPEC.md`.
4. Read the current milestone specification.
5. Inspect existing implementations before creating new abstractions.

A future milestone may be read for architectural context, but do not implement future milestone functionality prematurely.

## Completion gate

A milestone is complete only after:

* implementation is complete
* relevant unit tests pass
* relevant integration/database tests pass
* RLS/security checks pass where applicable
* adversarial review has been performed
* confirmed security issues have been fixed
* `npm run lint` passes
* `npm run typecheck` passes
* `npm test` passes
* `npm run test:db` passes
* `npm run build` passes
* the git diff has been reviewed
* no secrets or temporary files are committed

When applicable, also run:

`npm run test:integration`

Do not weaken or delete tests simply to make them pass.

## Autonomous progression

When a milestone passes all completion gates:

1. Update the milestone status in the project documentation if applicable.
2. Create a focused git commit.
3. Push to `origin/dev`.
4. Read the next milestone specification.
5. Inspect the current implementation.
6. Begin the next milestone.

Do not stop merely because a milestone has completed.

Continue autonomously until:

* all authorized milestones are complete, or
* a defined Stop Condition is reached.

## Stop conditions

Stop and report to the Product Owner if:

* a major product requirement is ambiguous
* a destructive database migration is required
* production credentials are required but unavailable
* an external service would cause unexpected paid usage
* a security issue cannot be safely resolved
* two requirements materially conflict
* a major architectural rewrite is required
* an irreversible decision about user data or billing is required

For ordinary implementation details, use reasonable engineering judgment and continue.

## Safety and architecture

Do not remove existing functionality to simplify a milestone.

Do not introduce a competing architecture when an existing project abstraction already provides the required capability.

Do not invent major product features outside the current milestone.

Never bypass the existing authentication, RLS, credits, billing, validation, or server/client boundaries.

Before introducing a new abstraction, search the repository for an existing equivalent.

## Git

Never modify `main` directly.

Work on the development branch and push completed milestones to:

`origin/dev`

Do not rewrite unrelated history.

## Final report

At the end of each milestone, report:

* implemented functionality
* important files changed
* database/migration changes
* tests executed
* security findings and fixes
* known limitations
* git commit
* next milestone
