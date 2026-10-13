import { CircleAlert, History, Loader2 } from "lucide-react";
import Link from "next/link";

import { episodeCreditOutcome, episodePath, episodeVersionLabel, episodeWorkingLabel } from "@/components/episodes/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EPISODE_VERSION_HISTORY_LIMIT } from "@/lib/config/episodes";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { describeEpisodeFailure, EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { formatDateTime } from "@/lib/format";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

type EpisodeVersionHistoryProps = {
  storyId: string;
  episodeNumber: number;
  /** Newest first (bounded), including running and failed attempts. */
  versions: EpisodeVersionSummary[];
  currentVersionId: string | null;
  /** The version on screen (the current one unless an earlier one is being viewed). */
  shownVersionId: string | null;
  /** The app's strings in the page's language (English by default). */
  i18n?: AppI18n;
};

/** Every change of the episode's script: completed versions (viewable, restorable) and failed attempts. */
export function EpisodeVersionHistory({
  storyId,
  episodeNumber,
  versions,
  currentVersionId,
  shownVersionId,
  i18n = EN_APP,
}: EpisodeVersionHistoryProps) {
  const copy = i18n.m.episodes.history;
  return (
    <section aria-labelledby="episode-versions-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="episode-versions-heading">{copy.heading}</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">{copy.intro}</p>
        </CardHeader>
        <CardContent>
          {versions.length === 0 ? (
            <div className="flex flex-col items-center rounded-lg border border-dashed px-4 py-8 text-center">
              <History className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-sm text-muted-foreground">{copy.empty}</p>
            </div>
          ) : (
            <>
              <ol className="-mx-2 divide-y" aria-label={copy.listLabel}>
                {versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    isCurrent={version.id === currentVersionId}
                    isShown={version.id === shownVersionId}
                    href={episodePath(storyId, episodeNumber, version.id === currentVersionId ? null : version.id)}
                    i18n={i18n}
                  />
                ))}
              </ol>
              {versions.length >= EPISODE_VERSION_HISTORY_LIMIT ? (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  {t(copy.limit, { count: formatNumber(EPISODE_VERSION_HISTORY_LIMIT, i18n.locale) })}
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
  i18n,
}: {
  version: EpisodeVersionSummary;
  isCurrent: boolean;
  isShown: boolean;
  href: string;
  i18n: AppI18n;
}) {
  const copy = i18n.m.episodes.history;
  const credits = episodeCreditOutcome(version, i18n);
  const name =
    version.status === "completed" && version.versionNumber
      ? t(copy.version, { number: version.versionNumber })
      : version.status === "processing"
        ? copy.inProgress
        : copy.failedAttempt;
  const change = version.status === "completed" ? episodeVersionLabel(version, i18n) : episodeWorkingLabel(version, i18n);
  const failure =
    version.status === "failed"
      ? version.kind === "edit"
        ? EPISODE_ERROR_MESSAGES.SAVE_FAILED
        : describeEpisodeFailure(version.errorCode)
      : null;

  return (
    <li className="px-2 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-sm font-medium">{name}</p>
            {isCurrent ? <Badge variant="secondary">{copy.current}</Badge> : null}
            {isShown && !isCurrent ? <Badge variant="outline">{copy.viewing}</Badge> : null}
            {version.status === "processing" ? (
              <Badge variant="outline">
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {copy.writing}
              </Badge>
            ) : null}
            {version.status === "failed" ? (
              <Badge variant="destructive">
                <CircleAlert aria-hidden="true" />
                {copy.failed}
              </Badge>
            ) : null}
          </div>
          <p className="text-sm break-words text-muted-foreground">{change}</p>
          {version.direction ? (
            <p className="line-clamp-2 text-xs break-words text-muted-foreground italic">
              <span className="sr-only">{copy.yourDirection} </span>
              {t(copy.quoted, { text: version.direction })}
            </p>
          ) : null}
          {failure ? <p className="text-xs break-words text-muted-foreground">{failure}</p> : null}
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
            aria-label={t(copy.viewLabel, { name })}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm font-medium underline-offset-4 hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            {copy.view}
          </Link>
        ) : null}
      </div>
    </li>
  );
}
