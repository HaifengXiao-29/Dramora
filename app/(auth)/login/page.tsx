import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginFooter, LoginForm } from "@/components/auth/login-form";
import { Notice, NotConfiguredNotice } from "@/components/auth/notice";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";

export const metadata: Metadata = {
  title: "Sign in",
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage(props: PageProps<"/login">) {
  const searchParams = await props.searchParams;
  const rawNext = firstParam(searchParams.next);
  const next = rawNext ? safeRedirectPath(rawNext) : undefined;
  const error = firstParam(searchParams.error);

  return (
    <AuthCard
      title="Welcome back"
      description="Sign in to continue to your projects."
      footer={<LoginFooter />}
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice /> : null}
      {error === "confirmation_failed" ? (
        <Notice variant="warning">
          That confirmation link is invalid or has expired. Please sign in or
          sign up again.
        </Notice>
      ) : next ? (
        <Notice>{ERROR_MESSAGES.UNAUTHORIZED}</Notice>
      ) : null}
      <LoginForm next={next} />
    </AuthCard>
  );
}
