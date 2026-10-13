"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { StoryStatusBadge } from "@/components/stories/story-status-badge";
import { Button } from "@/components/ui/button";
import type { StoryPage, StorySummary } from "@/lib/db/stories";
import { formatDateTime } from "@/lib/format";
import { genreDisplay, platformDisplay, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, plural } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { loadMoreStories } from "@/lib/stories/actions";

type StoryListProps = {
  initialPage: StoryPage;
  /** id → name for the user's projects (deleted projects simply don't resolve). */
  projectNames: Record<string, string>;
  /** Limit the list to one project (the load-more action applies the same filter). */
  projectId?: string;
};

/** The user's stories, newest first, with cursor-based "Load more". The first page is server-rendered. */
export function StoryList({ initialPage, projectNames, projectId }: StoryListProps) {
  const i18n = useAppI18n();
  const m = i18n.m.stories.list;
  const [items, setItems] = useState<StorySummary[]>(initialPage.items);
  const [cursor, setCursor] = useState(initialPage.nextCursor);
  const [announcement, setAnnouncement] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const listRef = useRef<HTMLUListElement>(null);

  // After "Load more", continue from the first newly loaded story.
  useEffect(() => {
    if (!focusId) return;
    listRef.current?.querySelector<HTMLAnchorElement>(`a[data-story-id="${focusId}"]`)?.focus();
  }, [focusId]);

  function loadMore() {
    if (!cursor) return;
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof loadMoreStories>>;
      try {
        result = await loadMoreStories(cursor, projectId);
      } catch {
        // Network failure: keep what's shown, let the user retry.
        toast.error(m.loadMoreFailed);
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
      setAnnouncement(
        fresh.length === 0
          ? m.noMore
          : plural(m.loadedMore, fresh.length, i18n.locale, { count: formatNumber(fresh.length, i18n.locale) }),
      );
      setFocusId(fresh[0]?.id ?? null);
    });
  }

  return (
    <div className="space-y-4">
      <ul ref={listRef} className="-mx-2 divide-y" aria-label={m.label}>
        {items.map((item) => (
          <StoryRow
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
          <Button variant="outline" className="h-11 px-4" onClick={loadMore} disabled={pending} aria-disabled={pending}>
            {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {pending ? m.loading : m.loadMore}
          </Button>
        </div>
      ) : items.length > initialPage.items.length || initialPage.nextCursor ? (
        <p className="text-center text-xs text-muted-foreground">{m.everything}</p>
      ) : null}
    </div>
  );
}

function StoryRow({ item, projectName, i18n }: { item: StorySummary; projectName?: string; i18n: AppI18n }) {
  const m = i18n.m.stories.list;
  const genre = genreDisplay(item.genre, i18n);
  const platform = platformDisplay(item.platform, i18n);
  const details = [
    projectName ?? m.noProject,
    genre,
    platform,
    plural(m.episodes, item.episodeCount, i18n.locale, { count: formatNumber(item.episodeCount, i18n.locale) }),
  ].filter((value): value is string => Boolean(value));

  return (
    <li className="relative rounded-lg px-2 py-3 transition-colors hover:bg-muted/50 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={`/dashboard/stories/${item.id}`}
            data-story-id={item.id}
            className="min-w-0 font-medium break-words outline-none after:absolute after:inset-0 after:rounded-lg"
          >
            {item.title}
          </Link>
          <StoryStatusBadge
            state={item.hasVersion ? { kind: "generated", versionNumber: null } : { kind: "draft" }}
            i18n={i18n}
          />
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {details.map((detail, index) => (
            <span key={index} className="flex min-w-0 items-center gap-x-2 break-words">
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              {detail}
            </span>
          ))}
          {/* The separator travels with its item, so it never dangles at a line end. */}
          <span className="flex items-center gap-x-2">
            <span aria-hidden="true">·</span>
            <span>
              {rich(
                m.updated,
                { time: (date) => <time dateTime={item.updatedAt}>{date}</time> },
                { date: formatDateTime(item.updatedAt, i18n.locale) },
              )}
            </span>
          </span>
        </p>
        {item.premisePreview ? (
          <p className="line-clamp-2 text-sm break-words text-muted-foreground">{item.premisePreview}</p>
        ) : null}
      </div>
    </li>
  );
}
