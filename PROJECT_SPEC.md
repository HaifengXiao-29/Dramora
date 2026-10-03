# AI Short Drama SaaS — Project Specification

## 1. Project Overview

Build a production-ready MVP for an AI-powered short-drama creation platform.

The product should help short-form content creators, small production studios, and social-media operators analyze successful short dramas and turn ideas into structured episodic short-drama scripts.

The long-term product vision is:

> Analyze viral short dramas → generate story structure → generate episodic scripts → storyboard → characters → voice → video → captions → publishing → analytics.

However, **this MVP must NOT attempt to build the entire platform**.

The MVP should focus on:

1. AI Short Drama Analyzer
2. AI Story / Episode Generator
3. Project management
4. Usage credits
5. User authentication
6. Stripe subscriptions
7. Clean SaaS dashboard
8. Basic SEO landing pages
9. Production-ready architecture that can later support video generation

The MVP should be usable by real users and should be deployable to production.

---

# 2. Development Philosophy

This project is being built from zero.

Assume:

* No existing repository
* No existing database
* No existing authentication system
* No existing Stripe integration
* No existing backend
* No existing cloud infrastructure

Claude Code should initialize everything necessary.

Priorities:

1. Working product
2. Simple architecture
3. Fast development
4. Low infrastructure cost
5. Easy future expansion
6. Good UX
7. Production safety

Do NOT over-engineer.

Do NOT build:

* Kubernetes
* Microservices
* Custom AI models
* Custom video rendering infrastructure
* Custom authentication
* Custom payment processing
* Complex recommendation systems
* Complex event-driven architecture
* Custom CDN

Use managed services whenever practical.

---

# 3. Target Users

Initial target users:

### Primary

Short-form content creators who create:

* TikTok videos
* YouTube Shorts
* Instagram Reels
* AI short dramas
* serialized stories

### Secondary

* Small content studios
* AI content agencies
* MCNs
* Social media operators
* Writers experimenting with short dramas

---

# 4. Core Product Positioning

Do NOT position the product as:

> "Another AI video generator."

The positioning should be closer to:

> "AI-powered short drama intelligence and production."

The MVP should help users answer:

* Why does this short drama work?
* What is the hook?
* What is the conflict?
* Where are the twists?
* What makes people continue watching?
* How can I turn my own idea into a serialized short drama?

---

# 5. MVP User Flow

A new user should be able to:

1. Visit landing page
2. Understand the product
3. Sign up
4. Enter dashboard
5. Create a project
6. Enter or paste a short-drama transcript/story
7. Click "Analyze"
8. Receive AI analysis
9. Save the analysis
10. Click "Create My Story"
11. Enter their own story idea
12. Select genre
13. Select number of episodes
14. Generate an episode structure
15. Generate episode scripts
16. Preview the generated script
17. Use credits
18. Upgrade through Stripe when credits run out

---

# 6. Technology Stack

Use the following stack unless there is a strong technical reason not to.

## Frontend

* Next.js
* TypeScript
* React
* Tailwind CSS
* shadcn/ui

Use App Router.

Use Server Components where appropriate.

Use Client Components only when interaction requires them.

---

## Backend

Use Next.js server-side functionality.

Preferred:

* Server Actions
* Route Handlers
* Server Components

Do NOT create a separate backend service for MVP.

---

## Database

Use PostgreSQL.

Preferred provider:

* Supabase

Use Supabase for:

* PostgreSQL
* Authentication
* Database access

---

## Authentication

Use Supabase Auth.

Support:

* Email/password
* Google OAuth if practical

The application must have protected dashboard routes.

---

## Payments

Use Stripe.

Implement:

* Subscription checkout
* Customer portal
* Webhook processing
* Subscription status
* Credit allocation

Do not store credit card information.

---

## AI

Create a provider abstraction.

The application should NOT hard-code Claude directly throughout the codebase.

Create an AI service interface such as:

```text
AIProvider
 ├── analyzeDrama()
 ├── generateStory()
 ├── generateEpisodeOutline()
 └── generateEpisodeScript()
```

Initially implement Claude as the provider.

The exact model should be configurable through environment variables.

Example:

```env
AI_PROVIDER=anthropic
AI_MODEL=...
```

Do not hard-code model names in application logic.

---

## Storage

Use Supabase Storage initially if needed.

Future architecture may migrate media assets to:

* AWS S3
* Cloudflare R2

Do not build a complicated media system yet.

---

## Deployment

Target:

* Vercel for application
* Supabase for database/auth
* Stripe for billing
* Anthropic for AI

The application should be deployable through Vercel.

---

# 7. Project Structure

Use a clean structure similar to:

```text
/
├── app/
│   ├── (marketing)/
│   │   ├── page.tsx
│   │   ├── pricing/
│   │   └── tools/
│   │
│   ├── auth/
│   │   ├── login/
│   │   ├── signup/
│   │   └── callback/
│   │
│   ├── dashboard/
│   │   ├── page.tsx
│   │   ├── projects/
│   │   ├── analyzer/
│   │   ├── stories/
│   │   ├── settings/
│   │   └── billing/
│   │
│   └── api/
│
├── components/
│   ├── ui/
│   ├── marketing/
│   ├── dashboard/
│   ├── analyzer/
│   └── stories/
│
├── lib/
│   ├── ai/
│   ├── auth/
│   ├── stripe/
│   ├── db/
│   ├── credits/
│   └── utils/
│
├── supabase/
│   └── migrations/
│
├── types/
│
├── public/
│
├── scripts/
│
├── .env.example
├── README.md
├── PROJECT_SPEC.md
├── package.json
└── ...
```

Claude Code may modify the structure if necessary, but keep responsibilities clearly separated.

---

# 8. Database Schema

Create PostgreSQL migrations.

## users / profiles

Use Supabase Auth's `auth.users`.

Create:

```text
profiles
```

Fields:

```text
id
email
display_name
avatar_url
created_at
updated_at
```

---

## subscriptions

```text
subscriptions
```

Fields:

```text
id
user_id
stripe_customer_id
stripe_subscription_id
status
plan
current_period_start
current_period_end
created_at
updated_at
```

---

## credit_balances

```text
credit_balances
```

Fields:

```text
id
user_id
balance
lifetime_credits
updated_at
```

---

## credit_transactions

```text
credit_transactions
```

Fields:

```text
id
user_id
amount
type
description
reference_id
created_at
```

Examples:

```text
subscription_grant
purchase
ai_generation
refund
admin_adjustment
```

Every credit change should be auditable.

Do not simply modify the balance without recording a transaction.

---

# 9. Projects

Create:

```text
projects
```

Fields:

```text
id
user_id
name
description
genre
status
created_at
updated_at
```

A project represents a user's short-drama production.

---

# 10. Drama Analyses

Create:

```text
drama_analyses
```

Fields:

```text
id
user_id
project_id
title
source_text
analysis_json
created_at
updated_at
```

Store the structured AI result as JSONB.

---

# 11. Stories

Create:

```text
stories
```

Fields:

```text
id
user_id
project_id
title
premise
genre
tone
target_audience
episode_count
story_structure_json
created_at
updated_at
```

---

# 12. Episodes

Create:

```text
episodes
```

Fields:

```text
id
story_id
episode_number
title
outline_json
script_text
status
created_at
updated_at
```

Possible status:

```text
draft
generating
completed
failed
```

---

# 13. AI Generation Jobs

Create:

```text
generation_jobs
```

Fields:

```text
id
user_id
project_id
type
status
input_json
output_json
error_message
credits_used
created_at
completed_at
```

This allows future asynchronous generation.

For MVP, generation can initially be synchronous if the operation is short enough, but structure the database so it can later become asynchronous.

---

# 14. Credit System

Use credits instead of directly billing users per episode.

This is important because future AI costs will vary by:

* model
* resolution
* video length
* TTS
* image generation
* video generation

Example initial system:

```text
Analyzer
10 credits

Story generation
15 credits

10-episode outline
20 credits

Episode script
10 credits
```

These values are configurable.

Create a central configuration:

```text
lib/credits/config.ts
```

Do not hard-code credit costs throughout the application.

Example:

```ts
CREDIT_COSTS = {
  ANALYZE_DRAMA: 10,
  GENERATE_STORY: 15,
  GENERATE_EPISODE_OUTLINE: 20,
  GENERATE_EPISODE_SCRIPT: 10,
}
```

The actual values can be adjusted later.

---

# 15. Credit Safety

Credits must never become negative.

Every AI generation must:

1. Check authentication
2. Check sufficient credits
3. Reserve/deduct credits
4. Perform generation
5. If generation fails, refund credits
6. Record transaction

Prevent duplicate requests from charging twice.

Use database transactions where appropriate.

---

# 16. AI Drama Analyzer

This is one of the most important MVP features.

User enters:

```text
Title
Source / Transcript
Optional description
```

The AI should analyze the drama.

Return structured JSON.

Example structure:

```json
{
  "hook": {
    "summary": "",
    "strength": "",
    "mechanism": ""
  },
  "premise": "",
  "mainCharacters": [],
  "conflict": {
    "mainConflict": "",
    "secondaryConflicts": []
  },
  "storyStructure": {
    "setup": "",
    "incitingIncident": "",
    "risingAction": "",
    "turningPoint": "",
    "climax": "",
    "ending": ""
  },
  "episodeStructure": [],
  "twists": [],
  "cliffhangers": [],
  "emotionalBeats": [],
  "pacing": "",
  "audienceAppeal": "",
  "retentionMechanisms": [],
  "reusablePatterns": [],
  "weaknesses": [],
  "summary": ""
}
```

The UI should present this in readable cards.

---

# 17. Analyzer UI

The analyzer page should have:

### Input

Large textarea:

```text
Paste your short drama script, transcript, or story here...
```

Optional:

* Title
* Genre
* Platform

Button:

```text
Analyze Drama
```

---

## Output Sections

Display:

### Hook

What happens in the first few seconds?

### Core Premise

What is the story fundamentally about?

### Characters

Main characters and their roles.

### Conflict

Primary and secondary conflicts.

### Story Structure

Visual timeline.

### Twists

Important plot reversals.

### Cliffhangers

Episode-ending mechanisms.

### Emotional Beats

Examples:

* curiosity
* surprise
* anger
* sympathy
* anticipation
* satisfaction

### Pacing

Explain where the story accelerates or slows down.

### Retention Mechanisms

Explain why viewers may continue watching.

### Reusable Patterns

Turn observations into reusable writing patterns.

---

# 18. Story Generator

Create a separate feature:

```text
Create New Story
```

User inputs:

```text
Story idea
Genre
Tone
Target audience
Platform
Number of episodes
Approximate episode length
```

Genres should include:

* Romance
* Revenge
* Family
* Mystery
* Thriller
* Comedy
* Fantasy
* Sci-Fi
* Crime
* Historical
* Other

---

# 19. Story Generation Output

Generate:

```text
Story title

Logline

Premise

Main characters

Character relationships

World setting

Central conflict

Season arc

Episode-by-episode outline
```

For example:

```text
Episode 1
Title
Hook
Main conflict
Major beats
Ending cliffhanger

Episode 2
...
```

Each episode should have:

* Hook
* Setup
* Conflict
* Escalation
* Turning point
* Cliffhanger

---

# 20. Episode Script Generator

User selects an episode.

Click:

```text
Generate Script
```

Generate a short-drama screenplay.

Structure:

```text
SCENE 1 — LOCATION — TIME

[VISUAL]

CHARACTER:
Dialogue.

[ACTION]

CHARACTER:
Dialogue.
```

The generated script should optimize for short-form vertical drama.

The AI should consider:

* strong opening
* short scenes
* visual storytelling
* concise dialogue
* escalating conflict
* emotional beats
* cliffhanger ending

---

# 21. Script Editing

The user must be able to edit generated scripts.

Use a clean editor.

At minimum:

* textarea/editor
* save
* regenerate
* copy
* export

Do not build a complicated collaborative editor yet.

---

# 22. Audio Preview

This should be considered an optional MVP feature if implementation time allows.

The purpose is:

> Let users hear the dialogue before paying for expensive video generation.

Architecture should support:

```text
Script
↓
Voice generation
↓
Audio preview
```

For MVP, a basic TTS provider can be used.

Create an abstraction:

```text
TTSProvider
```

Do not tightly couple the UI to a specific provider.

---

# 23. Video Generation

DO NOT implement full video generation in the first development milestone.

However, design the architecture so it can be added later.

Future pipeline:

```text
Story
↓
Episode
↓
Scenes
↓
Characters
↓
Reference images
↓
Image generation
↓
Video generation
↓
Voice
↓
Music
↓
Subtitles
↓
Final video
```

The MVP should not attempt to build this entire pipeline.

---

# 24. Dashboard

Dashboard should show:

```text
Welcome back

Credits remaining

Projects

Recent projects

Recent generations

Quick actions
```

Quick actions:

```text
Analyze Drama
Create Story
Create Project
```

---

# 25. Project Page

A project should contain:

```text
Overview
Analysis
Story
Episodes
Settings
```

Example:

```text
My Revenge Drama

Overview
  Genre: Revenge
  Episodes: 20
  Status: Draft

Analysis
Story
Episodes
  Episode 1
  Episode 2
  Episode 3
  ...
```

---

# 26. Landing Page

Build a polished SaaS landing page.

Hero:

```text
Turn Short-Drama Ideas Into Addictive Series

Analyze successful dramas, discover their storytelling patterns,
and generate your own episodic short-drama scripts with AI.
```

Primary CTA:

```text
Start Creating
```

Secondary CTA:

```text
Analyze a Drama
```

---

# 27. Landing Page Sections

Include:

1. Hero
2. Product explanation
3. How it works
4. Analyzer demo
5. Story generation demo
6. Episode generation demo
7. Use cases
8. Pricing
9. FAQ
10. CTA
11. Footer

Do not make unsupported claims such as:

* "guaranteed viral"
* "10x your views"
* "guaranteed to make money"

---

# 28. Pricing

Use Stripe.

Initial pricing can be configured as:

### Free

```text
$0/month

Small amount of credits
Limited AI generations
```

### Creator

```text
$19/month
```

### Pro

```text
$49/month
```

### Studio

```text
$99/month
```

Exact credit allocations should be configuration-driven.

Do not hard-code pricing throughout the application.

Create:

```text
lib/stripe/plans.ts
```

---

# 29. Stripe Integration

Implement:

```text
Checkout
Customer Portal
Webhook
Subscription synchronization
```

Webhook must handle:

```text
checkout.session.completed
customer.subscription.created
customer.subscription.updated
customer.subscription.deleted
invoice.paid
invoice.payment_failed
```

The webhook must be idempotent.

Never trust the client for subscription status.

Subscription status should come from Stripe webhook data.

---

# 30. Authentication Rules

Unauthenticated users can access:

* landing page
* pricing
* public SEO pages
* marketing pages

Authenticated users can access:

* dashboard
* projects
* analyzer
* stories
* episodes
* billing

Users must only be able to access their own data.

Implement database-level security / Supabase RLS.

---

# 31. Security

Implement:

* Supabase Row Level Security
* Server-side authorization
* Input validation
* Rate limiting where practical
* Secure environment variables
* Stripe webhook signature verification
* AI API keys server-side only

Never expose:

```text
ANTHROPIC_API_KEY
STRIPE_SECRET_KEY
SUPABASE_SERVICE_ROLE_KEY
```

to the browser.

---

# 32. Input Validation

Use a schema validation library such as Zod.

Validate:

* project creation
* story creation
* analysis input
* episode generation
* billing operations

Limit very large input sizes.

Do not allow unlimited transcript size.

---

# 33. Error Handling

Every AI operation must gracefully handle:

* API timeout
* API failure
* malformed AI response
* insufficient credits
* authentication failure
* rate limits

User-facing messages should be understandable.

Example:

```text
Something went wrong while generating your story.
Your credits were not charged.
Please try again.
```

---

# 34. AI Structured Output

AI responses should be structured whenever possible.

Do NOT rely on parsing arbitrary Markdown for important application data.

Prefer:

```text
JSON Schema
+
structured model output
```

Validate AI output with Zod before saving to the database.

If validation fails:

1. Retry once
2. If still invalid, return a controlled error
3. Refund credits if necessary

---

# 35. AI Prompt Architecture

Prompts should live outside UI components.

Use:

```text
lib/ai/prompts/
```

Example:

```text
analyze-drama.ts
generate-story.ts
generate-episode-outline.ts
generate-episode-script.ts
```

Keep system prompts versioned.

Example:

```text
ANALYZER_PROMPT_VERSION = "v1"
```

Store the prompt version with generation jobs if practical.

This will allow future prompt experimentation.

---

# 36. AI Provider Architecture

Use:

```text
lib/ai/
  provider.ts
  anthropic.ts
  prompts/
  schemas/
```

Conceptually:

```ts
interface AIProvider {
  analyzeDrama(input): Promise<DramaAnalysis>;
  generateStory(input): Promise<Story>;
  generateEpisodeOutline(input): Promise<EpisodeOutline>;
  generateEpisodeScript(input): Promise<EpisodeScript>;
}
```

This allows future support for:

* OpenAI
* Gemini
* local models
* other providers

without rewriting the application.

---

# 37. Analytics

Track basic product events.

Examples:

```text
signup_completed
project_created
drama_analysis_started
drama_analysis_completed
story_generation_started
story_generation_completed
episode_generation_started
episode_generation_completed
checkout_started
subscription_started
```

Use a simple analytics provider.

If adding an analytics dependency becomes a blocker, initially log events server-side and add a product analytics platform later.

---

# 38. SEO

The MVP must be SEO-ready.

Use proper:

* title
* description
* Open Graph
* canonical URLs
* sitemap
* robots.txt
* structured metadata

Initial SEO pages:

```text
/ai-short-drama-generator
/ai-drama-generator
/ai-drama-script-generator
/ai-story-generator
/ai-storyboard-generator
/ai-short-film-generator
```

Do NOT create hundreds of low-quality programmatic pages.

Each SEO page should contain genuinely useful content.

---

# 39. Free SEO Tools

Plan the architecture for free tools such as:

```text
/tools/ai-hook-generator
/tools/drama-title-generator
/tools/plot-twist-generator
/tools/cliffhanger-generator
/tools/character-generator
/tools/episode-generator
```

These can later become acquisition channels.

At MVP, implement only 1–2 if time permits.

---

# 40. Design Requirements

The UI should feel like a modern AI SaaS product.

Reference characteristics:

* clean
* minimal
* fast
* professional
* desktop-first
* responsive
* dark/light mode if easy

Do not spend excessive time on visual perfection before the core workflow works.

Prioritize:

```text
UX > animations
```

---

# 41. Loading States

AI generation can take time.

Every AI action needs:

* loading indicator
* progress state
* disabled button
* error state
* success state

Avoid blank screens.

Example:

```text
Analyzing your drama...

Identifying the hook
Analyzing story structure
Finding emotional beats
Detecting cliffhangers
Generating recommendations
```

These can be UI progress messages rather than actual granular backend progress.

---

# 42. Generation UX

Do not make AI generation feel like a black box.

Show users:

```text
What is happening
What will be generated
How many credits it costs
```

Example:

```text
Generate Episode Script

Cost: 10 credits

This will generate:
• Opening hook
• Scene structure
• Dialogue
• Emotional beats
• Cliffhanger
```

---

# 43. Cost Control

This is extremely important.

AI calls cost real money.

Implement:

* maximum input length
* maximum output length
* credit limits
* timeout
* retry limits
* provider abstraction
* logging of token usage when available

Never allow an accidental frontend loop to generate unlimited AI requests.

---

# 44. Development Environment

Create:

```text
.env.example
```

Expected variables:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=

SUPABASE_SERVICE_ROLE_KEY=

ANTHROPIC_API_KEY=
AI_MODEL=

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=

NEXT_PUBLIC_APP_URL=
```

Never commit `.env.local`.

---

# 45. Local Development

README must explain:

```text
1. Install Node.js
2. Install dependencies
3. Create Supabase project
4. Configure environment variables
5. Run migrations
6. Create Stripe products
7. Configure Stripe webhook
8. Start development server
```

Commands should be simple:

```bash
npm install
npm run dev
```

---

# 46. Testing

At minimum create tests for:

### Credit system

* deduct credits
* insufficient credits
* refund
* transaction creation

### Authorization

* user can access own project
* user cannot access another user's project

### AI schema validation

* valid response
* malformed response

### Stripe webhook

* valid webhook
* invalid signature
* duplicate webhook

Do not attempt 100% coverage.

Focus on business-critical logic.

---

# 47. Logging

Implement structured server-side logging.

Log:

```text
request
user_id
generation type
credits
AI provider
latency
success/failure
```

Never log:

* API keys
* passwords
* payment secrets

---

# 48. Admin Considerations

Do not build a full admin dashboard yet.

However, database structure should allow future admin functionality.

Future admin features:

* users
* subscriptions
* credit adjustments
* AI usage
* generation failures
* revenue
* system health

---

# 49. MVP Scope Boundary

The following are explicitly OUT OF SCOPE for MVP:

* Full AI video generation
* Character image consistency system
* Automatic video editing
* Music generation
* Automatic subtitle rendering
* Social media auto-posting
* TikTok API integration
* YouTube API integration
* Instagram API integration
* Marketplace
* Creator revenue sharing
* Team collaboration
* Enterprise SSO
* Mobile application
* Custom AI models
* Fine-tuning
* Advanced analytics
* Recommendation engine

These may be added later.

---

# 50. Phase 2

After MVP validation, build:

```text
Character system
Scene system
Storyboard
AI image generation
Voice generation
Audio preview
```

Architecture:

```text
Story
 ↓
Characters
 ↓
Episodes
 ↓
Scenes
 ↓
Storyboard
```

---

# 51. Phase 3

Add video generation.

Pipeline:

```text
Storyboard
 ↓
Reference images
 ↓
Video generation
 ↓
Voice
 ↓
Music/SFX
 ↓
Subtitles
 ↓
Final video
```

Implement multiple providers through abstractions.

Example:

```text
VideoProvider
ImageProvider
TTSProvider
```

---

# 52. Phase 4

Build creator operations.

Features:

* content calendar
* batch generation
* project templates
* multiple series
* analytics
* publishing
* content repurposing

---

# 53. Phase 5

Potential business platform:

```text
Creator
↓
Production
↓
Distribution
↓
Analytics
↓
Monetization
```

Potential features:

* creator marketplace
* studio accounts
* team accounts
* revenue sharing
* licensing
* IP management

---

# 54. Implementation Order

Claude Code should implement in this order.

## Milestone 1 — Foundation

Create:

* Next.js project
* TypeScript
* Tailwind
* shadcn/ui
* Supabase integration
* authentication
* database
* migrations
* RLS
* environment configuration

Make the application run locally.

---

## Milestone 2 — SaaS Shell

Build:

* landing page
* dashboard
* navigation
* projects
* settings
* billing page
* responsive layout

---

## Milestone 3 — Credits

Build:

* credit balance
* credit transactions
* credit deduction
* refund
* transaction history

Test thoroughly.

---

## Milestone 4 — Stripe

Build:

* plans
* checkout
* webhook
* subscription synchronization
* customer portal

Test using Stripe test mode.

---

## Milestone 5 — AI Analyzer

Build:

* analyzer UI
* AI provider abstraction
* Claude implementation
* structured output
* validation
* database persistence
* credit deduction
* error handling

This should be the first major AI feature.

---

## Milestone 6 — Story Generator

Build:

* story creation
* story generation
* episode outline
* persistence
* editing

---

## Milestone 7 — Episode Generator

Build:

* episode page
* script generation
* script editor
* regenerate
* save
* copy/export

---

## Milestone 8 — Polish

Add:

* loading states
* empty states
* error handling
* responsive design
* SEO metadata
* sitemap
* robots
* analytics
* documentation

---

## Milestone 9 — Production

Verify:

* production build
* environment variables
* database migrations
* RLS
* Stripe webhooks
* authentication
* AI API
* credit safety

Then deploy to Vercel.

---

# 55. Definition of Done

MVP is complete when a real user can:

```text
Visit website
↓
Sign up
↓
Receive free credits
↓
Create project
↓
Analyze a drama
↓
View saved analysis
↓
Create story
↓
Generate multi-episode outline
↓
Generate episode script
↓
Edit script
↓
Use credits
↓
Subscribe with Stripe
↓
Receive subscription credits
↓
Continue generating
```

The entire flow must work without developer intervention.

---

# 56. Important Claude Code Instructions

Claude Code should work incrementally.

DO NOT generate the entire application blindly in one step.

For each milestone:

1. Inspect current repository
2. Explain implementation plan briefly
3. Implement
4. Run type checking
5. Run lint
6. Run tests
7. Fix errors
8. Update README if necessary
9. Summarize changes
10. Wait for next milestone

If a required external service is not configured yet:

* create the integration
* provide setup instructions
* use safe development fallbacks where appropriate
* do not hard-code fake production credentials

---

# 57. Important Coding Rules

Use:

* TypeScript strict mode
* Server-side secrets
* Zod validation
* reusable components
* reusable services
* clear naming
* small functions
* meaningful error messages

Avoid:

* `any` unless unavoidable
* duplicated business logic
* giant components
* hard-coded API keys
* hard-coded pricing
* hard-coded credit costs
* client-side authorization
* direct database access from arbitrary client components

---

# 58. Future-Proofing

Although MVP should remain simple, design these abstractions now:

```text
AIProvider
TTSProvider
ImageProvider
VideoProvider
CreditService
BillingService
GenerationService
```

Only implement the providers actually needed for MVP.

The purpose is to prevent the application from becoming tightly coupled to one AI vendor.

---

# 59. Product Principle

The core product should NOT be:

> "Generate an AI video."

The core product should become:

> "Help creators systematically produce short dramas that are structured for short-form audiences."

Therefore, the most valuable intellectual property should eventually be:

* drama analysis
* story structures
* retention patterns
* episode structures
* character systems
* production workflow
* content performance data

AI models themselves should remain replaceable infrastructure.

---

# 60. First Task for Claude Code

When this specification is provided to Claude Code, do NOT immediately implement everything.

First:

1. Inspect the repository.
2. Confirm whether the repository is empty.
3. Initialize the Next.js application if necessary.
4. Install the required dependencies.
5. Create the initial project structure.
6. Create `.env.example`.
7. Create `README.md`.
8. Create `PROJECT_SPEC.md`.
9. Set up Supabase integration.
10. Set up the initial database migration.
11. Set up authentication.
12. Make the application run locally.
13. Run:

```bash
npm run lint
npm run build
```

14. Fix all errors.

Then stop and report:

```text
Foundation complete.

Implemented:
- ...
- ...
- ...

Next milestone:
SaaS shell + dashboard
```

Do not proceed to later milestones until the current milestone is stable.

---

# 61. Success Criteria

The MVP should be judged by whether real users can complete the core workflow, not by the number of features.

The first important metric is:

```text
Visitor
→ Signup
→ First AI generation
→ Second generation
→ Paid subscription
```

The first business objective is to validate whether creators will pay for AI short-drama intelligence and writing assistance.

Video generation should only be added after the core workflow demonstrates real user demand.
