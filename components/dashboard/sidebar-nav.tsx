"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { DASHBOARD_NAV, isNavItemActive, navItemLabel } from "@/lib/config/app-navigation";
import { useAppI18n } from "@/lib/i18n/app-client";
import { cn } from "@/lib/utils";

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const i18n = useAppI18n();
  const m = i18n.m.shell.sidebar;

  return (
    <nav aria-label={m.label}>
      <ul className="space-y-0.5">
        {DASHBOARD_NAV.map((item) => {
          const active = isNavItemActive(pathname, item);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
                  active
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                )}
              >
                <Icon
                  className={cn("size-4 shrink-0", active && "text-brand")}
                  aria-hidden="true"
                />
                <span className="flex-1">{navItemLabel(item, i18n)}</span>
                {item.comingSoon ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="rounded-md border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground uppercase"
                    >
                      {m.soon}
                    </span>
                    <span className="sr-only">{m.comingSoon}</span>
                  </>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
