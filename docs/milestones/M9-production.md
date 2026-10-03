# Milestone 9 — Production Hardening

## Objective

Prepare ShortDrama AI for real production deployment.

This milestone focuses on reliability, security, deployment configuration, observability, migrations, and operational readiness.

Do not deploy to production automatically.

---

# 1. Production Environment Audit

Identify required environment variables.

Classify them:

* public
* server-only
* development-only
* production-only

Verify secrets are never exposed to client bundles.

Update `.env.example`.

Do not add real secrets to the repository.

---

# 2. Supabase Production

Review:

* migrations
* schema
* indexes
* constraints
* RLS
* storage policies
* authentication configuration

Verify migrations are reproducible from a clean database.

Do not perform destructive production migrations automatically.

---

# 3. Authentication

Audit:

* signup
* login
* logout
* password reset
* session expiration
* protected routes
* unauthorized access

Verify all server-side ownership comes from authenticated session state.

---

# 4. RLS Security Audit

Perform a comprehensive RLS review.

Test:

* user A cannot access user B's projects
* user A cannot access user B's analyses
* user A cannot access user B's stories
* user A cannot access user B's episodes
* user A cannot access user B's jobs
* user A cannot access user B's assets
* users cannot modify billing records
* users cannot mutate credits

Verify service-role access exists only in intended server-only paths.

---

# 5. Stripe Production Readiness

Audit:

* customer creation
* checkout
* billing portal
* subscriptions
* webhooks
* recurring credits
* cancellation
* payment failure
* idempotency

Verify test-mode and production configuration are clearly separated.

Do not switch to live Stripe mode automatically.

Do not create real subscriptions automatically.

---

# 6. AI Provider Production Readiness

Audit:

* API keys
* model configuration
* rate limits
* input limits
* output limits
* timeout behavior
* retry behavior
* failure/refund behavior
* cost controls

Prevent arbitrary user-controlled model selection.

---

# 7. Rate Limiting / Abuse Prevention

Identify endpoints that can generate meaningful cost.

At minimum review:

* AI analyzer
* story generation
* episode generation
* regeneration
* authentication
* webhooks

Implement reasonable rate limits where required by the existing architecture.

Do not introduce an overly complex distributed rate-limiting system unless necessary.

---

# 8. Reliability

Review:

* retries
* idempotency
* database transactions
* webhook replay
* AI failures
* network failures
* partial failures
* job recovery

Ensure a retry cannot accidentally:

* charge credits twice
* grant credits twice
* create duplicate subscriptions
* create duplicate jobs
* overwrite data unexpectedly

---

# 9. Observability

Ensure production failures can be diagnosed.

Include appropriate:

* structured server logs
* error reporting
* job status visibility
* webhook processing visibility
* billing failure visibility

Do not log:

* API keys
* passwords
* payment secrets
* unnecessary personal information

---

# 10. Database Backups / Recovery

Document:

* backup strategy
* migration strategy
* rollback limitations
* recovery expectations

Do not claim a backup capability exists unless verified.

---

# 11. Deployment

Prepare deployment configuration for the intended hosting environment.

Verify:

* build command
* environment variables
* Node version
* database configuration
* webhook URLs
* domain configuration
* storage configuration

Do not deploy to production without explicit authorization.

---

# 12. Security Review

Perform a final adversarial review covering:

* authentication
* authorization
* RLS
* secrets
* Stripe
* credits
* AI APIs
* storage
* file access
* API routes
* server actions
* input validation
* prompt injection
* abuse
* rate limits
* webhook security

Fix confirmed vulnerabilities.

---

# 13. Production Checklist

Create or update:

`docs/PRODUCTION_CHECKLIST.md`

Include:

* required environment variables
* Supabase configuration
* Stripe configuration
* AI provider configuration
* deployment steps
* webhook setup
* domain setup
* smoke tests
* rollback considerations

---

# 14. Completion Criteria

M9 is complete when:

* application is production-buildable
* environment configuration is documented
* RLS has been audited
* authentication has been audited
* credits have been audited
* Stripe has been audited
* AI integrations have been audited
* rate limits/abuse controls have been addressed
* observability is sufficient
* deployment procedure is documented
* production checklist exists
* tests pass
* build passes
* no production deployment has occurred without explicit authorization

---

# 15. Stop Conditions

STOP and report if:

* live production credentials are required
* a real payment/subscription would be created
* a destructive production migration is required
* production deployment requires user confirmation
* unexpected paid infrastructure is required

Do not guess credentials or production configuration.
