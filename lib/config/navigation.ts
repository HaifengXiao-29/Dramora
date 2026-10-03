import {
  BookOpen,
  Coins,
  CreditCard,
  FolderKanban,
  LayoutDashboard,
  ScanSearch,
  Settings,
  type LucideIcon,
} from "lucide-react";

/**
 * The single navigation configuration for the authenticated app. Used by the
 * desktop sidebar, the mobile drawer and the header breadcrumb.
 */

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Match only the exact path (used for the dashboard root). */
  exact?: boolean;
  /** Feature not released yet; shown with a "Soon" badge. */
  comingSoon?: boolean;
};

export const DASHBOARD_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/projects", label: "Projects", icon: FolderKanban },
  { href: "/dashboard/analyzer", label: "Analyzer", icon: ScanSearch },
  { href: "/dashboard/stories", label: "Stories", icon: BookOpen },
  { href: "/dashboard/credits", label: "Credits", icon: Coins },
  { href: "/dashboard/billing", label: "Billing", icon: CreditCard },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

export function isNavItemActive(pathname: string, item: NavItem): boolean {
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export type Breadcrumb = { label: string; href?: string };

/**
 * Breadcrumb trail for a dashboard path, e.g.
 * /dashboard/projects/123 → Projects › Project details.
 * The last crumb is the current page and has no href.
 */
export function getBreadcrumbs(pathname: string): Breadcrumb[] {
  // Checkout return pages live outside /dashboard but belong to Billing.
  if (pathname.startsWith("/billing/")) {
    return [
      { label: "Billing", href: "/dashboard/billing" },
      { label: pathname.startsWith("/billing/success") ? "Checkout complete" : "Checkout canceled" },
    ];
  }

  const section = [...DASHBOARD_NAV]
    .reverse()
    .find((item) => isNavItemActive(pathname, item));

  if (!section) return [{ label: "Dashboard" }];
  if (pathname === section.href) return [{ label: section.label }];

  const rest = pathname.slice(section.href.length + 1).split("/")[0];
  const child =
    section.href === "/dashboard/projects"
      ? rest === "new"
        ? "New project"
        : "Project details"
      : section.href === "/dashboard/analyzer"
        ? "Analysis"
        : section.href === "/dashboard/stories"
          ? rest === "new"
            ? "New story"
            : "Story"
          : "Details";

  return [{ label: section.label, href: section.href }, { label: child }];
}

// ------------------------------------------------------------- marketing site

export type MarketingLink = { href: string; label: string };

/** Header links on the public site, in page order. */
export const MARKETING_NAV: MarketingLink[] = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#product", label: "Product" },
  { href: "/#pricing", label: "Pricing" },
];

/** The mobile menu adds the FAQ. */
export const MARKETING_MENU: MarketingLink[] = [...MARKETING_NAV, { href: "/#faq", label: "FAQ" }];

export const MARKETING_FOOTER_NAV: MarketingLink[] = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#product", label: "Product" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
];

export const MARKETING_AUTH = {
  // Same verb as the sign-in page.
  login: { href: "/login", label: "Sign in" },
  signup: { href: "/signup", label: "Get started" },
} as const satisfies Record<string, MarketingLink>;
