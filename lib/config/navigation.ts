import { getStages } from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { siteNav as enNav } from "@/lib/i18n/messages/en/site";
import { siteNav as zhNav } from "@/lib/i18n/messages/zh-CN/site";

// ------------------------------------------------------------------ the app

/**
 * The authenticated app's navigation lives in lib/config/app-navigation.ts,
 * which the dashboard's client components import directly: this module also
 * holds the marketing links, whose Chinese words would otherwise reach the
 * app's client bundles (tests/i18n-app-boundary.test.ts). Re-exported here so
 * there is still one place to import navigation from on the server.
 */
export {
  DASHBOARD_NAV,
  getBreadcrumbs,
  isNavItemActive,
  navItemLabel,
  type Breadcrumb,
  type NavItem,
  type NavKey,
} from "@/lib/config/app-navigation";

// ------------------------------------------------------------- marketing site

export type MarketingLink = { href: string; label: string };

/**
 * The marketing links' words (the `site` dictionaries' `nav`, review item
 * R-14), imported directly rather than through lib/i18n/messages (server-only)
 * so this module stays importable from any component. The app's client
 * components import lib/config/app-navigation.ts instead: these words include
 * the Chinese dictionaries.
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
