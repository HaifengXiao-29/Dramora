import { Container } from "@/components/layout/container";
import { ConceptFrame } from "@/components/marketing/kit/concept-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { REFERENCE_DRAMA } from "@/components/marketing/sample-production";
import { STAGES, STAGE_STATUS_LABEL, formatStageCost, isLive, statusVerb } from "@/lib/config/release";
import { cn } from "@/lib/utils";

const ANALYZE = STAGES.analyze;
const ANALYSIS = REFERENCE_DRAMA.analysis;

const SPEC = [
  { term: "Input", detail: "Pasted text only — no links, scraping or video uploads." },
  { term: "Output", detail: "Hook · Structure · Characters · Conflict · Pacing · Retention · Weak spots" },
  { term: "Cost", detail: formatStageCost("analyze") },
];

/** Below xl the paper shows a 6-line excerpt: it drops the first line no margin note marks. */
const EXCERPT_SKIP = REFERENCE_DRAMA.transcript.findIndex((line) => line.bracket === null);

/** Transcript lines with the speaker split out and where each margin bracket opens and closes. */
const TRANSCRIPT = REFERENCE_DRAMA.transcript.map((line, index, lines) => {
  const dialogue = /^([A-Z][A-Z .'-]*): (.+)$/.exec(line.text);
  return {
    time: line.time,
    bracket: line.bracket,
    speaker: dialogue ? dialogue[1] : null,
    text: dialogue ? dialogue[2] : line.text,
    opens: line.bracket !== null && lines[index - 1]?.bracket !== line.bracket,
    closes: line.bracket !== null && lines[index + 1]?.bracket !== line.bracket,
    inExcerpt: index !== EXCERPT_SKIP,
    /** Phones show only the marked lines (hook, twist, cliffhanger). */
    marked: line.bracket !== null,
  };
});

/**
 * SC. 04 — the Drama Analyzer: a pasted transcript of a fictional reference
 * drama on script paper, marked up in the margin, beside the analysis it is
 * designed to produce. A concept preview whose status, tool name, verb and
 * cost come from lib/config/release.ts.
 */
export function AnalyzerShowcase() {
  return (
    <section id="analyzer" aria-labelledby="analyzer-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={ANALYZE.name} aside={<StatusChip status={ANALYZE.status} />} />
          <h2 id="analyzer-heading" className="mt-6 type-display-l">
            Study why a short drama holds attention.
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {`Paste the script, transcript or synopsis of a short drama you're studying — or your own draft. The ${ANALYZE.tool} ${statusVerb(ANALYZE.status)} break it into hook, premise, characters, conflict, structure, twists, cliffhangers, emotional beats, pacing and likely retention mechanisms.`}
          </p>
          <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {`It ${isLive("analyze") ? "reports" : "is designed to report"} interpretation, not scores — “a likely retention mechanism is…”, never a virality number.`}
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
        </div>

        <ConceptFrame
          status={ANALYZE.status}
          meta="Source · Analysis"
          caption={`Design concept — the ${ANALYZE.tool} is ${STAGE_STATUS_LABEL[ANALYZE.status].toLowerCase()}. The sample drama and analysis are fictional.`}
          className="lg:col-span-8"
        >
          <div className="grid xl:grid-cols-[5fr_7fr]">
            <div className="min-w-0 p-3 sm:p-5 xl:p-4">
              <SourcePaper />
            </div>
            <Readout />
          </div>
        </ConceptFrame>
      </Container>
    </section>
  );
}

/**
 * The pasted transcript on script paper: timecodes in the left column,
 * paper-muted brackets in the right margin marking the hook, twist and
 * cliffhanger (label above each bracket; the bracket lines are decorative).
 */
function SourcePaper() {
  return (
    <div className="min-w-0 rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-6 sm:py-6 xl:h-full xl:px-4 xl:py-5">
      <p className="border-b border-paper-line pb-3 text-paper-muted">
        <span className="font-medium">SOURCE</span> · pasted transcript ·{" "}
        <span className="text-paper-foreground">{REFERENCE_DRAMA.title}</span>
      </p>
      <ol className="mt-2">
        {TRANSCRIPT.map((line) => {
          const row = line.opens ? "row-start-2" : "row-start-1";
          return (
            <li
              key={line.time}
              className={cn(
                "grid grid-cols-[2.25rem_minmax(0,1fr)_0.375rem] gap-x-2 sm:grid-cols-[2.5rem_minmax(0,1fr)_0.375rem] sm:gap-x-3 xl:grid-cols-[2.25rem_minmax(0,1fr)_0.375rem] xl:gap-x-2",
                !line.inExcerpt && "hidden xl:grid",
                line.inExcerpt && !line.marked && "max-sm:hidden",
              )}
            >
              {line.opens ? (
                <p className="col-span-2 col-start-1 row-start-1 pt-1 text-right text-paper-muted type-chip">
                  {line.bracket}
                </p>
              ) : null}
              <span className={cn("col-start-1 py-1 text-paper-muted tabular-nums", row)}>{line.time}</span>
              <p className={cn("col-start-2 min-w-0 py-1", row)}>
                {line.speaker ? (
                  <>
                    <span className="font-medium">{line.speaker}:</span> {line.text}
                  </>
                ) : (
                  line.text
                )}
              </p>
              {line.bracket ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "col-start-3 row-start-1 border-r border-paper-muted",
                    line.opens && "row-span-2 mt-3 border-t",
                    line.closes && "mb-2 border-b",
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The analysis readout. One column beside the paper from xl; two columns
 * below it (hook, structure and weak spot full width); on phones only hook,
 * retention and emotional beats, with the rest named in one line.
 */
function Readout() {
  return (
    <div className="min-w-0 px-3 pt-1 pb-4 sm:px-5 sm:pb-6 xl:border-l xl:p-6 xl:pt-4">
      <dl className="grid gap-y-5 md:grid-cols-2 md:gap-x-8 xl:grid-cols-1">
        <ReadoutItem label="Hook" className="md:col-span-2 xl:col-span-1">
          {ANALYSIS.hook}
        </ReadoutItem>

        <ReadoutItem label="Structure" className="hidden md:col-span-2 md:block xl:col-span-1">
          <ol className="relative grid grid-cols-6 pt-1 before:absolute before:inset-x-[8.333%] before:top-2 before:border-t before:border-line-strong">
            {ANALYSIS.structure.map((marker) => (
              <li key={marker} className="relative flex min-w-0 flex-col items-center px-0.5 text-center">
                <span aria-hidden="true" className="h-2 w-px bg-muted-foreground" />
                <span className="mt-2 text-balance text-muted-foreground type-meta">{marker}</span>
              </li>
            ))}
          </ol>
        </ReadoutItem>

        <ReadoutItem label="Characters" className="hidden md:block">
          <ul className="space-y-1">
            {ANALYSIS.characters.map((entry) => {
              const [name, ...description] = entry.split(" — ");
              return (
                <li key={entry}>
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground"> — {description.join(" — ")}</span>
                </li>
              );
            })}
          </ul>
        </ReadoutItem>

        <ReadoutItem label="Pacing" className="hidden md:block">
          {ANALYSIS.pacing}
        </ReadoutItem>

        <ReadoutItem label="Retention">{ANALYSIS.retention}</ReadoutItem>

        <ReadoutItem label="Emotional beats">
          <ol className="flex flex-wrap items-center gap-y-2">
            {ANALYSIS.emotionalBeats.map((beat, index) => (
              <li key={beat} className="flex items-center">
                <span className="inline-flex h-6 items-center rounded-sm border px-2 text-foreground type-meta">
                  {beat}
                </span>
                {index < ANALYSIS.emotionalBeats.length - 1 ? (
                  <span aria-hidden="true" className="px-1.5 text-faint type-meta">
                    →
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </ReadoutItem>

        <ReadoutItem label="Weak spot" className="hidden md:col-span-2 md:block xl:col-span-1">
          {ANALYSIS.weakSpot}
        </ReadoutItem>
      </dl>
      <p className="mt-5 text-faint type-meta md:hidden">+ Structure · Characters · Pacing · Weak spots</p>
    </div>
  );
}

function ReadoutItem({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("min-w-0 border-t pt-3", className)}>
      <dt className="text-faint type-label">{label}</dt>
      <dd className="mt-2 text-sm leading-[1.5] text-foreground">{children}</dd>
    </div>
  );
}
