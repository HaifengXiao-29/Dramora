import { Fragment } from "react";

import { ConceptFrame } from "@/components/marketing/kit/concept-frame";
import { EpisodeStrip } from "@/components/marketing/kit/episode-strip";
import { Dialogue, Direction, SceneHeading } from "@/components/marketing/kit/screenplay";
import { SAMPLE_SCENES, SAMPLE_SERIES, SCENE_3 } from "@/components/marketing/sample-production";
import { STAGES, STAGE_STATUS_LABEL, type StageStatus } from "@/lib/config/release";
import { genreLabel, statusLabel } from "@/lib/projects/constants";
import { cn } from "@/lib/utils";

/*
 * The caption states release status, so it reads it from release.ts. The
 * `satisfies` makes typecheck fail when Projects, stories or episode outlines
 * stop being live or the scene and production views stop being planned: then
 * rewrite the caption (and redraw the board).
 */
const CAPTION_STATUS = {
  live: [STAGES.idea.status, STAGES.story.status, STAGES.episodes.status],
  views: [STAGES.scenes.status, STAGES.production.status],
} satisfies { live: "live"[]; views: "planned"[] };

const word = (status: StageStatus) => STAGE_STATUS_LABEL[status].toLowerCase();

const CAPTION = `Design concept of the workspace, open on a scene. Projects, stories and episode outlines are ${word(CAPTION_STATUS.live[0])} today; scene scripts and the production breakdown are ${word(CAPTION_STATUS.views[0])}. The sample series is fictional.`;

const ACTIVE_SCENE = 3;
const [EPISODE, ...LATER_EPISODES] = SAMPLE_SERIES.episodes;
const MORE_EPISODES = SAMPLE_SERIES.episodeCount - SAMPLE_SERIES.episodes.length;
const PROJECT_META = [genreLabel(SAMPLE_SERIES.genre), statusLabel(SAMPLE_SERIES.status)].filter(Boolean).join(" · ");
const BEATS = SAMPLE_SCENES.flatMap((scene) => scene.beats.map((beat) => ({ ...beat, scene: scene.number })));
const SCENE_FIELDS = [
  { term: "Emotion", value: SCENE_3.fields.emotion },
  { term: "Visual", value: SCENE_3.fields.visual },
  { term: "Transition", value: SCENE_3.fields.transition },
];

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The hero's concept board: the workspace as designed, open on scene 3 of the
 * fictional sample series — episode rail, the scene on script paper, the
 * episode's structure and the season strip. A static figure with no controls
 * or headings; the three panes collapse to the scene alone on phones.
 */
export function HeroBoard({ className }: { className?: string }) {
  return (
    <ConceptFrame
      status={null}
      reveal={false}
      cropMarks
      meta="Sample series · fictional"
      caption={CAPTION}
      className={className}
    >
      {/* Top bar: where we are in the project. */}
      <div className="flex h-11 items-center justify-between gap-4 rounded-t-[3px] border-b bg-bar px-3 sm:px-4">
        <p className="min-w-0 truncate text-faint type-meta">
          <span className="hidden md:inline">
            Projects / {SAMPLE_SERIES.title} / Season {SAMPLE_SERIES.season} /{" "}
          </span>
          <span className="md:hidden">… / </span>
          Ep. {pad(EPISODE.number)} / <span className="text-foreground">Scene {ACTIVE_SCENE}</span>
        </p>
        <p className="hidden shrink-0 text-faint type-meta sm:block">
          Ep. {pad(EPISODE.number)} of {SAMPLE_SERIES.episodeCount} · {SAMPLE_SCENES.length} scenes
        </p>
      </div>

      {/* Below lg the project rail collapses to one row. */}
      <p className="border-b px-3 py-2.5 type-meta sm:px-4 lg:hidden">
        <span className="text-faint type-label">Project</span>
        <span className="text-faint"> · </span>
        <span className="text-foreground">{SAMPLE_SERIES.title}</span>
        <span className="text-muted-foreground"> · {PROJECT_META}</span>
      </p>

      <div className="grid divide-border md:grid-cols-[minmax(0,1fr)_280px] md:divide-x lg:grid-cols-[208px_minmax(0,1fr)_272px] xl:grid-cols-[232px_minmax(0,1fr)_304px]">
        {/* (A) Project rail */}
        <div className="hidden min-w-0 p-4 lg:block xl:p-5">
          <p className="text-faint type-chip xl:type-label">Project</p>
          <p className="mt-2 font-display text-[28px] leading-[1.05] font-normal text-foreground">
            {SAMPLE_SERIES.title}
          </p>
          <p className="mt-2 text-muted-foreground type-meta">{PROJECT_META}</p>

          <div className="mt-5 border-t pt-5">
            <p className="text-faint type-chip xl:type-label">
              Season {SAMPLE_SERIES.season} · {SAMPLE_SERIES.episodeCount} episodes
            </p>
            <ul className="mt-3 type-meta">
              <li>
                <p className="py-1 text-foreground">
                  <span className="text-faint">Ep. {pad(EPISODE.number)}</span> {EPISODE.title}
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
                          {scene.time}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </li>
              {LATER_EPISODES.map((episode) => (
                <li key={episode.number} className="py-1 text-muted-foreground">
                  <span className="text-faint">Ep. {pad(episode.number)}</span> {episode.title}
                </li>
              ))}
              <li className="py-1 text-faint">+ {MORE_EPISODES} more</li>
            </ul>
          </div>
        </div>

        {/* (B) The scene, on script paper */}
        <div className="min-w-0 p-3 sm:p-5 lg:p-6">
          <div className="h-full rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-7 sm:py-6 lg:px-9 lg:py-7">
            <p className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-b border-paper-line pb-3 text-paper-muted uppercase">
              <span>
                Scene {ACTIVE_SCENE} of {SAMPLE_SCENES.length}
              </span>
              <span>
                Ep. {pad(EPISODE.number)} — {EPISODE.title}
              </span>
            </p>
            <div className="mt-4">
              <SceneHeading>{SCENE_3.heading}</SceneHeading>
              {SCENE_3.blocks.map((block) =>
                "kind" in block ? (
                  <Direction key={block.text} kind={block.kind}>
                    {block.text}
                  </Direction>
                ) : (
                  <Dialogue key={block.text} character={block.character}>
                    {block.text}
                  </Dialogue>
                ),
              )}
            </div>
          </div>
        </div>

        {/* (C) Episode structure */}
        <div className="hidden min-w-0 p-5 md:block">
          <p className="text-faint type-label">Episode {pad(EPISODE.number)} — Structure</p>
          <ol className="mt-3 space-y-1">
            {BEATS.map((beat) => {
              const active = beat.scene === ACTIVE_SCENE;
              return (
                <li
                  key={beat.kind}
                  className={cn(
                    "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-l-2 py-1 pl-3",
                    active ? "border-foreground" : "border-transparent",
                  )}
                >
                  <span className={cn("type-chip", active ? "text-foreground" : "text-faint")}>{beat.kind}</span>
                  <span className="text-faint type-meta">Sc. {beat.scene}</span>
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
            <p className="text-faint type-label">Scene {ACTIVE_SCENE}</p>
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
              {SCENE_FIELDS.map((field) => (
                <Fragment key={field.term}>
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
        <p className="hidden shrink-0 text-faint type-label sm:block">Season {SAMPLE_SERIES.season}</p>
        <EpisodeStrip count={SAMPLE_SERIES.episodeCount} current={EPISODE.number} />
        <p className="ml-auto hidden min-w-0 truncate text-faint type-meta md:block">
          Each episode ends on a cliffhanger
        </p>
      </div>
    </ConceptFrame>
  );
}
