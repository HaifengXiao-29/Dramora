import { Fragment } from "react";

import { ConceptFrame } from "@/components/marketing/kit/concept-frame";
import { EpisodeStrip } from "@/components/marketing/kit/episode-strip";
import { Dialogue, Direction, SceneHeading } from "@/components/marketing/kit/screenplay";
import { getSampleProduction, sampleTimeOfDay } from "@/components/marketing/sample-production";
import { STAGES } from "@/lib/config/release";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { plural, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

/*
 * The caption states release status, so it is keyed by the status release.ts
 * gives. The `satisfies` makes typecheck fail if any stage the board depicts
 * stops being live: then rewrite the caption (and redraw the board). The
 * board stays a design concept — the app shows these views on separate pages.
 */
const CAPTION_STATUS = [
  STAGES.idea.status,
  STAGES.story.status,
  STAGES.episodes.status,
  STAGES.scenes.status,
  STAGES.production.status,
] satisfies "live"[];

const ACTIVE_SCENE = 3;

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The hero's concept board: the workspace as designed, open on scene 3 of the
 * fictional sample series — episode rail, the scene on script paper, the
 * episode's structure and the season strip. A static figure with no controls
 * or headings; the three panes collapse to the scene alone on phones.
 */
export function HeroBoard({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const messages = getMessages(locale).samples;
  const m = messages.heroBoard;
  const common = messages.common;
  const { SAMPLE_SCENES, SAMPLE_SERIES, SCENE_3 } = getSampleProduction(locale);

  const [episode, ...laterEpisodes] = SAMPLE_SERIES.episodes;
  const moreEpisodes = SAMPLE_SERIES.episodeCount - SAMPLE_SERIES.episodes.length;
  const projectMeta = [messages.genres[SAMPLE_SERIES.genre], messages.projectStatuses[SAMPLE_SERIES.status]].join(" · ");
  const beats = SAMPLE_SCENES.flatMap((scene) => scene.beats.map((beat) => ({ ...beat, scene: scene.number })));
  const sceneFields = [
    { id: "emotion", term: m.fields.emotion, value: SCENE_3.fields.emotion },
    { id: "visual", term: m.fields.visual, value: SCENE_3.fields.visual },
    { id: "transition", term: common.transition, value: SCENE_3.fields.transition },
  ];
  /** English pads episode numbers ("Ep. 01"); Chinese reads "第 1 集". */
  const episodeNumber = (value: number) => (locale === "en" ? pad(value) : String(value));
  const episodeLabel = (value: number) => t(common.episodeShort, { number: episodeNumber(value) });
  const sceneCount = plural(common.sceneCount, SAMPLE_SCENES.length, locale);

  return (
    <ConceptFrame
      status={null}
      reveal={false}
      cropMarks
      meta={m.meta}
      caption={m.caption[CAPTION_STATUS[0]]}
      className={className}
      locale={locale}
    >
      {/* Top bar: where we are in the project. */}
      <div className="flex h-11 items-center justify-between gap-4 rounded-t-[3px] border-b bg-bar px-3 sm:px-4">
        <p className="min-w-0 truncate text-faint type-meta">
          <span className="hidden md:inline">
            {t(m.breadcrumb, { title: SAMPLE_SERIES.title, season: SAMPLE_SERIES.season })}{" "}
          </span>
          <span className="md:hidden">… / </span>
          {t(m.breadcrumbEpisode, { number: episodeNumber(episode.number) })}{" "}
          <span className="text-foreground">{t(m.scene, { number: ACTIVE_SCENE })}</span>
        </p>
        <p className="hidden shrink-0 text-faint type-meta sm:block">
          {t(m.episodeOf, {
            number: episodeNumber(episode.number),
            count: SAMPLE_SERIES.episodeCount,
            scenes: sceneCount,
          })}
        </p>
      </div>

      {/* Below lg the project rail collapses to one row. */}
      <p className="border-b px-3 py-2.5 type-meta sm:px-4 lg:hidden">
        <span className="text-faint type-label">{m.project}</span>
        <span className="text-faint"> · </span>
        <span className="text-foreground">{SAMPLE_SERIES.title}</span>
        <span className="text-muted-foreground"> · {projectMeta}</span>
      </p>

      <div className="grid divide-border md:grid-cols-[minmax(0,1fr)_280px] md:divide-x lg:grid-cols-[208px_minmax(0,1fr)_272px] xl:grid-cols-[232px_minmax(0,1fr)_304px]">
        {/* (A) Project rail */}
        <div className="hidden min-w-0 p-4 lg:block xl:p-5">
          <p className="text-faint type-chip xl:type-label">{m.project}</p>
          <p className="mt-2 font-display text-[28px] leading-[1.05] font-normal text-foreground">
            {SAMPLE_SERIES.title}
          </p>
          <p className="mt-2 text-muted-foreground type-meta">{projectMeta}</p>

          <div className="mt-5 border-t pt-5">
            <p className="text-faint type-chip xl:type-label">
              {t(m.season, {
                season: SAMPLE_SERIES.season,
                episodes: plural(common.episodeCount, SAMPLE_SERIES.episodeCount, locale),
              })}
            </p>
            <ul className="mt-3 type-meta">
              <li>
                <p className="py-1 text-foreground">
                  <span className="text-faint">{episodeLabel(episode.number)}</span> {episode.title}
                </p>
                <ul className="mt-0.5 mb-1">
                  {SAMPLE_SCENES.map((scene) => {
                    const active = scene.number === ACTIVE_SCENE;
                    return (
                      <li
                        key={scene.number}
                        className={cn(
                          "flex min-w-0 gap-1.5 border-l-2 py-1 pr-1 pl-2",
                          active
                            ? "border-foreground bg-secondary text-foreground"
                            : "border-transparent text-muted-foreground",
                        )}
                      >
                        <span className={active ? undefined : "text-faint"}>{scene.number}</span>
                        <span className="min-w-0 truncate">{scene.location}</span>
                        <span className="ml-auto shrink-0">
                          <span className="sr-only"> · </span>
                          {messages.timeOfDay[sampleTimeOfDay(scene.time)]}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </li>
              {laterEpisodes.map((later) => (
                <li key={later.number} className="py-1 text-muted-foreground">
                  <span className="text-faint">{episodeLabel(later.number)}</span> {later.title}
                </li>
              ))}
              <li className="py-1 text-faint">{t(m.moreEpisodes, { count: moreEpisodes })}</li>
            </ul>
          </div>
        </div>

        {/* (B) The scene, on script paper */}
        <div className="min-w-0 p-3 sm:p-5 lg:p-6">
          <div className="h-full rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-7 sm:py-6 lg:px-9 lg:py-7">
            <p className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-b border-paper-line pb-3 text-paper-muted uppercase">
              <span>{t(common.sceneOf, { number: ACTIVE_SCENE, count: SAMPLE_SCENES.length })}</span>
              <span>{t(m.episodeTitle, { number: episodeNumber(episode.number), title: episode.title })}</span>
            </p>
            <div className="mt-4">
              <SceneHeading>{SCENE_3.heading}</SceneHeading>
              {SCENE_3.blocks.map((block, index) =>
                "kind" in block ? (
                  <Direction key={index} kind={block.kind}>
                    {block.text}
                  </Direction>
                ) : (
                  <Dialogue key={index} character={block.character}>
                    {block.text}
                  </Dialogue>
                ),
              )}
            </div>
          </div>
        </div>

        {/* (C) Episode structure */}
        <div className="hidden min-w-0 p-5 md:block">
          <p className="text-faint type-label">{t(m.structure, { number: episodeNumber(episode.number) })}</p>
          <ol className="mt-3 space-y-1">
            {beats.map((beat) => {
              const active = beat.scene === ACTIVE_SCENE;
              return (
                <li
                  key={beat.kind}
                  className={cn(
                    "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-l-2 py-1 pl-3",
                    active ? "border-foreground" : "border-transparent",
                  )}
                >
                  <span className={cn("type-chip", active ? "text-foreground" : "text-faint")}>
                    {messages.beatKinds[beat.kind]}
                  </span>
                  <span className="text-faint type-meta">{t(m.sceneShort, { number: beat.scene })}</span>
                  <span
                    className={cn(
                      "col-span-2 mt-0.5 text-sm leading-[1.35]",
                      active ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {beat.line}
                  </span>
                </li>
              );
            })}
          </ol>

          <div className="mt-4 hidden border-t pt-4 xl:block">
            <p className="text-faint type-label">{t(m.scene, { number: ACTIVE_SCENE })}</p>
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
              {sceneFields.map((field) => (
                <Fragment key={field.id}>
                  <dt className="pt-0.5 text-faint type-chip">{field.term}</dt>
                  <dd className="text-sm leading-[1.35] text-muted-foreground">{field.value}</dd>
                </Fragment>
              ))}
            </dl>
          </div>
        </div>
      </div>

      {/* Bottom bar: the season as a strip of portrait episodes. */}
      <div className="flex h-14 items-center justify-center gap-6 rounded-b-[3px] border-t bg-bar px-3 sm:justify-start sm:px-4">
        <p className="hidden shrink-0 text-faint type-label sm:block">{t(m.seasonStrip, { season: SAMPLE_SERIES.season })}</p>
        <EpisodeStrip count={SAMPLE_SERIES.episodeCount} current={episode.number} />
        <p className="ml-auto hidden min-w-0 truncate text-faint type-meta md:block">{m.cliffhangers}</p>
      </div>
    </ConceptFrame>
  );
}
