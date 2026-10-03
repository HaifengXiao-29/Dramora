import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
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
 * request a new link.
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
      footer={<KeepPassword />}
    >
      <ResetPasswordForm email={context.user.email} />
    </AuthCard>
  );
}

/** The recovery link already signed the user in; keeping the old password is fine. */
function KeepPassword() {
  return (
    <p>
      Changed your mind?{" "}
      <Link href="/dashboard" className="font-medium text-foreground underline-offset-4 hover:underline">
        Go to your dashboard
      </Link>
    </p>
  );
}
