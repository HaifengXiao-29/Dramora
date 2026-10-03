import type { PublicPricing } from "@/lib/billing/public-pricing";
import { buildHomeJsonLd, getSiteUrl, serializeJsonLd } from "@/lib/seo";

/** The home page's structured data (built in lib/seo.ts). */
export function JsonLd({ pricing }: { pricing: PublicPricing }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(buildHomeJsonLd(pricing, getSiteUrl())) }}
    />
  );
}
