<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project conventions

- Product spec and milestone plan: `PROJECT_SPEC.md`. Implement one milestone at a time.
- Node 24 (`.nvmrc`); Supabase libraries need Node >= 22.
- Next.js 16: request interception lives in `proxy.ts` (not `middleware.ts`); `cookies()`, `params` and `searchParams` are async.
- Query tables only through `lib/db/*` (server-only, user's RLS client) or the service-role modules `lib/credits/*`, `lib/billing/*`, `lib/analyzer/repository.ts`, `lib/stories/repository.ts`, `lib/episodes/repository.ts`, `lib/analytics/index.ts`, `lib/rate-limit/*`, `lib/ops/maintenance.ts` and, for media, `lib/media/repository.ts` (tables) and `lib/media/storage.ts` (Storage). The service-role client (`createAdminClient()`, `lib/supabase/admin.ts`, server-only) is created only by those modules, the three AI services, the media service (`lib/media/service.ts`), `lib/ai/quota.ts` and the Stripe webhook route, which hand it to the repositories (`tests/admin-client-imports.test.ts` pins these importers and who may import `lib/env.server.ts` or read `SUPABASE_SERVICE_ROLE_KEY` — change it together with this list). Take ownership from the session, never from input. RLS is the final authority.
- Validate every server action input with Zod (`lib/validation/*`). Show users only messages from `lib/errors.ts`, `lib/auth/errors.ts`, `lib/auth/password-errors.ts`, `lib/credits/errors.ts`, `lib/billing/errors.ts`, `lib/analyzer/errors.ts`, `lib/stories/errors.ts`, `lib/episodes/errors.ts` or `lib/media/errors.ts` (media failures through `describeMediaFailure()`).
- Schema changes go in a new file under `supabase/migrations/`, then `npm run db:types:local` (types/database.ts is generated — never hand-edit). Add RLS tests to `scripts/db/rls-test.sql` (credits: `scripts/db/credits-test.sql`; analyses: `scripts/db/analyzer-test.sql`; stories: `scripts/db/stories-test.sql`; episodes: `scripts/db/episodes-test.sql`; media: `scripts/db/media-test.sql`, concurrency `scripts/db/media-concurrency.sh`). A new suite goes in `scripts/db/<area>-test.sql` (concurrency: `scripts/db/*.sh`) and must be wired into `scripts/test-db.sh` as a required `run_suite` (`tests/db-test-script.test.ts` enforces it). `scripts/db/privileges-test.sql` checks every object: new tables need RLS, explicit `service_role` grants and, when `authenticated` can reach them, the restrictive anonymous-session guard; a column `authenticated` may read goes in its read allow-list (otherwise revoke it); keep `scripts/db/auth-stub.sql`'s default-privilege lines (self-checked). A new migration sorts after the newest existing one and is never dated ahead of its commit; it reaches staging and production before the code that needs it is merged, and stays compatible with the deployed code (expand, then contract). Never `supabase db reset --linked` / `migration down --linked` against production.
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
- Stripe mode guard — never relax it: `STRIPE_EXPECTED_MODE` pins each deployment's mode (a key of the other mode turns billing off and webhooks answer 503); stored customers and subscriptions carry `livemode` and only rows of the current mode count (`isCurrentStripeMode`, the repository's mode filters); webhook events of the other mode are ignored; a live customer mapping is never replaced from test mode (`save_stripe_customer`). Unset on Vercel, the expected mode follows `VERCEL_ENV` (production → live, otherwise test; no check off Vercel); an explicit value wins but logs `billing.expected_mode_override`; `EXPECT_BILLING_LIVE=true` also requires a live key.
- AI: application code depends only on the `AIProvider` interface (`lib/ai/provider.ts`, obtained via `getAIProvider()`); the provider SDK (`@anthropic-ai/sdk`) is imported only in `lib/ai/anthropic.ts`, and `ANTHROPIC_API_KEY`/AI config is read only in `lib/ai/config.ts` (server-only). The adapter bounds each attempt as a whole, response body included (`withAttemptDeadline`): past `timeoutMs` the call is aborted and fails as `TIMEOUT`.
- AI output is untrusted: validate it with its Zod schema (`lib/ai/schemas/*`) before persisting or rendering it; malformed output is never stored as a success. Bound every string/list in the schema, and build every output string with `text()`/`optionalText()` from `lib/ai/schemas/text.ts` (rejects U+0000 and lone surrogates, which Postgres can't store → `INVALID_OUTPUT`). Check anything else the database would refuse during validation too (e.g. `STORY_CONTENT_MAX_BYTES`).
- Prompts live in `lib/ai/prompts/*` (never in UI or route code) and fence user-supplied text as data. Prompt and schema versions live in `lib/ai/operations.ts` — bump them whenever a prompt or schema changes; they are stored with every result.
- AI model, token limits, timeouts, retries and costs come only from server config (`lib/ai/config.ts`, `lib/ai/operations.ts`, `lib/config/credits.ts`). Never let a client pick the model, provider, tokens, cost, amount or user id.
- Every paid AI operation: claim the request idempotently (client `requestId`, unique per user) → deduct via the credit service with a stable reference (e.g. `analysis:{id}`, `story:{version id}`, `episode:{version id}`) → generate → validate → save; on any failure first record it with a guarded `processing → failed` transition, then refund with the same reference (never refund a run that completed). Retries and the time budget belong to the service (adapters make no retries; the budget stays below the route's `maxDuration`). Build every paid AI operation from the shared blocks in `lib/ai/paid-operation.ts` — `generateValidated` (bounded retry inside the time budget, then validation) and `createSettlement` (guarded fail → refund → mark refunded) — rather than a hand-rolled copy; pass `generateValidated` the run's `logContext` (run id + `userId`) and the settlement the error's `details`. Repositories report failed writes through `repositoryError()` (content rejections — `CONTENT_REJECTION_CODES` — become `ContentRejectedError`), and a validated result that wasn't saved is settled with `settleSaveFailure`, which counts it toward the failure budget only for a content rejection (never for an outage or a no-row save). Interrupted runs must be recoverable (see `settleUnfinished()` in `lib/analyzer/service.ts`, `lib/stories/service.ts` and `lib/episodes/service.ts`). Tests use `tests/support/fake-ai.ts`, never a real API key.
- Every new paid AI run also passes the shared per-user quota (`createAIQuota` in `lib/ai/paid-operation.ts`; production instance `getAIQuota()` in `lib/ai/quota.ts`): `admit()` after the replay lookup and before claiming (runs in flight across all tools, the daily failure budget, hourly attempts), `confirm()` right after the claim (over the limit → undo the claim), and `createSettlement` gets the quota so counted failures use the budget. A refused run is never claimed or charged; replays are never refused. Messages come from `lib/ai/quota-messages.ts`.
- Media (M11; `docs/milestones/M11-media-phase-1.md`, decisions D-1…D-13 in `docs/milestones/M11-decision-record.md`): application code depends only on `ImageProvider` / `VideoProvider` (`lib/media/providers/types.ts`). Vendor request formats, auth, polling and error mapping live only in one adapter file per vendor under `lib/media/providers/*`, and media keys, spending caps and provider wiring are read only in `lib/media/config.ts` (server-only). Fakes live only in `tests/support/fake-media.ts`: no environment variable can select one. `getMediaProviders()` wires the local image simulator (below) when its gate passes, else the Gemini image adapter when `GEMINI_API_KEY` is set and plausible, else no image provider; no video adapter yet (P1.3). Never enable Kling for real users before its commercial-use terms are confirmed in writing, and never make a paid provider call outside a PO-approved manual test: tests drive adapters with a fake `fetch` and dummy keys, and no real Gemini call has been made.
- Local image simulator (`lib/media/providers/simulated-image.ts`; PO amendment of D-1, 2026-10-11) — the one provider that is neither a vendor adapter nor a test fake. `getMediaProviders()` wires it only when ALL hold: `MEDIA_DEV_SIMULATED` is "true" (trimmed, case-insensitive), `process.env.NODE_ENV === "development"` (read literally, so every `next build` bundle excludes it), `VERCEL_ENV` is unset or empty, and `NEXT_PUBLIC_SUPABASE_URL` is loopback (127.0.0.1 / localhost / [::1]). A flag it can't honour — the gate fails (`simulated_outside_dev`, e.g. `next start` locally) or a value other than `true` / `false` (`invalid_simulated_flag`) — wires no image provider at all (fail closed: asking for the simulator never falls through to paid Gemini calls) and logs `media.config_invalid` (error) once. It wins over `GEMINI_API_KEY` (`config.status` `media.imageProvider: "simulated"`), never touches the network, draws images marked SIMULATED, and the page shows its "Simulated images" banner (decided on the server from `getAvailability().imageProvider`). Never relax that gate, reuse it for another provider or set `MEDIA_DEV_SIMULATED` in a deployment.
- Gemini image adapter (`lib/media/providers/gemini.ts`, `gemini-nano-banana-2.1`; facts in `docs/milestones/M11-decision-record.md` §3, documented only until the PO-approved paid test): the Interactions API (`POST {baseUrl}/v1beta/interactions`; base URL, thinking level and estimate allowances in `GEMINI_IMAGE_CONFIG`, `lib/media/config.ts`), one call per job and no retries in the adapter (the worker owns retries and the call timeout). The key goes only in the `x-goog-api-key` header, never in a URL; every request body comes from `buildGeminiInteractionBody()` with `store: false` and nothing else (no tools, safety settings, previous interaction, background, streaming, token limit or sampling parameters — `tests/media-gemini.test.ts` pins the exact body); `redirect: "error"`; the response is read with a byte cap, the image must be strict base64 and the worker validates the file. Never put response text (error messages, text blocks, thought summaries) in an error, a log or the database — only the HTTP status, normalized codes, the interaction id and token counts.
- Media is invite-only: the server-only `media_access` table (RLS on, no policies, no `anon` / `authenticated` grants; operators grant and revoke access with SQL) is read only by the media service. Every service method that creates, changes or starts anything (profiles, approvals, shots, jobs) passes `requireMedia()` — configuration first (`MEDIA_UNAVAILABLE`), then access (`NO_MEDIA_ACCESS`; a failed lookup counts as no access). The one exception: `startJob` answers a request id that already has a job (a replay) before the gate — replays are never refused, and a retried charged start must never be told it wasn't charged. `cancelJob`, `settleUnfinished` and `getOwnedAsset` are never gated, but the story page asks `getAvailability()` (never throws) and renders nothing about media while it is unavailable (no teaser, no disabled button) — so without access, or with media off, the user has no media UI at all: refunds (worker, sweep) and the asset route by direct URL keep working, a revoked user's jobs keep running, and with media off queued jobs wait, charged (operator refund: `docs/PRODUCTION_CHECKLIST.md`, media kill switch). Never document a UI recourse that doesn't exist.
- Character profiles carry `profile_revision` (bumped by every save). `saveCharacterProfile` is a compare-and-swap on the revision the page showed (0 = the page showed no profile), and a character reference takes that revision (`shownRevision`, required) and needs a non-empty appearance: refused before claiming or charging (`PROFILE_CHANGED` / `APPEARANCE_REQUIRED`) and checked again right after the claim (undoing it), like `BRIEF_CHANGED`. Saving a profile never clears the approved reference. `approveReference` takes only a ready `character_reference` image of that character that the user owns (`REFERENCE_NOT_APPROVABLE`); the `media_characters_guard` trigger enforces the same, and its `media_asset_pointer` hint maps to that code.
- Media server actions (`lib/media/actions.ts`): session → Zod → media service (the user comes from the session; access, ownership, cost and limits are the service's). After a non-replayed start they kick the worker with `after()` (the cron's budget and deadline less the time the request took; never throwing into the response) — otherwise a job waits for the next cron tick, and locally, where no cron runs, for the next start or a manual `GET /api/cron/media`.
- One media job = one provider task = one credit charge, referenced `media_job:{jobId}` (`deductCredits` type `generation`, metadata `media_job_id` + `operation`), charged before the job becomes runnable (`claimed → queued`); a voluntary regeneration is a new job. Refund at most once through `createSettlement` (`lib/media/settlement.ts`, guarded fail → refund → `credits_refunded`) with the same reference, and never for a job whose provider task may still be running (except EXPIRED at the end of the reconciliation horizon). Media credit amounts live only in `MEDIA_CREDIT_COSTS` / `mediaJobCost()` in `lib/config/credits.ts` (provisional until the PO confirms) — never in `CREDIT_COSTS`; every tunable media timing (the job engine, its provider and storage call timeouts, the media routes' timeouts) only in `MEDIA_TIMINGS` (`lib/media/config.ts`; protocol constants such as the Standard Webhooks ± 5 min window stay with their protocol code). Media prompts live in `lib/ai/prompts/media.ts` with their own version, `MEDIA_PROMPT_VERSION` there (not `lib/ai/operations.ts`): bump it whenever a media prompt changes — it is stored in every job's frozen `input`. Every image call may be billed: the spend reservation counts each one, and a job can be cancelled only before anything was sent (for an image job: attempts = 0; guarded in the write too).
- Unknown provider outcomes (an ambiguous or timed-out submit, a worker that died after sending, a deadline passed) are reconciled by job id (`findByJobId`, our job id is the provider's external task id) before anything else: adopt the task when it exists; resubmit — with the same job id — only after two lookups `reconcileLookupGapMs` apart found nothing. Never a blind resubmit, and a job with a provider task id is never queued again (the guard trigger refuses it). Once a clip's submit was sent with an unknown outcome (`submitted_at` set), only the provider's answer or the reconciliation horizon (EXPIRED) settles it — never the submit-attempt cap or a provider that isn't wired in any more; a resubmit refused as a duplicate means the task exists (no more submits, only lookups). A late result is delivered free only for EXPIRED, only on a verified callback. A running image job whose worker died is failed as INTERRUPTED and refunded, never called again; a job that ends refunded keeps no result (the database marks one stored meanwhile deleted). A tick starts a job only if its worst case (`jobWorstCaseMs`) ends before `workerDeadlineMs`, below the routes' `maxDuration`; give every new provider or storage call a timeout and add it there.
- The media worker (`lib/media/worker.ts`; `GET /api/cron/media` every minute, plus `after()` kicks) leases jobs with `media_claim_jobs` (FOR UPDATE SKIP LOCKED, shared provider concurrency slots) and guards every write by status AND `lease_owner`; it takes the user id from the job row, never from a request or callback. Provider results are fetched only over https from the provider's allow-listed hosts (no redirect off the list, streamed byte cap) and validated (`lib/media/validate.ts`: signature, type, size, 9:16 dimensions, MP4 duration ± 1 s and audio track) before they are written to a fresh path. A verified callback (`POST /api/media/callback/[provider]`, outside the proxy, Standard Webhooks signature over the raw body) only wakes its job — its body never decides a status, URL or cost; provider names are lower-case slugs and the accepted set comes from the configuration.
- Media spending caps fail closed: `media_reserve_spend` reserves the estimated provider cost (micro-USD, per user and global, per UTC day and month) before the charge, and the service refuses — undoing the claim, charging nothing — on false or on any error; a missing or invalid cap turns media off (`getMediaConfig()`). Record the actual cost with `media_finalize_spend` (or release a job that never reached a provider). The limiter can't enforce spend (it fails open).
- Media quota: a separate instance of the shared `createAIQuota` (`lib/media/quota.ts`, `getMediaQuota()`; `mediaInFlight` / `mediaAttempts` / `mediaFailures` in `lib/config/rate-limits.ts`) with its own messages in `lib/media/errors.ts`: media never uses the text tools' budgets, and `lib/ai/paid-operation.ts` stays unchanged.
- Media files live only in the private `media` bucket (created by the migration; size limit and PNG/JPEG/MP4 allow-list) with NO `storage.objects` policies: only the server (service role, `lib/media/storage.ts`) touches files, written once at `mediaPath()` (ids only). Browsers get files only through `GET /api/media/assets/[id]`, which checks the session and ownership (`getOwnedAsset`) and streams the file through our origin (byte ranges, the stored type, `private, no-store`, the same empty 404 for everything that isn't the owner's ready file) — never a storage URL, path or signed URL in a browser, a log or a response (the CSP stays same-origin). Signed URLs are server-side only (`signedUrlServerSeconds`) or for a provider fetching an input image (`signedUrlProviderSeconds`). Deleting an asset leaves a tombstone the worker and the maintenance sweep drain; a file stored without an asset row whose removal fails gets one too (`addTombstone`) — never leave an unreferenced file without one.
- Maintenance sweep: `GET /api/cron/maintenance` (Vercel Cron, `vercel.json`; only `Authorization: Bearer <CRON_SECRET>`, 503 without a valid secret) runs `lib/ops/maintenance.ts`, which prunes rate-limit counters, then finds users with unsettled runs across all paid tools (`ops_unsettled_users`) and calls each tool's own `settleUnfinished(userId)` (media last). It never touches runs or the ledger directly; keep every step idempotent, and add a new paid tool to `ops_unsettled_users` and the sweep. Its media step is database-only: it retries pending refunds and settles `claimed` jobs older than `claimedStaleMs` — never a provider call, never a job the media worker holds (`ops_unsettled_users` lists only what it can settle now, or the sweep would read as stalled). It also drains media storage tombstones (`drainMediaTombstones`, Storage and the tombstone table only) whatever the media configuration, so deleted files never wait for the kill switch.
- Paid AI operations (and free edits) that change an existing versioned result take the base version id the page showed and refuse — before claiming or charging anything — when the current version has changed (stale page, e.g. another tab); allow one running change per story/episode (partial unique index), and never let users restore a version while a change runs.
- A paid run whose size or cost follows stored brief fields also takes the values the page showed and refuses on a mismatch before claiming or charging (and again right after the claim, undoing it): the outline's `shownEpisodeCount` (required in `GenerateStoryRequest`) → `BRIEF_CHANGED`. Users are charged only the cost the page showed.
- Regenerating part of a result merges the model's answer into the stored base on the server and validates the whole result again. A dialogue rewrite takes only lines keyed by index and replaces only their words and delivery (`parseDialogueInScript` / `mergeDialogue`, `lib/ai/schemas/episode.ts`) — never trust the model to keep speakers, action, staging or directions.
- A page's "not enough credits" copy (balance below the shown cost) ends only with `CreditTopUpHint` (`components/credits/credit-top-up-hint.tsx`) fed by `getCreditTopUpPath()` (`lib/billing/credit-path.server.ts`), computed on the server and passed down as a prop — never decided in the browser, never a hand-written link to a plan that can't be bought.
- Analytics: record product events only through `track()` from `lib/analytics` (server-only), with names and properties from the catalog in `lib/analytics/events.ts` — add new events there, never ad-hoc names. Properties are typed enums, booleans or integers only: never emails, names, titles, premises, scripts or other user text, IPs, user agents or cookies. Take `userId` from the session or a verified webhook; don't record idempotent replays (`outcome.replayed`, credit `applied: false`, already-processed webhooks) or refusals that started nothing (the `PRE_CLAIM` / `GENERATE_PRE_CLAIM` lists in the tools' `actions.ts`, `MEDIA_START_PRE_CLAIM` in `lib/media/actions.ts`; `INSUFFICIENT_CREDITS` is still recorded). Stored rows are capped per user per day (`RATE_LIMITS.analyticsEvents`) except `UNCAPPED_EVENTS` (`lib/analytics/index.ts`: only events that can't loop). `track()` never throws and runs after the response; tests mock `@/lib/analytics`.
- Anonymous traffic is only counted per published public page (`lib/analytics/pages.ts` is the exact server-side list; `lib/analytics/paths.ts` the browser pre-filter; via `POST /api/analytics`, cookieless; GPC/DNT respected). Analytics tables, `analytics_funnel` and `increment_analytics_count` are service-role only (SQL tests: `scripts/db/analytics-test.sql`). No third-party analytics or error-monitoring provider without product-owner approval — it would plug in as a sink in `lib/analytics/index.ts` and/or in `instrumentation.ts`.
- Rate limits: numbers only in `lib/config/rate-limits.ts`, enforced on the server through `lib/rate-limit` (server-only, `rate_limit_counters` via service-role functions). Subjects are user ids (`userSubject`) or salted hashes (`hashSubject`) — never raw IPs or emails. The limiter fails open with a `rate_limit.unavailable` log, so credits and the one-run rules must still bound cost; a limiter wait on the proxy's path has its own bound and fails open too (`RATE_LIMIT_CHECK_DEADLINE_MS`). Auth throttles (`lib/auth/throttle.ts`) are consumed before Supabase Auth is called, for every Auth call a client can trigger: sign-in and reset per client and per client + email (never a per-address budget that another client can use up), sign-up per client, `/auth/callback` links (`callbackPerClient`, before any code exchange or OTP check) and the proxy's refresh of an expiring session cookie (`sessionRefreshPerClient`).
- Logging: server code logs only through `logger` (`lib/logger.ts`; one JSON line per `<area>.<event>`; errors go in `context.error`, which is reduced to safe fields), never `console.*`. Pass ids, codes, counts and enums — never secrets, tokens, passwords, emails, prompts, user text or raw Anthropic/Stripe error bodies. Never log or store a Stripe API error's message (`describeError` in `lib/billing/webhooks.ts` drops it, like the logger), nor a database error's `details` that quote a refused row (class 23).
- Errors: `instrumentation.ts` logs one redacted `request.error` line (emails and key-like secrets redacted, message truncated); Next.js also prints the full error to stderr, so runtime logs are sensitive. Error pages show users only the digest, never messages or stacks. `register()` logs `config.status` (`lib/ops/config-status.ts`): booleans and modes only, never values.
- Environment: document every variable the code reads in `.env.example` with placeholders only (`tests/ops-env-example.test.ts`). Server-only secrets are read only in server-only modules and never get a `NEXT_PUBLIC_` name. `tests/server-only-boundary.test.ts` enforces it: a module that reads any variable except `NEXT_PUBLIC_*` and its `NON_SECRET_ENV` list (runtime flags, build guards — add a new non-secret guard there), or imports `lib/env.server.ts`, `lib/supabase/admin.ts` or `lib/billing/stripe.ts`, starts with `import "server-only"`, and no "use client" module reaches one. Build guards parse strictly and fail closed (`getExpectBillingLive`; `parseRequirePublicAppUrl`, repeated in `next.config.ts` and kept in step by a test). `NEXT_PUBLIC_APP_URL` counts as public only when it is exactly a canonical https origin (`isPublicHttpsUrl`).
- Security headers and the CSP live in `next.config.ts` (`tests/security-headers.test.ts`): adding a third-party origin (script, connection, or a form target such as a custom Stripe Checkout domain) means updating the CSP there. The browser Supabase client stays unused (the CSP doesn't allow the Supabase origin).
- SEO: public pages' metadata, the shared defaults (`socialCards()`, auth-page robots) and JSON-LD come from `lib/seo.ts`; private pages set only a title and their layouts set `noindex`. Indexable pages are exactly `PUBLIC_ROUTES` (feeds the sitemap); every other page must be `noindex` (tests enforce it). Public tool pages come from `lib/content/tools.ts`, with names, costs and limits computed from `lib/config/*` (example quantities such as "ten episodes" are fixed; the tool count is pinned by a test) — no ratings/reviews in structured data.
- Auth: password reset goes through `/forgot-password` (never reveal whether an account exists) → `/auth/callback?code=…&next=/reset-password` (PKCE only; fixed on the server) → `/reset-password`, which requires the recovery marker cookie (`lib/auth/recovery.ts`, set only for a real recovery exchange). The marker is a UX guard, not a server-side control (Supabase's `secure_password_change` is off — changing it is the product owner's call). Token-hash links are accepted only as `type=signup` confirmations (GoTrue's `email` type also accepts recovery/magic-link hashes) and never while the browser is signed in or the proxy couldn't verify its session (over its refresh budget or past the deadline; a malformed cookie is no session). A confirmation (code or token hash) never leaves the browser signed in: `/auth/callback` signs that session out (`scope: "local"`, cookie fallback `lib/auth/session-cookies.ts`) and redirects to `/login?next=…&notice=email-confirmed`; only a real recovery exchange to `/reset-password` keeps its session (GoTrue keeps the first registrant's password for an unconfirmed address, so confirming must not hand over that account), and the reset page itself offers only a new password or Cancel (`cancelPasswordReset`: local sign-out, marker cleared) — but the recovery session is still a full session: the logo → sign in, or a typed URL, reaches the app with the old password (accepted residual, `docs/PRODUCTION_CHECKLIST.md` §11; don't rely on the page for more). Sign-up shows only errors that are the same for every address (`signupErrorMessage` allow-list); any other Supabase error is answered exactly like a sent confirmation and logged at error level (no enumeration). Redirect targets are same-origin paths only (`safeRedirectPath`).
- Session checks never wait on Supabase Auth longer than `AUTH_CHECK_DEADLINE_MS` (`lib/auth/deadline.ts`; proxy and `getAuthContext()`): past it the request counts as signed out and no cookie is deleted or rewritten. The proxy reads the session cookie locally first (`lib/auth/stored-session.ts`: malformed → signed out without Supabase; about to expire → refresh budget first) and creates its Supabase client only after that check (creating one already refreshes). A request it couldn't verify keeps its cookies and is marked with `SESSION_UNVERIFIED_HEADER` (set only by the proxy; a client's copy is dropped): code behind it treats it as signed out without asking Supabase (`getAuthContext`, `createClient` hides the session cookies) and sign-out paths (`logout`, `endRequestSession`) delete the cookies directly. Never strip the session cookies from the forwarded request. Every protected route passes through the proxy whatever its last segment looks like (`proxy.ts` matcher; `tests/proxy-matcher.test.ts`) — a page that checks the session outside the proxy would refresh without the budget.
- Before finishing: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:db` (`npm run test:db:docker` when it warns that the server isn't PostgreSQL 17), `npm run build` (and `npm run test:integration` when the local stack is running — with Storage for the media suite: `npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor`).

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
