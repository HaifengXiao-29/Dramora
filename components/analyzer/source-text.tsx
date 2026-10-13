import { ChevronDown } from "lucide-react";

import { EN_APP, sourceKindDisplay, type AppI18n } from "@/lib/i18n/app";
import { formatNumber } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

/** The submitted text, collapsed by default (native disclosure: keyboard and screen-reader friendly). */
export function SourceText({ text, sourceKind, i18n = EN_APP }: { text: string; sourceKind: string; i18n?: AppI18n }) {
  const m = i18n.m.analyzer.sourceText;
  const kind = sourceKindDisplay(sourceKind, i18n);
  return (
    <details className="group rounded-xl border bg-card shadow-xs">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-4 py-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <span>
          {rich(
            m.summary,
            { meta: (chunk) => <span className="font-normal text-muted-foreground">{chunk}</span> },
            // English writes the kind in lowercase mid-sentence ("(transcript, 384 characters)").
            { kind: i18n.locale === "en" ? kind.toLowerCase() : kind, count: formatNumber(text.length, i18n.locale) },
          )}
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
          aria-label={m.region}
          className="max-h-[32rem] overflow-y-auto rounded-md bg-muted/40 p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {text}
        </div>
      </div>
    </details>
  );
}
