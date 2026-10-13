import { Container } from "@/components/layout/container";
import { AnalyzerPreview } from "@/components/marketing/analyzer-showcase";
import { BreakdownPreview, EpisodePreview } from "@/components/marketing/episodes-showcase";
import { FaqList } from "@/components/marketing/faq";
import { getSignupMicrocopy } from "@/components/marketing/hero";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { StoryPreview } from "@/components/marketing/story-showcase";
import { getMarketingNav } from "@/lib/config/navigation";
import {
  TOOLS_INDEX_PATH,
  getToolContent,
  toolHeadlineCost,
  toolPath,
  toolStageLabel,
  type ToolContent,
  type ToolSlug,
} from "@/lib/content/tools";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { formatNumber, plural, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";
import { rich } from "@/lib/i18n/rich";

/*
 * Sections of a tool page (components/marketing/pages/tool-page-content.tsx,
 * in English and Chinese), all driven by lib/content/tools.ts and the `tools`
 * dictionary. Only published tools — every stage live — get a page, so the
 * status shown is always "Live" and the previews are LiveFrames of the real
 * UI with the fictional sample data from the home page.
 */

const SECTION = "scroll-mt-20 border-t py-14 md:py-20 lg:py-24";
const H2 = "mt-6 type-display-m text-balance";
const LIST_ROW = "border-t py-3 text-base leading-[1.6] text-muted-foreground sm:py-4";

/** The h1 label's screen-reader-only separator (`<sr>` in the dictionary). */
const SR_ONLY = { sr: (chunk: string) => <span className="sr-only">{chunk}</span> };

/** "10 credits", or the dictionary's "Free" for a free operation. */
function costLabel(credits: number, locale: Locale): string {
  const copy = getMessages(locale).tools;
  return credits === 0 ? copy.page.free : t(copy.common.creditsAmount, { amount: formatNumber(credits, locale) });
}

/** Home › Tools › current page. Matches the BreadcrumbList in the page's JSON-LD (same names, same paths). */
export function Breadcrumbs({ current, locale = DEFAULT_LOCALE }: { current?: string; locale?: Locale }) {
  const messages = getMessages(locale);
  const crumbs = messages.marketing.seo.breadcrumbs;
  const link =
    "inline-flex min-h-11 items-center rounded-sm text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none";
  return (
    <nav aria-label={messages.tools.page.breadcrumbLabel}>
      <ol className="flex flex-wrap items-center gap-x-2 type-meta">
        <li>
          <NavLink href={localizedPath(locale, "/")} className={link}>
            {crumbs.home}
          </NavLink>
        </li>
        <li aria-hidden="true" className="text-faint">
          /
        </li>
        {current ? (
          <>
            <li>
              <NavLink href={localizedPath(locale, TOOLS_INDEX_PATH)} className={link}>
                {crumbs.tools}
              </NavLink>
            </li>
            <li aria-hidden="true" className="text-faint">
              /
            </li>
            <li aria-current="page" className="text-foreground">
              {current}
            </li>
          </>
        ) : (
          <li aria-current="page" className="text-foreground">
            {crumbs.tools}
          </li>
        )}
      </ol>
    </nav>
  );
}

/** The signup CTA, the way into the tool for account holders (sign-in first if needed), and the plan microcopy. */
export function ToolActions({ tool, className, locale = DEFAULT_LOCALE }: { tool?: ToolContent; className?: string; locale?: Locale }) {
  const copy = getMessages(locale).tools;
  const { signup } = getMarketingNav(locale).auth;
  return (
    <div className={className}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-6 lg:justify-end">
        <CtaLink href={signup.href} variant="primary" size="lg" icon="right" className="w-full sm:w-auto">
          {signup.label}
        </CtaLink>
        {tool ? (
          <CtaLink href={tool.appHref} variant="quiet" size="lg" prefetch={false} className="self-center max-sm:h-11">
            {t(copy.page.openTool, { tool: tool.name })}
          </CtaLink>
        ) : null}
      </div>
      <p className="mt-2 text-center text-balance text-faint type-meta sm:mt-3 sm:text-left lg:text-right">
        {getSignupMicrocopy(locale)}
      </p>
    </div>
  );
}

/** The tool's LiveFrame preview(s) from the home page showcases. */
function ToolPreview({ slug, locale }: { slug: ToolSlug; locale: Locale }) {
  switch (slug) {
    case "drama-analyzer":
      return <AnalyzerPreview locale={locale} />;
    case "story-generator":
      return <StoryPreview locale={locale} />;
    case "episode-generator":
      return (
        <>
          <EpisodePreview locale={locale} />
          <BreakdownPreview className="mt-8 hidden md:block" locale={locale} />
        </>
      );
  }
}

/** Title card: breadcrumb, stage label and status, the h1 (tool name + headline), lead, actions and preview. */
export function ToolHero({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  return (
    <section aria-labelledby="tool-heading" className="pt-4 pb-14 md:pt-6 md:pb-20 lg:pb-24">
      <Container>
        <Breadcrumbs current={tool.name} locale={locale} />
        <div className="mt-6 md:mt-8">
          <SlugRow name={toolStageLabel(tool, locale)} aside={<StatusChip status="live" locale={locale} />} />
        </div>
        <h1 id="tool-heading" className="mt-6">
          <span className="block text-muted-foreground type-label">{rich(copy.heroLabel, SR_ONLY, { tool: tool.name })}</span>{" "}
          <span className="mt-5 block type-display-l">{tool.headline}</span>
        </h1>

        <div className="mt-6 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
          <p className="type-lead lg:col-span-7">{tool.lead}</p>
          <ToolActions
            tool={tool}
            locale={locale}
            className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end"
          />
        </div>

        <div className="mt-10 lg:mt-16">
          <ToolPreview slug={tool.slug} locale={locale} />
        </div>
      </Container>
    </section>
  );
}

/** What you bring and what you get, as two ledgers. */
export function ToolInputs({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  return (
    <section aria-labelledby="inputs-heading" className={SECTION}>
      <Container>
        <SlugRow name={copy.inputsSlug} />
        <h2 id="inputs-heading" className={H2}>
          {copy.inputsHeading}
        </h2>
        <div className="mt-8 grid gap-y-10 md:mt-10 lg:grid-cols-12 lg:gap-x-8">
          <div className="min-w-0 lg:col-span-5">
            <h3 className="text-foreground type-label">{copy.youBring}</h3>
            <ul className="mt-3 border-b">
              {tool.bring.map((item, index) => (
                <li key={`bring-${index}`} className={LIST_ROW}>
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="min-w-0 lg:col-span-7">
            <h3 className="text-foreground type-label">{copy.youGet}</h3>
            <ul className="mt-3 border-b">
              {tool.get.map((item, index) => (
                <li key={`get-${index}`} className={LIST_ROW}>
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Container>
    </section>
  );
}

/** The steps, as numbered rows (four columns from lg). */
export function ToolSteps({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  return (
    <section aria-labelledby="steps-heading" className={cn(SECTION, "bg-bar")}>
      <Container>
        <SlugRow name={copy.stepsSlug} />
        <h2 id="steps-heading" className={H2}>
          {plural(copy.stepsHeading, tool.steps.length, locale)}
        </h2>
        <ol className="mt-8 grid gap-x-8 md:mt-10 md:grid-cols-2 lg:grid-cols-4">
          {tool.steps.map((step, index) => (
            <li key={`step-${index}`} className="border-t py-5 md:py-6">
              <p className="text-faint type-meta">{String(index + 1).padStart(2, "0")}</p>
              <h3 className="mt-2 font-sans text-lg leading-[1.35] font-semibold tracking-[-0.01em]">{step.title}</h3>
              <p className="mt-2 text-sm leading-[1.6] text-muted-foreground">{step.detail}</p>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  );
}

/** Credit costs (from config) with how charges and refunds work, beside the tool's limits. */
export function ToolCostsAndLimits({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  return (
    <section aria-label={copy.costsAndLimitsLabel} className={SECTION}>
      <Container className="grid gap-y-14 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-6">
          <SlugRow name={copy.creditsSlug} />
          <h2 id="costs-heading" className={H2}>
            {copy.costsHeading}
          </h2>
          <dl className="mt-8 border-t pt-2">
            {tool.costs.map((cost, index) => (
              <div key={`cost-${index}`} className="flex items-baseline gap-3 py-2 text-sm">
                <dt className="flex min-w-0 flex-1 items-baseline gap-3 text-foreground after:min-w-6 after:flex-1 after:border-b after:border-dotted after:border-line-planned after:content-['']">
                  <span>{cost.operation}</span>
                </dt>
                <dd className="font-medium whitespace-nowrap text-foreground tabular-nums">{costLabel(cost.credits, locale)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 border-t pt-4 text-sm leading-[1.6] text-muted-foreground">{tool.costNote}</p>
        </div>

        <div className="min-w-0 lg:col-span-5 lg:col-start-8">
          <SlugRow name={copy.limitsSlug} />
          <h2 id="limits-heading" className={H2}>
            {copy.limitsHeading}
          </h2>
          <ul className="mt-8 border-b">
            {tool.limits.map((limit, index) => (
              <li key={`limit-${index}`} className={cn(LIST_ROW, "text-sm sm:text-base")}>
                {limit}
              </li>
            ))}
          </ul>
        </div>
      </Container>
    </section>
  );
}

/** The tool's questions; the same text is in the page's FAQPage JSON-LD. */
export function ToolFaq({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  return (
    <section aria-labelledby="tool-faq-heading" className={SECTION}>
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={copy.questionsSlug} />
          <h2 id="tool-faq-heading" className={H2}>
            {t(copy.faqHeading, { tool: tool.name })}
          </h2>
        </div>
        <FaqList items={tool.faqs} className="min-w-0 lg:col-span-8 lg:col-start-5" />
      </Container>
    </section>
  );
}

/**
 * One tool as a ledger row: stage label and status, the tool name (a link to
 * its page), what it does and its headline cost. `heading` sets the level so
 * the index (h2) and related tools (h3) keep the outline in order.
 */
export function ToolRow({ tool, heading: Heading, locale = DEFAULT_LOCALE }: { tool: ToolContent; heading: "h2" | "h3"; locale?: Locale }) {
  return (
    <li className="grid gap-y-3 border-t py-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-x-8 md:py-8">
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-4 md:justify-start">
          <p className="text-faint type-label">{toolStageLabel(tool, locale)}</p>
          <StatusChip status="live" locale={locale} />
        </div>
        <Heading className="mt-3 type-display-m">
          <NavLink
            href={localizedPath(locale, toolPath(tool.slug))}
            className="rounded-sm underline decoration-transparent underline-offset-[6px] transition-colors duration-150 ease-out hover:decoration-line-strong motion-reduce:transition-none"
          >
            {tool.name}
          </NavLink>
        </Heading>
      </div>
      <div className="min-w-0 md:pt-1">
        <p className="text-base leading-[1.6] text-muted-foreground">{tool.summary}</p>
        <p className="mt-2 text-foreground type-meta">{toolHeadlineCost(tool, locale)}</p>
      </div>
    </li>
  );
}

/** Links to the tool's related tools (only published ones). */
export function RelatedTools({ tool, locale = DEFAULT_LOCALE }: { tool: ToolContent; locale?: Locale }) {
  const copy = getMessages(locale).tools.page;
  const related = tool.related
    .map((slug) => getToolContent(slug, locale))
    .filter((item): item is ToolContent => Boolean(item));
  if (related.length === 0) return null;

  return (
    <section aria-labelledby="related-heading" className={SECTION}>
      <Container>
        <SlugRow
          name={copy.moreToolsSlug}
          aside={
            <NavLink
              href={localizedPath(locale, TOOLS_INDEX_PATH)}
              className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground type-meta transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none"
            >
              {copy.allTools}
            </NavLink>
          }
        />
        <h2 id="related-heading" className={H2}>
          {copy.relatedHeading}
        </h2>
        <ul className="mt-8 border-b md:mt-10">
          {related.map((item) => (
            <ToolRow key={item.slug} tool={item} heading="h3" locale={locale} />
          ))}
        </ul>
      </Container>
    </section>
  );
}
