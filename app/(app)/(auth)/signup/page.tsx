import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { SignupFooter, SignupForm } from "@/components/auth/signup-form";
import { isSupabaseConfigured } from "@/lib/env";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.account.signup.title,
  };
}

export default async function SignupPage() {
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.account.signup;

  return (
    <AuthCard
      title={m.title}
      description={m.description}
      footer={<SignupFooter />}
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice i18n={i18n} /> : null}
      <SignupForm />
    </AuthCard>
  );
}
