import { Info } from "lucide-react";

import { COMMERCIAL_ELEMENT_LABELS, EMOTION_DOT_CLASSES, EMOTION_LABELS } from "@/components/analyzer/labels";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { cn } from "@/lib/utils";

/**
 * A completed Drama Analyzer result, as readable sections. Everything shown
 * here was validated against the analysis schema before it was stored and
 * again when it was read. Text is rendered as text (never as HTML).
 */

export const REPORT_SECTIONS = [
  { id: "analysis-overview", label: "Overview" },
  { id: "analysis-structure", label: "Story structure" },
  { id: "analysis-characters", label: "Characters" },
  { id: "analysis-retention", label: "Retention" },
  { id: "analysis-pacing", label: "Pacing" },
  { id: "analysis-commercial", label: "Commercial elements" },
  { id: "analysis-emotional-beats", label: "Emotional beats" },
  { id: "analysis-patterns", label: "Patterns & weaknesses" },
  { id: "analysis-limitations", label: "About this analysis" },
] as const;

type SectionId = (typeof REPORT_SECTIONS)[number]["id"];

export function AnalysisReport({ analysis }: { analysis: DramaAnalysis }) {
  return (
    <div className="space-y-6">
      <OverviewSection overview={analysis.overview} />
      <StructureSection structure={analysis.structure} />
      <CharactersSection characters={analysis.characters} />
      <RetentionSection retention={analysis.retention} />
      <PacingSection pacing={analysis.pacing} />
      <CommercialSection elements={analysis.commercialElements} />
      <EmotionalBeatsSection beats={analysis.emotionalBeats} />
      <PatternsSection patterns={analysis.reusablePatterns} weaknesses={analysis.weaknesses} />
      <LimitationsSection limitations={analysis.limitations} />
    </div>
  );
}

// ------------------------------------------------------------------ layout

function Section({
  id,
  title,
  description,
  children,
}: {
  id: SectionId;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id={`${id}-heading`} className="text-base font-semibold">
              {title}
            </h2>
          </CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

function Prose({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("text-sm leading-relaxed break-words", className)}>{children}</p>;
}

function NoneIdentified({ children = "None identified." }: { children?: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground italic">{children}</p>;
}

/** A titled list of observations; an empty list says so instead of disappearing. */
function ObservationList({
  title,
  items,
  ordered = false,
}: {
  title: string;
  items: string[];
  ordered?: boolean;
}) {
  const List = ordered ? "ol" : "ul";
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {items.length > 0 ? (
        <List
          className={cn(
            "space-y-1.5 pl-5 text-sm leading-relaxed break-words text-muted-foreground",
            ordered ? "list-decimal" : "list-disc",
          )}
        >
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </List>
      ) : (
        <NoneIdentified />
      )}
    </div>
  );
}

/** Label/value pairs, stacked on small screens. */
function Details({ items, columns = 1 }: { items: { label: string; value: string }[]; columns?: 1 | 2 }) {
  return (
    <dl className={cn("grid gap-4", columns === 2 && "sm:grid-cols-2")}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0 space-y-1">
          <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{item.label}</dt>
          <dd className="text-sm leading-relaxed break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- sections

function OverviewSection({ overview }: { overview: DramaAnalysis["overview"] }) {
  return (
    <Section id="analysis-overview" title="Overview">
      <div className="space-y-5">
        <Details
          columns={2}
          items={[
            { label: "Title", value: overview.title },
            { label: "Genre", value: overview.genre },
          ]}
        />
        <Details
          items={[
            { label: "Premise", value: overview.premise },
            { label: "Target audience", value: overview.targetAudience },
            { label: "Summary", value: overview.summary },
          ]}
        />
      </div>
    </Section>
  );
}

const STRUCTURE_STEPS: { key: keyof DramaAnalysis["structure"]; label: string }[] = [
  { key: "openingHook", label: "Opening hook" },
  { key: "setup", label: "Setup" },
  { key: "incitingIncident", label: "Inciting incident" },
  { key: "centralConflict", label: "Central conflict" },
  { key: "escalation", label: "Escalation" },
  { key: "midpoint", label: "Midpoint" },
  { key: "majorReversal", label: "Major reversal" },
  { key: "climax", label: "Climax" },
  { key: "ending", label: "Ending" },
  { key: "cliffhanger", label: "Cliffhanger" },
];

function StructureSection({ structure }: { structure: DramaAnalysis["structure"] }) {
  return (
    <Section
      id="analysis-structure"
      title="Story structure"
      description="The story's beats in order. Beats the source doesn't reach are marked."
    >
      <ol className="relative">
        {STRUCTURE_STEPS.map((step, index) => {
          const value = structure[step.key];
          const last = index === STRUCTURE_STEPS.length - 1;
          return (
            <li key={step.key} className={cn("relative flex gap-4", !last && "pb-6")}>
              {!last ? (
                <span aria-hidden="true" className="absolute top-5 bottom-0 left-[7px] w-px bg-border" />
              ) : null}
              <span
                aria-hidden="true"
                className={cn(
                  "relative mt-0.5 size-[15px] shrink-0 rounded-full border-2",
                  value ? "border-brand bg-brand/15" : "border-dashed border-muted-foreground/50 bg-card",
                )}
              />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium">{step.label}</h3>
                {value ? (
                  <Prose className="mt-1 text-muted-foreground">{value}</Prose>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground italic">Not present in the source</p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function CharactersSection({ characters }: { characters: DramaAnalysis["characters"] }) {
  return (
    <Section id="analysis-characters" title="Characters" description="The characters who drive the story.">
      <ul className="grid gap-4 md:grid-cols-2">
        {characters.map((character, index) => (
          <li key={index} className="min-w-0 rounded-lg border p-4">
            <h3 className="font-semibold break-words">{character.name}</h3>
            <p className="mt-0.5 text-sm break-words text-muted-foreground">{character.role}</p>
            <div className="mt-4">
              <Details
                items={[
                  { label: "Goal", value: character.goal },
                  { label: "Motivation", value: character.motivation },
                  { label: "Conflict", value: character.conflict },
                  { label: "Relationships", value: character.relationships },
                  { label: "Arc", value: character.arc },
                ]}
              />
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function RetentionSection({ retention }: { retention: DramaAnalysis["retention"] }) {
  const lists: { title: string; items: string[] }[] = [
    { title: "Curiosity gaps", items: retention.curiosityGaps },
    { title: "Emotional peaks", items: retention.emotionalPeaks },
    { title: "Conflict escalation", items: retention.conflictEscalation },
    { title: "Reveals", items: retention.reveals },
    { title: "Reversals", items: retention.reversals },
    { title: "Cliffhangers", items: retention.cliffhangers },
    { title: "Episode-ending hooks", items: retention.episodeEndingHooks },
  ];

  return (
    <Section
      id="analysis-retention"
      title="Retention"
      description="Why viewers may keep watching."
    >
      <div className="space-y-6">
        <div className="rounded-lg border-l-2 border-brand bg-muted/50 px-4 py-3">
          <h3 className="text-sm font-medium">Opening retention mechanism</h3>
          <Prose className="mt-1">{retention.openingMechanism}</Prose>
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          {lists.map((list) => (
            <ObservationList key={list.title} title={list.title} items={list.items} />
          ))}
        </div>
      </div>
    </Section>
  );
}

function PacingSection({ pacing }: { pacing: DramaAnalysis["pacing"] }) {
  return (
    <Section id="analysis-pacing" title="Pacing" description="Where the story accelerates and where it slows down.">
      <div className="space-y-6">
        <Prose>{pacing.summary}</Prose>
        <Details
          columns={2}
          items={[
            { label: "Scene density", value: pacing.sceneDensity },
            { label: "Information density", value: pacing.informationDensity },
            { label: "Conflict frequency", value: pacing.conflictFrequency },
            { label: "Emotional progression", value: pacing.emotionalProgression },
          ]}
        />
        <div className="grid gap-6 sm:grid-cols-2">
          <ObservationList title="Slow sections" items={pacing.slowSections} />
          <ObservationList title="Potentially weak sections" items={pacing.weakSections} />
        </div>
      </div>
    </Section>
  );
}

function CommercialSection({ elements }: { elements: DramaAnalysis["commercialElements"] }) {
  return (
    <Section
      id="analysis-commercial"
      title="Commercial elements"
      description="Short-drama characteristics the story appears to use."
    >
      {elements.length > 0 ? (
        <ul className="divide-y">
          {elements.map((item, index) => (
            <li key={index} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:gap-4">
              <span className="shrink-0 sm:w-44">
                <span className="inline-flex rounded-full bg-brand/10 px-2.5 py-0.5 text-xs font-medium text-brand dark:bg-brand/20">
                  {COMMERCIAL_ELEMENT_LABELS[item.element]}
                </span>
              </span>
              <Prose className="text-muted-foreground">{item.observation}</Prose>
            </li>
          ))}
        </ul>
      ) : (
        <NoneIdentified>No distinct short-drama commercial elements were identified.</NoneIdentified>
      )}
    </Section>
  );
}

function EmotionalBeatsSection({ beats }: { beats: DramaAnalysis["emotionalBeats"] }) {
  return (
    <Section
      id="analysis-emotional-beats"
      title="Emotional beats"
      description="Key moments, in story order, and the emotion each one likely targets."
    >
      {beats.length > 0 ? (
        <ol className="space-y-3">
          {beats.map((beat, index) => (
            <li key={index} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-4">
              <span className="shrink-0 sm:w-32">
                <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", EMOTION_DOT_CLASSES[beat.emotion])} />
                  {EMOTION_LABELS[beat.emotion]}
                </span>
              </span>
              <Prose className="text-muted-foreground">{beat.moment}</Prose>
            </li>
          ))}
        </ol>
      ) : (
        <NoneIdentified>No distinct emotional beats were identified.</NoneIdentified>
      )}
    </Section>
  );
}

function PatternsSection({ patterns, weaknesses }: { patterns: string[]; weaknesses: string[] }) {
  return (
    <Section
      id="analysis-patterns"
      title="Patterns & weaknesses"
      description="Observations turned into patterns you can write with, and what may hold the story back."
    >
      <div className="grid gap-6 md:grid-cols-2">
        <ObservationList title="Reusable patterns" items={patterns} ordered />
        <ObservationList title="Weaknesses" items={weaknesses} />
      </div>
    </Section>
  );
}

function LimitationsSection({ limitations }: { limitations: string[] }) {
  return (
    <section
      id="analysis-limitations"
      aria-labelledby="analysis-limitations-heading"
      className="scroll-mt-20 rounded-xl border border-dashed p-4 sm:p-5"
    >
      <h2 id="analysis-limitations-heading" className="flex items-center gap-2 text-sm font-semibold">
        <Info className="size-4 text-muted-foreground" aria-hidden="true" />
        About this analysis
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        This is an AI interpretation of the text you provided. It can miss context and isn&apos;t a prediction of
        how the drama will perform.
      </p>
      {limitations.length > 0 ? (
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed break-words text-muted-foreground">
          {limitations.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
