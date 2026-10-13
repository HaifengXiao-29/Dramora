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
import type { Locale } from "@/lib/i18n/config";
import { buildHomeJsonLd, buildPageMetadata, getSiteUrl, homeSeo, inheritedSocialImages } from "@/lib/seo";

/**
 * The home page's own title, description, canonical URL, hreflang
 * alternates and Open Graph and Twitter cards in a language, keeping the
 * social image the root resolved (the file-based app/opengraph-image):
 * setting `openGraph` here replaces the root's object.
 */
export function homePageMetadata(locale: Locale) {
  return async (_props: unknown, parent: ResolvingMetadata): Promise<Metadata> => {
    const seo = homeSeo(locale);
    return buildPageMetadata(
      { path: "/", title: seo.title, description: seo.description, absoluteTitle: true },
      await inheritedSocialImages(parent),
      locale,
    );
  };
}

/**
 * The public landing page in a language (app/(site)/page.tsx, app/(site-zh)/zh/page.tsx):
 * one fictional series moves through the pipeline (idea → analyze → story →
 * episodes → scenes → production). Release status comes from
 * lib/config/release.ts and pricing from server configuration.
 */
export function HomePageContent({ locale }: { locale: Locale }) {
  const pricing = getPublicPricing(locale);

  return (
    <>
      <JsonLd data={buildHomeJsonLd(pricing, getSiteUrl(), locale)} />
      <Hero locale={locale} />
      <Pipeline locale={locale} />
      <div id="product" className="scroll-mt-20">
        <LiveToday locale={locale} />
        <AnalyzerShowcase locale={locale} />
        <StoryShowcase locale={locale} />
        <EpisodesShowcase locale={locale} />
      </div>
      <Audiences locale={locale} />
      <Pricing pricing={pricing} locale={locale} />
      <Faq billingLive={pricing.billingLive} locale={locale} />
      <EndCard locale={locale} />
    </>
  );
}
