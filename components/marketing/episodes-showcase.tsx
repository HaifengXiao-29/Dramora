import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import {
  Dialogue,
  Direction,
  SceneHeading,
  sceneCharactersText,
  sceneHeadingText,
} from "@/components/marketing/kit/screenplay";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { getSampleProduction, sampleTimeOfDay } from "@/components/marketing/sample-production";
import { getBrand } from "@/lib/config/brand";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { EPISODE_LIMITS, timeOfDayLabel } from "@/lib/config/episodes";
import { STAGES, formatStageCost, getStages } from "@/lib/config/release";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { plural, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

/**
 * This section draws the real Episode Generator (screenplay and production
 * breakdown) in LiveFrames, so it may only render while both stages are live:
 * if either status ever changes, typecheck fails here until the showcase goes
 * back to a ConceptFrame. The copy is keyed by this status too.
 */
const STAGE_STATUSES = [STAGES.scenes.status, STAGES.production.status] satisfies "live"[];
const STATUS = STAGE_STATUSES[0];

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (as in live-today.tsx) to keep mockup text above the page's contrast floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";
const ISLAND_PILL = "inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap";

/** A 2px bar marking the active scene inside the island. */
const ACTIVE_BAR = "shadow-[inset_2px_0_0_var(--app-foreground)]";

/** Names in a UI list (the breakdown): "Elena, Adrian"; Chinese "林晚、陆沉". The screenplay keeps the product's ", ". */
function nameList(names: readonly string[], locale: Locale): string {
  return names.join(locale === "zh-CN" ? "、" : ", ");
}

/**
 * SC. 06 — the Episode Generator, live: an outlined episode becomes a script
 * of short scenes (Frame A: the screenplay of one scene beside its fields)
 * and a production breakdown (Frame B). Both frames are simplified renderings
 * of the episode page for the fictional sample series; status, tool name,
 * limits and costs come from config.
 */
export function EpisodesShowcase({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const stages = getStages(locale);
  const m = getMessages(locale).samples;
  const spec = [
    {
      id: "input",
      term: m.common.spec.input,
      detail: t(m.episodes.spec.input, { max: EPISODE_LIMITS.directionMax }),
    },
    {
      id: "output",
      term: m.common.spec.output,
      detail: t(m.episodes.spec.output, { min: EPISODE_LIMITS.scenesMin, max: EPISODE_LIMITS.scenesMax }),
    },
    {
      id: "cost",
      term: m.common.spec.cost,
      detail: t(m.episodes.spec.cost, {
        cost: formatStageCost("scenes", locale),
        sceneCost: formatCredits(CREDIT_COSTS.REGENERATE_EPISODE_SCENE),
      }),
    },
  ];

  return (
    <section id="episodes" aria-labelledby="episodes-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container>
        <SlugRow
          name={t(m.episodes.slug, { scenes: stages.scenes.name, production: stages.production.name })}
          aside={<StatusChip status={STATUS} locale={locale} />}
        />

        <div className="mt-6 grid gap-y-6 lg:grid-cols-12 lg:gap-x-8">
          <h2 id="episodes-heading" className="type-display-l lg:col-span-6">
            {m.episodes.heading}
          </h2>
          <div className="min-w-0 lg:col-span-6 lg:col-start-7 lg:pt-2">
            <p className="max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
              {t(m.episodes.intro[STATUS], { tool: stages.scenes.tool })}
            </p>
            <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">{m.episodes.body}</p>
            <dl className="mt-6 border-b sm:mt-8">
              {spec.map((row) => (
                <div
                  key={row.id}
                  className={cn(
                    "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4",
                    row.id === "output" && "max-sm:hidden",
                  )}
                >
                  <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                  <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
                </div>
              ))}
            </dl>
            <ToolPageLink slug="episode-generator" className="mt-4" locale={locale} />
          </div>
        </div>

        <EpisodePreview className="mt-12 md:mt-14 lg:mt-16" locale={locale} />
        <BreakdownPreview className="mt-8 hidden md:block" locale={locale} />
      </Container>
    </section>
  );
}

/** Frame A in a LiveFrame: one scene of the fictional sample script beside its fields (also used on its tool page). */
export function EpisodePreview({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const m = getMessages(locale).samples;
  return (
    <LiveFrame
      label={m.common.simplifiedView}
      caption={t(m.episodes.caption, { tool: getStages(locale).scenes.tool })}
      className={className}
      locale={locale}
    >
      <EpisodeView locale={locale} />
    </LiveFrame>
  );
}

/** Frame B in a LiveFrame: the sample episode's production breakdown (also used on its tool page). */
export function BreakdownPreview({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const m = getMessages(locale).samples;
  return (
    <LiveFrame
      label={m.episodes.breakdownLabel}
      caption={t(m.episodes.breakdownCaption, { brand: getBrand(locale).productName })}
      className={className}
      locale={locale}
    >
      <Breakdown locale={locale} />
    </LiveFrame>
  );
}

/**
 * Frame A: the episode page, simplified — its header (episode, scenes,
 * current version), the episode-level fields, then scene 5 on script paper
 * (in the screenplay format the generator renders) beside its breakdown. The
 * parts it leaves out are named in the last line.
 */
function EpisodeView({ locale }: { locale: Locale }) {
  const m = getMessages(locale).samples;
  const { EPISODE_1_SCRIPT, SAMPLE_SCENES, SAMPLE_SERIES, SCENE_5 } = getSampleProduction(locale);
  const episode = SAMPLE_SERIES.episodes[0];
  const sceneCount = SAMPLE_SCENES.length;

  /** Scene 5's breakdown, as the episode page lists it; `key` fields also show on phones. */
  const sceneFields = [
    { id: "location", label: m.episodes.fields.location, value: SCENE_5.location, key: true },
    { id: "time", label: m.episodes.fields.time, value: m.timeOfDay[SCENE_5.timeOfDay], key: true },
    { id: "characters", label: m.common.characters, value: nameList(SCENE_5.characters, locale), key: true },
    { id: "visual", label: m.episodes.fields.visual, value: SCENE_5.visualDirection, key: false },
    { id: "audio", label: m.episodes.fields.audio, value: SCENE_5.audioDirection, key: false },
    { id: "transition", label: m.common.transition, value: SCENE_5.transition, key: true },
    { id: "sceneHook", label: m.episodes.fields.sceneHook, value: SCENE_5.sceneHook, key: false },
  ];

  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            {t(m.episodes.episodeTitle, { number: episode.number, title: EPISODE_1_SCRIPT.title })}
          </p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {SAMPLE_SERIES.title} · {plural(m.common.sceneCount, sceneCount, locale)}
          </p>
        </div>
        <span className={ISLAND_PILL}>{t(m.common.currentVersion, { version: EPISODE_1_SCRIPT.currentVersion })}</span>
      </div>

      <dl className="grid border-b border-app-border md:grid-cols-3">
        <EpisodeField label={m.episodes.labels.objective} className="max-md:hidden">
          {EPISODE_1_SCRIPT.objective}
        </EpisodeField>
        <EpisodeField label={m.episodes.labels.openingHook} className="md:border-l">
          {EPISODE_1_SCRIPT.openingHook}
        </EpisodeField>
        <EpisodeField label={m.episodes.labels.endingCliffhanger} className="max-md:border-t md:border-l">
          {EPISODE_1_SCRIPT.endingCliffhanger}
        </EpisodeField>
      </dl>

      <div className="grid gap-4 p-3 sm:p-4 lg:grid-cols-12 lg:gap-6">
        <div className="min-w-0 rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-6 sm:py-6 lg:col-span-7">
          <p className="mb-4 flex flex-wrap justify-between gap-x-4 text-paper-muted uppercase">
            <span>{m.episodes.screenplay}</span>
            <span>{t(m.common.sceneOf, { number: SCENE_5.number, count: sceneCount })}</span>
          </p>
          {/* The screenplay in the product's stored format: its own words stay as the product writes them. */}
          <SceneHeading>
            {sceneHeadingText(SCENE_5.number, SCENE_5.location, timeOfDayLabel(SCENE_5.timeOfDay))}
          </SceneHeading>
          <p className="mt-1 text-paper-muted">{sceneCharactersText(SCENE_5.characters)}</p>
          <Direction kind="VISUAL">{SCENE_5.visualDirection}</Direction>
          <Direction kind="AUDIO">{SCENE_5.audioDirection}</Direction>
          {SCENE_5.lines.map((line, index) =>
            line.kind === "dialogue" ? (
              <Dialogue key={index} character={line.character} direction={line.direction}>
                {line.text}
              </Dialogue>
            ) : (
              <Direction key={index} kind="ACTION">
                {line.text}
              </Direction>
            ),
          )}
          <Direction kind="HOOK">{SCENE_5.sceneHook}</Direction>
          <p className="mt-3 uppercase">{SCENE_5.transition}</p>
        </div>

        <div className="min-w-0 lg:col-span-5">
          <p className={ISLAND_LABEL}>{t(m.episodes.sceneBreakdown, { number: SCENE_5.number })}</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 sm:gap-x-6 lg:grid-cols-1">
            {sceneFields.map((field) => (
              <div
                key={field.id}
                className={cn("min-w-0 border-t border-app-border py-2.5", !field.key && "hidden md:block")}
              >
                <dt className={ISLAND_LABEL}>{field.label}</dt>
                <dd className="mt-0.5 text-sm leading-[1.45]">{field.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <p className={cn("border-t border-app-border px-3 py-2.5 text-xs leading-[1.5] sm:px-4", ISLAND_SECONDARY)}>
        {t(m.episodes.more, { first: 1, last: sceneCount - 1 })}
      </p>
    </div>
  );
}

function EpisodeField({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("min-w-0 border-app-border p-3 sm:p-4", className)}>
      <dt className={ISLAND_LABEL}>{label}</dt>
      <dd className="mt-1 text-sm leading-[1.5]">{children}</dd>
    </div>
  );
}

/**
 * Frame B: the episode's production breakdown, one row per scene (visual and
 * audio direction from lg). The frame itself shows from md.
 */
function Breakdown({ locale }: { locale: Locale }) {
  const m = getMessages(locale).samples;
  const { EPISODE_1_SCRIPT, SAMPLE_SCENES, SAMPLE_SERIES, SCENE_5 } = getSampleProduction(locale);
  const episode = SAMPLE_SERIES.episodes[0];
  const cell = "px-3 py-3 align-baseline";
  const head = cn("px-3 pb-2", ISLAND_LABEL);

  return (
    <div className="p-2 lg:p-3">
      <table className="w-full text-left text-sm leading-[1.45]">
        <caption className="px-3 pt-3 pb-3 text-left">
          <span className="text-sm font-semibold">
            {t(m.episodes.episodeTitle, { number: episode.number, title: EPISODE_1_SCRIPT.title })}
          </span>{" "}
          <span className={cn("text-xs", ISLAND_SECONDARY)}>
            {t(m.episodes.breakdownMeta, { scenes: plural(m.common.sceneCount, SAMPLE_SCENES.length, locale) })}
          </span>
        </caption>
        <thead>
          <tr className="border-b border-app-border">
            <th scope="col" className={cn(head, "w-16")}>
              {m.episodes.scene}
            </th>
            <th scope="col" className={head}>
              {m.episodes.fields.location}
            </th>
            <th scope="col" className={cn(head, "w-20")}>
              {m.episodes.fields.time}
            </th>
            <th scope="col" className={head}>
              {m.common.characters}
            </th>
            <th scope="col" className={cn(head, "hidden lg:table-cell")}>
              {m.episodes.fields.visual}
            </th>
            <th scope="col" className={cn(head, "hidden lg:table-cell")}>
              {m.episodes.fields.audio}
            </th>
          </tr>
        </thead>
        <tbody>
          {SAMPLE_SCENES.map((scene) => {
            const active = scene.number === SCENE_5.number;
            return (
              <tr
                key={scene.number}
                className={cn("border-t border-app-border first:border-t-0", active && "bg-app-muted")}
              >
                <th
                  scope="row"
                  className={cn(cell, "text-xs font-normal tabular-nums", ISLAND_SECONDARY, active && ACTIVE_BAR)}
                >
                  {scene.number}
                </th>
                <td className={cell}>{scene.location}</td>
                <td className={cn(cell, ISLAND_SECONDARY)}>{m.timeOfDay[sampleTimeOfDay(scene.time)]}</td>
                <td className={cell}>{nameList(scene.characters, locale)}</td>
                <td className={cn(cell, "hidden lg:table-cell", ISLAND_SECONDARY)}>{scene.visual}</td>
                <td className={cn(cell, "hidden lg:table-cell", ISLAND_SECONDARY)}>{scene.audio}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
