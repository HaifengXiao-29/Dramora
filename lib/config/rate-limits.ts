/**
 * Rate limits (client-safe numbers, so messages can quote them). Enforced on
 * the server by lib/rate-limit with the rate_limit_counters table. Windows are
 * fixed (aligned to the clock), so a burst at a window edge can reach up to
 * twice a limit — fine for abuse prevention, not meant for exact quotas.
 */

export type RateLimit = { limit: number; windowSeconds: number };

export const RATE_LIMITS = {
  /** Paid AI runs started per user (analyzer, story and episode tools together). */
  aiAttempts: { limit: 60, windowSeconds: 60 * 60 },
  /** AI runs that failed (and were refunded) per user per day: refunds don't cap provider spend. */
  aiFailures: { limit: 15, windowSeconds: 24 * 60 * 60 },
  /** AI runs of one user processing at the same time (counted from the runs themselves). */
  aiInFlight: { limit: 3, windowSeconds: 0 },
  /** Sign-in attempts per client and email, and per client. */
  loginPerEmail: { limit: 10, windowSeconds: 10 * 60 },
  loginPerClient: { limit: 50, windowSeconds: 10 * 60 },
  /** Sign-ups per client. */
  signupPerClient: { limit: 10, windowSeconds: 60 * 60 },
  /**
   * Password-reset emails per client and email (so nobody else can use up an
   * address's budget and hold back its owner's reset emails), and requests
   * per client. Supabase's per-address email frequency limits mail flooding.
   */
  resetPerEmail: { limit: 5, windowSeconds: 60 * 60 },
  resetPerClient: { limit: 20, windowSeconds: 60 * 60 },
  /** Auth email links used per client (/auth/callback: code exchanges and signup confirmations). */
  callbackPerClient: { limit: 10, windowSeconds: 10 * 60 },
  /**
   * Session refreshes per client: counted by the proxy only for a session
   * cookie that is about to expire, before Supabase is asked to refresh it.
   * Supabase's own refresh limit counts this server's IP for every user, so
   * one client must not be able to use it up.
   */
  sessionRefreshPerClient: { limit: 30, windowSeconds: 5 * 60 },
  /** Stories created per user per day (projects are capped per user in the database). */
  contentCreates: { limit: 100, windowSeconds: 24 * 60 * 60 },
  /** Free screenplay edits saved per user per day. */
  episodeEdits: { limit: 300, windowSeconds: 24 * 60 * 60 },
  /**
   * Free location edits per user per day (R-15 phase 2, decision S-8): adding,
   * saving, moving a scene, merging and removing locations together. Like the
   * other free edits it fails open; the per-story cap and the revision
   * compare-and-swap bound what an edit can do.
   */
  locationEdits: { limit: 300, windowSeconds: 24 * 60 * 60 },
  /**
   * Product-analytics rows (analytics_events) stored per user per day — a
   * backstop so no loop (e.g. creating and deleting projects) can grow the
   * table without bound. Well above a heavy day of real use (a run records 2–3
   * events, an edit 1, and edits alone are capped at 300); events past it are
   * still logged, just not stored. Funnel events that can't loop (signup,
   * verified Stripe events) are never counted: see lib/analytics/index.ts.
   */
  analyticsEvents: { limit: 1000, windowSeconds: 24 * 60 * 60 },
  /**
   * Media generations (images and clips, lib/media/quota.ts): a separate
   * budget from the text tools', so long-running clips never block them.
   * Jobs of one user not yet finished at the same time (counted from the jobs
   * themselves), jobs started per day, and failed (refunded) jobs per day that
   * the request may have caused (refusals, invalid output).
   */
  mediaInFlight: { limit: 2, windowSeconds: 0 },
  mediaAttempts: { limit: 30, windowSeconds: 24 * 60 * 60 },
  mediaFailures: { limit: 10, windowSeconds: 24 * 60 * 60 },
  /**
   * Worker runs the page's polling may start per user (refreshMediaAction,
   * lib/media/actions.ts): about one every 15 s, and only while the user has
   * a media job the worker still works on. Locally (no cron) this is what
   * moves a clip along; in production the per-minute cron does too. Extra
   * runs are harmless (jobs are leased), so the limiter failing open is fine.
   */
  mediaRefreshKicks: { limit: 4, windowSeconds: 60 },
} as const satisfies Record<string, RateLimit>;

export type RateLimitName = keyof typeof RATE_LIMITS;
