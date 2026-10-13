import { ChevronDown, FileText, Info, Loader2, Sparkles } from "lucide-react";
import Link from "next/link";

import { GenerateDialog } from "@/components/stories/generate-dialog";
import { characterRoleLabel, outlineGenerationDescription, storyGenerationDescription } from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OutlineEpisode, StoryBible, StoryCharacter, StoryContent } from "@/lib/ai/schemas/story";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost } from "@/lib/config/stories";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, plural, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { cn } from "@/lib/utils";

/**
 * A completed story version, as readable sections. Everything shown here was
 * validated against the story schema before it was stored and again when it
 * was read. Text is rendered as text (never as HTML). Generated content is
 * read-only: it changes only through a (paid) regeneration, which creates a
 * new version.
 */

const SECTION_IDS = ["story-overview", "story-characters", "story-world", "story-arc", "story-episodes"] as const;

type SectionId = (typeof SECTION_IDS)[number];

/** The story's sections in page order, with their headings in the page's language. */
export function storySections(i18n: AppI18n = EN_APP): { id: SectionId; label: string }[] {
  return SECTION_IDS.map((id) => ({ id, label: i18n.m.stories.content.sections[id] }));
}

/** The sections with their English headings (kept for old imports; the UI uses storySections). */
export const STORY_SECTIONS = storySections();

/** Which outline episodes have a script (or one being written), by episode number. */
export type EpisodeScripts = Record<number, { hasScript: boolean; processing: boolean }>;

type StoryContentViewProps = {
  storyId: string;
  content: StoryContent;
  /** Show regeneration controls (only on the current version). */
  editable: boolean;
  /** Episodes the brief asks for (the next outline's size and cost). */
  episodeCount: number;
  /** e.g. "Version 3 · Oct 2, 2026" (rendered under the heading). */
  meta: React.ReactNode;
  /** The episodes' scripts, for links to the episode workspace. */
  episodeScripts?: EpisodeScripts;
  /** Scripts this view's outline doesn't reach, listed separately under "Episode scripts" (for a note). */
  scriptsListedSeparately?: number;
  i18n?: AppI18n;
};

export function StoryContentView({
  storyId,
  content,
  editable,
  episodeCount,
  meta,
  episodeScripts = {},
  scriptsListedSeparately = 0,
  i18n = EN_APP,
}: StoryContentViewProps) {
  const m = i18n.m.stories.content;
  const { bible, outline } = content;
  const storyCost = storyOperationCost("story", episodeCount);

  return (
    <section aria-labelledby="generated-story-heading" className="space-y-6">
      <div className="flex flex-col gap-4 rounded-xl border border-brand/30 bg-brand/5 p-4 sm:flex-row sm:items-start sm:justify-between dark:bg-brand/10">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="generated-story-heading" className="text-lg font-semibold">
              {m.heading}
            </h2>
            <Badge variant="outline" className="border-brand/40 text-brand">
              <Sparkles aria-hidden="true" />
              {m.aiGenerated}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{meta}</p>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{m.readOnlyNote}</span>
          </p>
        </div>
        {editable ? (
          <GenerateDialog
            operation="story"
            cost={storyCost}
            title={m.regenerateStoryTitle}
            description={storyGenerationDescription({ regenerate: true, hasOutline: Boolean(outline) }, i18n)}
            triggerLabel={i18n.m.stories.actions.regenerateStory}
            confirmLabel={i18n.m.stories.actions.regenerateStory}
            directionPlaceholder={i18n.m.stories.directionPlaceholders.storyRegenerate}
            className="w-full sm:w-auto"
          />
        ) : null}
      </div>

      <nav aria-label={m.sectionsLabel} className="-mx-1 flex flex-wrap gap-1 text-sm">
        {storySections(i18n).map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="inline-flex min-h-11 items-center rounded-md px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            {section.label}
          </a>
        ))}
      </nav>

      <OverviewSection overview={bible.overview} i18n={i18n} />
      <CharactersSection characters={bible.characters} editable={editable} episodeCount={episodeCount} i18n={i18n} />
      <WorldSection world={bible.world} i18n={i18n} />
      <ArcSection arc={bible.arc} i18n={i18n} />
      <EpisodesSection
        storyId={storyId}
        outline={outline}
        editable={editable}
        episodeCount={episodeCount}
        episodeScripts={episodeScripts}
        scriptsListedSeparately={scriptsListedSeparately}
        i18n={i18n}
      />
    </section>
  );
}

// ------------------------------------------------------------------ layout

function Section({
  id,
  title,
  description,
  action,
  children,
}: {
  id: SectionId;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <CardTitle>
                <h3 id={`${id}-heading`} className="text-base font-semibold">
                  {title}
                </h3>
              </CardTitle>
              {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
            </div>
            {action ? <div className="shrink-0">{action}</div> : null}
          </div>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

function Prose({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("text-sm leading-relaxed break-words whitespace-pre-line", className)}>{children}</p>;
}

/** Label/value pairs, stacked on small screens. */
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

/** A titled list; an empty list says so instead of disappearing. */
function TextList({
  title,
  items,
  empty,
  ordered = false,
}: {
  title: string;
  items: string[];
  empty: string;
  ordered?: boolean;
}) {
  const List = ordered ? "ol" : "ul";
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
      {items.length > 0 ? (
        <List
          className={cn("space-y-1.5 pl-5 text-sm leading-relaxed break-words", ordered ? "list-decimal" : "list-disc")}
        >
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </List>
      ) : (
        <p className="text-sm text-muted-foreground italic">{empty}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- sections

function OverviewSection({ overview, i18n }: { overview: StoryBible["overview"]; i18n: AppI18n }) {
  const m = i18n.m.stories.content.overview;
  return (
    <Section id="story-overview" title={i18n.m.stories.content.sections["story-overview"]}>
      <div className="space-y-5">
        <div className="rounded-lg border-l-2 border-brand bg-muted/50 px-4 py-3">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{m.logline}</p>
          <Prose className="mt-1 font-medium">{overview.logline}</Prose>
        </div>
        <Details
          columns={2}
          items={[
            { key: "title", label: m.title, value: overview.title },
            { key: "genre", label: m.genre, value: overview.genre },
            { key: "tone", label: m.tone, value: overview.tone },
            { key: "audience", label: m.audience, value: overview.targetAudience },
          ]}
        />
        <Details
          items={[
            { key: "premise", label: m.premise, value: overview.premise },
            { key: "conflict", label: m.coreConflict, value: overview.coreConflict },
            { key: "question", label: m.centralQuestion, value: overview.centralQuestion },
          ]}
        />
      </div>
    </Section>
  );
}

function CharactersSection({
  characters,
  editable,
  episodeCount,
  i18n,
}: {
  characters: StoryCharacter[];
  editable: boolean;
  episodeCount: number;
  i18n: AppI18n;
}) {
  const m = i18n.m.stories.content.characters;
  const cost = storyOperationCost("character", episodeCount);
  return (
    <Section id="story-characters" title={i18n.m.stories.content.sections["story-characters"]} description={m.description}>
      <div className="@container">
        <ul className="grid gap-4 @2xl:grid-cols-2">
          {characters.map((character, index) => (
            <li key={index} className="flex min-w-0 flex-col rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h4 className="font-semibold break-words">{character.name}</h4>
                <Badge variant="secondary">{characterRoleLabel(character.role, i18n)}</Badge>
              </div>
              <div className="mt-4 flex-1 space-y-4">
                <Details
                  items={[
                    { key: "personality", label: m.personality, value: character.personality },
                    { key: "motivation", label: m.motivation, value: character.motivation },
                    { key: "goal", label: m.goal, value: character.goal },
                    { key: "weakness", label: m.weakness, value: character.weakness },
                    { key: "arc", label: m.arc, value: character.arc },
                  ]}
                />
                <div className="space-y-1.5">
                  <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{m.relationships}</p>
                  {character.relationships.length > 0 ? (
                    <ul className="space-y-1.5 text-sm leading-relaxed break-words">
                      {character.relationships.map((relationship, relationshipIndex) => (
                        <li key={relationshipIndex}>
                          <span className="font-medium">{relationship.name}</span>
                          <span aria-hidden="true" className="mx-1.5 text-muted-foreground">
                            —
                          </span>
                          <span className="sr-only">: </span>
                          {relationship.relationship}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">{m.noRelationships}</p>
                  )}
                </div>
              </div>
              {editable ? (
                <div className="mt-4 border-t pt-3">
                  <GenerateDialog
                    operation="character"
                    target={index}
                    cost={cost}
                    title={t(m.regenerateTitle, { name: character.name })}
                    description={m.regenerateDescription}
                    triggerLabel={i18n.m.stories.actions.regenerate}
                    triggerContext={character.name}
                    confirmLabel={i18n.m.stories.actions.regenerateCharacter}
                    directionPlaceholder={i18n.m.stories.directionPlaceholders.character}
                    variant="ghost"
                    size="sm"
                    className="w-full justify-center sm:w-auto"
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

function WorldSection({ world, i18n }: { world: StoryBible["world"]; i18n: AppI18n }) {
  const m = i18n.m.stories.content.world;
  return (
    <Section id="story-world" title={i18n.m.stories.content.sections["story-world"]} description={m.description}>
      <div className="space-y-5">
        <Details
          items={[
            { key: "setting", label: m.setting, value: world.setting },
            { key: "social", label: m.socialEnvironment, value: world.socialEnvironment },
            ...(world.context ? [{ key: "context", label: m.context, value: world.context }] : []),
          ]}
        />
        <TextList title={m.rules} items={world.rules} empty={m.noRules} />
      </div>
    </Section>
  );
}

/** The arc's steps after its beginning and turning points, in order (their headings are in `content.arc`). */
const ARC_STEPS = ["escalation", "midpoint", "majorReversal", "climax", "resolution"] as const satisfies readonly Exclude<
  keyof StoryBible["arc"],
  "beginning" | "turningPoints" | "unresolvedThreads"
>[];

function ArcSection({ arc, i18n }: { arc: StoryBible["arc"]; i18n: AppI18n }) {
  const m = i18n.m.stories.content.arc;
  const steps: { key: string; label: string; body: React.ReactNode }[] = [
    { key: "beginning", label: m.beginning, body: <Prose className="text-muted-foreground">{arc.beginning}</Prose> },
    {
      key: "turningPoints",
      label: m.turningPoints,
      body: (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed break-words text-muted-foreground">
          {arc.turningPoints.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ol>
      ),
    },
    ...ARC_STEPS.map((step) => ({
      key: step,
      label: m[step],
      body: <Prose className="text-muted-foreground">{arc[step]}</Prose>,
    })),
  ];

  return (
    <Section id="story-arc" title={i18n.m.stories.content.sections["story-arc"]} description={m.description}>
      <div className="space-y-6">
        <ol className="relative">
          {steps.map((step, index) => {
            const last = index === steps.length - 1;
            return (
              <li key={step.key} className={cn("relative flex gap-4", !last && "pb-6")}>
                {!last ? <span aria-hidden="true" className="absolute top-5 bottom-0 left-[7px] w-px bg-border" /> : null}
                <span
                  aria-hidden="true"
                  className="relative mt-0.5 size-[15px] shrink-0 rounded-full border-2 border-brand bg-brand/15"
                />
                <div className="min-w-0 flex-1">
                  <h4 className="text-sm font-medium">{step.label}</h4>
                  <div className="mt-1">{step.body}</div>
                </div>
              </li>
            );
          })}
        </ol>
        <TextList title={m.unresolvedThreads} items={arc.unresolvedThreads} empty={m.noUnresolvedThreads} />
      </div>
    </Section>
  );
}

/** Where episode scripts are written: the outline's rows (the Episode Generator's entry point). */
function EpisodesSection({
  storyId,
  outline,
  editable,
  episodeCount,
  episodeScripts,
  scriptsListedSeparately,
  i18n,
}: {
  storyId: string;
  outline: StoryContent["outline"];
  editable: boolean;
  episodeCount: number;
  episodeScripts: EpisodeScripts;
  scriptsListedSeparately: number;
  i18n: AppI18n;
}) {
  const m = i18n.m.stories.content.episodes;
  const { actions, directionPlaceholders } = i18n.m.stories;
  const title = i18n.m.stories.content.sections["story-episodes"];
  const count = (value: number) => formatNumber(value, i18n.locale);
  const outlineCost = storyOperationCost("outline", episodeCount);
  const scriptCost = creditsLabel(episodeOperationCost("episode"), i18n);
  const keptScripts =
    scriptsListedSeparately > 0 ? (
      <p className="mt-3 max-w-md text-sm text-muted-foreground">
        {plural(m.keptScripts, scriptsListedSeparately, i18n.locale, { count: count(scriptsListedSeparately) })}
      </p>
    ) : null;

  if (!outline) {
    return (
      <Section id="story-episodes" title={title}>
        <div className="flex flex-col items-center rounded-xl border border-dashed px-6 py-10 text-center">
          <p className="text-base font-semibold">{m.emptyTitle}</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {editable ? t(m.emptyEditable, { count: count(episodeCount), scriptCost }) : m.emptyReadOnly}
          </p>
          {keptScripts}
          {editable ? (
            <div className="mt-6 w-full sm:w-auto">
              <GenerateDialog
                operation="outline"
                cost={outlineCost}
                title={m.generateTitle}
                description={outlineGenerationDescription({ hasOutline: false, episodeCount }, i18n)}
                triggerLabel={actions.generateOutline}
                confirmLabel={actions.generateOutline}
                directionPlaceholder={directionPlaceholders.outlineGenerate}
                variant="default"
                className="w-full sm:w-auto"
              />
            </div>
          ) : null}
        </div>
      </Section>
    );
  }

  const episodeCost = storyOperationCost("episode", episodeCount);
  const mismatch = outline.episodes.length !== episodeCount;

  return (
    <Section
      id="story-episodes"
      title={title}
      description={
        editable
          ? t(m.descriptionEditable, { count: count(outline.episodes.length), scriptCost })
          : t(m.descriptionReadOnly, { count: count(outline.episodes.length) })
      }
      action={
        editable ? (
          <GenerateDialog
            operation="outline"
            cost={outlineCost}
            title={m.regenerateTitle}
            description={outlineGenerationDescription({ hasOutline: true, episodeCount }, i18n)}
            triggerLabel={actions.regenerateOutline}
            confirmLabel={actions.regenerateOutline}
            directionPlaceholder={directionPlaceholders.outlineRegenerate}
            className="w-full sm:w-auto"
          />
        ) : null
      }
    >
      {mismatch && editable ? (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t(m.mismatch, { asked: count(episodeCount), count: count(outline.episodes.length) })}</span>
        </p>
      ) : null}
      <ol className="space-y-2" aria-label={m.listLabel}>
        {outline.episodes.map((episode) => (
          <EpisodeItem
            key={episode.number}
            storyId={storyId}
            episode={episode}
            editable={editable}
            cost={episodeCost}
            script={episodeScripts[episode.number] ?? null}
            i18n={i18n}
          />
        ))}
      </ol>
    </Section>
  );
}

/**
 * One outline entry. The script action sits beside the row (never inside the
 * <summary>), so it's visible without expanding; the beats and regenerating
 * this outline entry are in the expanded part.
 */
function EpisodeItem({
  storyId,
  episode,
  editable,
  cost,
  script,
  i18n,
}: {
  storyId: string;
  episode: OutlineEpisode;
  editable: boolean;
  cost: number;
  script: EpisodeScripts[number] | null;
  i18n: AppI18n;
}) {
  const m = i18n.m.stories.content.episode;
  const { actions, directionPlaceholders } = i18n.m.stories;
  const sr = (text: string) => <span className="sr-only">{text}</span>;
  const beats = [
    { key: "hook", label: m.hook, value: episode.hook },
    { key: "conflict", label: m.conflict, value: episode.conflict },
    ...(episode.turningPoint ? [{ key: "turningPoint", label: m.turningPoint, value: episode.turningPoint }] : []),
    ...(episode.reveal ? [{ key: "reveal", label: m.reveal, value: episode.reveal }] : []),
    { key: "objective", label: m.emotionalObjective, value: episode.emotionalObjective },
    { key: "cliffhanger", label: m.cliffhanger, value: episode.cliffhanger },
  ];
  const hasScript = Boolean(script?.hasScript);
  const writing = Boolean(script?.processing);

  return (
    <li className="flex flex-col rounded-lg border sm:flex-row sm:items-start">
      <details className="group min-w-0 flex-1">
        <summary className="flex min-h-11 cursor-pointer list-none items-start gap-3 rounded-lg px-3 py-3 outline-none hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-4 [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand tabular-nums dark:bg-brand/20"
          >
            {episode.number}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium break-words">
              {rich(m.title, { sr, title: () => episode.title }, { number: episode.number })}
              {editable && (writing || hasScript) ? (
                <Badge variant={writing ? "outline" : "secondary"} className="ml-2 align-middle">
                  {writing ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : (
                    <FileText aria-hidden="true" />
                  )}
                  {writing ? m.writingScript : m.script}
                </Badge>
              ) : null}
            </span>
            <span className="mt-0.5 line-clamp-2 block text-sm break-words text-muted-foreground group-open:hidden">
              {episode.summary}
            </span>
          </span>
          <ChevronDown
            className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="space-y-5 border-t px-3 py-4 sm:px-4">
          <Prose>{episode.summary}</Prose>
          <TextList title={m.majorEvents} items={episode.majorEvents} empty={m.noMajorEvents} ordered />
          <Details columns={2} items={beats} />
          {editable ? (
            <div className="space-y-2 border-t pt-3">
              <p className="text-xs text-muted-foreground">{m.regenerateNote}</p>
              <GenerateDialog
                operation="episode"
                target={episode.number}
                cost={cost}
                title={t(m.regenerateTitle, { number: episode.number })}
                description={m.regenerateDescription}
                triggerLabel={actions.regenerateOutlineEntry}
                triggerContext={t(m.regenerateContext, { number: episode.number })}
                confirmLabel={actions.regenerateOutlineEntry}
                directionPlaceholder={directionPlaceholders.episode}
                variant="ghost"
                size="sm"
                className="w-full justify-center sm:w-auto"
              />
            </div>
          ) : null}
        </div>
      </details>
      {editable ? (
        <div className="shrink-0 px-3 pb-3 sm:py-3 sm:pr-4 sm:pl-0">
          <Button
            asChild
            variant={hasScript || writing ? "outline" : "default"}
            className="h-11 w-full px-3 sm:w-auto lg:h-7 lg:px-2.5 lg:text-[0.8rem]"
          >
            <Link href={`/dashboard/stories/${storyId}/episodes/${episode.number}`}>
              {writing ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <FileText aria-hidden="true" />
              )}
              {writing ? m.writing : hasScript ? m.openScript : m.writeScript}
              {rich(m.forEpisode, { sr }, { number: episode.number })}
            </Link>
          </Button>
        </div>
      ) : null}
    </li>
  );
}
