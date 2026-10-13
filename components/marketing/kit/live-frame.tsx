import { StatusChip } from "@/components/marketing/kit/status-chip";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";

/** A solid frame around a simplified rendering of a live screen (light "app" island). */
export function LiveFrame({
  label,
  caption,
  className,
  children,
  locale = DEFAULT_LOCALE,
}: {
  label: string;
  caption: string;
  className?: string;
  children: React.ReactNode;
  /** The language of the status chip; `label` and `caption` come in the page's language already. */
  locale?: Locale;
}) {
  return (
    <figure className={cn("studio-frame min-w-0", className)}>
      <div className="rounded-lg border bg-card">
        <div className="flex h-10 items-center justify-between gap-3 border-b px-3">
          <span className="text-muted-foreground type-chip">{label}</span>
          <StatusChip status="live" locale={locale} />
        </div>
        <div className="p-2 sm:p-3">
          <div className="overflow-hidden rounded-sm bg-app text-app-foreground">{children}</div>
        </div>
      </div>
      <figcaption className="mt-3 text-faint type-meta">{caption}</figcaption>
    </figure>
  );
}
