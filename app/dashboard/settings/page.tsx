import type { Metadata } from "next";

import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getCurrentProfile } from "@/lib/db/profiles";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = {
  title: "Settings",
};

export default async function SettingsPage() {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();

  const details = [
    { label: "Email", value: profile?.email ?? user.email ?? "—" },
    { label: "Display name", value: profile?.displayName ?? "Not set" },
    {
      label: "Member since",
      value: profile ? (
        <time dateTime={profile.createdAt}>{formatDate(profile.createdAt)}</time>
      ) : (
        "—"
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Manage your account." />

      <Card>
        <CardHeader>
          <CardTitle>Account</CardTitle>
          <CardDescription>Your sign-in and profile information.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y text-sm">
            {details.map((item) => (
              <div
                key={item.label}
                className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:justify-between"
              >
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd className="font-medium break-all">{item.value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <ComingSoon
        title="Profile & security"
        description="Edit your profile and manage your sign-in settings."
        plannedItems={[
          "Edit display name and avatar",
          "Change email and password",
          "Delete account",
        ]}
      />
    </div>
  );
}
