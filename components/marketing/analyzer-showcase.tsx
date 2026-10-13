import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { getSampleProduction } from "@/components/marketing/sample-production";
import { ANALYZER_LIMITS } from "@/lib/config/analyzer";
import { formatCredits } from "@/lib/config/credits";
import { STAGES, formatStageCost, getStages } from "@/lib/config/release";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";
import { rich } from "@/lib/i18n/rich";

/**
 * This section draws the real Analyzer in a LiveFrame, so it may only render
 * while the stage is live: if the status ever changes, typecheck fails here
 * until the showcase goes back to a ConceptFrame. The copy is keyed by this
 * status too.
 */
const STATUS = STAGES.analyze.status satisfies "live";

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (as in live-today.tsx) to keep mockup text above the page's contrast floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";
const ISLAND_PILL = "inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap";

/**
 * SC. 04 — the Drama Analyzer, live: a simplified rendering of the real
 * analysis report for a fictional reference drama, in a LiveFrame. Status,
 * tool name and cost come from lib/config/release.ts; input limits from
 * lib/config/analyzer.ts.
 */
export function AnalyzerShowcase({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const stage = getStages(locale).analyze;
  const m = getMessages(locale).samples;
  const spec = [
    {
      id: "input",
      term: m.common.spec.input,
      detail: t(m.analyzer.spec.input, {
        min: formatNumber(ANALYZER_LIMITS.sourceMin, locale),
        max: formatNumber(ANALYZER_LIMITS.sourceMax, locale),
      }),
    },
    { id: "output", term: m.common.spec.output, detail: m.analyzer.spec.output },
    { id: "cost", term: m.common.spec.cost, detail: t(m.analyzer.spec.cost, { cost: formatStageCost("analyze", locale) }) },
  ];

  return (
    <section id="analyzer" aria-labelledby="analyzer-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={stage.name} aside={<StatusChip status={STATUS} locale={locale} />} />
          <h2 id="analyzer-heading" className="mt-6 type-display-l">
            {m.analyzer.heading}
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {t(m.analyzer.intro[STATUS], { tool: stage.tool })}
          </p>
          <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">{m.analyzer.note}</p>
          <dl className="mt-6 border-b sm:mt-8">
            {spec.map((row) => (
              <div
                key={row.id}
                className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4 lg:grid-cols-[5rem_minmax(0,1fr)] lg:gap-x-4", row.id === "output" && "max-sm:hidden")}
              >
                <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
              </div>
            ))}
          </dl>
          <ToolPageLink slug="drama-analyzer" className="mt-4" locale={locale} />
        </div>

        <div className="min-w-0 lg:col-span-8">
          <AnalyzerPreview locale={locale} />
        </div>
      </Container>
    </section>
  );
}

/** The Analyzer report for the fictional sample drama, in a LiveFrame (also used on its tool page). */
export function AnalyzerPreview({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const m = getMessages(locale).samples;
  return (
    <LiveFrame
      label={m.common.simplifiedView}
      caption={t(m.analyzer.caption, { tool: getStages(locale).analyze.tool })}
      className={className}
      locale={locale}
    >
      <Report locale={locale} />
    </LiveFrame>
  );
}

/**
 * The analysis report, simplified: its header (title, source, genre, cost,
 * status), then the overview and opening hook, the story structure (from sm),
 * retention and emotional beats. The sections it leaves out are named in the
 * last line.
 */
function Report({ locale }: { locale: Locale }) {
  const messages = getMessages(locale);
  const m = messages.samples;
  const { REFERENCE_DRAMA } = getSampleProduction(locale);
  const analysis = REFERENCE_DRAMA.analysis;

  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{REFERENCE_DRAMA.title}</p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {t(m.analyzer.meta, {
              source: messages.labels.sourceKinds[analysis.overview.sourceKind],
              genre: m.genres[analysis.overview.genre],
              credits: formatCredits(STAGES.analyze.creditCost),
            })}
          </p>
        </div>
        <span className={ISLAND_PILL}>{m.analyzer.completed}</span>
      </div>

      <dl className="grid md:grid-cols-2">
        <ReportItem label={m.analyzer.labels.overview}>{analysis.overview.premise}</ReportItem>

        <ReportItem label={m.analyzer.labels.openingHook} className="md:border-l">
          {analysis.hook}
        </ReportItem>

        <ReportItem label={m.analyzer.labels.structure} className="max-sm:hidden md:col-span-2">
          <ol className="relative grid grid-cols-6 pt-1 before:absolute before:inset-x-[8.333%] before:top-2 before:border-t before:border-app-border">
            {analysis.structure.map((marker, index) => (
              <li key={index} className="relative flex min-w-0 flex-col items-center px-0.5 text-center">
                <span aria-hidden="true" className="h-2 w-px bg-app-foreground/40" />
                <span className={cn("mt-2 text-xs leading-[1.35] text-balance", ISLAND_SECONDARY)}>{marker}</span>
              </li>
            ))}
          </ol>
        </ReportItem>

        <ReportItem label={m.analyzer.labels.retention}>{analysis.retention}</ReportItem>

        <ReportItem label={m.analyzer.labels.emotionalBeats} className="md:border-l">
          <ol className="flex flex-wrap items-center gap-y-2">
            {analysis.emotionalBeats.map((beat, index) => (
              <li key={index} className="flex items-center">
                <span className={ISLAND_PILL}>{beat}</span>
                {index < analysis.emotionalBeats.length - 1 ? (
                  <span aria-hidden="true" className={cn("px-1.5 text-xs", ISLAND_SECONDARY)}>
                    →
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </ReportItem>
      </dl>

      <p className={cn("border-t border-app-border px-3 py-2.5 text-xs leading-[1.5] sm:px-4", ISLAND_SECONDARY)}>
        {rich(m.analyzer.more, { phone: (chunk) => <span className="sm:hidden">{chunk}</span> })}
      </p>
    </div>
  );
}

function ReportItem({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("min-w-0 border-t border-app-border p-3 first:border-t-0 sm:p-4 md:[&:nth-child(2)]:border-t-0", className)}>
      <dt className={ISLAND_LABEL}>{label}</dt>
      <dd className="mt-1.5 text-sm leading-[1.5]">{children}</dd>
    </div>
  );
}
