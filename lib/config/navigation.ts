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

import { STAGES } from "@/lib/config/release";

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

/** /dashboard/stories/<story uuid>/episodes/<episode number> (the episode page). */
const EPISODE_PATH =
  /^\/dashboard\/stories\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/episodes\/([1-9]\d{0,2})$/i;

/**
 * Breadcrumb trail for a dashboard path, e.g.
 * /dashboard/projects/123 → Projects › Project details, or an episode page →
 * Stories › Story › Episode 3. The last crumb is the current page and has no
 * href.
 */
export function getBreadcrumbs(pathname: string): Breadcrumb[] {
  // Checkout return pages live outside /dashboard but belong to Billing.
  if (pathname.startsWith("/billing/")) {
    return [
      { label: "Billing", href: "/dashboard/billing" },
      { label: pathname.startsWith("/billing/success") ? "Checkout complete" : "Checkout canceled" },
    ];
  }

  const episode = EPISODE_PATH.exec(pathname);
  if (episode) {
    const [, storyId, episodeNumber] = episode;
    return [
      { label: "Stories", href: "/dashboard/stories" },
      { label: "Story", href: `/dashboard/stories/${storyId}` },
      { label: `Episode ${episodeNumber}` },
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

/**
 * Header links on the public site. "Tools" (the tools index) stands in for the
 * home page's "Product" section here so the bar fits from `md`; the footer
 * keeps both.
 */
export const MARKETING_NAV: MarketingLink[] = [
  { href: "/#how-it-works", label: "How it works" },
  { href: "/tools", label: "Tools" },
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

/**
 * The footer's Tools column: the index, then one page per AI tool, in
 * pipeline order. Names come from lib/config/release.ts; the pages and their
 * slugs from lib/content/tools.ts (not imported here, to keep the page copy
 * out of client bundles — tests/seo-content.test.ts keeps the two in sync).
 */
export const MARKETING_TOOLS_NAV: MarketingLink[] = [
  { href: "/tools", label: "All tools" },
  { href: "/tools/drama-analyzer", label: STAGES.analyze.tool },
  { href: "/tools/story-generator", label: STAGES.story.tool },
  { href: "/tools/episode-generator", label: STAGES.scenes.tool },
];

export const MARKETING_AUTH = {
  // Same verb as the sign-in page.
  login: { href: "/login", label: "Sign in" },
  signup: { href: "/signup", label: "Get started" },
} as const satisfies Record<string, MarketingLink>;
