"use client";

import { History, Loader2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { AnalysisStatusBadge } from "@/components/analyzer/analysis-status-badge";
import { creditOutcome } from "@/components/analyzer/labels";
import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { loadMoreAnalyses } from "@/lib/analyzer/history-actions";
import type { AnalysisPage, AnalysisSummary } from "@/lib/db/analyses";
import { formatDateTime } from "@/lib/format";
import { sourceKindDisplay, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { plural } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

type AnalysisHistoryProps = {
  initialPage: AnalysisPage;
  /** id → name for the user's projects (deleted projects simply don't resolve). */
  projectNames: Record<string, string>;
  /** Limit the list to one project (the load-more action applies the same filter). */
  projectId?: string;
};

/** The user's analyses, newest first, with cursor-based "Load more". The first page is server-rendered. */
export function AnalysisHistory({ initialPage, projectNames, projectId }: AnalysisHistoryProps) {
  const i18n = useAppI18n();
  const m = i18n.m.analyzer.history;
  const [items, setItems] = useState<AnalysisSummary[]>(initialPage.items);
  const [cursor, setCursor] = useState(initialPage.nextCursor);
  const [announcement, setAnnouncement] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLUListElement>(null);

  // After "Load more", continue from the first newly loaded analysis.
  useEffect(() => {
    if (!focusId) return;
    listRef.current?.querySelector<HTMLAnchorElement>(`a[data-analysis-id="${focusId}"]`)?.focus();
  }, [focusId]);

  function loadMore() {
    if (!cursor) return;
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof loadMoreAnalyses>>;
      try {
        result = await loadMoreAnalyses(cursor, projectId);
      } catch {
        // Network failure: keep what's shown, let the user retry.
        toast.error(m.loadFailed);
        return;
      }
      if (result.status === "error") {
        toast.error(result.message);
        return;
      }
      const seen = new Set(items.map((item) => item.id));
      const fresh = result.page.items.filter((item) => !seen.has(item.id));
      setItems((current) => [...current, ...fresh]);
      setCursor(result.page.nextCursor);
      setAnnouncement(fresh.length === 0 ? m.noMore : plural(m.loaded, fresh.length, i18n.locale));
      setFocusId(fresh[0]?.id ?? null);
    });
  }

  if (items.length === 0) {
    return (
      <EmptyState
        headingLevel="h3"
        icon={History}
        title={m.emptyTitle}
        description={m.emptyDescription}
      />
    );
  }

  return (
    <div className="space-y-4">
      <ul ref={listRef} className="-mx-2 divide-y" aria-label={m.listLabel}>
        {items.map((item) => (
          <HistoryRow
            key={item.id}
            item={item}
            projectName={item.projectId ? projectNames[item.projectId] : undefined}
            i18n={i18n}
          />
        ))}
      </ul>

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>

      {cursor ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            className="h-11 px-4"
            onClick={loadMore}
            disabled={pending}
            aria-disabled={pending}
          >
            {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {pending ? m.loading : m.loadMore}
          </Button>
        </div>
      ) : items.length > initialPage.items.length || initialPage.nextCursor ? (
        <p className="text-center text-xs text-muted-foreground">{m.end}</p>
      ) : null}
    </div>
  );
}

function HistoryRow({ item, projectName, i18n }: { item: AnalysisSummary; projectName?: string; i18n: AppI18n }) {
  const credits = creditOutcome(item, i18n);

  return (
    <li className="relative rounded-lg px-2 py-3 transition-colors hover:bg-muted/50 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link
              href={`/dashboard/analyzer/${item.id}`}
              data-analysis-id={item.id}
              className="min-w-0 font-medium break-words outline-none after:absolute after:inset-0 after:rounded-lg"
            >
              {item.title}
            </Link>
            <AnalysisStatusBadge status={item.status} i18n={i18n} />
          </div>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="break-words">{projectName ?? i18n.m.analyzer.history.noProject}</span>
            <span aria-hidden="true">·</span>
            <span>{sourceKindDisplay(item.sourceKind, i18n)}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={item.createdAt}>{formatDateTime(item.createdAt, i18n.locale)}</time>
          </p>
          {item.sourcePreview ? (
            <p className="line-clamp-2 text-sm break-words text-muted-foreground">{item.sourcePreview}</p>
          ) : null}
        </div>
        <p
          className={cn(
            "shrink-0 text-xs font-medium tabular-nums sm:pt-0.5 sm:text-right",
            credits.tone === "muted" && "text-muted-foreground",
            credits.tone === "warning" && "text-amber-700 dark:text-amber-400",
          )}
        >
          <span aria-hidden="true">{credits.label}</span>
          <span className="sr-only">{credits.description}</span>
        </p>
      </div>
    </li>
  );
}
