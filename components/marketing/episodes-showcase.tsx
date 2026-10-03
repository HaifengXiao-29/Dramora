import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { Dialogue, Direction, SceneHeading } from "@/components/marketing/kit/screenplay";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { ToolPageLink } from "@/components/marketing/kit/tool-page-link";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { EPISODE_1_SCRIPT, SAMPLE_SCENES, SAMPLE_SERIES, SCENE_5 } from "@/components/marketing/sample-production";
import { brand } from "@/lib/config/brand";
import { CREDIT_COSTS, formatCredits } from "@/lib/config/credits";
import { EPISODE_LIMITS, timeOfDayLabel } from "@/lib/config/episodes";
import { STAGES, formatStageCost, statusVerb } from "@/lib/config/release";
import { cn } from "@/lib/utils";

const SCENES = STAGES.scenes;
const PRODUCTION = STAGES.production;

/**
 * This section draws the real Episode Generator (screenplay and production
 * breakdown) in LiveFrames, so it may only render while both stages are live:
 * if either status ever changes, typecheck fails here until the showcase goes
 * back to a ConceptFrame.
 */
const STAGE_STATUSES = [SCENES.status, PRODUCTION.status] satisfies "live"[];
const STATUS = STAGE_STATUSES[0];

const EPISODE = SAMPLE_SERIES.episodes[0];
const SCENE_COUNT = SAMPLE_SCENES.length;

const SPEC = [
  {
    term: "Input",
    detail: `One episode from your story's current outline, with an optional direction of up to ${EPISODE_LIMITS.directionMax} characters.`,
  },
  {
    term: "Output",
    detail: `Objective · Opening hook · ${EPISODE_LIMITS.scenesMin}–${EPISODE_LIMITS.scenesMax} scenes · Dialogue with delivery · Visual and audio direction · Cliffhanger · Production breakdown`,
  },
  {
    term: "Cost",
    detail: `${formatStageCost("scenes")} · ${formatCredits(CREDIT_COSTS.REGENERATE_EPISODE_SCENE)} to regenerate one scene · edits are free. Shown before you run it; refunded if a generation fails.`,
  },
];

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (as in live-today.tsx) to keep mockup text above the page's contrast floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";
const ISLAND_PILL = "inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap";

/** A 2px bar marking the active scene inside the island. */
const ACTIVE_BAR = "shadow-[inset_2px_0_0_var(--app-foreground)]";

/** Scene 5's breakdown, as the episode page lists it; `key` fields also show on phones. */
const SCENE_FIELDS = [
  { label: "Location", value: SCENE_5.location, key: true },
  { label: "Time", value: timeOfDayLabel(SCENE_5.timeOfDay), key: true },
  { label: "Characters", value: SCENE_5.characters.join(", "), key: true },
  { label: "Visual direction", value: SCENE_5.visualDirection, key: false },
  { label: "Audio direction", value: SCENE_5.audioDirection, key: false },
  { label: "Transition", value: SCENE_5.transition, key: true },
  { label: "Scene hook", value: SCENE_5.sceneHook, key: false },
];

/**
 * SC. 06 — the Episode Generator, live: an outlined episode becomes a script
 * of short scenes (Frame A: the screenplay of one scene beside its fields)
 * and a production breakdown (Frame B). Both frames are simplified renderings
 * of the episode page for the fictional sample series; status, tool name,
 * verb, limits and costs come from config.
 */
export function EpisodesShowcase() {
  return (
    <section id="episodes" aria-labelledby="episodes-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container>
        <SlugRow name={`${SCENES.name} & ${PRODUCTION.name}`} aside={<StatusChip status={STATUS} />} />

        <div className="mt-6 grid gap-y-6 lg:grid-cols-12 lg:gap-x-8">
          <h2 id="episodes-heading" className="type-display-l lg:col-span-6">
            Every episode, broken down to the scene.
          </h2>
          <div className="min-w-0 lg:col-span-6 lg:col-start-7 lg:pt-2">
            <p className="max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
              {`Pick any episode of your story's outline. The ${SCENES.tool} ${statusVerb(STATUS)} write it as a short-drama script — an opening hook, short scenes with location, time of day, characters, action, dialogue with delivery notes, visual and audio direction, transitions and scene hooks, and a cliffhanger ending. Read it as a screenplay, or as a per-scene production breakdown for your crew.`}
            </p>
            <p className="mt-4 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
              Rewrite the whole episode or a single scene, with a short direction if you like, or edit the screenplay
              yourself. Every completed change is saved as a version — restore any recent one from the version
              history — and copy the script or export it as .txt or .json.
            </p>
            <dl className="mt-6 border-b sm:mt-8">
              {SPEC.map((row) => (
                <div
                  key={row.term}
                  className={cn(
                    "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4",
                    row.term === "Output" && "max-sm:hidden",
                  )}
                >
                  <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                  <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
                </div>
              ))}
            </dl>
            <ToolPageLink slug="episode-generator" className="mt-4" />
          </div>
        </div>

        <EpisodePreview className="mt-12 md:mt-14 lg:mt-16" />
        <BreakdownPreview className="mt-8 hidden md:block" />
      </Container>
    </section>
  );
}

/** Frame A in a LiveFrame: one scene of the fictional sample script beside its fields (also used on its tool page). */
export function EpisodePreview({ className }: { className?: string }) {
  return (
    <LiveFrame
      label="Simplified view"
      caption={`Simplified rendering of the live ${SCENES.tool}: one scene as screenplay, beside its fields. The sample script is fictional.`}
      className={className}
    >
      <EpisodeView />
    </LiveFrame>
  );
}

/** Frame B in a LiveFrame: the sample episode's production breakdown (also used on its tool page). */
export function BreakdownPreview({ className }: { className?: string }) {
  return (
    <LiveFrame
      label="Production breakdown"
      caption={`Simplified rendering of the production breakdown, included with every episode script. ${brand.productName} writes scripts; it doesn't generate video, voices or images.`}
      className={className}
    >
      <Breakdown />
    </LiveFrame>
  );
}

/**
 * Frame A: the episode page, simplified — its header (episode, scenes,
 * current version), the episode-level fields, then scene 5 on script paper
 * (in the screenplay format the generator renders) beside its breakdown. The
 * parts it leaves out are named in the last line.
 */
function EpisodeView() {
  return (
    <div className="min-w-0">
      <div className="flex items-start justify-between gap-3 border-b border-app-border p-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            Episode {EPISODE.number} — {EPISODE_1_SCRIPT.title}
          </p>
          <p className={cn("mt-0.5 text-xs leading-[1.5]", ISLAND_SECONDARY)}>
            {SAMPLE_SERIES.title} · {SCENE_COUNT} scenes
          </p>
        </div>
        <span className={ISLAND_PILL}>Version {EPISODE_1_SCRIPT.currentVersion} · Current</span>
      </div>

      <dl className="grid border-b border-app-border md:grid-cols-3">
        <EpisodeField label="Objective" className="max-md:hidden">
          {EPISODE_1_SCRIPT.objective}
        </EpisodeField>
        <EpisodeField label="Opening hook" className="md:border-l">
          {EPISODE_1_SCRIPT.openingHook}
        </EpisodeField>
        <EpisodeField label="Ending cliffhanger" className="max-md:border-t md:border-l">
          {EPISODE_1_SCRIPT.endingCliffhanger}
        </EpisodeField>
      </dl>

      <div className="grid gap-4 p-3 sm:p-4 lg:grid-cols-12 lg:gap-6">
        <div className="min-w-0 rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-6 sm:py-6 lg:col-span-7">
          <p className="mb-4 flex flex-wrap justify-between gap-x-4 text-paper-muted uppercase">
            <span>Screenplay</span>
            <span>
              Scene {SCENE_5.number} of {SCENE_COUNT}
            </span>
          </p>
          <SceneHeading>
            Scene {SCENE_5.number} — {SCENE_5.location} — {timeOfDayLabel(SCENE_5.timeOfDay)}
          </SceneHeading>
          <p className="mt-1 text-paper-muted">Characters: {SCENE_5.characters.join(", ")}</p>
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
          <p className={ISLAND_LABEL}>Scene {SCENE_5.number} — breakdown</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 sm:gap-x-6 lg:grid-cols-1">
            {SCENE_FIELDS.map((field) => (
              <div
                key={field.label}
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
        + Scenes 1–{SCENE_COUNT - 1} · Rewrite the episode or one scene · Edit · Copy · Export .txt / .json · Version
        history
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
function Breakdown() {
  const cell = "px-3 py-3 align-baseline";
  const head = cn("px-3 pb-2", ISLAND_LABEL);

  return (
    <div className="p-2 lg:p-3">
      <table className="w-full text-left text-sm leading-[1.45]">
        <caption className="px-3 pt-3 pb-3 text-left">
          <span className="text-sm font-semibold">
            Episode {EPISODE.number} — {EPISODE_1_SCRIPT.title}
          </span>{" "}
          <span className={cn("text-xs", ISLAND_SECONDARY)}>· Production breakdown · {SCENE_COUNT} scenes</span>
        </caption>
        <thead>
          <tr className="border-b border-app-border">
            <th scope="col" className={cn(head, "w-16")}>
              Scene
            </th>
            <th scope="col" className={head}>
              Location
            </th>
            <th scope="col" className={cn(head, "w-20")}>
              Time
            </th>
            <th scope="col" className={head}>
              Characters
            </th>
            <th scope="col" className={cn(head, "hidden lg:table-cell")}>
              Visual direction
            </th>
            <th scope="col" className={cn(head, "hidden lg:table-cell")}>
              Audio direction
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
                <td className={cn(cell, ISLAND_SECONDARY)}>{scene.time}</td>
                <td className={cell}>{scene.characters.join(", ")}</td>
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
