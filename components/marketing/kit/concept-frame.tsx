import { CropMarks } from "@/components/marketing/kit/crop-marks";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import type { StageStatus } from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { cn } from "@/lib/utils";

type ConceptFrameProps = {
  /**
   * The release status of what this frame previews. "live" is deliberately not
   * allowed: once a tool ships, its showcase must be redrawn from the real UI
   * in a LiveFrame (typecheck enforces it). null = no single status (the hero
   * board, a concept of the whole workspace).
   */
  status: Exclude<StageStatus, "live"> | null;
  /** Required, visible caption: says it's a concept and that sample content is fictional. */
  caption: string;
  meta?: string;
  cropMarks?: boolean;
  /** Scroll-linked reveal (showcases only, never the hero). */
  reveal?: boolean;
  className?: string;
  children: React.ReactNode;
  locale?: Locale;
};

/** A dashed "concept preview" frame for tools that are not live yet. */
export function ConceptFrame({
  status,
  caption,
  meta,
  cropMarks = false,
  reveal = true,
  className,
  children,
  locale = DEFAULT_LOCALE,
}: ConceptFrameProps) {
  return (
    <figure className={cn(reveal && "studio-frame", "min-w-0", className)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="inline-flex h-6 items-center rounded-sm border border-dashed border-line-strong px-2 whitespace-nowrap text-muted-foreground type-chip">
          {getMessages(locale).home.frames.designConcept}
        </span>
        <span className="flex min-w-0 items-center gap-3">
          {meta ? <span className="hidden truncate text-faint type-meta sm:inline">{meta}</span> : null}
          {status ? <StatusChip status={status} locale={locale} /> : null}
        </span>
      </div>
      <div className="relative rounded-lg border border-dashed border-line-strong bg-card">
        {cropMarks ? <CropMarks /> : null}
        {children}
      </div>
      <figcaption className="mt-3 text-faint type-meta">{caption}</figcaption>
    </figure>
  );
}
