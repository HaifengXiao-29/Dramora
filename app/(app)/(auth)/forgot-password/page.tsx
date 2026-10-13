import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { getCurrentUser } from "@/lib/auth/session";
import { isSupabaseConfigured } from "@/lib/env";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";

import { ForgotPasswordForm } from "./forgot-password-form";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.account.forgotPassword.title,
    // Never indexed: the (auth) layout sets the robots policy for every auth page.
  };
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ForgotPasswordPage(props: PageProps<"/forgot-password">) {
  const [searchParams, user] = await Promise.all([props.searchParams, getCurrentUser()]);
  const error = firstParam(searchParams.error);
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.account.forgotPassword;

  return (
    <AuthCard
      title={m.title}
      description={m.description}
      footer={
        <p>
          {rich(m.footer, {
            link: (text) => (
              <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
                {text}
              </Link>
            ),
          })}
        </p>
      }
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice i18n={i18n} /> : null}
      {/* Signed in (e.g. from Settings): their own address, from the session.
          The expired-link notice lives in the form, which hides it once a new link is sent. */}
      <ForgotPasswordForm defaultEmail={user?.email ?? undefined} linkExpired={error === "link_expired"} />
    </AuthCard>
  );
}
