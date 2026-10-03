import { ChevronDown } from "lucide-react";

import { sourceKindLabel } from "@/lib/config/analyzer";

const numberFormat = new Intl.NumberFormat("en-US");

/** The submitted text, collapsed by default (native disclosure: keyboard and screen-reader friendly). */
export function SourceText({ text, sourceKind }: { text: string; sourceKind: string }) {
  return (
    <details className="group rounded-xl border bg-card shadow-xs">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-4 py-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <span>
          Source text{" "}
          <span className="font-normal text-muted-foreground">
            ({sourceKindLabel(sourceKind).toLowerCase()}, {numberFormat.format(text.length)} characters)
          </span>
        </span>
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t px-4 py-4">
        <div
          tabIndex={0}
          role="region"
          aria-label="Source text"
          className="max-h-[32rem] overflow-y-auto rounded-md bg-muted/40 p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {text}
        </div>
      </div>
    </details>
  );
}
