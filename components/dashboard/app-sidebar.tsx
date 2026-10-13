"use client";

import { Logo } from "@/components/brand/logo";
import { SidebarNav } from "@/components/dashboard/sidebar-nav";
import { UserMenu, type ShellUser } from "@/components/dashboard/user-menu";
import { useAppI18n } from "@/lib/i18n/app-client";

type SidebarContentProps = {
  user: ShellUser;
  /** Called after navigating (closes the mobile drawer). */
  onNavigate?: () => void;
};

/**
 * Sidebar contents — logo, navigation and current user. Rendered in the
 * desktop sidebar and inside the mobile drawer, so both stay identical.
 */
export function SidebarContent({ user, onNavigate }: SidebarContentProps) {
  const { locale } = useAppI18n();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center px-5">
        <Logo href="/dashboard" onClick={onNavigate} locale={locale} />
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-3">
        <SidebarNav onNavigate={onNavigate} />
      </div>
      <div className="shrink-0 border-t p-3">
        <UserMenu user={user} onNavigate={onNavigate} />
      </div>
    </div>
  );
}

export function AppSidebar({ user }: { user: ShellUser }) {
  return (
    <aside className="sticky top-0 hidden h-svh w-64 shrink-0 border-r bg-sidebar lg:block">
      <SidebarContent user={user} />
    </aside>
  );
}
