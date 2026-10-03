import { STAGE_STATUS_LABEL, type StageStatus } from "@/lib/config/release";
import { cn } from "@/lib/utils";

const CHIP: Record<StageStatus, { chip: string; dot: string }> = {
  live: { chip: "border-signal/40 bg-signal/12 text-signal", dot: "bg-signal" },
  in_development: { chip: "border-signal/40 text-foreground", dot: "border-[1.5px] border-signal" },
  planned: { chip: "border-border text-muted-foreground", dot: "border border-faint" },
};

/** Release status, always spelled out; the dot is decorative. */
export function StatusChip({ status, className }: { status: StageStatus; className?: string }) {
  const style = CHIP[status];
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm border px-2 whitespace-nowrap type-chip",
        style.chip,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", style.dot)} />
      {STAGE_STATUS_LABEL[status]}
    </span>
  );
}
