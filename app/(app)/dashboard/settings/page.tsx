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
import { getAppI18n, getMessages } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.account.settings.title,
  };
}

export default async function SettingsPage() {
  const { user } = await requireUser();
  const profile = await getCurrentProfile();
  const email = profile?.email ?? user.email;
  const locale = await getRequestLocale();
  const language = getMessages(locale).client.i18n.settings;
  const m = getAppI18n(locale).m.account.settings;
  // The address is rendered by the renderer, never put through the template.
  const emailText = () => <span className="font-medium text-foreground">{email}</span>;

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title={m.title} description={m.description} />

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>{m.profile.title}</h2>
          </CardTitle>
          <CardDescription>{m.profile.description}</CardDescription>
        </CardHeader>
        <CardContent>
          <ProfileForm displayName={profile?.displayName ?? null} email={email} />
        </CardContent>
      </Card>

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>{m.account.title}</h2>
          </CardTitle>
          <CardDescription>
            {profile
              ? rich(
                  m.account.memberSince,
                  { time: (date) => <time dateTime={profile.createdAt}>{date}</time> },
                  { date: formatDate(profile.createdAt, locale) },
                )
              : m.account.session}
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          <div className="flex flex-col gap-4 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {email ? rich(m.account.resetWithEmail, { email: emailText }) : m.account.reset}
            </p>
            <Button asChild variant="outline">
              <Link href="/forgot-password">
                <KeyRound aria-hidden="true" />
                {m.account.resetButton}
              </Link>
            </Button>
          </div>
          <div className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {/* logout() signs out globally (every session of this account), not just this browser. */}
              {email ? rich(m.account.signOutWithEmail, { email: emailText }) : m.account.signOut}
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
              <h2>{m.preferences.title}</h2>
            </CardTitle>
            <Badge variant="secondary">{m.preferences.badge}</Badge>
          </div>
          <CardDescription>{m.preferences.description}</CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
