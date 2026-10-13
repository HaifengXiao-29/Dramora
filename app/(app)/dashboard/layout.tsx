import type { Metadata } from "next";

import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireUser } from "@/lib/auth/session";
import { getCurrentProfile } from "@/lib/db/profiles";
import { brand } from "@/lib/config/brand";

export const metadata: Metadata = {
  // An object (not a string) keeps the product-name suffix on nested pages.
  title: {
    default: "Dashboard", // the root template appends the product name
    template: `%s · ${brand.productName}`,
  },
  robots: { index: false, follow: false },
};

export default async function DashboardLayout({
  children,
}: LayoutProps<"/dashboard">) {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();

  return (
    <DashboardShell
      user={{
        email: profile?.email ?? user.email,
        displayName: profile?.displayName ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
      }}
    >
      {children}
    </DashboardShell>
  );
}
