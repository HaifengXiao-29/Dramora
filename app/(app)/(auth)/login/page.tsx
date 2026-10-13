import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginFooter, LoginForm } from "@/components/auth/login-form";
import { Notice, NotConfiguredNotice } from "@/components/auth/notice";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { isSupabaseConfigured } from "@/lib/env";
import { ERROR_MESSAGES } from "@/lib/errors";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { NOTICES, NOTICE_PARAM, type NoticeCode } from "@/lib/notices";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.account.signIn,
  };
}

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
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.account.login;

  return (
    <AuthCard
      title={m.heading}
      description={m.description}
      footer={<LoginFooter />}
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice i18n={i18n} /> : null}
      {error === "confirmation_failed" ? (
        <Notice variant="warning">{m.confirmationFailed}</Notice>
      ) : notice ? (
        <Notice>{notice}</Notice>
      ) : next ? (
        <Notice>{ERROR_MESSAGES.UNAUTHORIZED}</Notice>
      ) : null}
      <LoginForm next={next} />
    </AuthCard>
  );
}
