import { Info } from "lucide-react";

import { EMOTION_DOT_CLASSES, commercialElementLabels, emotionLabels } from "@/components/analyzer/labels";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { cn } from "@/lib/utils";

/**
 * A completed Drama Analyzer result, as readable sections. Everything shown
 * here was validated against the analysis schema before it was stored and
 * again when it was read. Text is rendered as text (never as HTML). The
 * headings and labels around it are the page's language (`i18n`); the
 * analysis itself is shown as the model wrote it.
 */

type ReportMessages = AppI18n["m"]["analyzer"]["report"];

const SECTIONS = [
  { id: "analysis-overview", key: "overview" },
  { id: "analysis-structure", key: "structure" },
  { id: "analysis-characters", key: "characters" },
  { id: "analysis-retention", key: "retention" },
  { id: "analysis-pacing", key: "pacing" },
  { id: "analysis-commercial", key: "commercial" },
  { id: "analysis-emotional-beats", key: "emotionalBeats" },
  { id: "analysis-patterns", key: "patterns" },
  { id: "analysis-limitations", key: "limitations" },
] as const satisfies readonly { id: string; key: keyof ReportMessages["sections"] }[];

type SectionId = (typeof SECTIONS)[number]["id"];

/** The report's sections in order, with their headings in the page's language (the page's "On this page"). */
export function reportSections(i18n: AppI18n = EN_APP): { id: SectionId; label: string }[] {
  return SECTIONS.map((section) => ({ id: section.id, label: i18n.m.analyzer.report.sections[section.key] }));
}

/** The sections with their English headings. */
export const REPORT_SECTIONS = reportSections(EN_APP);

export function AnalysisReport({ analysis, i18n = EN_APP }: { analysis: DramaAnalysis; i18n?: AppI18n }) {
  const m = i18n.m.analyzer.report;
  return (
    <div className="space-y-6">
      <OverviewSection overview={analysis.overview} m={m} />
      <StructureSection structure={analysis.structure} m={m} />
      <CharactersSection characters={analysis.characters} m={m} />
      <RetentionSection retention={analysis.retention} m={m} />
      <PacingSection pacing={analysis.pacing} m={m} />
      <CommercialSection elements={analysis.commercialElements} m={m} i18n={i18n} />
      <EmotionalBeatsSection beats={analysis.emotionalBeats} m={m} i18n={i18n} />
      <PatternsSection patterns={analysis.reusablePatterns} weaknesses={analysis.weaknesses} m={m} />
      <LimitationsSection limitations={analysis.limitations} m={m} />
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

function NoneIdentified({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground italic">{children}</p>;
}

/** A titled list of observations; an empty list says so instead of disappearing. */
function ObservationList({
  title,
  items,
  none,
  ordered = false,
}: {
  title: string;
  items: string[];
  /** What an empty list says. */
  none: string;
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
        <NoneIdentified>{none}</NoneIdentified>
      )}
    </div>
  );
}

/** Label/value pairs, stacked on small screens (`key` is a stable id). */
function Details({ items, columns = 1 }: { items: { key: string; label: string; value: string }[]; columns?: 1 | 2 }) {
  return (
    <dl className={cn("grid gap-4", columns === 2 && "sm:grid-cols-2")}>
      {items.map((item) => (
        <div key={item.key} className="min-w-0 space-y-1">
          <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{item.label}</dt>
          <dd className="text-sm leading-relaxed break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- sections

function OverviewSection({ overview, m }: { overview: DramaAnalysis["overview"]; m: ReportMessages }) {
  return (
    <Section id="analysis-overview" title={m.sections.overview}>
      <div className="space-y-5">
        <Details
          columns={2}
          items={[
            { key: "title", label: m.overview.title, value: overview.title },
            { key: "genre", label: m.overview.genre, value: overview.genre },
          ]}
        />
        <Details
          items={[
            { key: "premise", label: m.overview.premise, value: overview.premise },
            { key: "targetAudience", label: m.overview.targetAudience, value: overview.targetAudience },
            { key: "summary", label: m.overview.summary, value: overview.summary },
          ]}
        />
      </div>
    </Section>
  );
}

/** The structure's beats in story order (their names: `report.structure.steps`). */
const STRUCTURE_STEPS: (keyof DramaAnalysis["structure"] & keyof ReportMessages["structure"]["steps"])[] = [
  "openingHook",
  "setup",
  "incitingIncident",
  "centralConflict",
  "escalation",
  "midpoint",
  "majorReversal",
  "climax",
  "ending",
  "cliffhanger",
];

function StructureSection({ structure, m }: { structure: DramaAnalysis["structure"]; m: ReportMessages }) {
  return (
    <Section id="analysis-structure" title={m.sections.structure} description={m.structure.description}>
      <ol className="relative">
        {STRUCTURE_STEPS.map((step, index) => {
          const value = structure[step];
          const last = index === STRUCTURE_STEPS.length - 1;
          return (
            <li key={step} className={cn("relative flex gap-4", !last && "pb-6")}>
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
                <h3 className="text-sm font-medium">{m.structure.steps[step]}</h3>
                {value ? (
                  <Prose className="mt-1 text-muted-foreground">{value}</Prose>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground italic">{m.structure.notPresent}</p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function CharactersSection({ characters, m }: { characters: DramaAnalysis["characters"]; m: ReportMessages }) {
  return (
    <Section id="analysis-characters" title={m.sections.characters} description={m.characters.description}>
      <ul className="grid gap-4 md:grid-cols-2">
        {characters.map((character, index) => (
          <li key={index} className="min-w-0 rounded-lg border p-4">
            <h3 className="font-semibold break-words">{character.name}</h3>
            <p className="mt-0.5 text-sm break-words text-muted-foreground">{character.role}</p>
            <div className="mt-4">
              <Details
                items={[
                  { key: "goal", label: m.characters.goal, value: character.goal },
                  { key: "motivation", label: m.characters.motivation, value: character.motivation },
                  { key: "conflict", label: m.characters.conflict, value: character.conflict },
                  { key: "relationships", label: m.characters.relationships, value: character.relationships },
                  { key: "arc", label: m.characters.arc, value: character.arc },
                ]}
              />
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The retention lists in display order (their titles: `report.retention.lists`). */
const RETENTION_LISTS = [
  "curiosityGaps",
  "emotionalPeaks",
  "conflictEscalation",
  "reveals",
  "reversals",
  "cliffhangers",
  "episodeEndingHooks",
] as const satisfies readonly (keyof DramaAnalysis["retention"] & keyof ReportMessages["retention"]["lists"])[];

function RetentionSection({ retention, m }: { retention: DramaAnalysis["retention"]; m: ReportMessages }) {
  return (
    <Section id="analysis-retention" title={m.sections.retention} description={m.retention.description}>
      <div className="space-y-6">
        <div className="rounded-lg border-l-2 border-brand bg-muted/50 px-4 py-3">
          <h3 className="text-sm font-medium">{m.retention.openingMechanism}</h3>
          <Prose className="mt-1">{retention.openingMechanism}</Prose>
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          {RETENTION_LISTS.map((list) => (
            <ObservationList key={list} title={m.retention.lists[list]} items={retention[list]} none={m.noneIdentified} />
          ))}
        </div>
      </div>
    </Section>
  );
}

function PacingSection({ pacing, m }: { pacing: DramaAnalysis["pacing"]; m: ReportMessages }) {
  return (
    <Section id="analysis-pacing" title={m.sections.pacing} description={m.pacing.description}>
      <div className="space-y-6">
        <Prose>{pacing.summary}</Prose>
        <Details
          columns={2}
          items={[
            { key: "sceneDensity", label: m.pacing.sceneDensity, value: pacing.sceneDensity },
            { key: "informationDensity", label: m.pacing.informationDensity, value: pacing.informationDensity },
            { key: "conflictFrequency", label: m.pacing.conflictFrequency, value: pacing.conflictFrequency },
            { key: "emotionalProgression", label: m.pacing.emotionalProgression, value: pacing.emotionalProgression },
          ]}
        />
        <div className="grid gap-6 sm:grid-cols-2">
          <ObservationList title={m.pacing.slowSections} items={pacing.slowSections} none={m.noneIdentified} />
          <ObservationList title={m.pacing.weakSections} items={pacing.weakSections} none={m.noneIdentified} />
        </div>
      </div>
    </Section>
  );
}

function CommercialSection({
  elements,
  m,
  i18n,
}: {
  elements: DramaAnalysis["commercialElements"];
  m: ReportMessages;
  i18n: AppI18n;
}) {
  const labels = commercialElementLabels(i18n);
  return (
    <Section id="analysis-commercial" title={m.sections.commercial} description={m.commercial.description}>
      {elements.length > 0 ? (
        <ul className="divide-y">
          {elements.map((item, index) => (
            <li key={index} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:gap-4">
              <span className="shrink-0 sm:w-44">
                <span className="inline-flex rounded-full bg-brand/10 px-2.5 py-0.5 text-xs font-medium text-brand dark:bg-brand/20">
                  {labels[item.element]}
                </span>
              </span>
              <Prose className="text-muted-foreground">{item.observation}</Prose>
            </li>
          ))}
        </ul>
      ) : (
        <NoneIdentified>{m.commercial.none}</NoneIdentified>
      )}
    </Section>
  );
}

function EmotionalBeatsSection({
  beats,
  m,
  i18n,
}: {
  beats: DramaAnalysis["emotionalBeats"];
  m: ReportMessages;
  i18n: AppI18n;
}) {
  const labels = emotionLabels(i18n);
  return (
    <Section id="analysis-emotional-beats" title={m.sections.emotionalBeats} description={m.emotionalBeats.description}>
      {beats.length > 0 ? (
        <ol className="space-y-3">
          {beats.map((beat, index) => (
            <li key={index} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-4">
              <span className="shrink-0 sm:w-32">
                <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium">
                  <span aria-hidden="true" className={cn("size-2 rounded-full", EMOTION_DOT_CLASSES[beat.emotion])} />
                  {labels[beat.emotion]}
                </span>
              </span>
              <Prose className="text-muted-foreground">{beat.moment}</Prose>
            </li>
          ))}
        </ol>
      ) : (
        <NoneIdentified>{m.emotionalBeats.none}</NoneIdentified>
      )}
    </Section>
  );
}

function PatternsSection({ patterns, weaknesses, m }: { patterns: string[]; weaknesses: string[]; m: ReportMessages }) {
  return (
    <Section id="analysis-patterns" title={m.sections.patterns} description={m.patterns.description}>
      <div className="grid gap-6 md:grid-cols-2">
        <ObservationList title={m.patterns.reusable} items={patterns} none={m.noneIdentified} ordered />
        <ObservationList title={m.patterns.weaknesses} items={weaknesses} none={m.noneIdentified} />
      </div>
    </Section>
  );
}

function LimitationsSection({ limitations, m }: { limitations: string[]; m: ReportMessages }) {
  return (
    <section
      id="analysis-limitations"
      aria-labelledby="analysis-limitations-heading"
      className="scroll-mt-20 rounded-xl border border-dashed p-4 sm:p-5"
    >
      <h2 id="analysis-limitations-heading" className="flex items-center gap-2 text-sm font-semibold">
        <Info className="size-4 text-muted-foreground" aria-hidden="true" />
        {m.sections.limitations}
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">{m.limitations.disclaimer}</p>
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
