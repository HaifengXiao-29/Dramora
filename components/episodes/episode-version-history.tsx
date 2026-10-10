import { CircleAlert, History, Loader2 } from "lucide-react";
import Link from "next/link";

import { episodeCreditOutcome, episodePath, episodeVersionLabel, episodeWorkingLabel } from "@/components/episodes/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EPISODE_VERSION_HISTORY_LIMIT } from "@/lib/config/episodes";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { describeEpisodeFailure, EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type EpisodeVersionHistoryProps = {
  storyId: string;
  episodeNumber: number;
  /** Newest first (bounded), including running and failed attempts. */
  versions: EpisodeVersionSummary[];
  currentVersionId: string | null;
  /** The version on screen (the current one unless an earlier one is being viewed). */
  shownVersionId: string | null;
};

/** Every change of the episode's script: completed versions (viewable, restorable) and failed attempts. */
export function EpisodeVersionHistory({
  storyId,
  episodeNumber,
  versions,
  currentVersionId,
  shownVersionId,
}: EpisodeVersionHistoryProps) {
  return (
    <section aria-labelledby="episode-versions-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="episode-versions-heading">Version history</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Every script, rewrite, regeneration and edit is kept as a version — there&apos;s nothing extra to save. The
            current version is the one you see, copy and download. View an earlier version to make it current again —
            that&apos;s free.
          </p>
        </CardHeader>
        <CardContent>
          {versions.length === 0 ? (
            <div className="flex flex-col items-center rounded-lg border border-dashed px-4 py-8 text-center">
              <History className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-sm text-muted-foreground">No versions yet.</p>
            </div>
          ) : (
            <>
              <ol className="-mx-2 divide-y" aria-label="Script versions, newest first">
                {versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    isCurrent={version.id === currentVersionId}
                    isShown={version.id === shownVersionId}
                    href={episodePath(storyId, episodeNumber, version.id === currentVersionId ? null : version.id)}
                  />
                ))}
              </ol>
              {versions.length >= EPISODE_VERSION_HISTORY_LIMIT ? (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Showing the latest {EPISODE_VERSION_HISTORY_LIMIT} changes.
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
}: {
  version: EpisodeVersionSummary;
  isCurrent: boolean;
  isShown: boolean;
  href: string;
}) {
  const credits = episodeCreditOutcome(version);
  const name =
    version.status === "completed" && version.versionNumber
      ? `Version ${version.versionNumber}`
      : version.status === "processing"
        ? "In progress"
        : "Failed attempt";
  const change = version.status === "completed" ? episodeVersionLabel(version) : episodeWorkingLabel(version);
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
            {isCurrent ? <Badge variant="secondary">Current</Badge> : null}
            {isShown && !isCurrent ? <Badge variant="outline">Viewing</Badge> : null}
            {version.status === "processing" ? (
              <Badge variant="outline">
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                Writing
              </Badge>
            ) : null}
            {version.status === "failed" ? (
              <Badge variant="destructive">
                <CircleAlert aria-hidden="true" />
                Failed
              </Badge>
            ) : null}
          </div>
          <p className="text-sm break-words text-muted-foreground">{change}</p>
          {version.direction ? (
            <p className="line-clamp-2 text-xs break-words text-muted-foreground italic">
              <span className="sr-only">Your direction: </span>&ldquo;{version.direction}&rdquo;
            </p>
          ) : null}
          {failure ? <p className="text-xs break-words text-muted-foreground">{failure}</p> : null}
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <time dateTime={version.completedAt ?? version.createdAt}>
              {formatDateTime(version.completedAt ?? version.createdAt)}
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
            aria-label={`View ${name}`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm font-medium underline-offset-4 hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            View
          </Link>
        ) : null}
      </div>
    </li>
  );
}
