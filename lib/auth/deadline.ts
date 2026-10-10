/**
 * A bound on how long a request waits for Supabase Auth to verify (and, when
 * it is about to expire, refresh) the session — in the request proxy and in
 * getAuthContext().
 *
 * Why: when the access token has expired and Supabase Auth answers 5xx or
 * can't be reached, auth-js retries the refresh with exponential backoff for
 * up to its 30-second tick (about 25 s and 8 calls per request), and every
 * request creates its own client, so its failure cooldown never applies.
 * Without a bound, an Auth incident stalls every page, public ones included.
 *
 * Healthy Supabase Auth answers in well under a second; past the deadline the
 * request counts as signed out (protected pages go to sign-in, public pages
 * render signed out). Cookies are never deleted or rewritten because of a
 * timeout. A refresh Supabase completes after the deadline is lost to this
 * request (its rotated tokens can't be written any more): the browser keeps
 * presenting the previous refresh token, which Supabase accepts again only
 * within its reuse interval (10 s by default) — after that the user has to
 * sign in again. That is the price of the bound, paid only while Supabase
 * Auth is slower than the deadline.
 */
export const AUTH_CHECK_DEADLINE_MS = 3_500;

/**
 * The proxy's own bound on the refresh-budget check (lib/auth/throttle.ts
 * allowSessionRefresh), inside AUTH_CHECK_DEADLINE_MS: a limiter that hangs
 * counts as unavailable and fails open like any limiter outage, so the
 * session is still verified in the time that is left — a slow
 * rate_limit_counters table must not sign users out.
 */
export const RATE_LIMIT_CHECK_DEADLINE_MS = 1_000;

export type DeadlineResult<T> = { timedOut: false; value: T } | { timedOut: true };

/**
 * Runs `work` until it settles or `ms` passes, whichever is first. On
 * timeout, `onTimeout` runs before the result is returned; the work keeps
 * running in the background (its result and any rejection are ignored).
 * A rejection before the deadline is passed on.
 */
export async function withDeadline<T>(
  work: () => Promise<T>,
  ms: number,
  onTimeout?: () => void,
): Promise<DeadlineResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<DeadlineResult<T>>((resolve) => {
    timer = setTimeout(() => {
      onTimeout?.();
      resolve({ timedOut: true });
    }, ms);
  });
  const finished = work().then((value): DeadlineResult<T> => ({ timedOut: false, value }));
  // A rejection after the deadline has nobody waiting for it.
  finished.catch(() => {});
  try {
    return await Promise.race([finished, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A fetch for a Supabase client whose every request is aborted once `signal`
 * fires: after the deadline, auth-js's remaining retries fail at once instead
 * of calling a struggling auth server again. Reads the global fetch at call
 * time.
 */
export function fetchWithSignal(signal: AbortSignal): typeof fetch {
  return (input, init) =>
    globalThis.fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });
}
