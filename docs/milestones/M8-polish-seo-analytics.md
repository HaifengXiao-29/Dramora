# Milestone 8 — Product Polish, SEO & Analytics

## Objective

Turn the functional SaaS into a coherent, measurable product.

Focus on:

* UX quality
* onboarding
* SEO
* analytics
* discoverability
* accessibility
* performance
* error handling

Do not introduce major new AI capabilities.

---

# 1. Product UX Audit

Review the entire application.

Audit:

* landing page
* signup
* login
* dashboard
* projects
* analyzer
* stories
* episodes
* credits
* billing
* settings

Fix inconsistent UI patterns.

Ensure every page has:

* loading state
* error state
* empty state where applicable
* mobile layout
* desktop layout
* accessibility support

---

# 2. Onboarding

Create a lightweight onboarding experience.

Possible elements:

* explanation of product
* first-project creation
* first analyzer action
* credit explanation
* recommended next action

Do not force unnecessary onboarding.

Avoid introducing a complicated onboarding state machine unless needed.

---

# 3. Analytics

Introduce product analytics using an appropriate architecture.

Track meaningful events such as:

* signup
* project_created
* analyzer_started
* analyzer_completed
* story_generated
* episode_generated
* credits_used
* checkout_started
* checkout_completed

Do not collect unnecessary personal data.

Centralize analytics event definitions.

Do not scatter arbitrary event names throughout the application.

---

# 4. Funnel Tracking

Build enough instrumentation to understand:

```text
Visitor
  ↓
Signup
  ↓
Project
  ↓
Analyzer
  ↓
Story
  ↓
Episode
  ↓
Paid subscription
```

The exact analytics provider may follow the existing project configuration.

Do not add an expensive analytics provider without authorization.

---

# 5. SEO

Improve public pages.

Implement:

* metadata
* titles
* descriptions
* Open Graph
* Twitter metadata where applicable
* canonical URLs
* sitemap
* robots configuration
* structured data where appropriate

Only expose public pages that are intended to be indexed.

Do not expose authenticated/private pages to search engines.

---

# 6. SEO Content

Create a scalable foundation for public SEO content.

Potential pages:

* AI short drama analyzer
* AI story generator
* AI episode generator
* short drama production tools
* educational pages

Avoid generating hundreds of low-quality SEO pages.

Content should be useful and clearly associated with the actual product.

---

# 7. Performance

Audit:

* server rendering
* client components
* image loading
* unnecessary JavaScript
* duplicate requests
* database queries
* API calls

Fix obvious performance issues.

Do not prematurely optimize low-impact areas.

---

# 8. Accessibility

Review:

* keyboard navigation
* focus states
* labels
* semantic headings
* form errors
* color contrast
* screen-reader behavior
* modal behavior

Fix important accessibility issues.

---

# 9. Error Monitoring

Add production-appropriate error monitoring if the chosen provider/configuration is available.

Do not expose internal stack traces to users.

Users should receive useful error messages.

---

# 10. Account UX

Review:

* password reset
* session handling
* logout
* settings
* account deletion behavior where already specified
* billing status
* credits

Do not silently change security-sensitive behavior.

---

# 11. Responsive QA

Test major workflows at:

* mobile
* tablet
* desktop

Pay special attention to:

* analyzer
* story workspace
* episode workspace
* billing
* dashboard navigation

---

# 12. Testing

Add tests for:

* analytics event contracts
* SEO metadata where appropriate
* authenticated/private route behavior
* onboarding
* responsive-critical components where practical

Run complete existing test suite.

---

# 13. Completion Criteria

M8 is complete when:

* major workflows have consistent UX
* analytics events are implemented
* SEO infrastructure is complete
* public/private indexing boundaries are correct
* onboarding works
* accessibility review is complete
* responsive review is complete
* performance issues identified and addressed
* error handling is production appropriate
* tests/build/lint/typecheck pass
* changes are committed and pushed

Do not implement major new product functionality.
