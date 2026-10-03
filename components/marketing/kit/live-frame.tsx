import { StatusChip } from "@/components/marketing/kit/status-chip";
import { cn } from "@/lib/utils";

/** A solid frame around a simplified rendering of a live screen (light "app" island). */
export function LiveFrame({
  label,
  caption,
  className,
  children,
}: {
  label: string;
  caption: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <figure className={cn("studio-frame min-w-0", className)}>
      <div className="rounded-lg border bg-card">
        <div className="flex h-10 items-center justify-between gap-3 border-b px-3">
          <span className="text-muted-foreground type-chip">{label}</span>
          <StatusChip status="live" />
        </div>
        <div className="p-2 sm:p-3">
          <div className="overflow-hidden rounded-sm bg-app text-app-foreground">{children}</div>
        </div>
      </div>
      <figcaption className="mt-3 text-faint type-meta">{caption}</figcaption>
    </figure>
  );
}
