import { BadgeCheck, CircleAlert, Clock, Film, ImageIcon, Info, TriangleAlert, X } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { ProjectMediaCancel } from "@/components/media/project-media-cancel";
import {
  READ_ONLY_COPY,
  READ_ONLY_TITLE,
  SHOTS_READ_ONLY_COPY,
  SHOTS_READ_ONLY_TITLE,
  characterJobOverview,
  limitNotes,
  plural,
  shotGroupHref,
  shotGroupLabel,
  shotJobOverview,
  shotTitles,
  storyMediaHref,
  totalsList,
  type OverviewJobStatus,
  type ProjectMediaMode,
} from "@/components/media/project-media-labels";
import { audioLabel, durationLabel, measuredDuration } from "@/components/media/shot-labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ProjectMediaCharacter, ProjectMediaOverview, ProjectMediaShot, ProjectMediaStory } from "@/lib/db/media";
import { cn } from "@/lib/utils";

/**
 * The project page's Media tab (M11 P1.4): for each of the project's stories
 * with media, its characters (approved reference, candidate count, newest
 * reference job) and its shots grouped by episode and the script version
 * they're pinned to (scene, newest keyframe and clip job, selected take or
 * "No take yet"), with links to the story and episode pages and totals.
 * Read-only: things are made and changed on those pages. The page renders
 * it only when media is available to the user, or when the user already
 * has media in the project; in the second case (and for shots, when clips
 * aren't available) it says so and offers Cancel only for jobs that are
 * queued and were never sent to the provider. A snapshot of when the page
 * loaded: it doesn't poll, and it never shows a progress figure.
 */

export type ProjectMediaProps = {
  /** The project's media, or null when it couldn't be read. */
  overview: ProjectMediaOverview | null;
  mode: ProjectMediaMode;
};

const linkClass =
  "rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function ProjectMedia({ overview, mode }: ProjectMediaProps) {
  const readOnly = !mode.referencesLive;
  const hasShots = overview?.stories.some((story) => story.shotGroups.length > 0) ?? false;
  const shotsReadOnly = mode.referencesLive && !mode.shotsLive && hasShots;
  const notes = overview ? limitNotes(overview) : [];

  return (
    <section aria-labelledby="project-media-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-media-heading">Media</h2>
          </CardTitle>
          <CardDescription>
            {readOnly
              ? "Character references and video shots made for this project's stories."
              : "Character references and video shots made for this project's stories. Characters are described and approved on each story's page, shots are made on each episode's page."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {readOnly ? (
            <Alert role="status">
              <Info />
              <AlertTitle>{READ_ONLY_TITLE}</AlertTitle>
              <AlertDescription>{READ_ONLY_COPY}</AlertDescription>
            </Alert>
          ) : null}
          {shotsReadOnly ? (
            <Alert role="status">
              <Info />
              <AlertTitle>{SHOTS_READ_ONLY_TITLE}</AlertTitle>
              <AlertDescription>{SHOTS_READ_ONLY_COPY}</AlertDescription>
            </Alert>
          ) : null}

          {overview === null ? (
            <p className="flex items-start gap-2 text-sm text-muted-foreground" role="alert">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              We couldn&apos;t load this project&apos;s media. Please refresh to try again.
            </p>
          ) : overview.stories.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={ImageIcon}
              title="No media yet"
              description="Character reference images are made on a story's page, and video shots on an episode's page. They'll be listed here. Open one of this project's stories (see Stories) to start."
            />
          ) : (
            <>
              <Totals overview={overview} />
              {notes.length > 0 ? (
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
              <div className="space-y-8">
                {overview.stories.map((story) => (
                  <StoryMedia key={story.id} story={story} mode={mode} />
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function Totals({ overview }: { overview: ProjectMediaOverview }) {
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {totalsList(overview.totals).map((item) => (
          <div key={item.label} className="min-w-0 rounded-lg border px-3 py-2">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>
      {overview.totals.jobsRunning > 0 ? (
        <p className="text-xs text-muted-foreground">Statuses are as of when this page loaded. Refresh to see the latest.</p>
      ) : null}
    </div>
  );
}

function StoryMedia({ story, mode }: { story: ProjectMediaStory; mode: ProjectMediaMode }) {
  const headingId = `project-media-story-${story.id}`;
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <h3 id={headingId} className="text-base font-semibold break-words">
        <Link href={storyMediaHref(story.id)} className={linkClass}>
          {story.title}
        </Link>
      </h3>

      {story.characters.length > 0 ? (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">Characters</h4>
          <ul className="grid gap-3 sm:grid-cols-2">
            {story.characters.map((character) => (
              <CharacterItem key={character.id} character={character} live={mode.referencesLive} />
            ))}
          </ul>
        </div>
      ) : null}

      {story.shotGroups.length > 0 ? (
        <div className="space-y-4">
          <h4 className="text-sm font-medium">Video shots</h4>
          {story.shotGroups.map((group) => {
            const groupId = `project-media-version-${group.episodeVersionId}`;
            const titles = shotTitles(group.shots);
            return (
              <section key={group.episodeVersionId} aria-labelledby={groupId} className="space-y-2">
                <h5 id={groupId} className="text-sm font-medium">
                  <Link href={shotGroupHref(story.id, group)} className={linkClass}>
                    {shotGroupLabel(group)}
                  </Link>
                </h5>
                <ul className="space-y-3">
                  {group.shots.map((entry, index) => (
                    <ShotItem key={entry.shot.id} entry={entry} title={titles[index]} live={mode.shotsLive} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function StatusLine({ status }: { status: OverviewJobStatus }) {
  const Icon = status.tone === "progress" ? Clock : status.tone === "failed" ? TriangleAlert : X;
  return (
    <div className="space-y-0.5 text-xs">
      <p className={cn("flex items-center gap-1.5 font-medium", status.tone === "failed" && "text-destructive")}>
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        {status.title}
      </p>
      <p className="text-muted-foreground">{status.detail}</p>
    </div>
  );
}

function CharacterItem({ character, live }: { character: ProjectMediaCharacter; live: boolean }) {
  const headingId = `project-media-character-${character.id}`;
  const status = characterJobOverview(character.latestJob, live);
  const approved = character.approvedReference;
  return (
    <li className="flex min-w-0 gap-3 rounded-lg border p-3">
      <div className="w-14 shrink-0">
        <div className={cn("aspect-[9/16] overflow-hidden rounded-md border bg-muted", approved && "ring-2 ring-brand")}>
          {approved ? (
            // eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session
            <img
              src={`/api/media/assets/${approved.id}`}
              loading="lazy"
              alt={`${character.displayName} — approved reference`}
              width={approved.width}
              height={approved.height}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <ImageIcon className="size-4 text-muted-foreground" aria-hidden="true" />
            </div>
          )}
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <p id={headingId} tabIndex={-1} className="font-medium break-words outline-none">
            {character.displayName}
          </p>
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            {approved ? (
              <>
                <BadgeCheck className="size-3.5 shrink-0" aria-hidden="true" />
                Approved reference
              </>
            ) : (
              "No approved reference yet"
            )}
            <span aria-hidden="true">·</span>
            {plural(character.referenceCount, "reference image", "reference images")}
          </p>
        </div>
        {status ? <StatusLine status={status} /> : null}
        {status?.cancellable && character.latestJob ? (
          <ProjectMediaCancel jobId={character.latestJob.id} label={`of a reference image of ${character.displayName}`} focusId={headingId} />
        ) : null}
      </div>
    </li>
  );
}

function ShotItem({ entry, title, live }: { entry: ProjectMediaShot; title: string; live: boolean }) {
  const headingId = `project-media-shot-${entry.shot.id}`;
  const keyframe = shotJobOverview(entry.keyframeJob, "keyframe", live);
  const clip = shotJobOverview(entry.clipJob, "video_clip", live);
  const take = entry.selectedTake;
  return (
    <li className="flex min-w-0 gap-3 rounded-lg border p-3">
      <div className="w-14 shrink-0">
        <div className="aspect-[9/16] overflow-hidden rounded-md border bg-muted">
          {take ? (
            // The selected take's first frame as its thumbnail (same-origin, session-checked route; nothing plays here).
            <video
              src={`/api/media/assets/${take.id}#t=0.1`}
              preload="metadata"
              muted
              playsInline
              aria-hidden="true"
              tabIndex={-1}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <Film className="size-4 text-muted-foreground" aria-hidden="true" />
            </div>
          )}
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <p id={headingId} tabIndex={-1} className="font-medium outline-none">
            {title}
          </p>
          <p className="line-clamp-2 text-xs break-words text-muted-foreground">{entry.shot.prompt}</p>
          <p className="text-xs text-muted-foreground">
            {durationLabel(entry.shot.durationSeconds)} · {audioLabel(entry.shot.audioMode)}
          </p>
        </div>
        <dl className="grid gap-3 text-xs sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <dt className="font-medium">Keyframe</dt>
            <dd className="space-y-1">
              <p className="text-muted-foreground">{entry.approvedKeyframe ? "Approved" : "Not approved yet"}</p>
              {keyframe ? <StatusLine status={keyframe} /> : null}
              {keyframe?.cancellable && entry.keyframeJob ? (
                <ProjectMediaCancel jobId={entry.keyframeJob.id} label={`of the keyframe of ${title}`} focusId={headingId} />
              ) : null}
            </dd>
          </div>
          <div className="min-w-0 space-y-1">
            <dt className="font-medium">Clip</dt>
            <dd className="space-y-1">
              <p className="text-muted-foreground">
                {take ? `Take selected (${measuredDuration(take.durationMs) ?? durationLabel(entry.shot.durationSeconds)})` : "No take yet"} ·{" "}
                {plural(entry.takeCount, "take", "takes")}
              </p>
              {clip ? <StatusLine status={clip} /> : null}
              {clip?.cancellable && entry.clipJob ? (
                <ProjectMediaCancel jobId={entry.clipJob.id} label={`of the clip of ${title}`} focusId={headingId} />
              ) : null}
            </dd>
          </div>
        </dl>
      </div>
    </li>
  );
}
