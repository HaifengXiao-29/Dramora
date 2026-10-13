import type { Metadata } from "next";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireUser } from "@/lib/auth/session";
import { getCurrentProfile } from "@/lib/db/profiles";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { titleTemplate } from "@/lib/seo";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return {
    // An object (not a string) keeps the product-name suffix on nested pages.
    title: {
      default: getAppI18n(locale).m.shell.title, // the root template appends the product name
      template: titleTemplate(locale),
    },
    robots: { index: false, follow: false },
  };
}

export default async function DashboardLayout({
  children,
}: LayoutProps<"/dashboard">) {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();
  const i18n = getAppI18n(await getRequestLocale());

  return (
    <DashboardShell
      user={{
        email: profile?.email ?? user.email,
        displayName: profile?.displayName ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
      }}
      i18n={i18n}
    >
      {children}
    </DashboardShell>
  );
}
