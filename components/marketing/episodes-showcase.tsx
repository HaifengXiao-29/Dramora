import { Container } from "@/components/layout/container";
import { ConceptFrame } from "@/components/marketing/kit/concept-frame";
import { Dialogue, Direction, SceneHeading } from "@/components/marketing/kit/screenplay";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { SAMPLE_SCENES, SAMPLE_SERIES, SCENE_5 } from "@/components/marketing/sample-production";
import { brand } from "@/lib/config/brand";
import { STAGES, STAGE_STATUS_LABEL, formatStageCost, isLive, statusVerb, type StageStatus } from "@/lib/config/release";
import { cn } from "@/lib/utils";

const SCENES = STAGES.scenes;
const PRODUCTION = STAGES.production;

/** The scene shown in Frame A; Frame B marks the same row as active. */
const SCENE_NUMBER = 5;
const EPISODE = SAMPLE_SERIES.episodes[0];

const pad = (value: number) => String(value).padStart(2, "0");
const statusWord = (status: StageStatus) => STAGE_STATUS_LABEL[status].toLowerCase();

const SPEC = [
  { term: "Input", detail: "One episode from your outline." },
  { term: "Output", detail: "Scene script · Scene fields · Production breakdown" },
  { term: "Cost", detail: formatStageCost("scenes") },
];

/** A 2px foreground bar marking the active item inside a concept mockup (never signal). */
const ACTIVE_BAR = "shadow-[inset_2px_0_0_var(--foreground)]";

/**
 * SC. 06 — episodes and production: one scene of the sample series as a
 * script and as structured fields (Frame A), then the whole episode as a
 * production breakdown (Frame B). Both are concept previews whose status,
 * tool name and cost come from lib/config/release.ts.
 */
export function EpisodesShowcase() {
  return (
    <section id="episodes" aria-labelledby="episodes-heading" className="scroll-mt-20 border-t py-16 md:py-24 lg:py-28">
      <Container>
        <SlugRow name="Scenes & production" aside={<StatusChip status={SCENES.status} />} />

        <div className="mt-6 grid gap-y-6 lg:grid-cols-12 lg:gap-x-8">
          <h2 id="episodes-heading" className="type-display-l lg:col-span-6">
            Every episode, broken down to the scene.
          </h2>
          <div className="min-w-0 lg:col-span-6 lg:col-start-7 lg:pt-2">
            <p className="max-w-[56ch] text-base leading-[1.6] text-muted-foreground">
              {`The ${SCENES.tool} ${statusVerb(SCENES.status)} turn an outlined episode into a short-drama script — short scenes, concise dialogue, action, emotional and visual direction, transitions and a cliffhanger ending. Each scene ${isLive("scenes") ? "is" : "will be"} kept as structured fields, so the whole episode ${isLive("production") ? "compiles" : "will compile"} into a production breakdown for your crew or other tools.`}
            </p>
            <dl className="mt-6 border-b sm:mt-8">
              {SPEC.map((row) => (
                <div key={row.term} className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4", row.term === "Output" && "max-sm:hidden")}>
                  <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                  <dd className="text-sm leading-[1.5] text-muted-foreground">{row.detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <ConceptFrame
          status={SCENES.status}
          meta="Scene script · Scene fields"
          caption={`Design concept — the ${SCENES.tool} is ${statusWord(SCENES.status)}. Same scene, two views. The sample script is fictional.`}
          className="mt-12 md:mt-14 lg:mt-16"
        >
          <SceneViews />
        </ConceptFrame>

        <ConceptFrame
          status={PRODUCTION.status}
          meta="Production breakdown"
          caption={`Design concept — the production breakdown is ${statusWord(PRODUCTION.status)} with the ${PRODUCTION.tool}. ${brand.productName} doesn't generate video today.`}
          className="mt-8 hidden md:block"
        >
          <Breakdown />
        </ConceptFrame>
      </Container>
    </section>
  );
}

/**
 * Frame A: the scene on script paper (columns 1–7) beside its structured
 * fields (columns 8–12) from lg; stacked below, fields in two columns, and
 * only the key fields on phones.
 */
function SceneViews() {
  return (
    <div className="grid gap-6 p-3 sm:p-5 lg:grid-cols-12 lg:gap-8 lg:p-6">
      <div className="min-w-0 rounded-sm bg-paper px-4 py-5 text-paper-foreground type-script sm:px-7 sm:py-6 lg:col-span-7 xl:px-9 xl:py-7">
        <p className="mb-4 flex flex-wrap justify-between gap-x-4 text-paper-muted uppercase">
          <span>
            Scene {SCENE_NUMBER} of {SAMPLE_SCENES.length}
          </span>
          <span>
            Ep. {pad(EPISODE.number)} — {EPISODE.title}
          </span>
        </p>
        <SceneHeading>{SCENE_5.heading}</SceneHeading>
        {SCENE_5.blocks.map((block, index) =>
          "character" in block ? (
            <Dialogue key={index} character={block.character}>
              {block.text}
            </Dialogue>
          ) : (
            <Direction key={index} kind={block.kind}>
              {block.text}
            </Direction>
          ),
        )}
      </div>

      <div className="min-w-0 px-1 sm:px-0 lg:col-span-5">
        <p className="text-muted-foreground type-label">Scene {SCENE_NUMBER} — fields</p>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 sm:gap-x-6 lg:grid-cols-1">
          {SCENE_5.fields.map((field) => (
            <div
              key={field.label}
              className={cn(
                "min-w-0 border-t py-2.5 xl:grid xl:grid-cols-[10rem_minmax(0,1fr)] xl:items-baseline xl:gap-x-4",
                !field.key && "hidden md:block",
              )}
            >
              <dt className="text-faint uppercase type-meta">{field.label}</dt>
              <dd className="mt-0.5 text-sm leading-[1.45] text-foreground xl:mt-0">{field.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/**
 * Frame B: the episode's production breakdown. A semantic table from sm
 * (visual and audio direction from lg); compact rows on phones.
 */
function Breakdown() {
  const label = (
    <>
      <span className="text-foreground type-label">Episode {pad(EPISODE.number)}</span>{" "}
      <span className="text-faint type-meta">— {SAMPLE_SCENES.length} scenes</span>
    </>
  );
  const cell = "px-3 py-3 align-baseline";
  const head = "px-3 pb-2 text-faint type-chip";

  return (
    <div className="p-3 sm:p-2 lg:p-3">
      <div className="sm:hidden">
        <p className="px-2">{label}</p>
        <ol className="mt-3 border-b">
          {SAMPLE_SCENES.map((scene) => (
            <li
              key={scene.number}
              className={cn(
                "flex items-baseline gap-3 border-t px-2 py-2.5 text-sm leading-[1.45]",
                scene.number === SCENE_NUMBER && cn("bg-secondary", ACTIVE_BAR),
              )}
            >
              <span className="w-3 shrink-0 text-faint type-meta">{scene.number}</span>
              <span className="min-w-0">
                <span className="text-foreground">
                  {scene.location} · {scene.time}
                </span>{" "}
                <span className="text-muted-foreground">— {scene.characters.join(", ")}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>

      <table className="hidden w-full text-left text-sm leading-[1.45] sm:table">
        <caption className="px-3 pt-3 pb-3 text-left">{label}</caption>
        <thead>
          <tr className="border-b">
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
            const active = scene.number === SCENE_NUMBER;
            return (
              <tr key={scene.number} className={cn("border-t first:border-t-0", active && "bg-secondary")}>
                <th
                  scope="row"
                  className={cn(cell, "font-normal text-muted-foreground type-meta", active && ACTIVE_BAR)}
                >
                  {scene.number}
                </th>
                <td className={cn(cell, "text-foreground")}>{scene.location}</td>
                <td className={cn(cell, "text-muted-foreground")}>{scene.time}</td>
                <td className={cn(cell, "text-foreground")}>{scene.characters.join(", ")}</td>
                <td className={cn(cell, "hidden text-muted-foreground lg:table-cell")}>{scene.visual}</td>
                <td className={cn(cell, "hidden text-muted-foreground lg:table-cell")}>{scene.audio}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
