import {
  PIPELINE_ORDER,
  STAGES,
  getStageStatusLabels,
  getStages,
  type Stage,
  type StageId,
  type StageStatus,
} from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { cn } from "@/lib/utils";

/**
 * The pipeline's line grammar, shared by the hero strip and SC. 02:
 * the segment INTO a node is styled by that node's status — solid signal
 * (live), dashed signal (in development), dotted grey (planned) — so the solid
 * line always ends at the last live stage. Rails and nodes are decorative; the
 * stage names and status words are real text.
 */

const SEGMENT: Record<StageStatus, string> = {
  live: "border-signal border-solid",
  in_development: "border-signal border-dashed",
  planned: "border-line-planned border-dotted",
};

/** Border classes for a 2px segment leading into a stage with this status. */
export function segmentClass(status: StageStatus, orientation: "x" | "y"): string {
  return cn(orientation === "x" ? "border-t-2" : "border-l-2", SEGMENT[status]);
}

export const STATUS_WORD_CLASS: Record<StageStatus, string> = {
  live: "text-signal",
  in_development: "text-foreground",
  planned: "text-faint",
};

export function RailNode({ status, animate = false, className }: { status: StageStatus; animate?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative z-10 block size-[14px] shrink-0 rounded-full",
        status === "live" && "bg-signal",
        status === "in_development" && "border-2 border-signal bg-background",
        status === "planned" && "border-[1.5px] border-line-planned bg-background",
        animate && status === "live" && "studio-node-live",
        className,
      )}
    />
  );
}

/** The stages in pipeline order, each with its id: English (getPipelineStages for a language). */
export const PIPELINE_STAGES = PIPELINE_ORDER.map((id) => ({ id, ...(STAGES[id] as Stage) }));

/** The stages in pipeline order, each with its id, in an interface language. */
export function getPipelineStages(locale: Locale = DEFAULT_LOCALE): (Stage & { id: StageId })[] {
  const stages = getStages(locale);
  return PIPELINE_ORDER.map((id) => ({ id, ...(stages[id] as Stage) }));
}

/**
 * The hero's pipeline strip: six columns on a horizontal rail from md up, a
 * vertical rail of compact rows on phones. Static (the hero never animates).
 */
export function CompactStageRail({ className, locale = DEFAULT_LOCALE }: { className?: string; locale?: Locale }) {
  const stages = getPipelineStages(locale);
  const statusLabels = getStageStatusLabels(locale);
  return (
    <ol
      aria-label={getMessages(locale).home.stageRail.label}
      className={cn("relative grid grid-cols-1 md:grid-cols-6 md:gap-x-6", className)}
    >
      {stages.map((stage, index) => {
        const next = stages[index + 1];
        return (
          <li key={stage.id} className="relative flex h-7 items-center gap-3 md:block md:h-auto">
            {/* Rail: lead-in into the first node, then the segment toward the next node. */}
            {index === 0 ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute hidden md:block md:top-[6px] md:-left-6 md:w-6",
                  segmentClass(stage.status, "x"),
                )}
              />
            ) : null}
            {next ? (
              <>
                <span
                  aria-hidden="true"
                  className={cn("absolute top-[21px] left-[6px] h-[14px] md:hidden", segmentClass(next.status, "y"))}
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-[6px] right-[-1.5rem] left-[14px] hidden md:block",
                    segmentClass(next.status, "x"),
                  )}
                />
              </>
            ) : null}
            <RailNode status={stage.status} />
            <span className="flex min-w-0 flex-1 items-baseline gap-2 md:mt-3 md:block">
              <span className="text-faint type-meta">{stage.number}</span>{" "}
              <span className="text-foreground type-label max-md:flex-1 md:type-chip lg:type-label">{stage.name}</span>
              <span className={cn("block whitespace-nowrap type-meta max-md:ml-auto md:mt-1", STATUS_WORD_CLASS[stage.status])}>
                <span className="sr-only"> · </span>
                {statusLabels[stage.status]}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
