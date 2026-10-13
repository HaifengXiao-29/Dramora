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

import { getStages } from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { siteNav as enNav } from "@/lib/i18n/messages/en/site";
import { siteNav as zhNav } from "@/lib/i18n/messages/zh-CN/site";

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
 * The marketing links' words (the `site` dictionaries' `nav`, review item
 * R-14), imported directly rather than through lib/i18n/messages so this
 * module stays client-safe (the dashboard's client components import it).
 */
const NAV_COPY: Readonly<Record<Locale, typeof enNav>> = { en: enNav, "zh-CN": zhNav };

type MarketingNav = {
  nav: MarketingLink[];
  menu: MarketingLink[];
  footer: MarketingLink[];
  tools: MarketingLink[];
  auth: Readonly<Record<"login" | "signup", MarketingLink>>;
};

function buildMarketingNav(locale: Locale): MarketingNav {
  const copy = NAV_COPY[locale];
  const stages = getStages(locale);

  /**
   * Header links on the public site. "Tools" (the tools index) stands in for
   * the home page's "Product" section here so the bar fits from `md`; the
   * footer keeps both.
   */
  const nav: MarketingLink[] = [
    { href: "/#how-it-works", label: copy.howItWorks },
    { href: "/tools", label: copy.tools },
    { href: "/#pricing", label: copy.pricing },
  ];

  return {
    nav,
    /** The mobile menu adds the FAQ. */
    menu: [...nav, { href: "/#faq", label: copy.faq }],
    footer: [
      { href: "/#how-it-works", label: copy.howItWorks },
      { href: "/#product", label: copy.product },
      { href: "/#pricing", label: copy.pricing },
      { href: "/#faq", label: copy.faq },
    ],
    /**
     * The footer's Tools column: the index, then one page per AI tool, in
     * pipeline order. Names come from lib/config/release.ts; the pages and
     * their slugs from lib/content/tools.ts (not imported here, to keep the
     * page copy out of client bundles — tests/seo-content.test.ts keeps the
     * two in sync).
     */
    tools: [
      { href: "/tools", label: copy.allTools },
      { href: "/tools/drama-analyzer", label: stages.analyze.tool },
      { href: "/tools/story-generator", label: stages.story.tool },
      { href: "/tools/episode-generator", label: stages.scenes.tool },
    ],
    auth: {
      login: { href: "/login", label: copy.signIn },
      signup: { href: "/signup", label: copy.getStarted },
    },
  };
}

const marketingNavs = new Map<Locale, MarketingNav>();

/**
 * The public site's links in an interface language. Hrefs are English paths:
 * callers localize the public ones with localizedPath; the auth links
 * (/login, /signup) never get a prefix.
 */
export function getMarketingNav(locale: Locale = DEFAULT_LOCALE): MarketingNav {
  let links = marketingNavs.get(locale);
  if (!links) {
    links = buildMarketingNav(locale);
    marketingNavs.set(locale, links);
  }
  return links;
}

/** The English links (getMarketingNav("en")). */
export const MARKETING_NAV: MarketingLink[] = getMarketingNav("en").nav;
export const MARKETING_MENU: MarketingLink[] = getMarketingNav("en").menu;
export const MARKETING_FOOTER_NAV: MarketingLink[] = getMarketingNav("en").footer;
export const MARKETING_TOOLS_NAV: MarketingLink[] = getMarketingNav("en").tools;
export const MARKETING_AUTH: Readonly<Record<"login" | "signup", MarketingLink>> = getMarketingNav("en").auth;
