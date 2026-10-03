import { Container } from "@/components/layout/container";
import { AnalyzerPreview } from "@/components/marketing/analyzer-showcase";
import { BreakdownPreview, EpisodePreview } from "@/components/marketing/episodes-showcase";
import { FaqList } from "@/components/marketing/faq";
import { SIGNUP_MICROCOPY } from "@/components/marketing/hero";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { StoryPreview } from "@/components/marketing/story-showcase";
import { formatCredits } from "@/lib/config/credits";
import { MARKETING_AUTH } from "@/lib/config/navigation";
import {
  TOOLS_INDEX_PATH,
  getTool,
  toolHeadlineCost,
  toolPath,
  toolStageLabel,
  type ToolContent,
  type ToolSlug,
} from "@/lib/content/tools";
import { cn } from "@/lib/utils";

/*
 * Sections of a tool page (app/(marketing)/tools/[slug]/page.tsx), all driven
 * by lib/content/tools.ts. Only published tools — every stage live — get a
 * page, so the status shown is always "Live" and the previews are LiveFrames
 * of the real UI with the fictional sample data from the home page.
 */

const SECTION = "scroll-mt-20 border-t py-14 md:py-20 lg:py-24";
const H2 = "mt-6 type-display-m text-balance";
const LIST_ROW = "border-t py-3 text-base leading-[1.6] text-muted-foreground sm:py-4";

/** Home › Tools › current page. Matches the BreadcrumbList in the page's JSON-LD. */
export function Breadcrumbs({ current }: { current?: string }) {
  const link =
    "inline-flex min-h-11 items-center rounded-sm text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none";
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-2 type-meta">
        <li>
          <NavLink href="/" className={link}>
            Home
          </NavLink>
        </li>
        <li aria-hidden="true" className="text-faint">
          /
        </li>
        {current ? (
          <>
            <li>
              <NavLink href={TOOLS_INDEX_PATH} className={link}>
                Tools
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
            Tools
          </li>
        )}
      </ol>
    </nav>
  );
}

/** The signup CTA, the way into the tool for account holders (sign-in first if needed), and the plan microcopy. */
export function ToolActions({ tool, className }: { tool?: ToolContent; className?: string }) {
  return (
    <div className={className}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-6 lg:justify-end">
        <CtaLink href={MARKETING_AUTH.signup.href} variant="primary" size="lg" icon="right" className="w-full sm:w-auto">
          {MARKETING_AUTH.signup.label}
        </CtaLink>
        {tool ? (
          <CtaLink href={tool.appHref} variant="quiet" size="lg" prefetch={false} className="self-center max-sm:h-11">
            Open the {tool.name}
          </CtaLink>
        ) : null}
      </div>
      <p className="mt-2 text-center text-balance text-faint type-meta sm:mt-3 sm:text-left lg:text-right">
        {SIGNUP_MICROCOPY}
      </p>
    </div>
  );
}

/** The tool's LiveFrame preview(s) from the home page showcases. */
function ToolPreview({ slug }: { slug: ToolSlug }) {
  switch (slug) {
    case "drama-analyzer":
      return <AnalyzerPreview />;
    case "story-generator":
      return <StoryPreview />;
    case "episode-generator":
      return (
        <>
          <EpisodePreview />
          <BreakdownPreview className="mt-8 hidden md:block" />
        </>
      );
  }
}

/** Title card: breadcrumb, stage label and status, the h1 (tool name + headline), lead, actions and preview. */
export function ToolHero({ tool }: { tool: ToolContent }) {
  return (
    <section aria-labelledby="tool-heading" className="pt-4 pb-14 md:pt-6 md:pb-20 lg:pb-24">
      <Container>
        <Breadcrumbs current={tool.name} />
        <div className="mt-6 md:mt-8">
          <SlugRow name={toolStageLabel(tool)} aside={<StatusChip status="live" />} />
        </div>
        <h1 id="tool-heading" className="mt-6">
          <span className="block text-muted-foreground type-label">
            AI {tool.name}
            <span className="sr-only">: </span>
          </span>{" "}
          <span className="mt-5 block type-display-l">{tool.headline}</span>
        </h1>

        <div className="mt-6 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
          <p className="type-lead lg:col-span-7">{tool.lead}</p>
          <ToolActions tool={tool} className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end" />
        </div>

        <div className="mt-10 lg:mt-16">
          <ToolPreview slug={tool.slug} />
        </div>
      </Container>
    </section>
  );
}

/** What you bring and what you get, as two ledgers. */
export function ToolInputs({ tool }: { tool: ToolContent }) {
  return (
    <section aria-labelledby="inputs-heading" className={SECTION}>
      <Container>
        <SlugRow name="Input & output" />
        <h2 id="inputs-heading" className={H2}>
          What you bring, what you get.
        </h2>
        <div className="mt-8 grid gap-y-10 md:mt-10 lg:grid-cols-12 lg:gap-x-8">
          <div className="min-w-0 lg:col-span-5">
            <h3 className="text-foreground type-label">You bring</h3>
            <ul className="mt-3 border-b">
              {tool.bring.map((item) => (
                <li key={item} className={LIST_ROW}>
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="min-w-0 lg:col-span-7">
            <h3 className="text-foreground type-label">You get</h3>
            <ul className="mt-3 border-b">
              {tool.get.map((item) => (
                <li key={item} className={LIST_ROW}>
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
export function ToolSteps({ tool }: { tool: ToolContent }) {
  return (
    <section aria-labelledby="steps-heading" className={cn(SECTION, "bg-bar")}>
      <Container>
        <SlugRow name="How it works" />
        <h2 id="steps-heading" className={H2}>
          {tool.steps.length} steps, start to finish.
        </h2>
        <ol className="mt-8 grid gap-x-8 md:mt-10 md:grid-cols-2 lg:grid-cols-4">
          {tool.steps.map((step, index) => (
            <li key={step.title} className="border-t py-5 md:py-6">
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
export function ToolCostsAndLimits({ tool }: { tool: ToolContent }) {
  return (
    <section aria-label="Costs and limits" className={SECTION}>
      <Container className="grid gap-y-14 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-6">
          <SlugRow name="Credits" />
          <h2 id="costs-heading" className={H2}>
            What it costs.
          </h2>
          <dl className="mt-8 border-t pt-2">
            {tool.costs.map((cost) => (
              <div key={cost.operation} className="flex items-baseline gap-3 py-2 text-sm">
                <dt className="flex min-w-0 flex-1 items-baseline gap-3 text-foreground after:min-w-6 after:flex-1 after:border-b after:border-dotted after:border-line-planned after:content-['']">
                  <span>{cost.operation}</span>
                </dt>
                <dd className="font-medium whitespace-nowrap text-foreground tabular-nums">
                  {cost.credits === 0 ? "Free" : `${formatCredits(cost.credits)} credits`}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 border-t pt-4 text-sm leading-[1.6] text-muted-foreground">{tool.costNote}</p>
        </div>

        <div className="min-w-0 lg:col-span-5 lg:col-start-8">
          <SlugRow name="Limits" />
          <h2 id="limits-heading" className={H2}>
            Where it stops.
          </h2>
          <ul className="mt-8 border-b">
            {tool.limits.map((limit) => (
              <li key={limit} className={cn(LIST_ROW, "text-sm sm:text-base")}>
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
export function ToolFaq({ tool }: { tool: ToolContent }) {
  return (
    <section aria-labelledby="tool-faq-heading" className={SECTION}>
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name="Questions" />
          <h2 id="tool-faq-heading" className={H2}>
            About the {tool.name}.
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
export function ToolRow({ tool, heading: Heading }: { tool: ToolContent; heading: "h2" | "h3" }) {
  return (
    <li className="grid gap-y-3 border-t py-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-x-8 md:py-8">
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-4 md:justify-start">
          <p className="text-faint type-label">{toolStageLabel(tool)}</p>
          <StatusChip status="live" />
        </div>
        <Heading className="mt-3 type-display-m">
          <NavLink
            href={toolPath(tool.slug)}
            className="rounded-sm underline decoration-transparent underline-offset-[6px] transition-colors duration-150 ease-out hover:decoration-line-strong motion-reduce:transition-none"
          >
            {tool.name}
          </NavLink>
        </Heading>
      </div>
      <div className="min-w-0 md:pt-1">
        <p className="text-base leading-[1.6] text-muted-foreground">{tool.summary}</p>
        <p className="mt-2 text-foreground type-meta">{toolHeadlineCost(tool)}</p>
      </div>
    </li>
  );
}

/** Links to the tool's related tools (only published ones). */
export function RelatedTools({ tool }: { tool: ToolContent }) {
  const related = tool.related.map((slug) => getTool(slug)).filter((item): item is ToolContent => Boolean(item));
  if (related.length === 0) return null;

  return (
    <section aria-labelledby="related-heading" className={SECTION}>
      <Container>
        <SlugRow
          name="More tools"
          aside={
            <NavLink
              href={TOOLS_INDEX_PATH}
              className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground type-meta transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none"
            >
              All tools
            </NavLink>
          }
        />
        <h2 id="related-heading" className={H2}>
          The rest of the pipeline.
        </h2>
        <ul className="mt-8 border-b md:mt-10">
          {related.map((item) => (
            <ToolRow key={item.slug} tool={item} heading="h3" />
          ))}
        </ul>
      </Container>
    </section>
  );
}

