<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project conventions

- Product spec and milestone plan: `PROJECT_SPEC.md`. Implement one milestone at a time.
- Node 24 (`.nvmrc`); Supabase libraries need Node >= 22.
- Next.js 16: request interception lives in `proxy.ts` (not `middleware.ts`); `cookies()`, `params` and `searchParams` are async.
- Query tables only through `lib/db/*` (server-only, user's RLS client) or `lib/credits/*` (credit service; the only user of the service-role client). Take ownership from the session, never from input. RLS is the final authority.
- Validate every server action input with Zod (`lib/validation/*`). Show users only messages from `lib/errors.ts` or `lib/credits/errors.ts`.
- Schema changes go in a new file under `supabase/migrations/`, then `npm run db:types:local` (types/database.ts is generated — never hand-edit). Add RLS tests to `scripts/db/rls-test.sql` (credits: `scripts/db/credits-test.sql`).
- Next.js memoizes identical GET fetches within one render: a Supabase read after a write in the same request must opt out (`.abortSignal(new AbortController().signal)`), see `lib/db/credits.ts`.
- Product name/copy only via `lib/config/brand.ts`; navigation only via `lib/config/navigation.ts`; plans via `lib/config/plans.ts`.
- User feedback: `toast` from `sonner` for in-place actions; `withNotice()` + FlashToast after redirects. Never build buttons for unreleased features that appear to work — disable them or link to the placeholder page.
- Credits: mutate only via `lib/credits/service.ts` (server-only) → the credit DB functions. Never update `credit_balances` or insert/delete `credit_transactions` directly (triggers reject it), and never expose a client path that grants credits or lets a user choose an amount or user id.
- Every credit change is a ledger entry; deductions are atomic in the database; balances can never go negative. Pass a stable `referenceId` (job id, Stripe event id, admin action id) for anything retryable. Credit amounts and costs come from `lib/config/credits.ts`.
- Before finishing: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:db`, `npm run build` (and `npm run test:integration` when the local stack is running).
