# Milestone 6 — AI Story Generator

## Objective

Build the second core AI capability:

> Transform a user's concept, prompt, or analyzed drama into a structured short-drama story plan that can later be expanded into episodes.

The output should be designed as structured production data, not merely a block of generated text.

---

# 1. Prerequisites

Verify:

* M1–M5 state
* Credits Service
* AI service architecture
* authentication
* project ownership
* database/RLS patterns
* existing analyzer output

Read `PROJECT_SPEC.md` and this milestone specification before implementation.

---

# 2. User Workflow

A user should be able to:

1. Start a new story.
2. Enter a premise/concept.
3. Optionally provide an existing analysis as inspiration.
4. Configure basic generation parameters.
5. Generate a story.
6. View the generated story structure.
7. Save it to the project.
8. Reopen it later.
9. Regenerate appropriate sections.

The workflow should feel like a production workspace rather than a generic chatbot.

---

# 3. Story Structure

Generate structured information including:

## Story Overview

* title
* logline
* genre
* tone
* target audience
* premise
* core conflict
* central dramatic question

## Characters

For major characters:

* name
* role
* personality
* motivation
* goal
* fear/weakness
* relationships
* character arc

## World / Setting

Where appropriate:

* location
* social environment
* relevant rules
* important context

## Season / Series Arc

Include:

* beginning
* major turning points
* escalation
* midpoint
* major reversal
* climax
* resolution
* unresolved threads

---

# 4. Episode Outline

The generated story should include an episode-level outline.

The number of episodes should be configurable within server-controlled bounds.

Each episode should include:

* episode number
* title
* summary
* major events
* emotional objective
* conflict
* reveal
* hook
* cliffhanger

Avoid allowing arbitrary episode counts that could create uncontrolled AI costs.

---

# 5. Analyzer Integration

If a user has an existing Drama Analysis, allow it to be used as an input source.

The server should retrieve the analysis using authenticated ownership checks.

Do not trust an analysis ID from the browser without verifying ownership.

The AI should use the structured analysis rather than blindly concatenating arbitrary database content.

---

# 6. AI Architecture

Reuse the M5 AI service.

Do not create a second independent Anthropic integration.

Add a story-generation operation with:

* prompt version
* schema version
* model configuration
* server-controlled token limits
* server-controlled credit cost

Validate all model output.

---

# 7. Versioning

Stories should support meaningful regeneration.

Do not silently overwrite the only copy of a story.

Prefer a version model or another architecture that preserves the user's prior generated state.

At minimum, preserve enough information to distinguish:

* original generation
* regenerated version
* current version

The exact implementation may follow existing project conventions.

---

# 8. Credits

Use the existing Credit Service.

Generation flow:

1. authenticate
2. validate input
3. determine server-controlled cost
4. create idempotency reference
5. deduct
6. generate
7. validate
8. persist
9. refund on failure

Never charge based on a client-provided cost.

Do not charge separately for ordinary viewing or navigation.

---

# 9. Regeneration

Support regeneration where it provides meaningful value.

Examples:

* regenerate entire story
* regenerate character
* regenerate episode outline
* regenerate individual episode hook

Do not implement unlimited free regeneration.

Each AI operation must have an explicit server-controlled credit cost.

Avoid accidentally charging for a failed regeneration.

---

# 10. Database

Create appropriate story-related tables.

Potential entities:

* stories
* story_versions
* characters
* episodes / episode_outlines

Use the simplest normalized design that supports future M7 functionality.

Do not prematurely build the complete video-production database.

Every user-owned entity requires proper authorization and RLS.

---

# 11. UI

Build a structured story workspace.

Include:

* story overview
* characters
* story arc
* episode outline
* generation controls
* regeneration actions
* loading states
* errors
* empty states
* credit information

The interface should clearly distinguish generated content from user-editable content.

---

# 12. Security

Review:

* cross-user story access
* project ownership
* analyzer ownership
* IDOR
* client-controlled AI parameters
* client-controlled costs
* oversized prompts
* prompt injection
* unauthorized regeneration
* excessive generation requests

---

# 13. Testing

Test:

* schema validation
* generation success
* generation failure
* refund
* duplicate requests
* regeneration
* ownership
* RLS
* analyzer-to-story flow
* insufficient credits
* bounded episode counts

Run full applicable tests.

---

# 14. Completion Criteria

M6 is complete when:

* story generation works end-to-end
* output is structured and validated
* story data persists
* episode outlines persist
* versions/regeneration work
* Analyzer integration works where implemented
* Credits work correctly
* failures refund
* authorization/RLS are verified
* tests pass
* lint/typecheck/build pass
* security review passes
* changes are committed and pushed

Do not implement M7 video/episode production functionality beyond the structured episode data needed by this milestone.

---

# 15. Out of Scope

Do NOT implement:

* video generation
* TTS
* voice cloning
* automatic social publishing
* advanced creator analytics
* production asset management

Those belong to later milestones.
