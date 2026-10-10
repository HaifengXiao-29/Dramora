import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { cancelPasswordReset } from "@/lib/auth/password-actions";
import { RECOVERY_LINK_EXPIRED, hasRecovery } from "@/lib/auth/recovery";
import { getAuthContext } from "@/lib/auth/session";
import { isSupabaseConfigured } from "@/lib/env";

import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = {
  title: "Choose a new password",
  // Never indexed: the (auth) layout sets the robots policy for every auth page.
};

/**
 * Reached only through a password reset link (/auth/callback signs the user
 * in with a recovery session and marks this browser). Anyone else is sent to
 * request a new link. Leaves with a new password, or signed out (Cancel).
 */
export default async function ResetPasswordPage() {
  if (!isSupabaseConfigured()) {
    return (
      <AuthCard
        title="Choose a new password"
        description="Password reset is unavailable right now."
        footer={
          <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
            Back to sign in
          </Link>
        }
      >
        <NotConfiguredNotice />
      </AuthCard>
    );
  }

  const context = await getAuthContext();
  if (!context || !(await hasRecovery(context.user.id))) {
    redirect(RECOVERY_LINK_EXPIRED);
  }

  return (
    <AuthCard
      title="Choose a new password"
      description={
        context.user.email
          ? `Set a new password for ${context.user.email}.`
          : "Set a new password for your account."
      }
      footer={<CancelReset />}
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
function CancelReset() {
  return (
    <form action={cancelPasswordReset}>
      <p>
        Not now?{" "}
        <button type="submit" className="font-medium text-foreground underline-offset-4 hover:underline">
          Cancel and sign out
        </button>
      </p>
    </form>
  );
}
