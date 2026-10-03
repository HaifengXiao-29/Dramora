# Milestone 7 — Episode Generator

## Objective

Transform structured story/episode outlines into production-ready short-drama episodes.

The initial implementation should establish a provider-independent production pipeline.

The primary output should be a production-ready script and structured episode package.

Actual video generation may be integrated only if the product specification and available provider configuration support it safely.

---

# 1. Prerequisites

Verify:

* M1–M6
* AI service architecture
* Credits
* authentication
* project/story ownership
* existing database patterns

Read the current implementation before designing new abstractions.

---

# 2. Episode Workflow

A user should be able to:

1. Open a generated story.
2. Select an episode.
3. Generate the episode.
4. See generation progress/status.
5. Review the generated script.
6. Regenerate the episode or selected sections.
7. Save the final version.

The workflow should be asynchronous if generation time makes a long-running browser request unreliable.

---

# 3. Episode Script

Generate structured script data including, where appropriate:

* episode title
* episode objective
* scene list
* scene locations
* time of day
* characters present
* dialogue
* action
* emotional direction
* visual direction
* transition
* scene hook
* ending cliffhanger

The exact schema should be designed to support later video/audio production.

---

# 4. Production Package

Structure episode data so that future providers can consume it.

Potential structure:

```text
Episode
 ├── metadata
 ├── scenes
 │    ├── location
 │    ├── characters
 │    ├── dialogue
 │    ├── action
 │    ├── visual direction
 │    └── audio direction
 └── production status
```

Do not hardcode a specific video provider into the core episode domain model.

---

# 5. Provider Abstraction

If external video/audio generation is implemented, isolate provider-specific code behind an abstraction.

Conceptually:

```text
Production Service
       |
       +---- Video Provider
       |
       +---- TTS Provider
       |
       +---- Image Provider
```

The application should not depend directly on provider-specific APIs throughout the UI.

Do not introduce providers that require unexpected paid spending without explicit authorization.

---

# 6. Job Architecture

If generation is long-running, use a job/status model.

Potential states:

* pending
* processing
* completed
* failed
* canceled

A job should have:

* stable ID
* owner
* operation type
* status
* progress where available
* timestamps
* error information
* idempotency reference

The browser should be able to safely refresh without starting another generation.

---

# 7. Credits

Every billable AI operation must use the existing Credit Service.

Use:

* deterministic job IDs
* idempotent deductions
* refunds for failed operations

A retry must not accidentally charge the user twice.

Do not deduct credits merely because the UI opens an episode.

---

# 8. Regeneration

Support regeneration of:

* entire episode
* individual scene
* dialogue where appropriate

The server determines the cost.

Do not permit unlimited client-controlled regeneration.

Preserve previous versions when practical.

---

# 9. Database

Create only the production entities actually required.

Potential entities:

* episodes
* episode_versions
* generation_jobs
* production_assets

Do not create a giant production schema for hypothetical future features.

All user-owned entities require RLS.

---

# 10. Storage

If generated assets are introduced:

Use the existing Supabase Storage architecture where appropriate.

Never expose private storage objects directly if authorization is required.

Use secure access patterns.

Do not store large generated assets directly in database rows.

---

# 11. UI

Build:

* episode workspace
* scene/script viewer
* generation controls
* generation status
* progress where meaningful
* retry
* regenerate
* error state
* empty state

Do not display fake progress.

If the provider does not provide real progress, show an honest processing state instead.

---

# 12. Security

Review:

* job ownership
* asset ownership
* cross-user access
* provider credentials
* unauthorized generation
* duplicate jobs
* duplicate credit deductions
* malicious input
* resource abuse
* unbounded generation

---

# 13. Testing

Test:

* episode generation
* structured output validation
* job creation
* job idempotency
* retry behavior
* failure/refund
* ownership
* RLS
* asset authorization
* regeneration
* insufficient credits

Mock external providers in automated tests.

Do not require real paid provider calls for normal test execution.

---

# 14. Provider Cost Safety

Before enabling a real external video/audio generation provider:

* verify credentials are configured
* verify pricing/cost assumptions
* implement server-side limits
* implement idempotency
* implement failure handling
* prevent arbitrary provider/model selection from clients

If the provider requires a new paid account or unexpected spending, stop and report rather than proceeding.

---

# 15. Completion Criteria

M7 is complete when the episode production workflow works reliably using the available product scope.

At minimum:

* structured episode generation works
* episode scripts persist
* regeneration works
* generation status works
* Credits integrate correctly
* failures refund correctly
* RLS/security passes
* tests pass
* build passes
* no secrets leak
* provider-specific code is isolated
* changes are committed and pushed

Do not add arbitrary external video providers simply to declare M7 complete.
