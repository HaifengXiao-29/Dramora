import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { SAMPLE_SERIES } from "@/components/marketing/sample-production";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, episodeOutlineCost, formatCredits } from "@/lib/config/credits";
import { STAGES, formatStageCost, statusVerb } from "@/lib/config/release";
import { STORY_LIMITS, episodeLengthLabel } from "@/lib/config/stories";
import { genreLabel } from "@/lib/projects/constants";
import { cn } from "@/lib/utils";

const STORY = STAGES.story;

/**
 * This section draws the real Story Generator (story bible and episode
 * outline) in a LiveFrame, so it may only render while both stages are live:
 * if either status ever changes, typecheck fails here until the showcase goes
 * back to a ConceptFrame.
 */
const STAGE_STATUSES = [STORY.status, STAGES.episodes.status] satisfies "live"[];
const STATUS = STAGE_STATUSES[0];

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * e.g. "20 per outline of up to 10 episodes, 40 for 11–20": outlines are
 * charged per started block of episodes (lib/config/credits.ts).
 */
function outlineCost(): string {
  const block = EPISODES_PER_OUTLINE_CHARGE;
  const max = STORY_LIMITS.episodesMax;
  const base = formatCredits(episodeOutlineCost(block));
  if (max <= block) return `${base} per outline`;
  if (Math.ceil(max / block) === 2) {
    return `${base} per outline of up to ${block} episodes, ${formatCredits(episodeOutlineCost(max))} for ${block + 1}–${max}`;
  }
  return `${base} per started block of ${block} outlined episodes`;
}

/** e.g. "5 to regenerate one character or episode". */
function regenerationCost(): string {
  const character = CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
  const episode = CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;
  return character === episode
    ? `${formatCredits(character)} to regenerate one character or episode`
    : `${formatCredits(character)} to regenerate one character, ${formatCredits(episode)} one episode`;
}

const SPEC = [
  {
    term: "Input",
    detail: `Your premise, genre, tone, audience, platform and ${STORY_LIMITS.episodesMin}–${STORY_LIMITS.episodesMax} episodes — optionally one of your analyses as inspiration.`,
  },
  { term: "Output", detail: "Logline · Premise · Characters · World · Season arc · Episode outline" },
  {
    term: "Cost",
    detail: `${formatStageCost("story")} · ${outlineCost()} · ${regenerationCost()}. Shown before you run it; refunded if a generation fails.`,
  },
];

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (as in live-today.tsx) to keep mockup text above the page's contrast floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";
const ISLAND_PILL = "inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap";

/** "The bride — wants the truth", or "A stranger — wants: not yet revealed". */
function castLine(role: string, want: string | null): string {
  const motive = want === null ? "wants: not yet revealed" : `wants ${want}`;
  return `${role.charAt(0).toUpperCase()}${role.slice(1)} — ${motive}`;
}

/**
 * SC. 05 — the Story Generator, live: a premise becomes a story bible and an
 * episode outline. The frame (first from lg, so the layout mirrors SC. 04) is
 * a simplified rendering of the story workspace for the fictional sample
 * series. Status, tool name, verb and costs come from config.
 */
export function StoryShowcase() {
  return (
    <section id="story" aria-labelledby="story-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:items-center lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4 lg:col-start-9">
          <SlugRow name={`${STORY.name} & ${STAGES.episodes.name}`} aside={<StatusChip status={STATUS} />} />
          <h2 id="story-heading" className="mt-6 type-display-l">
            Turn a premise into a season.
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {`Write a short brief — or start from one of your analyses, which lends its storytelling patterns, not its plot. The ${STORY.tool} ${statusVerb(STATUS)} draft a story bible — logline, premise, characters and relationships, world and season arc — then an episode-by-episode outline, each episode with a hook, a conflict, major events and a cliffhanger.`}
          </p>
          <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            Regenerate the whole story, one character, the outline or a single episode, with a short direction if you
            like. Every completed generation is saved as a version; restore any recent one from the version history.
          </p>
          <dl className="mt-6 border-b sm:mt-8">
            {SPEC.map((row) => (
              <div
                key={row.term}
                className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4 lg:grid-cols-1 lg:gap-1.5", row.term === "Output" && "max-sm:hidden")}
              >
                <dt className="text-faint type-label sm:pt-0.5 lg:pt-0">{row.term}</dt>
                <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
              </div>
            ))}
          </dl>
          <ToolPageLink slug="story-generator" className="mt-4" />
        </div>

        <div className="min-w-0 lg:order-first lg:col-span-8 lg:col-start-1">
          <StoryPreview />
        </div>
      </Container>
    </section>
  );
}

/** The story workspace for the fictional sample series, in a LiveFrame (also used on its tool page). */
export function StoryPreview({ className }: { className?: string }) {
  return (
    <LiveFrame
      label="Simplified view"
      caption={`Simplified rendering of the live ${STORY.tool} workspace. The sample story is fictional.`}
      className={className}
    >
      <Workspace />
    </LiveFrame>
  );
}

/**
 * The story workspace, simplified: its header (title, genre, episodes, length,
 * current version), then the logline, characters, season arc and the first
 * episodes of the outline. The sections it leaves out are named in the last
 * line.
 */
function Workspace() {
  const remaining = SAMPLE_SERIES.episodeCount - SAMPLE_SERIES.episodes.length;

  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{SAMPLE_SERIES.title}</p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {genreLabel(SAMPLE_SERIES.genre)} · {SAMPLE_SERIES.episodeCount} episodes ·{" "}
            {episodeLengthLabel(SAMPLE_SERIES.episodeLengthSeconds)}
          </p>
        </div>
        <span className={ISLAND_PILL}>Version {SAMPLE_SERIES.currentVersion} · Current</span>
      </div>

      <dl className="grid md:grid-cols-2">
        <WorkspaceItem label="Logline" className="border-t-0 md:col-span-2">
          {SAMPLE_SERIES.logline}
        </WorkspaceItem>

        <WorkspaceItem label="Characters">
          <ul className="space-y-1.5">
            {SAMPLE_SERIES.cast.map((member) => (
              <li key={member.name}>
                <span className="font-medium">{member.name}</span>{" "}
                <span className={ISLAND_SECONDARY}>— {castLine(member.role, member.want)}</span>
              </li>
            ))}
          </ul>
        </WorkspaceItem>

        <WorkspaceItem label="Season arc" className="max-sm:hidden md:border-l">
          <ol className="space-y-1.5">
            {SAMPLE_SERIES.arc.map((point) => (
              <li key={point.label} className="flex items-baseline gap-2">
                <span className={cn("w-16 shrink-0 text-xs", ISLAND_SECONDARY)}>{point.label}</span>
                <span>{point.beat}</span>
              </li>
            ))}
          </ol>
        </WorkspaceItem>

        <WorkspaceItem label="Episode outline" className="md:col-span-2">
          <ol className="grid gap-3 md:grid-cols-3 md:gap-4">
            {SAMPLE_SERIES.episodes.map((episode, index) => (
              <li
                key={episode.number}
                className={cn(
                  "min-w-0 rounded-md border border-app-border p-3",
                  // Phones show two episodes; the last line counts the rest.
                  index >= 2 && "max-sm:hidden",
                )}
              >
                <p className="flex items-baseline gap-2">
                  <span className={cn("shrink-0 text-xs tabular-nums", ISLAND_SECONDARY)}>Ep. {pad(episode.number)}</span>{" "}
                  <span className="font-medium">{episode.title}</span>
                </p>
                <p className={cn("mt-2", ISLAND_LABEL)}>Hook</p>
                <p className="mt-0.5 text-[13px] leading-[1.45]">{episode.hook}</p>
                <p className={cn("mt-2", ISLAND_LABEL)}>Cliffhanger</p>
                <p className="mt-0.5 text-[13px] leading-[1.45]">{episode.cliffhanger}</p>
              </li>
            ))}
          </ol>
        </WorkspaceItem>
      </dl>

      <p className={cn("border-t border-app-border px-3 py-2.5 text-xs leading-[1.5] sm:px-4", ISLAND_SECONDARY)}>
        + <span className="sm:hidden">Season arc · {remaining + 1} more episodes · </span>
        <span className="max-sm:hidden">{remaining} more episodes · </span>
        Premise · Core conflict · World · Version history
      </p>
    </div>
  );
}

function WorkspaceItem({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("min-w-0 border-t border-app-border p-3 sm:p-4", className)}>
      <dt className={ISLAND_LABEL}>{label}</dt>
      <dd className="mt-1.5 text-sm leading-[1.5]">{children}</dd>
    </div>
  );
}
