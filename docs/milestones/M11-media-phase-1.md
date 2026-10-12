# Milestone 11, Phase 1 — Character References, Image-to-Video, Background Jobs, Credits and Refunds

Status: AUTHORIZED 2026-10-10 by the Product Owner, Phase 1 only (see "Authorization" at the end).
Phase 2 (M12 — TTS, subtitles, assembly) is NOT authorized.

Decision record: `docs/milestones/M11-decision-record.md`.

---

## Execution Rules

Before implementation, inspect `AGENTS.md`, `PROJECT_SPEC.md`, the milestone roadmap, `docs/PRODUCTION_CHECKLIST.md`, and the existing M5–M9 implementation.

Do not deploy. Do not push to `main`. Work on `dev` only when implementation is authorized.

Follow existing project architecture and security rules. Extend existing functionality; do not rebuild it.

## 1. Objective

Implement the first usable media-production pipeline for the existing AI short-drama platform.

A user must be able to select an existing episode and its exact script version, create and approve character reference images, generate short video clips from images, track generation jobs asynchronously, and safely manage credit charges and refunds.

Phase 1 is not required to produce a fully edited episode. It must produce real, previewable video clips from a real provider after explicit authorization for paid manual testing.

## 2. Repository Assessment Before Coding

Inspect and document:

* Existing episode, scene, character, script-version, project, and export models.
* Existing Supabase database schema, RLS policies, storage configuration, and migration conventions.
* Existing credit reservation, charge, refund, idempotency, and ledger behavior.
* Existing rate limits and failure-budget logic.
* Existing server action and API route patterns.
* Whether a persistent queue, worker, scheduler, or callback infrastructure already exists.
* Existing AI provider abstractions and environment configuration.
* Current navigation, UI components, and design conventions.

Do not assume any infrastructure exists without verifying it.

Propose any necessary architecture adjustments before implementing them. Preserve all valid ongoing work.

## 3. Provider Architecture

Implement provider-independent server-side interfaces for:

* Image generation.
* Image-to-video generation.

Choose one initial image provider and one initial video provider after verifying their current official documentation, supported models, image-reference requirements, output formats, pricing, rate limits, and API terms.

The video provider must support the actual workflow of generating video from an input image or reference image. Do not substitute text-to-video while claiming image-to-video is implemented.

Keep provider-specific SDKs, request formats, authentication, polling, and error normalization inside adapters.

Use server-only environment variables for credentials. Never expose API keys to the browser, source control, client bundles, or unsafe logs.

Use fake providers for automated tests. Real provider calls must be explicitly opt-in and restricted to manual tests.

Do not add multiple providers without a concrete need. Design the interfaces so another provider can be added later.

## 4. Character Reference Images

Allow users to create reusable character references from an existing story or episode.

Each character record or equivalent domain entity should support:

* Stable character identifier.
* Project ownership.
* Character name and description.
* Appearance and wardrobe description.
* Visual traits that should remain consistent.
* Generated reference images.
* A user-approved canonical reference.
* Creation time and relevant provenance.

Requirements:

1. Reuse existing character/story data when available.
2. Do not create a second source of truth for story characters.
3. Let users generate a reference image from the character description.
4. Let users preview, approve, replace, and regenerate a reference image.
5. Associate images with the correct project and character.
6. Keep reference images private by default.
7. Ensure users can only view or modify assets belonging to projects they own.
8. Track provider, model, asset metadata, and generation job ID.
9. Validate output type, file size, and image metadata before storage.
10. Do not claim guaranteed character consistency; the canonical image is a reference input, not a guarantee of identical results.

## 5. Image-to-Video Generation

Allow users to generate video clips from approved character or scene images.

Each shot should retain its association with:

* Project.
* Episode.
* Exact script version.
* Source scene.
* Character references.
* Input image.
* Prompt and visual direction.
* Requested duration and supported aspect ratio.
* Provider and model.
* Generation job.
* Output asset.

Requirements:

* Let the user edit the prompt before generation.
* Show estimated credit cost before starting.
* Enforce server-side limits for duration, resolution, image size, project concurrency, and generation frequency.
* Verify provider-supported duration, aspect ratio, resolution, and image-input constraints.
* Persist request IDs and job state.
* Store completed videos privately.
* Support preview and download through authenticated access or expiring signed URLs.
* Allow regeneration of a single shot without rebuilding the entire episode.
* Preserve previously completed assets when another shot fails.

Do not silently modify the source script or canonical character reference during generation.

## 6. Persistent Background Jobs

Video generation must not depend on an HTTP request remaining open.

Inspect the existing infrastructure and choose a persistent job mechanism compatible with the actual deployment environment. This may be a database-backed queue with a worker, a managed queue, or an existing supported job system.

Do not assume that a Next.js serverless function can run indefinitely. Document any required worker or external service.

Use explicit persisted job states appropriate to the provider, such as:

* queued
* running
* provider_processing
* succeeded
* failed
* cancelled
* refund_pending
* refunded

(Implementation note, 2026-10-11: the success state is named `completed`, matching the repository's other tools — the PO's naming decision, review item R-1. Kling's own `succeeded` appears only in its adapter's status mapping. Refund state is the `credits_refunded` flag on a `failed` or `cancelled` job — see the decision record D-2.)

Define valid state transitions and terminal states. Prevent invalid transitions and duplicate execution.

Requirements:

* Persist job creation before returning success to the UI.
* Poll the provider or process verified callbacks as appropriate.
* Verify callback authenticity if callbacks are supported.
* Make duplicate callbacks and repeated requests idempotent.
* Use bounded exponential backoff with jitter for transient failures.
* Set maximum attempts and a clear terminal failure policy.
* Recover stale jobs after worker interruption.
* Support page refresh without losing progress.
* Provide cancellation where the provider and job state permit it.
* Avoid charging twice when a request is retried.
* Avoid duplicate provider jobs after ambiguous network failures whenever the provider supports idempotency or request reconciliation.
* Never fabricate progress percentages.

If the chosen queue infrastructure is not available, report the blocker and propose the smallest reliable alternative before proceeding.

## 7. Credits, Charging, and Refunds

Read and follow the existing credit architecture, including `lib/credits/service.ts`, `lib/config/credits.ts`, and relevant billing policies.

Do not directly write to credit tables. Do not introduce a separate wallet.

Define a clear, documented credit lifecycle for media generation:

1. Validate ownership, inputs, limits, and pricing.
2. Reserve or debit credits using the existing supported service.
3. Create a stable idempotency reference linking the credit operation to the generation job.
4. Submit the provider job.
5. Persist provider request identifiers and status.
6. On success, finalize the charge according to the existing credit model.
7. On qualifying failure, issue at most one refund through the supported credit service.
8. Record every charge and refund in the existing ledger.

Before implementation, determine whether the current credit service supports reservation/settlement or only immediate charges and refunds. Extend it safely if necessary; do not invent unsupported APIs.

Explicitly define refund behavior for:

* Provider rejection before generation.
* Transient provider errors.
* Permanent provider failures.
* Timeout with unknown provider outcome.
* Invalid output.
* Internal persistence failure after successful generation.
* User cancellation.
* Worker crash and recovery.
* Duplicate callbacks or retries.

An ambiguous timeout must not trigger an immediate refund if the provider may still complete a billable job. Reconcile the provider outcome first when possible.

Ensure that retries cannot produce unlimited free generations. A voluntary regeneration of an otherwise valid clip is a new billable operation unless an explicitly documented product policy says otherwise.

Track actual provider cost separately from user credit charges.

Do not finalize product credit pricing without presenting a recommendation for approval.

## 8. Security and Storage

* Enforce authentication and project ownership on every operation.
* Use RLS and server-side authorization consistently.
* Validate all user inputs with the repository's validation conventions.
* Keep media private by default.
* Use short-lived signed URLs or equivalent authenticated delivery.
* Prevent insecure direct object references.
* Validate file content and metadata rather than trusting file extensions.
* Set storage and payload limits.
* Avoid storing binary media in database rows.
* Clean up orphaned temporary files and failed uploads safely.
* Avoid logging secrets or sensitive data.
* Treat provider responses as untrusted input.
* Keep user-facing errors useful but do not reveal internal secrets or stack traces.

## 9. UI Requirements

Extend the existing application.

Implement:

* Character reference management.
* Reference image preview and approval.
* Shot list with source scene and character references.
* Prompt editing.
* Generation cost display.
* Job status and actual progress information where available.
* Video preview.
* Per-shot retry and regeneration.
* Clear distinction between retryable and permanent errors.
* Project-level media overview.

Follow existing navigation and brand configuration. Do not create fake generation results or fake progress.

## 10. Testing

Automated tests must use fake providers by default and incur no real provider charges.

Test:

* Image generation success and failure.
* Video generation success, failure, timeout, and invalid output.
* Duplicate submissions and concurrent requests.
* Job state transitions and stale-job recovery.
* Provider callback authenticity and idempotency.
* Credit charge, reservation, refund, and ledger consistency.
* Refund exactly-once behavior.
* Ambiguous provider outcomes.
* Retry budgets and rate limits.
* Project ownership and asset access control.
* Script-version immutability.
* Private storage and signed URL authorization.
* Worker interruption and restart.
* Oversized payloads and invalid metadata.

Run the repository's prescribed lint, typecheck, unit, database, integration, and build checks where supported.

Clearly report any checks blocked by unavailable infrastructure.

## 11. Acceptance Criteria

Phase 1 is complete only when:

* A user can select an existing episode and exact script version.
* Character reference images can be generated and explicitly approved.
* A real image-to-video provider is integrated.
* A short video clip can be generated from an image and previewed by its owner.
* Generation runs asynchronously and survives page refreshes and recoverable worker interruptions.
* Credits are charged and refunded through the existing supported service.
* Duplicate jobs and duplicate refunds are prevented.
* Failures and costs are observable.
* Automated tests cover the critical billing, retry, and access-control paths.
* All available required checks pass, and unavailable checks are disclosed.
* Documentation covers provider setup, job infrastructure, cost behavior, and manual testing.

Do not declare Phase 1 complete based only on fake-provider tests.

---

## Authorization (Product Owner, 2026-10-10)

Recorded verbatim from the Product Owner's approval:

> I have reviewed the M11–M12 Media Build Plan. I approve the overall direction and the staged approach, with the following conditions.
>
> Scope authorization
>
> * Proceed with M11 Phase 1 only.
> * You may begin P1.0 planning/specification work and P1.1 implementation using fake providers.
> * Do not implement M12 yet.
> * Do not make paid provider API calls or purchase Kling credits without my separate explicit approval.
> * Do not deploy, push to `main`, or modify `main`.
> * Continue to use `dev` and push only to `origin/dev` when I explicitly authorize a commit/push.
>
> Required safeguards
>
> 1. Keep Kling behind a provider adapter. Do not enable it for real users until its commercial-use terms are confirmed in writing.
> 2. Treat provider prices, model capabilities, output dimensions, codecs, and input constraints as unverified until confirmed by documentation or a controlled test. Document the source and verification date.
> 3. Preserve the existing credits service. Do not create a second wallet or bypass the credit ledger.
> 4. For uncertain provider outcomes, reconcile by the stable provider task ID before considering a retry. Never blindly resubmit a potentially accepted paid task.
> 5. Use fake providers for automated tests. No real paid calls in CI.
> 6. Keep media private by default, validate uploaded/generated files, and enforce ownership checks on every media operation.
> 7. Before restarting local Supabase, report the exact command and expected impact and wait for my approval.
> 8. Do not weaken existing M9 security controls or change unrelated billing/auth behavior.
>
> P1.1 acceptance criteria
>
> * Fake jobs work end to end.
> * Duplicate requests cannot create duplicate charges or provider tasks.
> * Injected failures refund exactly once.
> * Worker crashes recover without blindly resubmitting jobs.
> * Spending caps fail closed.
> * Non-owners cannot access another user's assets.
> * Private storage, signed-link expiry, and file validation are covered by tests.
> * Run the applicable lint, typecheck, unit, database, integration, and build checks.

The P1.1 implementation plan and decisions D1–D10 were confirmed on 2026-10-10
("sounds good, you can go ahead and do d1-d10"), and the local Supabase
commands (apply the media migrations locally; restart the stack with Storage)
were approved as long as they cost nothing. The decisions are recorded in
`docs/milestones/M11-decision-record.md`.

**Scope override.** For character reference images and image-to-video only,
this authorization overrides `PROJECT_SPEC.md` §49 (MVP scope boundary:
"Character image consistency system" and "Full AI video generation"). Automatic
video editing, music, subtitles, TTS and assembly stay out of scope (M12, not
authorized). M10 (launch) is not started; Phase 1 was authorized ahead of it.

## Commit and push authorizations

Each commit to `dev` and push to `origin/dev` was made only after the PO's explicit instruction in chat:

| Commit | Content | PO instruction (2026-10-11) |
|---|---|---|
| `5e84c1e` | P1.0a docs + P1.1 job engine | "commit and push to origin/dev, then start P1.2" |
| `b72e2e5` | P1.2 character references | "commit and push to origin/dev, then start P1.3" |
| `889db71` | P1.3 shots and clips | "commit and push to origin/dev, then start P1.4" |
| `215c2d5` | P1.4 overview, retention (off), hardening, runbook | "commit P1.4 and push to origin/dev" |

The review-round changes (R-1, R-2, R-3, R-6, R-7, R-12) are not committed or pushed; that needs the PO's approval.

## Phase plan

| Step | Scope | Status |
|---|---|---|
| P1.0a — docs | Spec, decision record, roadmap entry; provider-facts table (no provider calls) | Done (2026-10-10) |
| P1.0 — paid provider spike | Real Gemini/Kling calls within the approved $50 ceiling (`docs/milestones/M11-paid-acceptance-runbook.md`) | **NOT authorized** — needs the PO's separate explicit approval |
| P1.1 | Schema, job engine, credits and refunds, spending caps, private storage and delivery, callbacks, sweep integration — **fake providers only, no UI** | Implemented (2026-10-10); tested with fake providers and local Storage; final completion gates and PO review pending |
| P1.2 | Gemini image adapter; character visual profiles, references, approval UI | Implemented (2026-10-11): Gemini adapter (tested only with a fake `fetch` — no real Gemini call has been made), local-only image simulator, invite-only `media_access`, profiles, references and approval on the story page; tested with fakes, the simulator and the local stack. Browser smoke test, final completion gates and PO review pending; real Gemini calls need the separately approved paid test |
| P1.3 | Kling image-to-video adapter; shots, first frames, takes, preview and download | Implemented (2026-10-11): Kling 3.0 Omni adapter (tested only with a fake `fetch` and dummy keys — **no real Kling call has been made**; never wired without a key and result hosts, and even then clips only for video testers until the commercial-use terms are confirmed in writing), no same-id resubmit for Kling (EXPIRED + refund instead), shots with revisions, keyframes from approved references, approval, clips, takes, preview and download on the episode page, the refresh kick for local progress, and a local-only video simulator; tested with fakes, the simulators and the local stack. Decisions D-14…D-17 are provisional. Browser smoke test, final completion gates, PO review and the paid Kling spike (decision record §4 item 15) pending |
| P1.4 | Project media overview, hardening, documentation, real-provider acceptance (paid tests only with separate approval) | **Built; real acceptance pending PO approval** (2026-10-11): the project page's read-only "Media" tab (shown when media is available or the user already has media there; Cancel only for never-sent jobs), the profile form's stale-revision fix, retention built and **off** until the PO sets days (`MEDIA_RETENTION_*_DAYS`; `media_retention_sweep` from the maintenance sweep — bounded, idempotent, never active jobs' files, jobs or the ledger), the per-job cost view `ops_media_job_costs` with the reconciliation SQL, the docs and the paid acceptance runbook (`docs/milestones/M11-paid-acceptance-runbook.md`; $50 ceiling, ≈ $10.74 planned; it needs a hosted staging Supabase project); from the P1.4 review, image retries checked against the spending caps before each call (`media_extend_spend`), a Gemini answer without an image settled as a counted refusal, the regeneration limit counting kept files, a retention cutoff margin and an adults-only content rule in the media prompts. Decisions D-18…D-21 (and the review's amendments) are provisional. **No real Gemini or Kling call has been made**: Phase 1 is complete only after that separately approved paid test (§11), the browser smoke test and the PO review |
