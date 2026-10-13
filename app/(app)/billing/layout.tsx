import type { Metadata } from "next";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireUser } from "@/lib/auth/session";
import { getCurrentProfile } from "@/lib/db/profiles";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/** Checkout return pages use the same app shell as the dashboard. */
export default async function BillingReturnLayout({ children }: LayoutProps<"/billing">) {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();
  const locale = await getRequestLocale();

  return (
    <DashboardShell
      user={{
        email: profile?.email ?? user.email,
        displayName: profile?.displayName ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
      }}
      i18n={getAppI18n(locale)}
    >
      {children}
    </DashboardShell>
  );
}
