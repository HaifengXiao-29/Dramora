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
import { PUBLISHED_TOOLS, getTool, toolPath } from "@/lib/content/tools";
import { buildPageMetadata, buildToolJsonLd, getSiteUrl, inheritedSocialImages } from "@/lib/seo";

/** Only published tools (every stage live) have a page; any other slug is a 404. */
export const dynamicParams = false;

export function generateStaticParams() {
  return PUBLISHED_TOOLS.map((tool) => ({ slug: tool.slug }));
}

export async function generateMetadata(
  props: PageProps<"/tools/[slug]">,
  parent: ResolvingMetadata,
): Promise<Metadata> {
  const { slug } = await props.params;
  const tool = getTool(slug);
  if (!tool) return {};
  return buildPageMetadata(
    { path: toolPath(tool.slug), title: tool.seoTitle, description: tool.seoDescription },
    await inheritedSocialImages(parent),
  );
}

/**
 * A tool's product page, from lib/content/tools.ts: what it takes and returns,
 * how it works, what it costs, where it stops, its questions and the related
 * tools, with the home page's LiveFrame preview of the real UI. Statically
 * generated; pricing is read at build time like the home page's.
 */
export default async function ToolPage(props: PageProps<"/tools/[slug]">) {
  const { slug } = await props.params;
  const tool = getTool(slug);
  if (!tool) notFound();

  const pricing = getPublicPricing();

  return (
    <>
      <JsonLd data={buildToolJsonLd(tool, pricing, getSiteUrl())} />
      <ToolHero tool={tool} />
      <ToolInputs tool={tool} />
      <ToolSteps tool={tool} />
      <ToolCostsAndLimits tool={tool} />
      <ToolFaq tool={tool} />
      <RelatedTools tool={tool} />
      <EndCard />
    </>
  );
}
