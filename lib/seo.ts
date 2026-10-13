import type { Metadata, ResolvingMetadata } from "next";

import type { PublicPricing } from "@/lib/billing/public-pricing";
import { brand, getBrand } from "@/lib/config/brand";
import { BILLING_CURRENCY, getPlan, isPaidPlanId } from "@/lib/config/plans";
import { PUBLISHED_TOOLS, TOOLS_INDEX_PATH, getToolsIndex, toolPath, type ToolContent } from "@/lib/content/tools";
import { getAppUrl, isPublicHttpsUrl, parseRequirePublicAppUrl } from "@/lib/env";
import { DEFAULT_LOCALE, HTML_LANG, LOCALES, OG_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

type ChangeFrequency = "weekly" | "monthly";

/** The public pages, by their English path (each also exists under /zh). */
const PUBLIC_PAGES: { base: string; changeFrequency: ChangeFrequency; priority: number }[] = [
  { base: "/", changeFrequency: "weekly", priority: 1 },
  { base: TOOLS_INDEX_PATH, changeFrequency: "monthly", priority: 0.8 },
  ...PUBLISHED_TOOLS.map((tool) => ({ base: toolPath(tool.slug), changeFrequency: "monthly" as const, priority: 0.8 })),
];

export type PublicRoute = {
  /** The page's URL path in its language ("/zh/tools" for the Chinese tools index). */
  path: string;
  /** The same page's English path ("/tools"); its hreflang alternates come from it. */
  base: string;
  locale: Locale;
  changeFrequency: ChangeFrequency;
  priority: number;
};

/**
 * Public routes that may be indexed — exactly what the sitemap lists: the home
 * page, the tools index and one page per published tool, in English at their
 * own paths and in Chinese under /zh (review item R-14). Private routes are
 * never listed.
 */
export const PUBLIC_ROUTES: PublicRoute[] = LOCALES.flatMap((locale) =>
  PUBLIC_PAGES.map(({ base, changeFrequency, priority }) => ({
    path: localizedPath(locale, base),
    base,
    locale,
    changeFrequency,
    priority,
  })),
);

/**
 * A public page's hreflang alternates, by its English path: every language
 * version and x-default (the English page). Relative paths, resolved against
 * metadataBase; the sitemap makes them absolute.
 */
export function languageAlternates(base: string): Record<string, string> {
  return {
    ...Object.fromEntries(LOCALES.map((locale) => [HTML_LANG[locale], localizedPath(locale, base)])),
    "x-default": base,
  };
}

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

/** The title template of an interface language: "%s · ShortDrama AI", "%s｜[品牌名]". */
export function titleTemplate(locale: Locale = DEFAULT_LOCALE): string {
  return t(getMessages(locale).marketing.seo.titleTemplate, { title: "%s", brand: getBrand(locale).productName });
}

/** Page titles below the root get the product name appended ("Sign in · ShortDrama AI"). */
export const TITLE_TEMPLATE = titleTemplate(DEFAULT_LOCALE);

export function pageTitle(title: string, locale: Locale = DEFAULT_LOCALE): string {
  return titleTemplate(locale).replace("%s", title);
}

/** Home page title/description in an interface language, shared by metadata, Open Graph and Twitter cards. */
export function homeSeo(locale: Locale = DEFAULT_LOCALE): { title: string; description: string } {
  const localBrand = getBrand(locale);
  return {
    title: t(getMessages(locale).marketing.seo.homeTitle, { brand: localBrand.productName, tagline: localBrand.seoTitle }),
    description: localBrand.seoDescription,
  };
}

/** Home page title/description (English), shared by metadata, Open Graph and Twitter cards. */
export const HOME_SEO = homeSeo(DEFAULT_LOCALE);

type SocialImages = NonNullable<Metadata["openGraph"]>["images"];

/**
 * The site-wide Open Graph and Twitter card fields with a page's own title and
 * description. Metadata merges shallowly, so a page that sets openGraph or
 * twitter must repeat these defaults (the file-based social image still applies).
 */
export function socialCards(
  title: string,
  description: string,
  locale: Locale = DEFAULT_LOCALE,
): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: { type: "website", siteName: getBrand(locale).productName, title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

/**
 * Root metadata, exported by every root layout (app/(site), app/(app); one
 * per shell, components/layout/root-document.tsx). Every page inherits the
 * Open Graph and Twitter cards — and the file-based app/opengraph-image —
 * unless it sets its own; private layouts add `robots: noindex`.
 *
 * `images`: the social image resolved above the layout. With no app/layout.tsx
 * the root opengraph-image belongs to the app/ segment, above the shells' root
 * layouts, whose openGraph would otherwise replace it (shallow merge) — so
 * they pass it on (rootLayoutMetadata).
 */
export function buildRootMetadata(images?: SocialImages, locale: Locale = DEFAULT_LOCALE): Metadata {
  const home = homeSeo(locale);
  const cards = socialCards(home.title, home.description, locale);
  return {
    metadataBase: new URL(getSiteUrl()),
    title: {
      default: home.title,
      template: titleTemplate(locale),
    },
    description: home.description,
    applicationName: getBrand(locale).productName,
    ...cards,
    ...(images === undefined ? {} : { openGraph: { ...cards.openGraph, images } }),
  };
}

/**
 * The social image the parent segments resolved (the root opengraph-image,
 * with its cache-busting hash). A page that sets `openGraph` replaces the
 * parent's object, so it must carry the image over explicitly.
 */
export async function inheritedSocialImages(parent: ResolvingMetadata): Promise<SocialImages> {
  return (await parent).openGraph?.images;
}

/**
 * A root layout's generateMetadata: the root metadata with the root social
 * image carried over. The app/ segment above the shells has only file-based
 * metadata and no metadataBase, so Next.js resolves the image there against
 * its fallback origin (localhost or the deployment URL): the image goes on as
 * its site-relative path (content hash kept), which this layout's
 * metadataBase then resolves to the public site URL.
 */
export async function rootLayoutMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  return buildRootMetadata(await carriedSocialImages(parent), DEFAULT_LOCALE);
}

/** rootLayoutMetadata for the root layout of one language (the Chinese public site's). */
export function rootLayoutMetadataFor(locale: Locale) {
  return async (_props: unknown, parent: ResolvingMetadata): Promise<Metadata> =>
    buildRootMetadata(await carriedSocialImages(parent), locale);
}

/** The root social image as site-relative paths (see rootLayoutMetadata); undefined when there is none. */
export async function carriedSocialImages(parent: ResolvingMetadata): Promise<SocialImages> {
  const images = await inheritedSocialImages(parent);
  const relative = (url: unknown) => {
    const href = url instanceof URL ? url.href : typeof url === "string" ? url : null;
    if (href === null || !URL.canParse(href)) return url; // already site-relative
    const parsed = new URL(href);
    return `${parsed.pathname}${parsed.search}`;
  };
  const sitePaths = (Array.isArray(images) ? images : images === undefined ? [] : [images]).map((image) =>
    typeof image === "object" && image !== null && "url" in image ? { ...image, url: relative(image.url) as string } : relative(image),
  ) as SocialImages;
  return images === undefined ? undefined : sitePaths;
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
 * Metadata for an indexable public page in an interface language: title,
 * description, the canonical URL of this language's version, hreflang
 * alternates for every language plus x-default (all set together: metadata
 * merges shallowly), and Open Graph (with og:locale) and Twitter cards
 * (summary_large_image) with the page's own title, description and URL plus
 * the inherited social image. `page.path` is the English path.
 */
export function buildPageMetadata(page: PublicPageSeo, images?: SocialImages, locale: Locale = DEFAULT_LOCALE): Metadata {
  const fullTitle = page.absoluteTitle ? page.title : pageTitle(page.title, locale);
  const url = localizedPath(locale, page.path);
  return {
    title: page.absoluteTitle ? { absolute: page.title } : page.title,
    description: page.description,
    alternates: { canonical: url, languages: languageAlternates(page.path) },
    openGraph: {
      type: "website",
      siteName: getBrand(locale).productName,
      url,
      title: fullTitle,
      description: page.description,
      locale: OG_LOCALE[locale],
      alternateLocale: LOCALES.filter((other) => other !== locale).map((other) => OG_LOCALE[other]),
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

/** A public path as an absolute URL ("/" is the bare origin, as in the sitemap). */
function absoluteUrl(siteUrl: string, path: string): string {
  return path === "/" ? siteUrl : `${siteUrl}${path}`;
}

/**
 * Stable node ids shared by every page's graph. The organization is one
 * node; each language has its own website and app nodes (English keeps the
 * ids it had; Chinese ones live under /zh).
 */
function graphIds(siteUrl: string, locale: Locale = DEFAULT_LOCALE) {
  const home = locale === DEFAULT_LOCALE ? `${siteUrl}/` : `${siteUrl}${localizedPath(locale, "/")}`;
  return {
    organization: `${siteUrl}/#organization`,
    website: `${home}#website`,
    app: `${home}#app`,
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
export function buildHomeJsonLd(pricing: PublicPricing, siteUrl: string, locale: Locale = DEFAULT_LOCALE) {
  const ids = graphIds(siteUrl, locale);
  const localBrand = getBrand(locale);
  const homeUrl = absoluteUrl(siteUrl, localizedPath(locale, "/"));

  return {
    "@context": "https://schema.org",
    "@graph": [
      // The organization keeps the English name: it is one entity across languages.
      { "@type": "Organization", "@id": ids.organization, name: brand.productName, url: siteUrl },
      {
        "@type": "WebSite",
        "@id": ids.website,
        name: localBrand.productName,
        url: homeUrl,
        inLanguage: HTML_LANG[locale],
        publisher: { "@id": ids.organization },
      },
      {
        "@type": "SoftwareApplication",
        "@id": ids.app,
        name: localBrand.productName,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: localBrand.seoDescription,
        url: homeUrl,
        inLanguage: HTML_LANG[locale],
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
      item: absoluteUrl(siteUrl, crumb.path),
    })),
  };
}

/** The Home and Tools crumbs in a language (names and paths). */
function baseCrumbs(locale: Locale) {
  const names = getMessages(locale).marketing.seo.breadcrumbs;
  return [
    { name: names.home, path: localizedPath(locale, "/") },
    { name: names.tools, path: localizedPath(locale, TOOLS_INDEX_PATH) },
  ];
}

/** The tools index: its breadcrumb trail and the list of tool pages. */
export function buildToolsIndexJsonLd(tools: readonly ToolContent[], siteUrl: string, locale: Locale = DEFAULT_LOCALE) {
  const pageUrl = `${siteUrl}${localizedPath(locale, TOOLS_INDEX_PATH)}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbList(siteUrl, pageUrl, baseCrumbs(locale)),
      {
        "@type": "ItemList",
        "@id": `${pageUrl}#tools`,
        name: getToolsIndex(locale).seoTitle,
        itemListElement: tools.map((tool, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: tool.name,
          url: `${siteUrl}${localizedPath(locale, toolPath(tool.slug))}`,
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
export function buildToolJsonLd(tool: ToolContent, pricing: PublicPricing, siteUrl: string, locale: Locale = DEFAULT_LOCALE) {
  const ids = graphIds(siteUrl, locale);
  const path = localizedPath(locale, toolPath(tool.slug));
  const pageUrl = `${siteUrl}${path}`;
  const appName = t(getMessages(locale).marketing.seo.toolAppName, { brand: getBrand(locale).productName, tool: tool.name });

  return {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbList(siteUrl, pageUrl, [...baseCrumbs(locale), { name: tool.name, path }]),
      {
        "@type": "SoftwareApplication",
        "@id": `${pageUrl}#app`,
        name: appName,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: tool.seoDescription,
        url: pageUrl,
        inLanguage: HTML_LANG[locale],
        isPartOf: { "@id": ids.app },
        publisher: { "@id": ids.organization },
        offers: buildPlanOffers(pricing, siteUrl),
      },
      {
        "@type": "FAQPage",
        "@id": `${pageUrl}#faq`,
        url: pageUrl,
        inLanguage: HTML_LANG[locale],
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
