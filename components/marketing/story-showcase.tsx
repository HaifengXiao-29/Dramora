import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { getSampleProduction } from "@/components/marketing/sample-production";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, episodeOutlineCost, formatCredits } from "@/lib/config/credits";
import { STAGES, formatStageCost, getStages } from "@/lib/config/release";
import { STORY_LIMITS } from "@/lib/config/stories";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { plural, t } from "@/lib/i18n/format";
import { getMessages, type Messages } from "@/lib/i18n/messages";
import { rich } from "@/lib/i18n/rich";

type StoryMessages = Messages["samples"]["story"];

/**
 * This section draws the real Story Generator (story bible and episode
 * outline) in a LiveFrame, so it may only render while both stages are live:
 * if either status ever changes, typecheck fails here until the showcase goes
 * back to a ConceptFrame. The copy is keyed by this status too.
 */
const STAGE_STATUSES = [STAGES.story.status, STAGES.episodes.status] satisfies "live"[];
const STATUS = STAGE_STATUSES[0];

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * e.g. "20 per outline of up to 10 episodes, 40 for 11–20": outlines are
 * charged per started block of episodes (lib/config/credits.ts).
 */
function outlineCost(m: StoryMessages): string {
  const block = EPISODES_PER_OUTLINE_CHARGE;
  const max = STORY_LIMITS.episodesMax;
  const cost = formatCredits(episodeOutlineCost(block));
  if (max <= block) return t(m.outlineCost.single, { cost });
  if (Math.ceil(max / block) === 2) {
    return t(m.outlineCost.twoBlocks, {
      cost,
      block,
      maxCost: formatCredits(episodeOutlineCost(max)),
      next: block + 1,
      max,
    });
  }
  return t(m.outlineCost.blocks, { cost, block });
}

/** e.g. "5 to regenerate one character or episode". */
function regenerationCost(m: StoryMessages): string {
  const character = CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
  const episode = CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;
  return character === episode
    ? t(m.regenerationCost.same, { cost: formatCredits(character) })
    : t(m.regenerationCost.different, { character: formatCredits(character), episode: formatCredits(episode) });
}

/** "The bride — wants the truth", or "A stranger — wants: not yet revealed". English capitalizes the role. */
function castLine(m: StoryMessages, role: string, want: string | null, locale: Locale): string {
  const subject = locale === "en" ? `${role.charAt(0).toUpperCase()}${role.slice(1)}` : role;
  return want === null ? t(m.castLine.unknown, { role: subject }) : t(m.castLine.known, { role: subject, want });
}

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (as in live-today.tsx) to keep mockup text above the page's contrast floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";
const ISLAND_PILL = "inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap";

/**
 * SC. 05 — the Story Generator, live: a premise becomes a story bible and an
 * episode outline. The frame (first from lg, so the layout mirrors SC. 04) is
 * a simplified rendering of the story workspace for the fictional sample
 * series. Status, tool name and costs come from config.
 */
export function StoryShowcase({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const stages = getStages(locale);
  const m = getMessages(locale).samples;
  const spec = [
    {
      id: "input",
      term: m.common.spec.input,
      detail: t(m.story.spec.input, { min: STORY_LIMITS.episodesMin, max: STORY_LIMITS.episodesMax }),
    },
    { id: "output", term: m.common.spec.output, detail: m.story.spec.output },
    {
      id: "cost",
      term: m.common.spec.cost,
      detail: t(m.story.spec.cost, {
        story: formatStageCost("story", locale),
        outline: outlineCost(m.story),
        regeneration: regenerationCost(m.story),
      }),
    },
  ];

  return (
    <section id="story" aria-labelledby="story-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container className="grid gap-y-10 md:gap-y-12 lg:grid-cols-12 lg:items-center lg:gap-x-8">
        <div className="min-w-0 lg:col-span-4 lg:col-start-9">
          <SlugRow
            name={t(m.story.slug, { story: stages.story.name, episodes: stages.episodes.name })}
            aside={<StatusChip status={STATUS} locale={locale} />}
          />
          <h2 id="story-heading" className="mt-6 type-display-l">
            {m.story.heading}
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
            {t(m.story.intro[STATUS], { tool: stages.story.tool })}
          </p>
          <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">{m.story.body}</p>
          <dl className="mt-6 border-b sm:mt-8">
            {spec.map((row) => (
              <div
                key={row.id}
                className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4 lg:grid-cols-1 lg:gap-1.5", row.id === "output" && "max-sm:hidden")}
              >
                <dt className="text-faint type-label sm:pt-0.5 lg:pt-0">{row.term}</dt>
                <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
              </div>
            ))}
          </dl>
          <ToolPageLink slug="story-generator" className="mt-4" locale={locale} />
        </div>

        <div className="min-w-0 lg:order-first lg:col-span-8 lg:col-start-1">
          <StoryPreview locale={locale} />
        </div>
      </Container>
    </section>
  );
}

/** The story workspace for the fictional sample series, in a LiveFrame (also used on its tool page). */
export function StoryPreview({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const m = getMessages(locale).samples;
  return (
    <LiveFrame
      label={m.common.simplifiedView}
      caption={t(m.story.caption, { tool: getStages(locale).story.tool })}
      className={className}
      locale={locale}
    >
      <Workspace locale={locale} />
    </LiveFrame>
  );
}

/**
 * The story workspace, simplified: its header (title, genre, episodes, length,
 * current version), then the logline, characters, season arc and the first
 * episodes of the outline. The sections it leaves out are named in the last
 * line.
 */
function Workspace({ locale }: { locale: Locale }) {
  const messages = getMessages(locale);
  const m = messages.samples;
  const { SAMPLE_SERIES } = getSampleProduction(locale);
  const remaining = SAMPLE_SERIES.episodeCount - SAMPLE_SERIES.episodes.length;
  /** English pads episode numbers ("Ep. 01"); Chinese reads "第 1 集". */
  const episodeNumber = (value: number) => (locale === "en" ? pad(value) : String(value));

  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{SAMPLE_SERIES.title}</p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {m.genres[SAMPLE_SERIES.genre]} · {plural(m.common.episodeCount, SAMPLE_SERIES.episodeCount, locale)} ·{" "}
            {messages.labels.episodeLengths[SAMPLE_SERIES.episodeLengthSeconds]}
          </p>
        </div>
        <span className={ISLAND_PILL}>{t(m.common.currentVersion, { version: SAMPLE_SERIES.currentVersion })}</span>
      </div>

      <dl className="grid md:grid-cols-2">
        <WorkspaceItem label={m.story.labels.logline} className="border-t-0 md:col-span-2">
          {SAMPLE_SERIES.logline}
        </WorkspaceItem>

        <WorkspaceItem label={m.common.characters}>
          <ul className="space-y-1.5">
            {SAMPLE_SERIES.cast.map((member, index) => (
              <li key={index}>
                <span className="font-medium">{member.name}</span>{" "}
                <span className={ISLAND_SECONDARY}>— {castLine(m.story, member.role, member.want, locale)}</span>
              </li>
            ))}
          </ul>
        </WorkspaceItem>

        <WorkspaceItem label={m.story.labels.seasonArc} className="max-sm:hidden md:border-l">
          <ol className="space-y-1.5">
            {SAMPLE_SERIES.arc.map((point, index) => (
              <li key={index} className="flex items-baseline gap-2">
                <span className={cn("w-16 shrink-0 text-xs", ISLAND_SECONDARY)}>{point.label}</span>
                <span>{point.beat}</span>
              </li>
            ))}
          </ol>
        </WorkspaceItem>

        <WorkspaceItem label={m.story.labels.outline} className="md:col-span-2">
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
                  <span className={cn("shrink-0 text-xs tabular-nums", ISLAND_SECONDARY)}>
                    {t(m.common.episodeShort, { number: episodeNumber(episode.number) })}
                  </span>{" "}
                  <span className="font-medium">{episode.title}</span>
                </p>
                <p className={cn("mt-2", ISLAND_LABEL)}>{m.common.hook}</p>
                <p className="mt-0.5 text-[13px] leading-[1.45]">{episode.hook}</p>
                <p className={cn("mt-2", ISLAND_LABEL)}>{m.common.cliffhanger}</p>
                <p className="mt-0.5 text-[13px] leading-[1.45]">{episode.cliffhanger}</p>
              </li>
            ))}
          </ol>
        </WorkspaceItem>
      </dl>

      <p className={cn("border-t border-app-border px-3 py-2.5 text-xs leading-[1.5] sm:px-4", ISLAND_SECONDARY)}>
        {rich(
          m.story.more,
          {
            phone: (chunk) => <span className="sm:hidden">{chunk}</span>,
            wide: (chunk) => <span className="max-sm:hidden">{chunk}</span>,
          },
          {
            phoneMore: plural(m.story.moreEpisodes, remaining + 1, locale),
            wideMore: plural(m.story.moreEpisodes, remaining, locale),
          },
        )}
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
