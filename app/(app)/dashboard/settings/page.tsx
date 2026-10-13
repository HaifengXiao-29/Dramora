import { KeyRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { LogoutButton } from "@/components/auth/logout-button";
import { PageHeader } from "@/components/dashboard/page-header";
import { LanguageSettings } from "@/components/settings/language-settings";
import { ProfileForm } from "@/components/settings/profile-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { getMessages } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export const metadata: Metadata = {
  title: "Settings",
};

export default async function SettingsPage() {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();
  const email = profile?.email ?? user.email;
  const language = getMessages(await getRequestLocale()).client.i18n.settings;

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Settings" description="Manage your profile and account." />

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>Profile</h2>
          </CardTitle>
          <CardDescription>How you appear in the app.</CardDescription>
        </CardHeader>
        <CardContent>
          <ProfileForm displayName={profile?.displayName ?? null} email={email} />
        </CardContent>
      </Card>

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>Account</h2>
          </CardTitle>
          <CardDescription>
            {profile ? (
              <>
                Member since{" "}
                <time dateTime={profile.createdAt}>{formatDate(profile.createdAt)}</time>.
              </>
            ) : (
              "Your sign-in session."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          <div className="flex flex-col gap-4 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              Change your password with a reset link sent to{" "}
              {email ? <span className="font-medium text-foreground">{email}</span> : "your email"}.
            </p>
            <Button asChild variant="outline">
              <Link href="/forgot-password">
                <KeyRound aria-hidden="true" />
                Reset password
              </Link>
            </Button>
          </div>
          <div className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {/* logout() signs out globally (every session of this account), not just this browser. */}
              Sign out of {email ? <span className="font-medium text-foreground">{email}</span> : "your account"} on all your
              devices.
            </p>
            <LogoutButton />
          </div>
        </CardContent>
      </Card>

      {/* R-14: the interface language (data-slot: the golden English renders leave this card out). */}
      <div data-slot="language-switcher">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2 id="language-settings-title">{language.title}</h2>
            </CardTitle>
            <CardDescription>{language.description}</CardDescription>
          </CardHeader>
          <CardContent>
            <LanguageSettings />
          </CardContent>
        </Card>
      </div>

      <Card className="shadow-xs">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              <h2>Preferences</h2>
            </CardTitle>
            <Badge variant="secondary">Coming soon</Badge>
          </div>
          <CardDescription>
            Notification, appearance and default project settings will appear here.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
