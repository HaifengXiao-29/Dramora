import { CircleAlert, History, Loader2 } from "lucide-react";
import Link from "next/link";

import { generationCreditOutcome, versionChangeLabel } from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { STORY_VERSION_HISTORY_LIMIT } from "@/lib/config/stories";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { formatDateTime } from "@/lib/format";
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
};

/** Every generation of the story: completed versions (viewable, restorable) and failed attempts. */
export function VersionHistory({ storyId, versions, currentVersionId, shownVersionId, characterNames }: VersionHistoryProps) {
  const basePath = `/dashboard/stories/${storyId}`;

  return (
    <section aria-labelledby="story-versions-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="story-versions-heading">Version history</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Every generation is kept. View an earlier version to make it current again — that&apos;s free.
          </p>
        </CardHeader>
        <CardContent>
          {versions.length === 0 ? (
            <div className="flex flex-col items-center rounded-lg border border-dashed px-4 py-8 text-center">
              <History className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-sm text-muted-foreground">No generations yet.</p>
            </div>
          ) : (
            <>
              <ol className="-mx-2 divide-y" aria-label="Generations, newest first">
                {versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    isCurrent={version.id === currentVersionId}
                    isShown={version.id === shownVersionId}
                    href={version.id === currentVersionId ? basePath : `${basePath}?version=${version.id}`}
                    characterNames={characterNames}
                  />
                ))}
              </ol>
              {versions.length >= STORY_VERSION_HISTORY_LIMIT ? (
                <p className="mt-3 text-center text-xs text-muted-foreground">
                  Showing the latest {STORY_VERSION_HISTORY_LIMIT} generations.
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
}: {
  version: StoryVersionSummary;
  isCurrent: boolean;
  isShown: boolean;
  href: string;
  characterNames: readonly string[];
}) {
  const change = versionChangeLabel(version, characterNames);
  const credits = generationCreditOutcome(version);
  const name =
    version.status === "completed" && version.versionNumber
      ? `Version ${version.versionNumber}`
      : version.status === "processing"
        ? "In progress"
        : "Failed attempt";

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
                Generating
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
          {version.status === "failed" ? (
            <p className="text-xs break-words text-muted-foreground">{describeStoryFailure(version.errorCode)}</p>
          ) : null}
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
