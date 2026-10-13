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

import { EN_APP, type AppI18n, type AppMessages } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * The single navigation configuration for the authenticated app. Used by the
 * desktop sidebar, the mobile drawer and the header breadcrumb.
 *
 * Client-safe and the app's only: it never imports the marketing navigation,
 * lib/config/release.ts or a Chinese dictionary (the dashboard's client
 * components import it; tests/i18n-app-boundary.test.ts). The words come
 * from the app's strings (`i18n.m.shell`, lib/i18n/app.ts); lib/config/navigation.ts
 * re-exports everything here.
 */

/** A section's stable id: its words are `i18n.m.shell.nav[key]`. */
export type NavKey = keyof AppMessages["shell"]["nav"];

export type NavItem = {
  key: NavKey;
  href: string;
  /** The English name (equals `EN_APP.m.shell.nav[key]`); screens show navItemLabel(). */
  label: string;
  icon: LucideIcon;
  /** Match only the exact path (used for the dashboard root). */
  exact?: boolean;
  /** Feature not released yet; shown with a "Soon" badge. */
  comingSoon?: boolean;
};

const EN_NAV = EN_APP.m.shell.nav;

export const DASHBOARD_NAV: NavItem[] = [
  { key: "dashboard", href: "/dashboard", label: EN_NAV.dashboard, icon: LayoutDashboard, exact: true },
  { key: "projects", href: "/dashboard/projects", label: EN_NAV.projects, icon: FolderKanban },
  { key: "analyzer", href: "/dashboard/analyzer", label: EN_NAV.analyzer, icon: ScanSearch },
  { key: "stories", href: "/dashboard/stories", label: EN_NAV.stories, icon: BookOpen },
  { key: "credits", href: "/dashboard/credits", label: EN_NAV.credits, icon: Coins },
  { key: "billing", href: "/dashboard/billing", label: EN_NAV.billing, icon: CreditCard },
  { key: "settings", href: "/dashboard/settings", label: EN_NAV.settings, icon: Settings },
];

/** A section's name in the page's language. */
export function navItemLabel(item: Pick<NavItem, "key">, i18n: AppI18n = EN_APP): string {
  return i18n.m.shell.nav[item.key];
}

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
 * href. Labels are in the page's language (English by default).
 */
export function getBreadcrumbs(pathname: string, i18n: AppI18n = EN_APP): Breadcrumb[] {
  const { nav, breadcrumbs: m } = i18n.m.shell;

  // Checkout return pages live outside /dashboard but belong to Billing.
  if (pathname.startsWith("/billing/")) {
    return [
      { label: nav.billing, href: "/dashboard/billing" },
      { label: pathname.startsWith("/billing/success") ? m.checkoutComplete : m.checkoutCanceled },
    ];
  }

  const episode = EPISODE_PATH.exec(pathname);
  if (episode) {
    const [, storyId, episodeNumber] = episode;
    return [
      { label: nav.stories, href: "/dashboard/stories" },
      { label: m.story, href: `/dashboard/stories/${storyId}` },
      { label: t(m.episode, { number: episodeNumber }) },
    ];
  }

  const section = [...DASHBOARD_NAV]
    .reverse()
    .find((item) => isNavItemActive(pathname, item));

  if (!section) return [{ label: nav.dashboard }];
  const sectionLabel = navItemLabel(section, i18n);
  if (pathname === section.href) return [{ label: sectionLabel }];

  const rest = pathname.slice(section.href.length + 1).split("/")[0];
  const child =
    section.href === "/dashboard/projects"
      ? rest === "new"
        ? m.newProject
        : m.projectDetails
      : section.href === "/dashboard/analyzer"
        ? m.analysis
        : section.href === "/dashboard/stories"
          ? rest === "new"
            ? m.newStory
            : m.story
          : m.details;

  return [{ label: sectionLabel, href: section.href }, { label: child }];
}
