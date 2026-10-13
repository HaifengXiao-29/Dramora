import { CircleAlert, History, Loader2 } from "lucide-react";
import Link from "next/link";

import { generationCreditOutcome, versionChangeLabel } from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { STORY_VERSION_HISTORY_LIMIT } from "@/lib/config/stories";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { formatDateTime } from "@/lib/format";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { describeStoryFailure } from "@/lib/stories/errors";
import { cn } from "@/lib/utils";

type VersionHistoryProps = {
  storyId: string;
  /** Newest first (bounded), including running and failed attempts. */
  versions: StoryVersionSummary[];
  currentVersionId: string | null;
  /** The version on screen (the current one unless an earlier one is being viewed). */
  shownVersionId: string | null;
  /** Character names of the story on screen, to name regenerated characters. */
  characterNames: readonly string[];
  i18n?: AppI18n;
};

/** Every generation of the story: completed versions (viewable, restorable) and failed attempts. */
export function VersionHistory({
  storyId,
  versions,
  currentVersionId,
  shownVersionId,
  characterNames,
  i18n = EN_APP,
}: VersionHistoryProps) {
  const m = i18n.m.stories.history;
  const basePath = `/dashboard/stories/${storyId}`;

  return (
    <section aria-labelledby="story-versions-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="story-versions-heading">{m.heading}</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">{m.description}</p>
        </CardHeader>
        <CardContent>
          {versions.length === 0 ? (
            <div className="flex flex-col items-center rounded-lg border border-dashed px-4 py-8 text-center">
              <History className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-sm text-muted-foreground">{m.empty}</p>
            </div>
          ) : (
            <>
              <ol className="-mx-2 divide-y" aria-label={m.listLabel}>
                {versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    isCurrent={version.id === currentVersionId}
                    isShown={version.id === shownVersionId}
                    href={version.id === currentVersionId ? basePath : `${basePath}?version=${version.id}`}
                    characterNames={characterNames}
                    i18n={i18n}
                  />
                ))}
              </ol>
              {versions.length >= STORY_VERSION_HISTORY_LIMIT ? (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  {t(m.limit, { count: STORY_VERSION_HISTORY_LIMIT })}
                </p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function VersionRow({
  version,
  isCurrent,
  isShown,
  href,
  characterNames,
  i18n,
}: {
  version: StoryVersionSummary;
  isCurrent: boolean;
  isShown: boolean;
  href: string;
  characterNames: readonly string[];
  i18n: AppI18n;
}) {
  const m = i18n.m.stories.history;
  const change = versionChangeLabel(version, characterNames, i18n);
  const credits = generationCreditOutcome(version, i18n);
  const name =
    version.status === "completed" && version.versionNumber
      ? t(m.version, { number: version.versionNumber })
      : version.status === "processing"
        ? m.inProgress
        : m.failedAttempt;

  return (
    <li className="px-2 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-sm font-medium">{name}</p>
            {isCurrent ? <Badge variant="secondary">{m.current}</Badge> : null}
            {isShown && !isCurrent ? <Badge variant="outline">{m.viewing}</Badge> : null}
            {version.status === "processing" ? (
              <Badge variant="outline">
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {m.generating}
              </Badge>
            ) : null}
            {version.status === "failed" ? (
              <Badge variant="destructive">
                <CircleAlert aria-hidden="true" />
                {m.failed}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm break-words text-muted-foreground">{change}</p>
          {version.direction ? (
            <p className="line-clamp-2 text-xs break-words text-muted-foreground italic">
              {rich(m.direction, {
                sr: (text) => <span className="sr-only">{text}</span>,
                direction: () => version.direction,
              })}
            </p>
          ) : null}
          {version.status === "failed" ? (
            <p className="text-xs break-words text-muted-foreground">{describeStoryFailure(version.errorCode)}</p>
          ) : null}
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <time dateTime={version.completedAt ?? version.createdAt}>
              {formatDateTime(version.completedAt ?? version.createdAt, i18n.locale)}
            </time>
            <span aria-hidden="true">·</span>
            <span
              className={cn(
                "font-medium tabular-nums",
                credits.tone === "warning" && "text-amber-700 dark:text-amber-400",
              )}
            >
              <span aria-hidden="true">{credits.label}</span>
              <span className="sr-only">{credits.description}</span>
            </span>
          </p>
        </div>
        {version.status === "completed" && !isShown ? (
          <Link
            href={href}
            aria-label={t(m.viewLabel, { name })}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm font-medium underline-offset-4 hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            {m.view}
          </Link>
        ) : null}
      </div>
    </li>
  );
}
