import type { Metadata, ResolvingMetadata } from "next";

import { Container } from "@/components/layout/container";
import { EndCard } from "@/components/marketing/end-card";
import { JsonLd } from "@/components/marketing/json-ld";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { CompactStageRail } from "@/components/marketing/kit/stage-rail";
import { Breadcrumbs, ToolActions, ToolRow } from "@/components/marketing/tool-page";
import { getBrand } from "@/lib/config/brand";
import { TOOLS_INDEX_PATH, getPublishedTools, getToolsIndex } from "@/lib/content/tools";
import type { Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";
import { rich } from "@/lib/i18n/rich";
import { buildPageMetadata, buildToolsIndexJsonLd, getSiteUrl, inheritedSocialImages } from "@/lib/seo";

/** The tools index's metadata in a language. */
export function toolsIndexMetadata(locale: Locale) {
  return async (_props: unknown, parent: ResolvingMetadata): Promise<Metadata> => {
    const index = getToolsIndex(locale);
    return buildPageMetadata(
      { path: TOOLS_INDEX_PATH, title: index.seoTitle, description: index.seoDescription },
      await inheritedSocialImages(parent),
      locale,
    );
  };
}

/**
 * The tools index in a language (app/(site)/tools, app/(site-zh)/zh/tools):
 * the pipeline strip, then one row per published tool (lib/content/tools.ts)
 * linking to its page, and what isn't part of the product.
 */
export function ToolsIndexPageContent({ locale }: { locale: Locale }) {
  const tools = getPublishedTools(locale);
  const index = getToolsIndex(locale);
  const copy = getMessages(locale).tools.indexPage;

  return (
    <>
      <JsonLd data={buildToolsIndexJsonLd(tools, getSiteUrl(), locale)} />

      <section aria-labelledby="tools-heading" className="pt-4 pb-14 md:pt-6 md:pb-20 lg:pb-24">
        <Container>
          <Breadcrumbs locale={locale} />
          <div className="mt-6 md:mt-8">
            <SlugRow name={copy.slug} />
          </div>
          <h1 id="tools-heading" className="mt-6">
            <span className="block text-muted-foreground type-label">
              {rich(copy.heroLabel, { sr: (chunk) => <span className="sr-only">{chunk}</span> })}
            </span>{" "}
            <span className="mt-5 block type-display-l">{index.headline}</span>
          </h1>

          <div className="mt-6 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
            <p className="type-lead lg:col-span-7">{index.lead}</p>
            <ToolActions locale={locale} className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end" />
          </div>

          <CompactStageRail locale={locale} className="mt-10 md:mt-14" />
        </Container>
      </section>

      <section aria-label={copy.listLabel} className="border-t pb-14 md:pb-20 lg:pb-24">
        <Container>
          <ul className="border-b [&>li:first-child]:border-t-0">
            {tools.map((tool) => (
              <ToolRow key={tool.slug} tool={tool} heading="h2" locale={locale} />
            ))}
          </ul>
          <div className="mt-8 grid gap-y-2 border-t border-dashed border-line-strong pt-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-x-8">
            <p className="text-faint type-label">{copy.notInScriptLabel}</p>
            <p className="text-base leading-[1.6] text-muted-foreground">
              {t(copy.notInScript, { brand: getBrand(locale).productName })}
            </p>
          </div>
        </Container>
      </section>

      <EndCard locale={locale} />
    </>
  );
}
