import { BadgeCheck, CircleAlert, Clock, Film, ImageIcon, Info, TriangleAlert, X } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { ProjectMediaCancel } from "@/components/media/project-media-cancel";
import {
  characterJobOverview,
  limitNotes,
  readOnlyCopy,
  shotGroupHref,
  shotGroupLabel,
  shotJobOverview,
  shotTitles,
  shotsReadOnlyCopy,
  storyMediaHref,
  totalsList,
  type OverviewJobStatus,
  type ProjectMediaMode,
} from "@/components/media/project-media-labels";
import { audioLabel, durationLabel, measuredDuration } from "@/components/media/shot-labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  CharacterMediaJob,
  CharacterReferenceImage,
  ProjectMediaCharacter,
  ProjectMediaLocation,
  ProjectMediaOverview,
  ProjectMediaShot,
  ProjectMediaStory,
} from "@/lib/db/media";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { plural, t } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

/**
 * The project page's Media tab (M11 P1.4): for each of the project's stories
 * with media, its characters and its locations with reference images
 * (R-15 phase 3; approved reference, candidate count, newest reference job)
 * and its shots grouped by episode and the script version
 * they're pinned to (scene, newest keyframe and clip job, selected take or
 * "No take yet"), with links to the story and episode pages and totals.
 * Read-only: things are made and changed on those pages. The page renders
 * it only when media is available to the user, or when the user already
 * has media in the project; in the second case (and for shots, when clips
 * aren't available) it says so and offers Cancel only for jobs that are
 * queued and were never sent to the provider. A snapshot of when the page
 * loaded: it doesn't poll, and it never shows a progress figure. A server
 * component: its copy comes from `i18n`, the page's language (the Cancel
 * buttons, client components, read the same strings from the provider).
 */

export type ProjectMediaProps = {
  /** The project's media, or null when it couldn't be read. */
  overview: ProjectMediaOverview | null;
  mode: ProjectMediaMode;
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
};

const linkClass =
  "rounded-sm hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function ProjectMedia({ overview, mode, i18n = EN_APP }: ProjectMediaProps) {
  const m = i18n.m.media.project;
  const readOnly = !mode.referencesLive;
  const hasShots = overview?.stories.some((story) => story.shotGroups.length > 0) ?? false;
  const shotsReadOnly = mode.referencesLive && !mode.shotsLive && hasShots;
  const notes = overview ? limitNotes(overview, i18n) : [];
  const readOnlyNotice = readOnlyCopy(i18n);
  const shotsReadOnlyNotice = shotsReadOnlyCopy(i18n);

  return (
    <section aria-labelledby="project-media-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="project-media-heading">{m.title}</h2>
          </CardTitle>
          <CardDescription>{readOnly ? m.description : m.descriptionLive}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {readOnly ? (
            <Alert role="status">
              <Info />
              <AlertTitle>{readOnlyNotice.title}</AlertTitle>
              <AlertDescription>{readOnlyNotice.body}</AlertDescription>
            </Alert>
          ) : null}
          {shotsReadOnly ? (
            <Alert role="status">
              <Info />
              <AlertTitle>{shotsReadOnlyNotice.title}</AlertTitle>
              <AlertDescription>{shotsReadOnlyNotice.body}</AlertDescription>
            </Alert>
          ) : null}

          {overview === null ? (
            <p className="flex items-start gap-2 text-sm text-muted-foreground" role="alert">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {m.unreadable}
            </p>
          ) : overview.stories.length === 0 ? (
            <EmptyState
              headingLevel="h3"
              icon={ImageIcon}
              title={m.empty.title}
              description={m.empty.description}
            />
          ) : (
            <>
              <Totals overview={overview} i18n={i18n} />
              {notes.length > 0 ? (
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {notes.map((note, index) => (
                    // A fixed list in a fixed order (limitNotes): its place is a stable key in every language.
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              ) : null}
              <div className="space-y-8">
                {overview.stories.map((story) => (
                  <StoryMedia key={story.id} story={story} mode={mode} i18n={i18n} />
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function Totals({ overview, i18n }: { overview: ProjectMediaOverview; i18n: AppI18n }) {
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {totalsList(overview.totals, i18n).map((item, index) => (
          // A fixed list in a fixed order (totalsList): its place is a stable key in every language.
          <div key={index} className="min-w-0 rounded-lg border px-3 py-2">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>
      {overview.totals.jobsRunning > 0 ? (
        <p className="text-xs text-muted-foreground">{i18n.m.media.project.asOf}</p>
      ) : null}
    </div>
  );
}

function StoryMedia({ story, mode, i18n }: { story: ProjectMediaStory; mode: ProjectMediaMode; i18n: AppI18n }) {
  const m = i18n.m.media;
  const headingId = `project-media-story-${story.id}`;
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <h3 id={headingId} className="text-base font-semibold break-words">
        <Link href={storyMediaHref(story.id)} className={linkClass}>
          {story.title}
        </Link>
      </h3>

      {story.locations.length === 0 ? (
        story.characters.length > 0 ? (
          charactersBlock(story, mode, i18n)
        ) : null
      ) : (
        // Locations (R-15 phase 3) share the characters' slot: a story without them keeps the tree (and React's ids) it had.
        <div className="space-y-4">
          {story.characters.length > 0 ? charactersBlock(story, mode, i18n) : null}
          <div className="space-y-2">
            <h4 className="text-sm font-medium">{m.locations.title}</h4>
            <ul className="grid gap-3 sm:grid-cols-2">
              {story.locations.map((location) => (
                <LocationItem key={location.id} location={location} live={mode.referencesLive} i18n={i18n} />
              ))}
            </ul>
          </div>
        </div>
      )}

      {story.shotGroups.length > 0 ? (
        <div className="space-y-4">
          <h4 className="text-sm font-medium">{m.project.videoShots}</h4>
          {story.shotGroups.map((group) => {
            const groupId = `project-media-version-${group.episodeVersionId}`;
            const titles = shotTitles(group.shots, i18n);
            return (
              <section key={group.episodeVersionId} aria-labelledby={groupId} className="space-y-2">
                <h5 id={groupId} className="text-sm font-medium">
                  <Link href={shotGroupHref(story.id, group)} className={linkClass}>
                    {shotGroupLabel(group, i18n)}
                  </Link>
                </h5>
                <ul className="space-y-3">
                  {group.shots.map((entry, index) => (
                    <ShotItem key={entry.shot.id} entry={entry} title={titles[index]} live={mode.shotsLive} i18n={i18n} />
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

/** The story's characters (no hooks: called, so the tree stays as it was). */
function charactersBlock(story: ProjectMediaStory, mode: ProjectMediaMode, i18n: AppI18n) {
  const m = i18n.m.media;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">{m.shared.characters}</h4>
      <ul className="grid gap-3 sm:grid-cols-2">
        {story.characters.map((character) => (
          <CharacterItem key={character.id} character={character} live={mode.referencesLive} i18n={i18n} />
        ))}
      </ul>
    </div>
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

function CharacterItem({ character, live, i18n }: { character: ProjectMediaCharacter; live: boolean; i18n: AppI18n }) {
  // Called, not rendered as a component: the tree (and so React's ids) stays as it was before locations.
  return referenceItem({
    headingId: `project-media-character-${character.id}`,
    name: character.displayName,
    approved: character.approvedReference,
    referenceCount: character.referenceCount,
    job: character.latestJob,
    live,
    i18n,
  });
}

/** A location with reference images (R-15 phase 3): shown like a character. */
function LocationItem({ location, live, i18n }: { location: ProjectMediaLocation; live: boolean; i18n: AppI18n }) {
  return referenceItem({
    headingId: `project-media-location-${location.id}`,
    name: location.name,
    approved: location.approvedReference,
    referenceCount: location.referenceCount,
    job: location.latestJob,
    live,
    i18n,
  });
}

/** A character's or a location's approved reference, image count, newest job and (read-only) Cancel (no hooks). */
function referenceItem({
  headingId,
  name,
  approved,
  referenceCount,
  job,
  live,
  i18n,
}: {
  headingId: string;
  name: string;
  approved: Pick<CharacterReferenceImage, "id" | "width" | "height"> | null;
  referenceCount: number;
  job: Pick<CharacterMediaJob, "id" | "status" | "submittedAt" | "errorCode" | "creditsRefunded"> | null;
  live: boolean;
  i18n: AppI18n;
}) {
  const m = i18n.m.media;
  const status = characterJobOverview(job, live, i18n);
  return (
    <li className="flex min-w-0 gap-3 rounded-lg border p-3">
      <div className="w-14 shrink-0">
        <div className={cn("aspect-[9/16] overflow-hidden rounded-md border bg-muted", approved && "ring-2 ring-brand")}>
          {approved ? (
            // eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session
            <img
              src={`/api/media/assets/${approved.id}`}
              loading="lazy"
              alt={t(m.project.approvedAlt, { name })}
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
            {name}
          </p>
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            {approved ? (
              <>
                <BadgeCheck className="size-3.5 shrink-0" aria-hidden="true" />
                {m.shared.approvedReference}
              </>
            ) : (
              m.project.noApprovedReference
            )}
            <span aria-hidden="true">·</span>
            {plural(m.project.referenceImages, referenceCount, i18n.locale)}
          </p>
        </div>
        {status ? <StatusLine status={status} /> : null}
        {status?.cancellable && job ? (
          <ProjectMediaCancel jobId={job.id} label={t(m.project.cancelReference, { name })} focusId={headingId} />
        ) : null}
      </div>
    </li>
  );
}

function ShotItem({ entry, title, live, i18n }: { entry: ProjectMediaShot; title: string; live: boolean; i18n: AppI18n }) {
  const m = i18n.m.media;
  const headingId = `project-media-shot-${entry.shot.id}`;
  const keyframe = shotJobOverview(entry.keyframeJob, "keyframe", live, i18n);
  const clip = shotJobOverview(entry.clipJob, "video_clip", live, i18n);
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
            {durationLabel(entry.shot.durationSeconds, i18n)} · {audioLabel(entry.shot.audioMode, i18n)}
          </p>
        </div>
        <dl className="grid gap-3 text-xs sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <dt className="font-medium">{m.shared.keyframe}</dt>
            <dd className="space-y-1">
              <p className="text-muted-foreground">{entry.approvedKeyframe ? m.project.keyframeApproved : m.project.keyframeNotApproved}</p>
              {keyframe ? <StatusLine status={keyframe} /> : null}
              {keyframe?.cancellable && entry.keyframeJob ? (
                <ProjectMediaCancel jobId={entry.keyframeJob.id} label={t(m.project.cancelKeyframe, { shot: title })} focusId={headingId} />
              ) : null}
            </dd>
          </div>
          <div className="min-w-0 space-y-1">
            <dt className="font-medium">{m.shared.clip}</dt>
            <dd className="space-y-1">
              <p className="text-muted-foreground">
                {take
                  ? t(m.project.takeSelected, {
                      duration: measuredDuration(take.durationMs, i18n) ?? durationLabel(entry.shot.durationSeconds, i18n),
                    })
                  : m.project.noTake}{" "}
                · {plural(m.project.takes, entry.takeCount, i18n.locale)}
              </p>
              {clip ? <StatusLine status={clip} /> : null}
              {clip?.cancellable && entry.clipJob ? (
                <ProjectMediaCancel jobId={entry.clipJob.id} label={t(m.project.cancelClip, { shot: title })} focusId={headingId} />
              ) : null}
            </dd>
          </div>
        </dl>
      </div>
    </li>
  );
}
