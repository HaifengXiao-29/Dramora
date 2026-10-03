import type { Metadata, ResolvingMetadata } from "next";

import { AnalyzerShowcase } from "@/components/marketing/analyzer-showcase";
import { Audiences } from "@/components/marketing/audiences";
import { EndCard } from "@/components/marketing/end-card";
import { EpisodesShowcase } from "@/components/marketing/episodes-showcase";
import { Faq } from "@/components/marketing/faq";
import { Hero } from "@/components/marketing/hero";
import { JsonLd } from "@/components/marketing/json-ld";
import { LiveToday } from "@/components/marketing/live-today";
import { Pipeline } from "@/components/marketing/pipeline";
import { Pricing } from "@/components/marketing/pricing";
import { StoryShowcase } from "@/components/marketing/story-showcase";
import { getPublicPricing } from "@/lib/billing/public-pricing";
import { HOME_SEO, buildHomeJsonLd, buildPageMetadata, getSiteUrl, inheritedSocialImages } from "@/lib/seo";

/**
 * The home page's own title, description, canonical URL and Open Graph and
 * Twitter cards, keeping the social image the root resolved (the file-based
 * app/opengraph-image): setting `openGraph` here replaces the root's object.
 */
export async function generateMetadata(_props: PageProps<"/">, parent: ResolvingMetadata): Promise<Metadata> {
  return buildPageMetadata(
    { path: "/", title: HOME_SEO.title, description: HOME_SEO.description, absoluteTitle: true },
    await inheritedSocialImages(parent),
  );
}

/**
 * The public landing page: one fictional series moves through the pipeline
 * (idea → analyze → story → episodes → scenes → production). Release status
 * comes from lib/config/release.ts and pricing from server configuration.
 */
export default function HomePage() {
  const pricing = getPublicPricing();

  return (
    <>
      <JsonLd data={buildHomeJsonLd(pricing, getSiteUrl())} />
      <Hero />
      <Pipeline />
      <div id="product" className="scroll-mt-20">
        <LiveToday />
        <AnalyzerShowcase />
        <StoryShowcase />
        <EpisodesShowcase />
      </div>
      <Audiences />
      <Pricing pricing={pricing} />
      <Faq billingLive={pricing.billingLive} />
      <EndCard />
    </>
  );
}
