import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { cancelPasswordReset } from "@/lib/auth/password-actions";
import { RECOVERY_LINK_EXPIRED, hasRecovery } from "@/lib/auth/recovery";
import { getAuthContext } from "@/lib/auth/session";
import { isSupabaseConfigured } from "@/lib/env";
import type { AppI18n } from "@/lib/i18n/app";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";

import { ResetPasswordForm } from "./reset-password-form";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.account.resetPassword.title,
    // Never indexed: the (auth) layout sets the robots policy for every auth page.
  };
}

/**
 * Reached only through a password reset link (/auth/callback signs the user
 * in with a recovery session and marks this browser). Anyone else is sent to
 * request a new link. Leaves with a new password, or signed out (Cancel).
 */
export default async function ResetPasswordPage() {
  if (!isSupabaseConfigured()) {
    const i18n = getAppI18n(await getRequestLocale());
    const m = i18n.m.account.resetPassword;
    return (
      <AuthCard
        title={m.title}
        description={m.unavailable}
        footer={
          <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
            {m.backToSignIn}
          </Link>
        }
      >
        <NotConfiguredNotice i18n={i18n} />
      </AuthCard>
    );
  }

  const context = await getAuthContext();
  if (!context || !(await hasRecovery(context.user.id))) {
    redirect(RECOVERY_LINK_EXPIRED);
  }

  // getAuthContext() awaited connection(): from here on the request renders on
  // demand, so the language read can't meet a prerender signal (and it never
  // throws otherwise). Were it to fail all the same, the page stays English
  // rather than an error: the reset must stay reachable.
  const i18n = getAppI18n(await getRequestLocale().catch(() => DEFAULT_LOCALE));
  const m = i18n.m.account.resetPassword;

  return (
    <AuthCard
      title={m.title}
      description={
        context.user.email ? t(m.descriptionWithEmail, { email: context.user.email }) : m.description
      }
      footer={<CancelReset i18n={i18n} />}
    >
      <ResetPasswordForm email={context.user.email} />
    </AuthCard>
  );
}

/**
 * The only way out besides a new password: Cancel signs this browser out.
 * There is deliberately no "keep my password" link into the app. The reset
 * link signed the browser in and, for an address that wasn't confirmed yet,
 * confirmed it — and that account's password may have been chosen by someone
 * who registered the address first (lib/auth/password-actions.ts).
 */
function CancelReset({ i18n }: { i18n: AppI18n }) {
  return (
    <form action={cancelPasswordReset}>
      <p>
        {rich(i18n.m.account.resetPassword.cancel, {
          button: (text) => (
            <button type="submit" className="font-medium text-foreground underline-offset-4 hover:underline">
              {text}
            </button>
          ),
        })}
      </p>
    </form>
  );
}
