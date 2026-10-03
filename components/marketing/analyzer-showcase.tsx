import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { REFERENCE_DRAMA } from "@/components/marketing/sample-production";
import { ANALYZER_LIMITS, sourceKindLabel } from "@/lib/config/analyzer";
import { formatCredits } from "@/lib/config/credits";
import { STAGES, formatStageCost, statusVerb } from "@/lib/config/release";
import { genreLabel } from "@/lib/projects/constants";
import { cn } from "@/lib/utils";

const ANALYZE = STAGES.analyze;
const ANALYSIS = REFERENCE_DRAMA.analysis;

/**
 * This section draws the real Analyzer in a LiveFrame, so it may only render
 * while the stage is live: if the status ever changes, typecheck fails here
 * until the showcase goes back to a ConceptFrame.
 */
const STATUS = ANALYZE.status satisfies "live";

/** Overview of the fictional sample report (data in sample-production.ts). */
const OVERVIEW = {
  sourceKind: sourceKindLabel(REFERENCE_DRAMA.analysis.overview.sourceKind),
  genre: genreLabel(REFERENCE_DRAMA.analysis.overview.genre),
  premise: REFERENCE_DRAMA.analysis.overview.premise,
};

const SPEC = [
  {
    term: "Input",
    detail: `Pasted text, ${ANALYZER_LIMITS.sourceMin.toLocaleString("en-US")}–${ANALYZER_LIMITS.sourceMax.toLocaleString("en-US")} characters — no links, scraping or video uploads.`,
  },
  {
    term: "Output",
    detail:
      "Overview · Structure · Characters · Retention · Pacing · Short-drama elements · Emotional beats · Patterns · Weak spots",
  },
  { term: "Cost", detail: `${formatStageCost("analyze")}, shown before you run it. Refunded if an analysis fails.` },
];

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
 * tool name, verb and cost come from lib/config/release.ts; input limits from
 * lib/config/analyzer.ts.
 */
export function AnalyzerShowcase() {
  return (
    <section id="analyzer" aria-labelledby="analyzer-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={ANALYZE.name} aside={<StatusChip status={STATUS} />} />
          <h2 id="analyzer-heading" className="mt-6 type-display-l">
            Study why a short drama holds attention.
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {`Paste the script, transcript or synopsis of a short drama you're studying — or your own draft. The ${ANALYZE.tool} ${statusVerb(STATUS)} break it into hook, premise, characters, conflict, structure, twists, cliffhangers, emotional beats, pacing and likely retention mechanisms.`}
          </p>
          <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            It reports interpretation, not scores — “a likely retention mechanism is…”, never a virality number. Each
            analysis is saved to your history, and to a project if you choose one.
          </p>
          <dl className="mt-6 border-b sm:mt-8">
            {SPEC.map((row) => (
              <div
                key={row.term}
                className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4 lg:grid-cols-[5rem_minmax(0,1fr)] lg:gap-x-4", row.term === "Output" && "max-sm:hidden")}
              >
                <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
              </div>
            ))}
          </dl>
          <ToolPageLink slug="drama-analyzer" className="mt-4" />
        </div>

        <div className="min-w-0 lg:col-span-8">
          <AnalyzerPreview />
        </div>
      </Container>
    </section>
  );
}

/** The Analyzer report for the fictional sample drama, in a LiveFrame (also used on its tool page). */
export function AnalyzerPreview({ className }: { className?: string }) {
  return (
    <LiveFrame
      label="Simplified view"
      caption={`Simplified rendering of the live ${ANALYZE.tool} report. The sample drama and its analysis are fictional.`}
      className={className}
    >
      <Report />
    </LiveFrame>
  );
}

/**
 * The analysis report, simplified: its header (title, source, genre, cost,
 * status), then the overview and opening hook, the story structure (from sm),
 * retention and emotional beats. The sections it leaves out are named in the
 * last line.
 */
function Report() {
  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{REFERENCE_DRAMA.title}</p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {OVERVIEW.sourceKind} · {OVERVIEW.genre} · {formatCredits(ANALYZE.creditCost)} credits
          </p>
        </div>
        <span className={ISLAND_PILL}>Completed</span>
      </div>

      <dl className="grid md:grid-cols-2">
        <ReportItem label="Overview">{OVERVIEW.premise}</ReportItem>

        <ReportItem label="Opening hook" className="md:border-l">
          {ANALYSIS.hook}
        </ReportItem>

        <ReportItem label="Story structure" className="max-sm:hidden md:col-span-2">
          <ol className="relative grid grid-cols-6 pt-1 before:absolute before:inset-x-[8.333%] before:top-2 before:border-t before:border-app-border">
            {ANALYSIS.structure.map((marker) => (
              <li key={marker} className="relative flex min-w-0 flex-col items-center px-0.5 text-center">
                <span aria-hidden="true" className="h-2 w-px bg-app-foreground/40" />
                <span className={cn("mt-2 text-xs leading-[1.35] text-balance", ISLAND_SECONDARY)}>{marker}</span>
              </li>
            ))}
          </ol>
        </ReportItem>

        <ReportItem label="Retention">{ANALYSIS.retention}</ReportItem>

        <ReportItem label="Emotional beats" className="md:border-l">
          <ol className="flex flex-wrap items-center gap-y-2">
            {ANALYSIS.emotionalBeats.map((beat, index) => (
              <li key={beat} className="flex items-center">
                <span className={ISLAND_PILL}>{beat}</span>
                {index < ANALYSIS.emotionalBeats.length - 1 ? (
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
        + <span className="sm:hidden">Story structure · </span>Characters · Pacing · Short-drama elements · Reusable
        patterns · Weak spots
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
