import { Container } from "@/components/layout/container";
import { PIPELINE_STAGES, RailNode, segmentClass } from "@/components/marketing/kit/stage-rail";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { formatStageCost, type StageStatus } from "@/lib/config/release";
import { cn } from "@/lib/utils";

/** Hollow nodes take the band's color; their ring brightens while the stage is hovered. */
const NODE_RING: Record<StageStatus, string> = {
  live: "",
  in_development: "bg-bar group-hover:border-signal-hover",
  planned: "bg-bar group-hover:border-faint",
};

/**
 * Rail geometry below xl (vertical rail at x = 7, content `pl-8`): the node is
 * centred on the row's first line, which starts after the 1px rule and the
 * row's top padding (py-5, md:py-6). Segments run node bottom → next node top.
 */
const NODE_Y = "top-[26px] md:top-[30px]";
const SEGMENT_Y = "top-[40px] -bottom-[26px] md:top-[44px] md:-bottom-[30px]";
const LEADIN_Y = "top-0 h-[26px] md:h-[30px]";

/**
 * Rail geometry at xl (six columns, `gap-x-8`; columns 2–6 have `border-l pl-5`):
 * a segment starts at its node's right edge and runs across the gap, the next
 * column's border and padding (32 + 1 + 20 = 53px) to the next node's left edge.
 */
const SEGMENT_X = "top-[6px] -right-[53px]";

/**
 * SC. 02 — How it works: the full stage rail. Each stage shows what you bring,
 * what you get, its release status and its credit cost, all read from
 * lib/config/release.ts. The line grammar matches the hero strip: solid into
 * live, dashed into in development, dotted into planned. From xl the stages sit
 * in six columns on a horizontal rail whose live lead-in starts at the viewport
 * edge; below xl they are ledger rows on a vertical rail.
 */
export function Pipeline() {
  const first = PIPELINE_STAGES[0];
  const lastIndex = PIPELINE_STAGES.length - 1;

  return (
    <section
      id="how-it-works"
      aria-labelledby="how-it-works-heading"
      className="scroll-mt-20 overflow-x-clip border-y bg-bar"
    >
      <Container className="py-16 md:py-20 lg:py-24">
        <SlugRow name="How it works" />
        <div className="mt-6 grid gap-y-5 lg:grid-cols-12 lg:gap-x-8">
          <h2 id="how-it-works-heading" className="type-display-l lg:col-span-6 xl:col-span-7">
            Every stage feeds the next.
          </h2>
          <p className="type-lead lg:col-span-6 lg:col-start-7 lg:self-end xl:col-span-5 xl:col-start-8">
            Most AI tools jump from a prompt to a clip. This pipeline is designed so the structure carries forward: an
            analysis informs your story, the story&apos;s outline drives each episode, and each episode breaks down
            into scenes for production.
          </p>
        </div>

        <div className="relative mt-10 md:mt-12 xl:mt-14">
          {/* xl: the live lead-in runs from the viewport edge (clipped by the section) into node 01. */}
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute right-full hidden w-[calc((100vw_-_100%)/2)] xl:block",
              "top-[6px]",
              segmentClass(first.status, "x"),
              first.status === "live" && "studio-leadin",
            )}
          />
          <ol className="xl:grid xl:grid-cols-6 xl:gap-x-8">
            {PIPELINE_STAGES.map((stage, index) => {
              const next = PIPELINE_STAGES[index + 1];
              const isFirst = index === 0;
              return (
                <li
                  key={stage.id}
                  className={cn("group relative pl-8 xl:flex xl:flex-col", isFirst ? "xl:pl-0" : "xl:border-l xl:pl-5")}
                >
                  {/* Below xl: the vertical lead-in from the top rule into node 01. */}
                  {isFirst ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute left-[6px] xl:hidden",
                        LEADIN_Y,
                        segmentClass(stage.status, "y"),
                        stage.status === "live" && "studio-leadin",
                      )}
                    />
                  ) : null}
                  {/* The segment toward the next node, styled by the next node's status. */}
                  {next ? (
                    <>
                      <span
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute left-[6px] xl:hidden",
                          SEGMENT_Y,
                          segmentClass(next.status, "y"),
                        )}
                      />
                      <span
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute hidden xl:block",
                          isFirst ? "left-[14px]" : "left-[34px]",
                          SEGMENT_X,
                          segmentClass(next.status, "x"),
                        )}
                      />
                    </>
                  ) : null}
                  <RailNode
                    status={stage.status}
                    animate={isFirst}
                    className={cn(
                      "absolute left-0 transition-colors duration-150 ease-out motion-reduce:transition-none",
                      "xl:relative xl:top-0 xl:left-0",
                      NODE_Y,
                      NODE_RING[stage.status],
                    )}
                  />

                  {/*
                   * Phones: "01 IDEA" + chip, h3, what you get, cost (the hero rail
                   * already introduced the stages, so "you bring" waits for md).
                   * md–lg: [number, name, h3, chip, cost] | YOU BRING | YOU GET.
                   * xl: one column, chip and cost pinned to the bottom.
                   */}
                  <div
                    className={cn(
                      "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-t py-4",
                      "md:grid-cols-[14rem_minmax(0,1fr)_minmax(0,1fr)] md:grid-rows-[auto_auto_auto_auto_1fr] md:gap-x-6 md:py-6",
                      "xl:flex xl:flex-1 xl:flex-col xl:border-t-0 xl:py-0",
                      index === lastIndex && "border-b xl:border-b-0",
                    )}
                  >
                    <p className="col-1 row-1 flex h-6 items-center gap-2 xl:mt-4">
                      <span className="text-faint type-meta">{stage.number}</span>{" "}
                      <span className="type-label">{stage.name}</span>
                    </p>
                    <h3 className="col-span-full row-2 mt-2 font-sans text-lg leading-[1.35] font-semibold tracking-[-0.01em] md:col-1 lg:text-xl lg:leading-[1.3] xl:mt-2 xl:min-h-[2lh] xl:text-lg xl:leading-[1.35]">
                      {stage.title}
                    </h3>
                    <dl className="col-span-full row-3 mt-2 grid gap-y-2.5 md:col-[2/-1] md:row-[1/-1] md:mt-0 md:grid-cols-2 md:gap-x-6 md:pt-1 xl:mt-5 xl:grid-cols-1 xl:gap-y-4 xl:pt-0">
                      <div className="hidden md:block">
                        <dt className="text-faint type-chip">You bring</dt>
                        {/* Fixed heights at xl keep labels, chips and costs on shared baselines across the six columns. */}
                        <dd className="text-sm text-muted-foreground md:mt-1.5 xl:min-h-[4lh]">{stage.bring}</dd>
                      </div>
                      <div className="md:block">
                        <dt className="sr-only text-faint type-chip md:not-sr-only">You get</dt>
                        <dd className="text-sm text-muted-foreground md:mt-1.5">{stage.get}</dd>
                      </div>
                    </dl>
                    <div className="col-2 row-1 md:col-1 md:row-3 md:mt-4 xl:mt-auto xl:pt-6">
                      <StatusChip status={stage.status} />
                    </div>
                    <p className="col-span-full row-4 mt-2 text-muted-foreground type-meta md:col-1 md:mt-2 xl:min-h-[3lh]">
                      {formatStageCost(stage.id)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        <p className="mt-10 max-w-[64ch] pl-8 text-sm text-faint md:mt-12 xl:pl-0">
          The structure is the asset. The models behind each stage can change; the hooks, arcs and episodes you build
          are what carry forward.
        </p>
      </Container>
    </section>
  );
}
