import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginFooter, LoginForm } from "@/components/auth/login-form";
import { Notice, NotConfiguredNotice } from "@/components/auth/notice";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";
import { NOTICES, NOTICE_PARAM, type NoticeCode } from "@/lib/notices";

export const metadata: Metadata = {
  title: "Sign in",
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `?notice=` codes this page shows inline (fixed text from lib/notices.ts;
 * auth pages have no FlashToast). /auth/callback sends confirmed signups
 * here: confirming never signs the browser in. So does the reset page's
 * Cancel, which signs the browser out.
 */
const LOGIN_NOTICES: readonly NoticeCode[] = ["email-confirmed", "password-reset-cancelled"];

function loginNotice(code: string | undefined): string | null {
  const known = LOGIN_NOTICES.find((candidate) => candidate === code);
  return known ? NOTICES[known] : null;
}

export default async function LoginPage(props: PageProps<"/login">) {
  const searchParams = await props.searchParams;
  const rawNext = firstParam(searchParams.next);
  const next = rawNext ? safeRedirectPath(rawNext) : undefined;
  const error = firstParam(searchParams.error);
  const notice = loginNotice(firstParam(searchParams[NOTICE_PARAM]));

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
      ) : notice ? (
        <Notice>{notice}</Notice>
      ) : next ? (
        <Notice>{ERROR_MESSAGES.UNAUTHORIZED}</Notice>
      ) : null}
      <LoginForm next={next} />
    </AuthCard>
  );
}
