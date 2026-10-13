"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { MobileNav } from "@/components/dashboard/mobile-nav";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import type { ShellUser } from "@/components/dashboard/user-menu";
import { getBreadcrumbs } from "@/lib/config/navigation";

/** Top bar: mobile menu button and the current page's breadcrumb. */
export function AppHeader({ user }: { user: ShellUser }) {
  const crumbs = getBreadcrumbs(usePathname());

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6 lg:px-8">
      <MobileNav user={user} />
      <nav aria-label="Breadcrumb" className="min-w-0">
        <ol className="flex items-center gap-1.5 text-sm">
          {crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            return (
              <li key={crumb.label} className="flex min-w-0 items-center gap-1.5">
                {index > 0 ? (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : null}
                {isLast || !crumb.href ? (
                  <span aria-current={isLast ? "page" : undefined} className="truncate font-medium">
                    {crumb.label}
                  </span>
                ) : (
                  <Link
                    href={crumb.href}
                    className="truncate rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {crumb.label}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <LanguageSwitcher variant="app" className="ml-auto" />
    </header>
  );
}
