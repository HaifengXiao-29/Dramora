import { Container } from "@/components/layout/container";
import { ConceptFrame } from "@/components/marketing/kit/concept-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { SAMPLE_SERIES } from "@/components/marketing/sample-production";
import { formatCredits } from "@/lib/config/credits";
import { STAGES, STAGE_STATUS_LABEL, formatStageCost, statusVerb, type Stage } from "@/lib/config/release";
import { genreLabel } from "@/lib/projects/constants";
import { cn } from "@/lib/utils";

const STORY = STAGES.story;

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * Cost of the story plus the outline it drafts, e.g. "Expected: 15 credits per
 * story · 20 per 10-episode outline". "Expected: " drops only once both stages
 * are live; without a set cost it falls back to each stage's own cost line.
 */
function storyCostLine(): string {
  const story: Stage = STAGES.story;
  const outline: Stage = STAGES.episodes;
  if (!story.creditCost || !outline.creditCost || !story.costUnit || !outline.costUnit) {
    return `${formatStageCost("story")} · ${formatStageCost("episodes")}`;
  }
  const cost = `${formatCredits(story.creditCost)} credits ${story.costUnit} · ${formatCredits(outline.creditCost)} ${outline.costUnit}`;
  return story.status === "live" && outline.status === "live" ? cost : `Expected: ${cost}`;
}

const SPEC = [
  { term: "Input", detail: "Your idea, genre, tone, audience and episode count." },
  { term: "Output", detail: "Logline · Premise · Characters · Season arc · Episode outline" },
  { term: "Cost", detail: storyCostLine() },
];

/**
 * Turning points of the sample season. `y` is the point's height on the
 * decorative curve (viewBox 0 0 100 40, 0 = top); x is the episode's tick.
 */
const ARC_HEIGHT: Record<number, number> = { 1: 32, 6: 25, 10: 4 };
const ARC_BEATS = SAMPLE_SERIES.arc.map((point) => ({ ...point, y: ARC_HEIGHT[point.episode] ?? 20 }));

/** A rise, a reversal at the midpoint, then the climb to the climax; passes through every ARC_BEATS point. */
const ARC_PATH = "M5 32C18 30 32 14 45 15C50 15.5 51 25 55 25C62 25 80 12 95 4";
const ARC_VIEWBOX_HEIGHT = 40;

/** Horizontal position (%) of an episode's tick: the center of its column. */
const tickX = (episode: number) => ((episode - 0.5) / SAMPLE_SERIES.episodeCount) * 100;

/** "The bride — wants the truth", or "A stranger — wants: not yet revealed". */
function castLine(role: string, want: string | null): string {
  const motive = want === null ? "wants: not yet revealed" : `wants ${want}`;
  return `${role.charAt(0).toUpperCase()}${role.slice(1)} — ${motive}`;
}

/**
 * SC. 05 — Story: a premise becomes a season. The frame (first from lg, so the
 * layout mirrors SC. 04) shows the sample series' title page on script paper,
 * then its season arc, cast and episode outline. A concept preview whose
 * status, tool name, verb and cost come from lib/config/release.ts.
 */
export function StoryShowcase() {
  return (
    <section id="story" aria-labelledby="story-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-12 lg:grid-cols-12 lg:items-center lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4 lg:col-start-9">
          <SlugRow name={STORY.name} aside={<StatusChip status={STORY.status} />} />
          <h2 id="story-heading" className="mt-6 type-display-l">
            Turn a premise into a season.
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {`Start from your own idea — genre, tone, audience and number of episodes — or use an analysis as inspiration. The ${STORY.tool} ${statusVerb(STORY.status)} draft a logline, the premise, characters and relationships, a season arc and an episode-by-episode outline, each episode with a hook, an escalation and a cliffhanger.`}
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
        </div>

        <ConceptFrame
          status={STORY.status}
          meta="Sample story · fictional"
          caption={`Design concept — the ${STORY.tool} is ${STAGE_STATUS_LABEL[STORY.status].toLowerCase()}. The sample story is fictional.`}
          className="lg:order-first lg:col-span-7 lg:col-start-1"
        >
          <TitlePage />
          <SeasonArc />
          <CastAndOutline />
        </ConceptFrame>
      </Container>
    </section>
  );
}

/** The sample series' title page on script paper: title, season line and logline. */
function TitlePage() {
  return (
    <div className="p-3 sm:p-5 lg:p-6">
      <div className="rounded-sm bg-paper px-4 py-7 text-center text-paper-foreground sm:px-10 sm:py-12">
        <p className="type-display-m tracking-[0.04em] text-balance uppercase">{SAMPLE_SERIES.title}</p>
        <p className="mt-3 text-paper-muted type-meta">
          Season {SAMPLE_SERIES.season} · {SAMPLE_SERIES.episodeCount} episodes · {genreLabel(SAMPLE_SERIES.genre)}
        </p>
        <span aria-hidden="true" className="mx-auto mt-6 block h-px w-12 bg-paper-line" />
        <p className="mx-auto mt-6 max-w-[34ch] font-display text-[22px] leading-[1.2] font-normal text-pretty sm:text-[28px]">
          {SAMPLE_SERIES.logline}
        </p>
      </div>
    </div>
  );
}

/**
 * The season arc (from sm up; phones skip it): a decorative curve over the
 * episode ticks with the turning points placed under their ticks by
 * percentage. The curve and ticks are aria-hidden; the list is the accessible
 * content.
 */
function SeasonArc() {
  const episodes = Array.from({ length: SAMPLE_SERIES.episodeCount }, (_, index) => index + 1);
  const keyEpisodes = new Set<number>(ARC_BEATS.map((point) => point.episode));

  return (
    <div className="hidden border-t px-4 py-5 sm:block sm:px-6 sm:py-6">
      <p id="story-arc-label" className="text-faint type-label">
        Season arc
      </p>

      <div aria-hidden="true" className="hidden sm:block">
        <div className="relative mt-5 h-24 border-b">
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox={`0 0 100 ${ARC_VIEWBOX_HEIGHT}`}
            preserveAspectRatio="none"
            fill="none"
            className="absolute inset-0 size-full overflow-visible text-muted-foreground"
          >
            <path
              d={ARC_PATH}
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {ARC_BEATS.map((point) => (
            <span
              key={point.episode}
              className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground"
              style={{ left: `${tickX(point.episode)}%`, top: `${(point.y / ARC_VIEWBOX_HEIGHT) * 100}%` }}
            />
          ))}
        </div>
        <div className="grid" style={{ gridTemplateColumns: `repeat(${episodes.length}, minmax(0, 1fr))` }}>
          {episodes.map((episode) => {
            const isKey = keyEpisodes.has(episode);
            return (
              <span key={episode} className="flex flex-col items-center">
                <span className={cn("h-1.5 w-px", isKey ? "bg-foreground" : "bg-line-strong")} />
                <span className={cn("mt-1 type-meta", isKey ? "text-muted-foreground" : "text-faint")}>
                  {pad(episode)}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      <ol aria-labelledby="story-arc-label" className="relative mt-3 h-10">
        {ARC_BEATS.map((point, index) => {
          const x = tickX(point.episode);
          const isFirst = index === 0;
          const isLast = index === ARC_BEATS.length - 1;
          return (
            <li
              key={point.episode}
              className={cn(
                "absolute top-0",
                !isFirst && !isLast && "-translate-x-1/2 text-center",
                isLast && "text-right",
              )}
              style={isLast && !isFirst ? { right: `${100 - x}%` } : { left: `${x}%` }}
            >
              <span className="block text-faint type-meta">Ep. {pad(point.episode)}</span>{" "}
              <span className="block text-sm whitespace-nowrap text-foreground">{point.beat}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Cast and the first episodes of the outline, side by side from md. */
function CastAndOutline() {
  const remaining = SAMPLE_SERIES.episodeCount - SAMPLE_SERIES.episodes.length;

  return (
    <div className="grid border-t md:grid-cols-2 md:divide-x">
      <div className="min-w-0 px-4 py-5 sm:px-6 sm:py-6">
        <p className="text-faint type-label">Cast</p>
        <dl className="mt-2 divide-y">
          {SAMPLE_SERIES.cast.map((member) => (
            <div key={member.name} className="py-2.5 last:pb-0">
              <dt className="text-foreground type-label">{member.name}</dt>
              <dd className="mt-1 text-sm leading-[1.5] text-muted-foreground">{castLine(member.role, member.want)}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="min-w-0 border-t px-4 py-5 sm:px-6 sm:py-6 md:border-t-0">
        <p id="story-outline-label" className="text-faint type-label">
          Episode outline
        </p>
        <ol aria-labelledby="story-outline-label" className="mt-2 divide-y">
          {SAMPLE_SERIES.episodes.map((episode) => (
            <li key={episode.number} className="py-2.5">
              <p className="flex items-baseline gap-2">
                <span className="shrink-0 text-faint type-meta">Ep. {pad(episode.number)}</span>{" "}
                <span className="text-sm font-medium text-foreground">{episode.title}</span>
              </p>
              <p className="mt-1 text-sm leading-[1.5] text-muted-foreground">
                <span className="text-faint type-label">Cliffhanger</span> {episode.cliffhanger}
              </p>
            </li>
          ))}
        </ol>
        {remaining > 0 ? (
          <p className="border-t pt-2.5 text-faint type-meta">+ {remaining} more episodes</p>
        ) : null}
      </div>
    </div>
  );
}
