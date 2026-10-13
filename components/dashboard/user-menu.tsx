"use client";

import { ChevronsUpDown, CreditCard, Loader2, LogOut, Settings } from "lucide-react";
import Link from "next/link";
import { useTransition } from "react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logout } from "@/lib/auth/actions";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";

/** Only what the UI needs — no ids or tokens reach the client. */
export type ShellUser = {
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
};

function initials(user: ShellUser): string {
  const source = user.displayName || user.email || "?";
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((part) => part[0]);
  return (letters.join("") || "?").toUpperCase();
}

export function UserAvatar({ user, className }: { user: ShellUser; className?: string }) {
  return (
    <Avatar className={className}>
      {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt="" /> : null}
      <AvatarFallback className="text-xs">{initials(user)}</AvatarFallback>
    </Avatar>
  );
}

/** Sidebar footer: current user with a menu for settings, billing and sign-out. */
export function UserMenu({ user, onNavigate }: { user: ShellUser; onNavigate?: () => void }) {
  const [pending, startTransition] = useTransition();
  const { m } = useAppI18n();
  const name = user.displayName || user.email || m.shell.userMenu.fallbackName;
  const menuLabel = user.displayName || user.email ? m.shell.userMenu.label : m.shell.userMenu.fallbackLabel;
  const showEmail = Boolean(user.displayName && user.email);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-sidebar-accent"
        aria-label={t(menuLabel, { name })}
      >
        <UserAvatar user={user} className="size-8" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          {showEmail ? (
            <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
          ) : null}
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
        <DropdownMenuLabel className="font-normal">
          <p className="truncate text-sm font-medium text-foreground">{name}</p>
          {showEmail ? (
            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/dashboard/settings" onClick={onNavigate}>
            <Settings aria-hidden="true" />
            {m.shell.nav.settings}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/dashboard/billing" onClick={onNavigate}>
            <CreditCard aria-hidden="true" />
            {m.shell.nav.billing}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={pending}
          onSelect={() => startTransition(() => logout())}
        >
          {pending ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <LogOut aria-hidden="true" />
          )}
          {pending ? m.account.signingOut : m.account.signOut}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
