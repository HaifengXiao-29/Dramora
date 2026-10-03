import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { RECOVERY_LINK_EXPIRED, RECOVERY_PATHS, markRecovery } from "@/lib/auth/recovery";
import { ROUTES, safeRedirectPath } from "@/lib/auth/redirect";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";
import { withNotice } from "@/lib/notices";
import { createClient } from "@/lib/supabase/server";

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
 * `next` is sanitized to a same-origin path.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const next = safeRedirectPath(searchParams.get("next"));
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const isRecovery = new URL(next, request.url).pathname === RECOVERY_PATHS.reset;

  if (isSupabaseConfigured()) {
    const supabase = await createClient();

    if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        if (!isRecovery) return NextResponse.redirect(new URL(next, request.url));
        if (isRecoveryExchange(data) && data.user) {
          await markRecovery(data.user.id);
          return NextResponse.redirect(new URL(next, request.url));
        }
        // Signed in by a code that isn't a reset: the reset page won't accept it.
        logger.warn("auth.callback_recovery_not_recovery", { userId: data.user?.id });
      } else {
        logger.warn("auth.callback_code_failed", { code: error.code });
      }
    } else if (tokenHash && isConfirmationOtpType(type) && !isRecovery) {
      // Checked before the link is used, so a refused link stays unused.
      const { data: current, error: claimsError } = await supabase.auth.getClaims();
      if (current?.claims?.sub) {
        logger.info("auth.callback_otp_skipped_signed_in", { userId: current.claims.sub });
        return NextResponse.redirect(new URL(withNotice(ROUTES.dashboard, "already-signed-in"), request.url));
      }
      if (claimsError) {
        // Can't tell whether a session would be replaced: don't risk it.
        logger.warn("auth.callback_otp_session_check_failed", { code: claimsError.code });
      } else {
        const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
        if (!error) return NextResponse.redirect(new URL(next, request.url));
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
