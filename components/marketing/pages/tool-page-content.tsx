import type { Metadata, ResolvingMetadata } from "next";
import { notFound } from "next/navigation";

import { EndCard } from "@/components/marketing/end-card";
import { JsonLd } from "@/components/marketing/json-ld";
import {
  RelatedTools,
  ToolCostsAndLimits,
  ToolFaq,
  ToolHero,
  ToolInputs,
  ToolSteps,
} from "@/components/marketing/tool-page";
import { getPublicPricing } from "@/lib/billing/public-pricing";
import { PUBLISHED_TOOLS, getToolContent, toolPath } from "@/lib/content/tools";
import type { Locale } from "@/lib/i18n/config";
import { buildPageMetadata, buildToolJsonLd, getSiteUrl, inheritedSocialImages } from "@/lib/seo";

/** Only published tools (every stage live) have a page, in every language; any other slug is a 404. */
export function toolStaticParams() {
  return PUBLISHED_TOOLS.map((tool) => ({ slug: tool.slug }));
}

/** A tool page's metadata in a language. */
export function toolPageMetadata(locale: Locale) {
  return async (props: { params: Promise<{ slug: string }> }, parent: ResolvingMetadata): Promise<Metadata> => {
    const { slug } = await props.params;
    const tool = getToolContent(slug, locale);
    if (!tool) return {};
    return buildPageMetadata(
      { path: toolPath(tool.slug), title: tool.seoTitle, description: tool.seoDescription },
      await inheritedSocialImages(parent),
      locale,
    );
  };
}

/**
 * A tool's product page in a language, from lib/content/tools.ts: what it
 * takes and returns, how it works, what it costs, where it stops, its
 * questions and the related tools, with the home page's LiveFrame preview of
 * the real UI. Statically generated; pricing is read at build time like the
 * home page's.
 */
export function ToolPageContent({ slug, locale }: { slug: string; locale: Locale }) {
  const tool = getToolContent(slug, locale);
  if (!tool) notFound();

  const pricing = getPublicPricing(locale);

  return (
    <>
      <JsonLd data={buildToolJsonLd(tool, pricing, getSiteUrl(), locale)} />
      <ToolHero tool={tool} locale={locale} />
      <ToolInputs tool={tool} locale={locale} />
      <ToolSteps tool={tool} locale={locale} />
      <ToolCostsAndLimits tool={tool} locale={locale} />
      <ToolFaq tool={tool} locale={locale} />
      <RelatedTools tool={tool} locale={locale} />
      <EndCard locale={locale} />
    </>
  );
}
