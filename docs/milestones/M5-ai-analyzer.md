# Milestone 5 — AI Drama Analyzer

## Objective

Build the first core AI product capability of ShortDrama AI:

> Allow a user to submit a short-drama story/script/transcript and receive a structured AI analysis explaining why the content works, how it is structured, and which elements contribute to viewer retention.

This milestone establishes the reusable AI service architecture that later milestones can build upon.

Do not implement story generation or episode generation in this milestone.

---

# 1. Prerequisites

Before implementation:

1. Verify M1–M4 implementation status.
2. Inspect authentication and project ownership.
3. Inspect the existing Credits Service.
4. Inspect Stripe/billing state if M4 is implemented.
5. Inspect existing validation conventions.
6. Inspect existing database/RLS conventions.
7. Inspect `PROJECT_SPEC.md`.
8. Inspect this milestone specification.

Do not assume previous milestones are perfect. Reuse existing architecture where appropriate.

---

# 2. User Experience

Add an AI Drama Analyzer workflow.

A user should be able to:

1. Navigate to the analyzer.
2. Select an existing project or create/use an appropriate project context.
3. Provide drama content.
4. Submit the analysis.
5. See a loading state.
6. Receive structured analysis.
7. View the analysis in a readable UI.
8. Revisit previous analyses.
9. See the credit cost before execution.
10. Receive a clear error if the operation fails.

The first version should prioritize text input.

Do NOT implement video downloading, TikTok scraping, YouTube scraping, browser automation, or third-party transcript extraction unless explicitly required by the existing project specification.

Potential input:

* pasted script
* pasted transcript
* story synopsis
* manually entered drama text

The UI should clearly indicate what input is expected.

---

# 3. Analysis Output

The AI response should be structured and validated.

The analysis should cover, where applicable:

## Overview

* title or inferred title
* genre
* premise
* target audience
* overall summary

## Story Structure

* opening hook
* setup
* inciting incident
* central conflict
* escalation
* midpoint
* major reversal
* climax
* ending
* cliffhanger

## Characters

For important characters:

* role
* goal
* motivation
* conflict
* relationship to other characters
* character arc

## Retention Analysis

Identify:

* opening retention mechanism
* curiosity gaps
* emotional peaks
* conflict escalation
* reveals
* reversals
* cliffhangers
* episode-ending hooks

## Pacing

Analyze:

* scene density
* information density
* conflict frequency
* emotional progression
* slow sections
* potentially weak sections

## Commercial / Short-Drama Characteristics

Where applicable:

* high-concept premise
* emotional triggers
* wish fulfillment
* revenge/payback
* romance tension
* status reversal
* secrets
* misunderstandings
* family conflict
* cliffhanger potential

Do not present subjective model opinions as objective facts.

Use language such as:

* "The analysis suggests..."
* "A likely retention mechanism is..."
* "The structure appears to rely on..."

---

# 4. AI Architecture

Create a reusable server-side AI abstraction.

The application should not scatter direct Anthropic API calls throughout React components or route handlers.

Prefer a structure similar to:

`lib/ai/...`

with provider-specific implementation isolated from application logic.

The architecture should make it possible to add additional AI operations later.

Do not over-engineer a generic AI framework.

---

# 5. Model Configuration

Centralize:

* provider
* model
* token limits
* temperature or equivalent parameters where supported
* analyzer credit cost
* prompt/schema version

Do not hardcode these values in UI components.

Do not allow clients to choose arbitrary models or token limits.

The server determines the model and cost.

---

# 6. Structured Output

Use a schema-based approach.

The AI output must be validated before being persisted.

Prefer:

* Zod schema
* structured JSON response
* explicit prompt instructions
* safe parsing
* useful validation errors

Malformed AI output must not be persisted as a successful analysis.

---

# 7. Database

Create a persistent analysis record associated with:

* user
* project where applicable
* input
* analysis result
* status
* timestamps
* schema/prompt version
* model identifier where appropriate

Do not store unnecessary sensitive information.

Consider whether the raw input should be stored or whether a normalized representation is sufficient.

Use appropriate indexes.

Add RLS.

Users must only access their own analyses.

Do not allow the client to assign `user_id`.

---

# 8. Credits

The Analyzer is a paid AI operation.

Use the existing Credit Service.

Flow:

1. Authenticate user.
2. Validate request.
3. Determine server-controlled analyzer cost.
4. Create an idempotent operation/reference ID.
5. Deduct credits.
6. Execute AI operation.
7. Validate AI result.
8. Persist successful result.
9. If execution fails, refund the deducted credits.
10. Ensure retries cannot double-charge.

Never allow:

* client-controlled credit cost
* client-controlled refund amount
* client-controlled user ID
* client-controlled model cost

The exact analyzer credit cost should come from centralized credit configuration.

---

# 9. Idempotency and Failure Handling

The analyzer must be safe against:

* double-clicks
* browser retries
* network retries
* duplicated requests
* AI provider errors
* malformed AI responses
* timeout
* rate limiting

A failed operation must not permanently consume credits.

A successful operation must not be accidentally charged twice.

---

# 10. UI

Build a polished analyzer interface.

Include:

* input area
* character/length guidance
* submit button
* estimated credit cost
* loading state
* error state
* insufficient-credit state
* result state
* history/list state
* empty state

The result should be organized into readable sections rather than displaying raw JSON.

Use existing UI conventions.

Do not introduce a new design system.

---

# 11. History

Users should be able to view previous analyses.

Support:

* pagination or bounded loading
* creation date
* project
* input summary
* status

Do not load an unbounded number of records.

---

# 12. Security

Perform an adversarial review for:

* cross-user analysis access
* IDOR
* client-controlled credits
* client-controlled model
* prompt injection
* oversized input
* excessive output
* API key exposure
* service-role exposure
* unauthorized project access

Add appropriate input size limits.

---

# 13. Testing

Add tests for:

* schema validation
* successful AI response
* malformed AI response
* AI failure
* credit deduction
* credit refund
* duplicate request/idempotency
* insufficient credits
* authorization
* RLS
* history access
* cross-user access

Run the project's complete applicable test suite.

---

# 14. Completion Criteria

M5 is complete only when:

* analyzer workflow works end-to-end
* structured AI output is validated
* analysis is persisted
* credits are charged correctly
* failures refund credits
* duplicate requests are safe
* RLS is verified
* UI has loading/error/empty states
* tests pass
* lint passes
* typecheck passes
* build passes
* adversarial security review is complete
* changes are committed and pushed to `origin/dev`

Do not implement M6 functionality.

---

# 15. Out of Scope

Do NOT implement:

* story generation
* episode generation
* video generation
* TTS
* automatic TikTok/YouTube downloading
* social media publishing
* creator analytics
* referral system

Those belong to later milestones.
