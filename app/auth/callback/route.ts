import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { signedInUserId } from "@/lib/auth/claims";
import { RECOVERY_LINK_EXPIRED, RECOVERY_PATHS, markRecovery } from "@/lib/auth/recovery";
import { ROUTES, safeRedirectPath, sameOriginUrl } from "@/lib/auth/redirect";
import { endLocalSession } from "@/lib/auth/session-cookies";
import { unverifiedSession } from "@/lib/auth/stored-session";
import { allowCallbackAttempt } from "@/lib/auth/throttle";
import { isSupabaseConfigured } from "@/lib/env";
import { syncLocaleAfterSignIn } from "@/lib/i18n/sync";
import { logger } from "@/lib/logger";
import { withNotice } from "@/lib/notices";
import { createClient } from "@/lib/supabase/server";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

/**
 * The only token-hash links this app sends: signup confirmation, verified as
 * type "signup" — GoTrue then looks up confirmation tokens only. ("email" is
 * NOT accepted: GoTrue's "email" type also accepts recovery and magic-link
 * token hashes, verified against the local stack.) Password reset uses the
 * browser-bound `?code=` flow only.
 */
const CONFIRMATION_OTP_TYPES = ["signup"] as const satisfies readonly EmailOtpType[];

function isConfirmationOtpType(value: string | null): value is (typeof CONFIRMATION_OTP_TYPES)[number] {
  return value !== null && (CONFIRMATION_OTP_TYPES as readonly string[]).includes(value);
}

/**
 * True when the exchanged code came from a password reset requested in this
 * browser: auth-js tags the PKCE verifier stored by `resetPasswordForEmail`
 * and returns `redirectType: "recovery"` (not in its declared result type).
 */
function isRecoveryExchange(data: object | null): boolean {
  return data !== null && "redirectType" in data && data.redirectType === "recovery";
}

/**
 * Ends the session a confirmation link just created (lib/auth/session-cookies.ts:
 * local sign-out, or this browser's session cookies deleted directly when
 * that fails).
 */
async function endConfirmationSession(supabase: SupabaseClient): Promise<void> {
  const failure = await endLocalSession(supabase.auth);
  if (failure) logger.warn("auth.callback_sign_out_failed", { code: failure });
}

/**
 * Sign-in page after a confirmation: a fixed notice, and the sanitized
 * `next` for the login form to continue to.
 */
function confirmedLoginUrl(next: string, requestUrl: string): URL {
  const query = new URLSearchParams({ next });
  return sameOriginUrl(withNotice(`${ROUTES.login}?${query}`, "email-confirmed"), requestUrl, ROUTES.login);
}

/**
 * Landing route for links in Supabase Auth emails (signup confirmation and
 * password reset).
 *
 * - `?code=` (PKCE, the default): the code can only be exchanged by the
 *   browser that started the flow (its verifier cookie), so it can't be used
 *   to sign someone else in. A password reset link (`next=/reset-password`)
 *   marks this browser for the reset page only when the exchanged session
 *   really is a recovery; otherwise, and when it can't be used, it leads back
 *   to "forgot password", not to sign-in.
 * - `?token_hash=&type=` (optional confirmation template, README → Supabase
 *   setup): works in any browser, which is the point for confirmation but
 *   means a link from someone else would sign this browser into their
 *   account. So it is accepted only for signup confirmation, never for the
 *   reset page, and never replaces a session this browser already has.
 *
 * A confirmation never leaves this browser signed in: only a real password
 * reset ending on the reset page keeps its session. Every other successful
 * link (a signup confirmation by code or token hash, or a code that can't
 * open the reset page) has its new session ended, and confirmations continue
 * to the sign-in page with a notice and `next`.
 * Why: Supabase lets anyone register an address that isn't confirmed yet,
 * and a later signup for that address keeps the first registrant's
 * password (it only re-sends the confirmation). If confirming signed the
 * real owner in, they would use — and pay into — an account whose password
 * someone else set. Requiring a password sign-in after confirmation means
 * the owner's confirmation can't hand them an attacker-controlled account:
 * an owner whose password was pre-set gets "Incorrect email or password"
 * and resets it, which replaces the password and signs out other sessions.
 *
 * `next` is sanitized to a same-origin path, and every redirect is checked
 * to stay on the request's origin.
 *
 * Before a code or token hash is sent to Supabase, this client's link budget
 * is counted (lib/auth/throttle.ts): Supabase's own verification limits
 * count this server's IP for every user, so anyone could otherwise use them
 * up with made-up links. A refused link isn't used (it still works later)
 * and gets the same answer as a link that can't be used.
 *
 * A token hash isn't used either while the request proxy couldn't tell
 * whether this browser has a session (lib/supabase/proxy.ts: over its
 * refresh budget, or past the deadline), since it could replace that
 * session. A cookie the proxy found isn't a session at all is no session to
 * replace.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const next = safeRedirectPath(searchParams.get("next"));
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const nextUrl = sameOriginUrl(next, request.url);
  const isRecovery = nextUrl.pathname === RECOVERY_PATHS.reset;

  // The links that would be sent to Supabase: a code, or a signup token hash
  // that may be used here (never one for the reset page).
  const flow = code ? "code" : tokenHash && isConfirmationOtpType(type) && !isRecovery ? "token_hash" : null;
  // Whether the proxy verified this browser's session (null: it did).
  const unverified = unverifiedSession(request.headers);

  if (isSupabaseConfigured()) {
    const supabase = await createClient();

    if (flow === "token_hash" && unverified && unverified !== "malformed") {
      // Can't tell whether a session would be replaced: not used, not counted.
      logger.warn("auth.callback_otp_session_unverified", { reason: unverified });
    } else if (flow && !(await allowCallbackAttempt())) {
      // Answered like an unusable link, without asking Supabase.
      logger.warn("auth.callback_throttled", { flow, isRecovery });
    } else if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        // The only session this route keeps: a password reset requested in
        // this browser, on its way to the reset page.
        if (isRecovery && isRecoveryExchange(data) && data.user) {
          await markRecovery(data.user.id);
          // The reset page follows the account's language.
          await syncLocaleAfterSignIn(supabase, data.user.id);
          return NextResponse.redirect(nextUrl);
        }
        await endConfirmationSession(supabase);
        if (!isRecovery) {
          logger.info("auth.callback_confirmed", { userId: data.user?.id });
          return NextResponse.redirect(confirmedLoginUrl(next, request.url));
        }
        // A code that isn't a reset: the reset page won't accept it.
        logger.warn("auth.callback_recovery_not_recovery", { userId: data.user?.id });
      } else {
        logger.warn("auth.callback_code_failed", { code: error.code });
      }
    } else if (tokenHash && isConfirmationOtpType(type) && !isRecovery) {
      // Checked before the link is used, so a refused link stays unused. (A
      // cookie the proxy found isn't a session is hidden from auth-js,
      // lib/supabase/server.ts: no session.)
      const { data: current, error: claimsError } = await supabase.auth.getClaims();
      // An anonymous session isn't an account: confirming may replace it.
      const currentUserId = signedInUserId(current?.claims);
      if (currentUserId) {
        logger.info("auth.callback_otp_skipped_signed_in", { userId: currentUserId });
        return NextResponse.redirect(new URL(withNotice(ROUTES.dashboard, "already-signed-in"), request.url));
      }
      if (claimsError) {
        // Can't tell whether a session would be replaced: don't risk it.
        logger.warn("auth.callback_otp_session_check_failed", { code: claimsError.code });
      } else {
        const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
        if (!error) {
          await endConfirmationSession(supabase);
          logger.info("auth.callback_confirmed", { userId: data.user?.id });
          return NextResponse.redirect(confirmedLoginUrl(next, request.url));
        }
        logger.warn("auth.callback_otp_failed", { code: error.code });
      }
    } else if (tokenHash) {
      logger.warn("auth.callback_otp_refused", { type: isConfirmationOtpType(type) ? type : "other", isRecovery });
    }
  }

  if (isRecovery) {
    return NextResponse.redirect(new URL(RECOVERY_LINK_EXPIRED, request.url));
  }

  const loginUrl = new URL(ROUTES.login, request.url);
  loginUrl.searchParams.set("error", "confirmation_failed");
  return NextResponse.redirect(loginUrl);
}
