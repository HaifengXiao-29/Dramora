import { ChevronDown, FileText, Info, Loader2, Sparkles } from "lucide-react";
import Link from "next/link";

import { GenerateDialog } from "@/components/stories/generate-dialog";
import {
  CHARACTER_ROLE_LABELS,
  creditsLabel,
  outlineGenerationDescription,
  storyGenerationDescription,
} from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OutlineEpisode, StoryBible, StoryCharacter, StoryContent } from "@/lib/ai/schemas/story";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost } from "@/lib/config/stories";
import { cn } from "@/lib/utils";

/**
 * A completed story version, as readable sections. Everything shown here was
 * validated against the story schema before it was stored and again when it
 * was read. Text is rendered as text (never as HTML). Generated content is
 * read-only: it changes only through a (paid) regeneration, which creates a
 * new version.
 */

export const STORY_SECTIONS = [
  { id: "story-overview", label: "Overview" },
  { id: "story-characters", label: "Characters" },
  { id: "story-world", label: "World" },
  { id: "story-arc", label: "Season arc" },
  { id: "story-episodes", label: "Episode outline" },
] as const;

type SectionId = (typeof STORY_SECTIONS)[number]["id"];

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
};

export function StoryContentView({
  storyId,
  content,
  editable,
  episodeCount,
  meta,
  episodeScripts = {},
  scriptsListedSeparately = 0,
}: StoryContentViewProps) {
  const { bible, outline } = content;
  const storyCost = storyOperationCost("story", episodeCount);

  return (
    <section aria-labelledby="generated-story-heading" className="space-y-6">
      <div className="flex flex-col gap-4 rounded-xl border border-brand/30 bg-brand/5 p-4 sm:flex-row sm:items-start sm:justify-between dark:bg-brand/10">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="generated-story-heading" className="text-lg font-semibold">
              Generated story
            </h2>
            <Badge variant="outline" className="border-brand/40 text-brand">
              <Sparkles aria-hidden="true" />
              AI-generated
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{meta}</p>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              Read-only — to change a part, regenerate it. Every generation is kept in the version history.
            </span>
          </p>
        </div>
        {editable ? (
          <GenerateDialog
            operation="story"
            cost={storyCost}
            title="Regenerate the whole story?"
            description={storyGenerationDescription({ regenerate: true, hasOutline: Boolean(outline) })}
            triggerLabel="Regenerate story"
            confirmLabel="Regenerate story"
            directionPlaceholder="e.g. Make it darker and move the setting to Seoul"
            className="w-full sm:w-auto"
          />
        ) : null}
      </div>

      <nav aria-label="Generated story sections" className="-mx-1 flex flex-wrap gap-1 text-sm">
        {STORY_SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="inline-flex min-h-11 items-center rounded-md px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            {section.label}
          </a>
        ))}
      </nav>

      <OverviewSection overview={bible.overview} />
      <CharactersSection characters={bible.characters} editable={editable} episodeCount={episodeCount} />
      <WorldSection world={bible.world} />
      <ArcSection arc={bible.arc} />
      <EpisodesSection
        storyId={storyId}
        outline={outline}
        editable={editable}
        episodeCount={episodeCount}
        episodeScripts={episodeScripts}
        scriptsListedSeparately={scriptsListedSeparately}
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

function OverviewSection({ overview }: { overview: StoryBible["overview"] }) {
  return (
    <Section id="story-overview" title="Overview">
      <div className="space-y-5">
        <div className="rounded-lg border-l-2 border-brand bg-muted/50 px-4 py-3">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Logline</p>
          <Prose className="mt-1 font-medium">{overview.logline}</Prose>
        </div>
        <Details
          columns={2}
          items={[
            { label: "Title", value: overview.title },
            { label: "Genre", value: overview.genre },
            { label: "Tone", value: overview.tone },
            { label: "Target audience", value: overview.targetAudience },
          ]}
        />
        <Details
          items={[
            { label: "Premise", value: overview.premise },
            { label: "Core conflict", value: overview.coreConflict },
            { label: "Central dramatic question", value: overview.centralQuestion },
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
}: {
  characters: StoryCharacter[];
  editable: boolean;
  episodeCount: number;
}) {
  const cost = storyOperationCost("character", episodeCount);
  return (
    <Section id="story-characters" title="Characters" description="The people who drive the story, and how they change.">
      <div className="@container">
        <ul className="grid gap-4 @2xl:grid-cols-2">
          {characters.map((character, index) => (
            <li key={index} className="flex min-w-0 flex-col rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h4 className="font-semibold break-words">{character.name}</h4>
                <Badge variant="secondary">{CHARACTER_ROLE_LABELS[character.role]}</Badge>
              </div>
              <div className="mt-4 flex-1 space-y-4">
                <Details
                  items={[
                    { label: "Personality", value: character.personality },
                    { label: "Motivation", value: character.motivation },
                    { label: "Goal", value: character.goal },
                    { label: "Fear / weakness", value: character.weakness },
                    { label: "Arc", value: character.arc },
                  ]}
                />
                <div className="space-y-1.5">
                  <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Relationships</p>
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
                    <p className="text-sm text-muted-foreground italic">No key relationships.</p>
                  )}
                </div>
              </div>
              {editable ? (
                <div className="mt-4 border-t pt-3">
                  <GenerateDialog
                    operation="character"
                    target={index}
                    cost={cost}
                    title={`Regenerate ${character.name}?`}
                    description="Rewrites this character to fit the rest of the story. Everything else stays the same, and the current version stays in the version history."
                    triggerLabel="Regenerate"
                    triggerContext={character.name}
                    confirmLabel="Regenerate character"
                    directionPlaceholder="e.g. Make them more sympathetic, with a secret tied to the protagonist"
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

function WorldSection({ world }: { world: StoryBible["world"] }) {
  return (
    <Section id="story-world" title="World" description="Where the story happens and what shapes it.">
      <div className="space-y-5">
        <Details
          items={[
            { label: "Setting", value: world.setting },
            { label: "Social environment", value: world.socialEnvironment },
            ...(world.context ? [{ label: "Important context", value: world.context }] : []),
          ]}
        />
        <TextList title="Rules of this world" items={world.rules} empty="No special rules." />
      </div>
    </Section>
  );
}

const ARC_STEPS: { key: Exclude<keyof StoryBible["arc"], "turningPoints" | "unresolvedThreads">; label: string }[] = [
  { key: "beginning", label: "Beginning" },
  { key: "escalation", label: "Escalation" },
  { key: "midpoint", label: "Midpoint" },
  { key: "majorReversal", label: "Major reversal" },
  { key: "climax", label: "Climax" },
  { key: "resolution", label: "Resolution" },
];

function ArcSection({ arc }: { arc: StoryBible["arc"] }) {
  const steps: { label: string; body: React.ReactNode }[] = [
    { label: ARC_STEPS[0].label, body: <Prose className="text-muted-foreground">{arc.beginning}</Prose> },
    {
      label: "Major turning points",
      body: (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed break-words text-muted-foreground">
          {arc.turningPoints.map((point, index) => (
            <li key={index}>{point}</li>
          ))}
        </ol>
      ),
    },
    ...ARC_STEPS.slice(1).map((step) => ({
      label: step.label,
      body: <Prose className="text-muted-foreground">{arc[step.key]}</Prose>,
    })),
  ];

  return (
    <Section id="story-arc" title="Season arc" description="The season's shape, from the opening situation to the resolution.">
      <div className="space-y-6">
        <ol className="relative">
          {steps.map((step, index) => {
            const last = index === steps.length - 1;
            return (
              <li key={step.label} className={cn("relative flex gap-4", !last && "pb-6")}>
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
        <TextList
          title="Unresolved threads"
          items={arc.unresolvedThreads}
          empty="Everything is resolved this season."
        />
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
}: {
  storyId: string;
  outline: StoryContent["outline"];
  editable: boolean;
  episodeCount: number;
  episodeScripts: EpisodeScripts;
  scriptsListedSeparately: number;
}) {
  const outlineCost = storyOperationCost("outline", episodeCount);
  const scriptCost = creditsLabel(episodeOperationCost("episode"));
  const keptScripts =
    scriptsListedSeparately > 0 ? (
      <p className="mt-3 max-w-md text-sm text-muted-foreground">
        {scriptsListedSeparately === 1
          ? "Your episode script is kept — it's listed under Episode scripts below."
          : `Your ${scriptsListedSeparately} episode scripts are kept — they're listed under Episode scripts below.`}
      </p>
    ) : null;

  if (!outline) {
    return (
      <Section id="story-episodes" title="Episode outline">
        <div className="flex flex-col items-center rounded-xl border border-dashed px-6 py-10 text-center">
          <p className="text-base font-semibold">No episode outline yet</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {editable
              ? `Plan ${episodeCount} episodes from this story — a hook, conflict, key events, reveal and cliffhanger for each. Then write each episode's script from the outline (${scriptCost} each).`
              : "This version doesn't include an episode outline."}
          </p>
          {keptScripts}
          {editable ? (
            <div className="mt-6 w-full sm:w-auto">
              <GenerateDialog
                operation="outline"
                cost={outlineCost}
                title="Generate the episode outline"
                description={outlineGenerationDescription({ hasOutline: false, episodeCount })}
                triggerLabel="Generate outline"
                confirmLabel="Generate outline"
                directionPlaceholder="e.g. Put the first big reveal in episode 3"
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
      title="Episode outline"
      description={
        editable
          ? `${outline.episodes.length} episodes. Write each episode's script from here (${scriptCost} each); open an episode to see its beats.`
          : `${outline.episodes.length} episodes. Open an episode to see its beats.`
      }
      action={
        editable ? (
          <GenerateDialog
            operation="outline"
            cost={outlineCost}
            title="Regenerate the episode outline?"
            description={outlineGenerationDescription({ hasOutline: true, episodeCount })}
            triggerLabel="Regenerate outline"
            confirmLabel="Regenerate outline"
            directionPlaceholder="e.g. Faster pacing — the marriage deal should happen in episode 1"
            className="w-full sm:w-auto"
          />
        ) : null
      }
    >
      {mismatch && editable ? (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            Your brief now asks for {episodeCount} episodes; this outline has {outline.episodes.length}. Regenerate the
            outline to match.
          </span>
        </p>
      ) : null}
      <ol className="space-y-2" aria-label="Episodes">
        {outline.episodes.map((episode) => (
          <EpisodeItem
            key={episode.number}
            storyId={storyId}
            episode={episode}
            editable={editable}
            cost={episodeCost}
            script={episodeScripts[episode.number] ?? null}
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
}: {
  storyId: string;
  episode: OutlineEpisode;
  editable: boolean;
  cost: number;
  script: EpisodeScripts[number] | null;
}) {
  const beats = [
    { label: "Hook", value: episode.hook },
    { label: "Conflict", value: episode.conflict },
    ...(episode.turningPoint ? [{ label: "Turning point", value: episode.turningPoint }] : []),
    ...(episode.reveal ? [{ label: "Reveal", value: episode.reveal }] : []),
    { label: "Emotional objective", value: episode.emotionalObjective },
    { label: "Cliffhanger", value: episode.cliffhanger },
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
              <span className="sr-only">Episode {episode.number}: </span>
              {episode.title}
              {editable && (writing || hasScript) ? (
                <Badge variant={writing ? "outline" : "secondary"} className="ml-2 align-middle">
                  {writing ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : (
                    <FileText aria-hidden="true" />
                  )}
                  {writing ? "Writing script" : "Script"}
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
          <TextList title="Major events" items={episode.majorEvents} empty="No major events listed." ordered />
          <Details columns={2} items={beats} />
          {editable ? (
            <div className="space-y-2 border-t pt-3">
              <p className="text-xs text-muted-foreground">
                Rewrites this outline entry only — the episode&apos;s script isn&apos;t changed.
              </p>
              <GenerateDialog
                operation="episode"
                target={episode.number}
                cost={cost}
                title={`Regenerate the outline entry for episode ${episode.number}?`}
                description="Rewrites this episode's outline entry (summary, events and beats) to fit the episodes around it. Its script isn't changed. The other episodes stay the same, and the current version stays in the version history."
                triggerLabel="Regenerate outline entry"
                triggerContext={`for episode ${episode.number}`}
                confirmLabel="Regenerate outline entry"
                directionPlaceholder="e.g. End on a stronger cliffhanger"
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
              {writing ? "Writing…" : hasScript ? "Open script" : "Write script"}
              <span className="sr-only"> for episode {episode.number}</span>
            </Link>
          </Button>
        </div>
      ) : null}
    </li>
  );
}
