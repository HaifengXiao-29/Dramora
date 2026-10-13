import { Suspense } from "react";

import { AppHeader } from "@/components/dashboard/app-header";
import { AppSidebar } from "@/components/dashboard/app-sidebar";
import type { ShellUser } from "@/components/dashboard/user-menu";
import { FlashToast } from "@/components/feedback/flash-toast";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

type DashboardShellProps = {
  user: ShellUser;
  children: React.ReactNode;
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
};

/**
 * Authenticated app layout: sidebar + (header, page content). Its client
 * parts (sidebar, header) read the page's language from AppMessagesProvider.
 */
export function DashboardShell({ user, children, i18n = EN_APP }: DashboardShellProps) {
  return (
    <div className="flex min-h-full flex-1">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-3 focus:ring-ring/50"
      >
        {i18n.m.shell.skipToContent}
      </a>

      <AppSidebar user={user} />

      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader user={user} />
        {/* Focusable (not tabbable) so the skip link and in-page actions can move focus here. */}
        <main id="main" tabIndex={-1} className="flex-1 px-4 py-6 outline-none sm:px-6 sm:py-8 lg:px-10">
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>

      <Suspense fallback={null}>
        <FlashToast />
      </Suspense>
    </div>
  );
}
