import type { Metadata, ResolvingMetadata } from "next";

import type { PublicPricing } from "@/lib/billing/public-pricing";
import { brand } from "@/lib/config/brand";
import { BILLING_CURRENCY, getPlan, isPaidPlanId } from "@/lib/config/plans";
import { PUBLISHED_TOOLS, TOOLS_INDEX, TOOLS_INDEX_PATH, toolPath, type ToolContent } from "@/lib/content/tools";
import { getAppUrl, isPublicHttpsUrl, parseRequirePublicAppUrl } from "@/lib/env";

type ChangeFrequency = "weekly" | "monthly";

/**
 * Public routes that may be indexed — exactly what the sitemap lists: the home
 * page, the tools index and one page per published tool. Private routes are
 * never listed.
 */
export const PUBLIC_ROUTES: { path: string; changeFrequency: ChangeFrequency; priority: number }[] = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: TOOLS_INDEX_PATH, changeFrequency: "monthly", priority: 0.8 },
  ...PUBLISHED_TOOLS.map((tool) => ({ path: toolPath(tool.slug), changeFrequency: "monthly" as const, priority: 0.8 })),
];

/**
 * Paths search engines must not crawl: the app, checkout returns, auth
 * callbacks and the API. Sign-in and sign-up stay crawlable so crawlers can
 * see their noindex (AUTH_PAGE_ROBOTS).
 */
export const PRIVATE_PATH_PREFIXES = ["/dashboard", "/billing/", "/api/", "/auth/"];

/** Robots for the auth pages (sign in, sign up, password reset): never indexed, links may be followed. */
export const AUTH_PAGE_ROBOTS = { index: false, follow: true } as const satisfies Metadata["robots"];

/**
 * The canonical site origin for robots, sitemap, metadata and structured data.
 * In Vercel production, or with REQUIRE_PUBLIC_APP_URL on (see
 * parseRequirePublicAppUrl: "1"/"true", and any unrecognised value), it must be
 * a public https origin (isPublicHttpsUrl): a localhost fallback there would
 * publish broken canonical links, so it fails loudly instead.
 */
export function getSiteUrl(): string {
  const url = getAppUrl().replace(/\/+$/, "");
  const mustBePublic =
    process.env.VERCEL_ENV === "production" || parseRequirePublicAppUrl(process.env.REQUIRE_PUBLIC_APP_URL);
  if (mustBePublic && !isPublicHttpsUrl(url)) {
    throw new Error("NEXT_PUBLIC_APP_URL must be the public site URL in production.");
  }
  return url;
}

/** Page titles below the root get the product name appended ("Sign in · ShortDrama AI"). */
export const TITLE_TEMPLATE = `%s · ${brand.productName}`;

export function pageTitle(title: string): string {
  return TITLE_TEMPLATE.replace("%s", title);
}

/** Home page title/description, shared by metadata, Open Graph and Twitter cards. */
export const HOME_SEO = {
  title: `${brand.productName} — ${brand.seoTitle}`,
  description: brand.seoDescription,
} as const;

/**
 * Root metadata (app/layout.tsx). Every page inherits the Open Graph and
 * Twitter cards — and the file-based app/opengraph-image — unless it sets its
 * own; private layouts add `robots: noindex`.
 */
/**
 * The site-wide Open Graph and Twitter card fields with a page's own title and
 * description. Metadata merges shallowly, so a page that sets openGraph or
 * twitter must repeat these defaults (the file-based social image still applies).
 */
export function socialCards(title: string, description: string): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: { type: "website", siteName: brand.productName, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export function buildRootMetadata(): Metadata {
  return {
    metadataBase: new URL(getSiteUrl()),
    title: {
      default: HOME_SEO.title,
      template: TITLE_TEMPLATE,
    },
    description: HOME_SEO.description,
    applicationName: brand.productName,
    ...socialCards(HOME_SEO.title, HOME_SEO.description),
  };
}

type SocialImages = NonNullable<Metadata["openGraph"]>["images"];

/**
 * The social image the parent segments resolved (the root opengraph-image,
 * with its cache-busting hash). A page that sets `openGraph` replaces the
 * parent's object, so it must carry the image over explicitly.
 */
export async function inheritedSocialImages(parent: ResolvingMetadata): Promise<SocialImages> {
  return (await parent).openGraph?.images;
}

export type PublicPageSeo = {
  /** Path from the site root, e.g. "/tools/drama-analyzer"; also the canonical URL. */
  path: string;
  title: string;
  description: string;
  /** Use the title as is, without the product-name suffix (the home page). */
  absoluteTitle?: boolean;
};

/**
 * Metadata for an indexable public page: title, description, canonical URL,
 * and Open Graph and Twitter cards (summary_large_image) with the page's own
 * title, description and URL plus the inherited social image.
 */
export function buildPageMetadata(page: PublicPageSeo, images?: SocialImages): Metadata {
  const fullTitle = page.absoluteTitle ? page.title : pageTitle(page.title);
  return {
    title: page.absoluteTitle ? { absolute: page.title } : page.title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: {
      type: "website",
      siteName: brand.productName,
      url: page.path,
      title: fullTitle,
      description: page.description,
      ...(images ? { images } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description: page.description,
    },
  };
}

// ------------------------------------------------------------ structured data

type Offer = {
  "@type": "Offer";
  name: string;
  price: string;
  priceCurrency: string;
  url: string;
  priceSpecification?: {
    "@type": "UnitPriceSpecification";
    price: string;
    priceCurrency: string;
    billingDuration: "P1M";
  };
};

/** Stable node ids shared by every page's graph. */
function graphIds(siteUrl: string) {
  return {
    organization: `${siteUrl}/#organization`,
    website: `${siteUrl}/#website`,
    app: `${siteUrl}/#app`,
  };
}

/**
 * Plan offers: the Free plan always, paid plans only while they can be
 * bought; prices come from the plan catalogue. Every tool is on every plan
 * (plans differ in credits), so tool pages list the same offers.
 */
export function buildPlanOffers(pricing: PublicPricing, siteUrl: string): Offer[] {
  const priceCurrency = BILLING_CURRENCY.toUpperCase();
  const signupUrl = `${siteUrl}/signup`;

  return pricing.plans.flatMap((plan): Offer[] => {
    const price = String(getPlan(plan.id).monthlyPriceUsd);
    if (!isPaidPlanId(plan.id)) {
      return [{ "@type": "Offer", name: plan.name, price, priceCurrency, url: signupUrl }];
    }
    if (!plan.purchasable) return [];
    return [
      {
        "@type": "Offer",
        name: plan.name,
        price,
        priceCurrency,
        url: signupUrl,
        priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency, billingDuration: "P1M" },
      },
    ];
  });
}

/**
 * Structured data for the home page: the organization, the website and the
 * product as a SoftwareApplication. Never add ratings, reviews or feature lists.
 */
export function buildHomeJsonLd(pricing: PublicPricing, siteUrl: string) {
  const ids = graphIds(siteUrl);

  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": ids.organization, name: brand.productName, url: siteUrl },
      {
        "@type": "WebSite",
        "@id": ids.website,
        name: brand.productName,
        url: siteUrl,
        publisher: { "@id": ids.organization },
      },
      {
        "@type": "SoftwareApplication",
        "@id": ids.app,
        name: brand.productName,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: brand.seoDescription,
        url: siteUrl,
        publisher: { "@id": ids.organization },
        offers: buildPlanOffers(pricing, siteUrl),
      },
    ],
  };
}

function breadcrumbList(siteUrl: string, pageUrl: string, crumbs: { name: string; path: string }[]) {
  return {
    "@type": "BreadcrumbList",
    "@id": `${pageUrl}#breadcrumb`,
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: crumb.path === "/" ? siteUrl : `${siteUrl}${crumb.path}`,
    })),
  };
}

const HOME_CRUMB = { name: "Home", path: "/" };
const TOOLS_CRUMB = { name: "Tools", path: TOOLS_INDEX_PATH };

/** The tools index: its breadcrumb trail and the list of tool pages. */
export function buildToolsIndexJsonLd(tools: readonly ToolContent[], siteUrl: string) {
  const pageUrl = `${siteUrl}${TOOLS_INDEX_PATH}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbList(siteUrl, pageUrl, [HOME_CRUMB, TOOLS_CRUMB]),
      {
        "@type": "ItemList",
        "@id": `${pageUrl}#tools`,
        name: TOOLS_INDEX.seoTitle,
        itemListElement: tools.map((tool, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: tool.name,
          url: `${siteUrl}${toolPath(tool.slug)}`,
        })),
      },
    ],
  };
}

/**
 * A tool page: its breadcrumb trail, the tool as a SoftwareApplication that is
 * part of the product (same plan offers), and its FAQ — the questions and
 * answers shown on the page, word for word. No ratings, reviews or feature lists.
 */
export function buildToolJsonLd(tool: ToolContent, pricing: PublicPricing, siteUrl: string) {
  const ids = graphIds(siteUrl);
  const pageUrl = `${siteUrl}${toolPath(tool.slug)}`;

  return {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbList(siteUrl, pageUrl, [HOME_CRUMB, TOOLS_CRUMB, { name: tool.name, path: toolPath(tool.slug) }]),
      {
        "@type": "SoftwareApplication",
        "@id": `${pageUrl}#app`,
        name: `${brand.productName} ${tool.name}`,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: tool.seoDescription,
        url: pageUrl,
        isPartOf: { "@id": ids.app },
        publisher: { "@id": ids.organization },
        offers: buildPlanOffers(pricing, siteUrl),
      },
      {
        "@type": "FAQPage",
        "@id": `${pageUrl}#faq`,
        url: pageUrl,
        isPartOf: { "@id": ids.website },
        mainEntity: tool.faqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: { "@type": "Answer", text: faq.answer },
        })),
      },
    ],
  };
}

/** JSON for an inline <script type="application/ld+json">: "<" is escaped so no value can close the tag. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
