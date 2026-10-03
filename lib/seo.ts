import type { PublicPricing } from "@/lib/billing/public-pricing";
import { brand } from "@/lib/config/brand";
import { BILLING_CURRENCY, getPlan, isPaidPlanId } from "@/lib/config/plans";
import { getAppUrl } from "@/lib/env";

/** Public routes that may be indexed (used by the sitemap). Private routes are never listed. */
export const PUBLIC_ROUTES: { path: string; changeFrequency: "weekly" | "monthly"; priority: number }[] = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
];

/** Paths search engines must not crawl. */
export const PRIVATE_PATH_PREFIXES = ["/dashboard", "/billing/", "/api/", "/auth/"];

/**
 * The canonical site origin for robots, sitemap and structured data. In
 * production it must be a real public URL: a localhost fallback there would
 * publish broken canonical links, so it fails loudly instead.
 */
export function getSiteUrl(): string {
  const url = getAppUrl().replace(/\/+$/, "");
  const mustBePublic = process.env.VERCEL_ENV === "production" || process.env.REQUIRE_PUBLIC_APP_URL === "1";
  if (mustBePublic) {
    const host = new URL(url).hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      throw new Error("NEXT_PUBLIC_APP_URL must be the public site URL in production.");
    }
  }
  return url;
}

/** Home page title/description, shared by metadata, Open Graph and Twitter cards. */
export const HOME_SEO = {
  title: `${brand.productName} — ${brand.seoTitle}`,
  description: brand.seoDescription,
} as const;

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

/**
 * Structured data for the home page: the organization, the website and the
 * product as a SoftwareApplication. Offers list the Free plan always and paid
 * plans only while they can be bought; prices come from the plan catalogue.
 * Never add ratings, reviews or feature lists.
 */
export function buildHomeJsonLd(pricing: PublicPricing, siteUrl: string) {
  const organizationId = `${siteUrl}/#organization`;
  const priceCurrency = BILLING_CURRENCY.toUpperCase();
  const signupUrl = `${siteUrl}/signup`;

  const offers: Offer[] = pricing.plans.flatMap((plan): Offer[] => {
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

  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": organizationId, name: brand.productName, url: siteUrl },
      {
        "@type": "WebSite",
        "@id": `${siteUrl}/#website`,
        name: brand.productName,
        url: siteUrl,
        publisher: { "@id": organizationId },
      },
      {
        "@type": "SoftwareApplication",
        name: brand.productName,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: brand.seoDescription,
        url: siteUrl,
        publisher: { "@id": organizationId },
        offers,
      },
    ],
  };
}

/** JSON for an inline <script type="application/ld+json">: "<" is escaped so no value can close the tag. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
