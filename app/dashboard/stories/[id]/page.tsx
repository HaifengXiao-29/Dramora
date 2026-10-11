import { CircleAlert, Eye, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/dashboard/page-header";
import { CharacterReferences } from "@/components/media/character-references";
import { briefValues, withCurrentOption } from "@/components/stories/brief-values";
import { EditBriefDialog } from "@/components/stories/edit-brief-dialog";
import { EpisodeScriptList, scriptsOutsideOutline } from "@/components/stories/episode-script-list";
import { FailedGeneration } from "@/components/stories/failed-generation";
import { GenerateDialog, StoryGenerationProvider } from "@/components/stories/generate-dialog";
import { GenerationProcessing } from "@/components/stories/generation-processing";
import {
  creditsLabel,
  generatingLabel,
  storyGenerationDescription,
  type StoryState,
} from "@/components/stories/labels";
import { RestoreVersionButton } from "@/components/stories/restore-version-button";
import { StoryBriefCard } from "@/components/stories/story-brief-card";
import { StoryContentView, type EpisodeScripts } from "@/components/stories/story-content";
import { StoryStatusBadge } from "@/components/stories/story-status-badge";
import { VersionHistory } from "@/components/stories/version-history";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isAIConfigured } from "@/lib/ai/config";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost } from "@/lib/config/stories";
import { getAnalysis, listAnalyses } from "@/lib/db/analyses";
import { getCreditSummary } from "@/lib/db/credits";
import { listStoryEpisodes, type EpisodeSummary } from "@/lib/db/episodes";
import { listStoryCharacterMedia, type CharacterMedia } from "@/lib/db/media";
import { getProjects } from "@/lib/db/projects";
import {
  getStory,
  listStoryVersions,
  readStory,
  readStoryVersion,
  type StoryDetail,
  type StoryVersionSummary,
} from "@/lib/db/stories";
import { formatDateTime } from "@/lib/format";
import { logger } from "@/lib/logger";
import { getMediaService, type MediaAvailability } from "@/lib/media/service";
import { getStoryService } from "@/lib/stories/service";

/**
 * Generation server actions run on this page and wait for the model (up to
 * two attempts, see lib/ai/operations.ts), so give them room beyond the
 * platform default. Generations still running past this are settled as
 * interrupted.
 */
export const maxDuration = 300;

export async function generateMetadata(props: PageProps<"/dashboard/stories/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const story = await getStory(id).catch(() => null);
  return { title: story?.title ?? "Story not found" };
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Lazy recovery: fail and refund this user's interrupted generations (and
 * retry pending refunds) before reading, so the story, its history and the
 * balance are accurate. Idempotent; never blocks the page.
 */
async function settleInterrupted(userId: string) {
  try {
    await getStoryService().settleUnfinished(userId);
  } catch (error) {
    logger.error("stories.detail_settle_failed", { userId, error });
  }
}

/**
 * Whether character references are available to this user (invite-only,
 * media enabled, an image provider). Never throws: anything unexpected is
 * "unavailable", and then the page shows nothing about media. Only when
 * available, the same lazy recovery as above for media: settle this user's
 * interrupted starts and retry pending refunds before reading.
 */
async function loadMediaAvailability(userId: string): Promise<MediaAvailability> {
  let availability: MediaAvailability;
  try {
    availability = await getMediaService().getAvailability(userId);
  } catch (error) {
    logger.error("media.detail_availability_failed", { userId, error });
    return { available: false, reason: "disabled" };
  }
  if (availability.available) {
    try {
      await getMediaService().settleUnfinished(userId);
    } catch (error) {
      logger.error("media.detail_settle_failed", { userId, error });
    }
  }
  return availability;
}

/** The story's character profiles, reference images and jobs (through RLS), or null when unreadable. */
async function loadCharacterMedia(storyId: string): Promise<CharacterMedia[] | null> {
  try {
    return await listStoryCharacterMedia(storyId);
  } catch (error) {
    logger.warn("media.detail_references_failed", { error });
    return null;
  }
}

/** The story's inspiration analysis (the user's own, through RLS), for its link. */
async function loadInspiration(id: string | null) {
  if (!id) return null;
  try {
    const analysis = await getAnalysis(id);
    return analysis ? { id: analysis.id, title: analysis.title } : null;
  } catch (error) {
    logger.warn("stories.detail_inspiration_failed", { error });
    return null;
  }
}

/** The user's most recent completed analyses (bounded), for the brief's inspiration select. */
async function loadRecentAnalyses() {
  try {
    return (await listAnalyses({ status: "completed" })).items;
  } catch (error) {
    logger.warn("stories.detail_analyses_failed", { error });
    return [];
  }
}

/** The story's episodes with a script (or one being written), through RLS; empty if unreadable. */
async function loadEpisodes(storyId: string): Promise<EpisodeSummary[]> {
  try {
    return await listStoryEpisodes(storyId);
  } catch (error) {
    logger.warn("stories.detail_episodes_failed", { error });
    return [];
  }
}

/** Which episodes have a script (or one being written), for the outline's links. */
function toEpisodeScripts(episodes: readonly EpisodeSummary[]): EpisodeScripts {
  return Object.fromEntries(
    episodes.map((episode) => [
      episode.episodeNumber,
      { hasScript: episode.currentVersionId !== null, processing: episode.processing },
    ]),
  );
}

/**
 * The cost of trying a failed generation again on the current version, or
 * null when it doesn't fit any more (its character or outline entry is gone,
 * or an outline needs a story first) — the server checks the same, and
 * decides the cost.
 */
function retryCostFor(failure: StoryVersionSummary, current: StoryContent | null, episodeCount: number): number | null {
  const cost = storyOperationCost(failure.kind, episodeCount);
  switch (failure.kind) {
    case "story":
      return cost;
    case "outline":
      return current ? cost : null;
    case "character":
      return current && failure.target !== null && failure.target < current.bible.characters.length ? cost : null;
    case "episode":
      return current?.outline?.episodes.some((episode) => episode.number === failure.target) ? cost : null;
  }
}

/**
 * The latest attempt failed and nothing changed on the story since (a later
 * generation, a restore or a brief edit all update the story), so the user
 * still needs to know about it.
 */
function unresolvedFailure(story: StoryDetail, versions: StoryVersionSummary[]): StoryVersionSummary | null {
  const latest = versions[0];
  if (latest?.status !== "failed") return null;
  return Date.parse(latest.updatedAt) >= Date.parse(story.updatedAt) ? latest : null;
}

const UNAVAILABLE_REASON =
  "The Story Generator isn't available here: no AI provider is configured in this environment. Nothing will be charged.";
const RUNNING_REASON = "A generation is already running for this story. Wait for it to finish, then try again.";

export default async function StoryPage(props: PageProps<"/dashboard/stories/[id]">) {
  const { user } = await requireUser();
  const { id } = await props.params;
  const searchParams = await props.searchParams;

  const [, media] = await Promise.all([settleInterrupted(user.id), loadMediaAvailability(user.id)]);

  // Uncached: settling may have just changed it.
  const story = await readStory(id);
  if (!story) notFound();

  const requestedVersionId = firstParam(searchParams.version);
  const wantsEarlierVersion = Boolean(requestedVersionId && requestedVersionId !== story.currentVersionId);

  const [
    versions,
    credits,
    projects,
    inspiration,
    recentAnalyses,
    currentVersion,
    requestedVersion,
    episodes,
    creditPath,
  ] = await Promise.all([
    listStoryVersions(story.id),
    getCreditSummary(),
    getProjects(),
    loadInspiration(story.sourceAnalysisId),
    loadRecentAnalyses(),
    story.currentVersionId ? readStoryVersion(story.id, story.currentVersionId) : null,
    wantsEarlierVersion && requestedVersionId ? readStoryVersion(story.id, requestedVersionId) : null,
    loadEpisodes(story.id),
    getCreditTopUpPath(),
  ]);
  const episodeScripts = toEpisodeScripts(episodes);

  // An earlier version is shown read-only; anything else falls back to the current one.
  const viewing = requestedVersion?.status === "completed" ? requestedVersion : null;
  const versionMissing = wantsEarlierVersion && !viewing;
  const shown = viewing ?? currentVersion;
  const characterNames = shown?.content?.bible.characters.map((character) => character.name) ?? [];
  // Character references belong to the current version's cast: never shown with an earlier version, or to users without media.
  const referenceCast = media.available && !viewing ? (currentVersion?.content?.bible.characters ?? null) : null;
  const characterMedia = referenceCast ? await loadCharacterMedia(story.id) : null;

  const processing = versions.find((version) => version.status === "processing") ?? null;
  const failure = processing ? null : unresolvedFailure(story, versions);
  const available = isAIConfigured();
  const blockedReason = !available ? UNAVAILABLE_REASON : processing ? RUNNING_REASON : null;
  const balance = credits.status === "ready" ? credits.balance : null;

  const project = story.projectId ? (projects.find((p) => p.id === story.projectId) ?? null) : null;
  const projectOptions = withCurrentOption(
    projects.map((p) => ({ id: p.id, label: p.name })),
    story.projectId,
    "Current project",
  );
  const analysisOptions = withCurrentOption(
    recentAnalyses.map((analysis) => ({ id: analysis.id, label: analysis.title })),
    story.sourceAnalysisId,
    inspiration?.title ?? "Current inspiration",
  );

  const state: StoryState = processing
    ? { kind: "generating" }
    : currentVersion
      ? { kind: "generated", versionNumber: currentVersion.versionNumber }
      : { kind: "draft" };
  const announcement = processing
    ? "Generation in progress."
    : failure
      ? "The last generation didn't complete."
      : currentVersion?.versionNumber
        ? `Version ${currentVersion.versionNumber} is current.`
        : "Draft — nothing generated yet.";

  const storyCost = storyOperationCost("story", story.episodeCount);
  // "Try again" applies to the current version, so it isn't offered while an earlier one is shown.
  const retryCost =
    failure && !viewing ? retryCostFor(failure, currentVersion?.content ?? null, story.episodeCount) : null;

  // Scripts the outline on screen doesn't link to (no outline, episodes it no longer has, a read-only version).
  const separateScripts = shown
    ? scriptsOutsideOutline(
        episodes.map((episode) => ({
          episodeNumber: episode.episodeNumber,
          hasScript: episode.currentVersionId !== null,
          processing: episode.processing,
          updatedAt: episode.updatedAt,
        })),
        {
          readable: shown.content !== null,
          outlineTitles: shown.content?.outline
            ? new Map(shown.content.outline.episodes.map((episode) => [episode.number, episode.title]))
            : null,
          editable: !viewing,
        },
      )
    : null;

  return (
    <StoryGenerationProvider
      storyId={story.id}
      baseVersionId={story.currentVersionId}
      balance={balance}
      blockedReason={blockedReason}
      creditPath={creditPath}
      episodeCount={story.episodeCount}
    >
      <div className="space-y-8">
        {/* Same element across refreshes, so a status change is announced. */}
        <p className="sr-only" role="status">
          {announcement}
        </p>

        <PageHeader
          title={story.title}
          description={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <StoryStatusBadge state={state} />
              {project ? (
                <span className="min-w-0 break-words">
                  Project:{" "}
                  <Link
                    href={`/dashboard/projects/${project.id}`}
                    className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    {project.name}
                  </Link>
                </span>
              ) : null}
              <span>
                Updated <time dateTime={story.updatedAt}>{formatDateTime(story.updatedAt)}</time>
              </span>
            </span>
          }
          actions={
            <EditBriefDialog
              storyId={story.id}
              defaults={briefValues(story)}
              projects={projectOptions}
              analyses={analysisOptions}
            />
          }
        />

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem] xl:grid-rows-[auto_1fr]">
          <div className="min-w-0 xl:col-start-2 xl:row-start-1">
            <StoryBriefCard
              story={story}
              project={project ? { id: project.id, name: project.name } : null}
              inspiration={inspiration}
            />
          </div>

          <div className="min-w-0 space-y-6 xl:col-start-1 xl:row-span-2 xl:row-start-1">
            {versionMissing ? (
              <Alert role="status">
                <CircleAlert />
                <AlertDescription>
                  That version isn&apos;t available — it may not have completed. Showing the current version.
                </AlertDescription>
              </Alert>
            ) : null}

            {viewing ? (
              <Alert role="status">
                <Eye />
                <AlertTitle>
                  You&apos;re viewing version {viewing.versionNumber}
                  {currentVersion?.versionNumber ? ` (the current version is ${currentVersion.versionNumber})` : ""}
                </AlertTitle>
                <AlertDescription>
                  <p>It&apos;s read-only. Make it current to keep working from it — that&apos;s free, and nothing is deleted.</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <RestoreVersionButton
                      storyId={story.id}
                      versionId={viewing.id}
                      versionNumber={viewing.versionNumber ?? 0}
                      disabledReason={processing ? RUNNING_REASON : null}
                    />
                    <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                      <Link href={`/dashboard/stories/${story.id}`}>Back to current version</Link>
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {!available && !viewing ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>Story generation isn&apos;t available here</AlertTitle>
                <AlertDescription>
                  No AI provider is configured in this environment, so nothing can be generated. You can still edit
                  your brief and browse versions. Nothing will be charged.
                </AlertDescription>
              </Alert>
            ) : null}

            {processing ? <GenerationProcessing label={generatingLabel(processing, characterNames)} /> : null}
            {failure ? (
              <FailedGeneration
                version={failure}
                characterNames={characterNames}
                hasOutline={Boolean(currentVersion?.content?.outline)}
                episodeCount={story.episodeCount}
                retryCost={retryCost}
              />
            ) : null}

            {shown?.content ? (
              <StoryContentView
                storyId={story.id}
                content={shown.content}
                editable={!viewing}
                episodeCount={story.episodeCount}
                episodeScripts={episodeScripts}
                scriptsListedSeparately={separateScripts?.scripts.length ?? 0}
                meta={
                  <>
                    Version {shown.versionNumber}
                    {viewing ? " (read-only)" : " · current"}
                    {shown.completedAt ? (
                      <>
                        {" · "}
                        <time dateTime={shown.completedAt}>{formatDateTime(shown.completedAt)}</time>
                      </>
                    ) : null}
                  </>
                }
              />
            ) : shown ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>This version can&apos;t be displayed</AlertTitle>
                <AlertDescription>
                  It was saved in a format this version of the app can&apos;t read. Your other versions are unaffected.
                </AlertDescription>
              </Alert>
            ) : processing ? null : (
              <DraftState cost={storyCost} />
            )}

            {referenceCast && media.available ? (
              <CharacterReferences
                storyId={story.id}
                characters={referenceCast}
                media={characterMedia}
                imageProvider={media.imageProvider}
                balance={balance}
                creditPath={creditPath}
              />
            ) : null}

            {separateScripts ? (
              <EpisodeScriptList storyId={story.id} scripts={separateScripts.scripts} reason={separateScripts.reason} />
            ) : null}
          </div>

          <div className="min-w-0 xl:col-start-2 xl:row-start-2">
            <VersionHistory
              storyId={story.id}
              versions={versions}
              currentVersionId={story.currentVersionId}
              shownVersionId={shown?.id ?? null}
              characterNames={characterNames}
            />
          </div>
        </div>
      </div>
    </StoryGenerationProvider>
  );
}

/** Nothing generated yet: the brief is saved, the story is one (paid) step away. */
function DraftState({ cost }: { cost: number }) {
  return (
    <section aria-labelledby="generated-story-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-brand/10 text-brand dark:bg-brand/20">
            <Sparkles className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>
            <h2 id="generated-story-heading" className="text-lg font-semibold">
              Nothing generated yet
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Your brief is saved. Generate the story to get its overview, characters, world and season arc (
            {creditsLabel(cost)}); the episode outline is the next step, and each episode&apos;s script is written from
            its outline row ({creditsLabel(episodeOperationCost("episode"))} each).
          </p>
        </CardHeader>
        <CardContent>
          <GenerateDialog
            operation="story"
            cost={cost}
            title="Generate the story"
            description={storyGenerationDescription({ regenerate: false, hasOutline: false })}
            triggerLabel="Generate story"
            confirmLabel="Generate story"
            directionPlaceholder="e.g. Keep it grounded — no supernatural twists"
            variant="default"
            className="w-full sm:w-auto"
          />
        </CardContent>
      </Card>
    </section>
  );
}
