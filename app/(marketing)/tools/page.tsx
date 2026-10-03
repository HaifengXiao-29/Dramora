import type { Metadata, ResolvingMetadata } from "next";

import { Container } from "@/components/layout/container";
import { EndCard } from "@/components/marketing/end-card";
import { JsonLd } from "@/components/marketing/json-ld";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { CompactStageRail } from "@/components/marketing/kit/stage-rail";
import { Breadcrumbs, ToolActions, ToolRow } from "@/components/marketing/tool-page";
import { brand } from "@/lib/config/brand";
import { PUBLISHED_TOOLS, TOOLS_INDEX, TOOLS_INDEX_PATH } from "@/lib/content/tools";
import { buildPageMetadata, buildToolsIndexJsonLd, getSiteUrl, inheritedSocialImages } from "@/lib/seo";

export async function generateMetadata(_props: PageProps<"/tools">, parent: ResolvingMetadata): Promise<Metadata> {
  return buildPageMetadata(
    { path: TOOLS_INDEX_PATH, title: TOOLS_INDEX.seoTitle, description: TOOLS_INDEX.seoDescription },
    await inheritedSocialImages(parent),
  );
}

/**
 * The tools index: the pipeline strip, then one row per published tool
 * (lib/content/tools.ts) linking to its page, and what isn't part of the
 * product.
 */
export default function ToolsPage() {
  return (
    <>
      <JsonLd data={buildToolsIndexJsonLd(PUBLISHED_TOOLS, getSiteUrl())} />

      <section aria-labelledby="tools-heading" className="pt-4 pb-14 md:pt-6 md:pb-20 lg:pb-24">
        <Container>
          <Breadcrumbs />
          <div className="mt-6 md:mt-8">
            <SlugRow name="Tools" />
          </div>
          <h1 id="tools-heading" className="mt-6">
            <span className="block text-muted-foreground type-label">
              AI tools for short drama
              <span className="sr-only">: </span>
            </span>{" "}
            <span className="mt-5 block type-display-l">{TOOLS_INDEX.headline}</span>
          </h1>

          <div className="mt-6 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
            <p className="type-lead lg:col-span-7">{TOOLS_INDEX.lead}</p>
            <ToolActions className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end" />
          </div>

          <CompactStageRail className="mt-10 md:mt-14" />
        </Container>
      </section>

      <section aria-label="The tools" className="border-t pb-14 md:pb-20 lg:pb-24">
        <Container>
          <ul className="border-b [&>li:first-child]:border-t-0">
            {PUBLISHED_TOOLS.map((tool) => (
              <ToolRow key={tool.slug} tool={tool} heading="h2" />
            ))}
          </ul>
          <div className="mt-8 grid gap-y-2 border-t border-dashed border-line-strong pt-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-x-8">
            <p className="text-faint type-label">Not in the script</p>
            <p className="text-base leading-[1.6] text-muted-foreground">
              Projects — one per series — are free. Finished video, AI voices, images and auto-posting aren&apos;t part
              of {brand.productName}, and no tool can guarantee views.
            </p>
          </div>
        </Container>
      </section>

      <EndCard />
    </>
  );
}
