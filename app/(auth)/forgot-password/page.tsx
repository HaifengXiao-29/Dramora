import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { getCurrentUser } from "@/lib/auth/session";
import { isSupabaseConfigured } from "@/lib/env";

import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Reset your password",
  // Never indexed: the (auth) layout sets the robots policy for every auth page.
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ForgotPasswordPage(props: PageProps<"/forgot-password">) {
  const [searchParams, user] = await Promise.all([props.searchParams, getCurrentUser()]);
  const error = firstParam(searchParams.error);

  return (
    <AuthCard
      title="Reset your password"
      description="Enter the email you signed up with and we'll send you a link to choose a new password."
      footer={
        <p>
          Remembered it?{" "}
          <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice /> : null}
      {/* Signed in (e.g. from Settings): their own address, from the session.
          The expired-link notice lives in the form, which hides it once a new link is sent. */}
      <ForgotPasswordForm defaultEmail={user?.email ?? undefined} linkExpired={error === "link_expired"} />
    </AuthCard>
  );
}
