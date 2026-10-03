import { cn } from "@/lib/utils";

/** A decorative row of portrait (9:16) episode frames; the current one is outlined. */
export function EpisodeStrip({ count, current, className }: { count: number; current: number; className?: string }) {
  return (
    <ol aria-hidden="true" className={cn("flex items-center gap-1.5", className)}>
      {Array.from({ length: count }, (_, index) => {
        const number = index + 1;
        return (
          <li
            key={number}
            className={cn(
              "flex aspect-[9/16] h-8 items-center justify-center rounded-[2px] border text-[11px] leading-none tabular-nums sm:h-9",
              number === current ? "border-foreground text-foreground" : "border-border text-faint",
            )}
          >
            {String(number).padStart(2, "0")}
          </li>
        );
      })}
    </ol>
  );
}
