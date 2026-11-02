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
import { generatingLabel, storyGenerationDescription, type StoryState } from "@/components/stories/labels";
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
import { lookNameKey } from "@/lib/ai/schemas/visual-bible";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { VISUAL_BIBLE_CREDIT_COSTS } from "@/lib/config/credits";
import { episodeOperationCost } from "@/lib/config/episodes";
import { storyOperationCost } from "@/lib/config/stories";
import { getAnalysis, listAnalyses } from "@/lib/db/analyses";
import { getCreditSummary } from "@/lib/db/credits";
import { listStoryEpisodes, type EpisodeSummary } from "@/lib/db/episodes";
import { listStoryCharacterMedia, listStoryLocationMedia, type CharacterMedia, type LocationMedia } from "@/lib/db/media";
import { getProjects } from "@/lib/db/projects";
import {
  getStory,
  listStoryVersions,
  readStory,
  readStoryVersion,
  type StoryDetail,
  type StoryVersionSummary,
} from "@/lib/db/stories";
import { getStoryLocations, getStoryLookDrafts } from "@/lib/db/visual-bible";
import { formatDateTime } from "@/lib/format";
import { creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";
import { getMediaService, type MediaAvailability } from "@/lib/media/service";
import { getStoryService } from "@/lib/stories/service";
import { storyIdSchema } from "@/lib/validation/story";
import { bibleMinors } from "@/lib/visual-bible/minors";
import { getVisualBibleService } from "@/lib/visual-bible/service";
import type { StoryLocations, StoryLookDrafts } from "@/lib/visual-bible/types";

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
  if (story) return { title: story.title };
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.stories.storyPage.notFoundTitle };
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
 * available, the same lazy recovery as above for media and for the drafted
 * looks (R-15; their runs are gated like media): settle this user's
 * interrupted starts and runs and retry pending refunds before reading — an
 * interrupted draft then shows as failed and refunded instead of vanishing.
 * Next to them, the free location carry-over (R-15 phase 2, S-10): a newer
 * script that keeps a scene's place and time keeps its location, before the
 * page reads the locations. Idempotent, never in the way of the page.
 */
async function loadMediaAvailability(userId: string, storyId: string): Promise<MediaAvailability> {
  let availability: MediaAvailability;
  try {
    availability = await getMediaService().getAvailability(userId);
  } catch (error) {
    logger.error("media.detail_availability_failed", { userId, error });
    return { available: false, reason: "disabled" };
  }
  if (availability.available) {
    await Promise.all([
      // Inside then(): a service that throws while being created is caught too.
      Promise.resolve()
        .then(() => getMediaService().settleUnfinished(userId))
        .catch((error: unknown) => logger.error("media.detail_settle_failed", { userId, error })),
      Promise.resolve()
        .then(() => getVisualBibleService().settleUnfinished(userId))
        .catch((error: unknown) => logger.error("visual_bible.detail_settle_failed", { userId, error })),
      // Only for a well-formed story id (anything else 404s below); the service checks ownership itself.
      storyIdSchema.safeParse(storyId).success
        ? Promise.resolve()
            .then(() => getVisualBibleService().carryLocationScenes(userId, storyId))
            .catch((error: unknown) => logger.error("visual_bible.carry_failed", { userId, storyId, error }))
        : null,
    ]);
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

/**
 * The reference images of the story's locations (R-15 phase 3; through RLS),
 * by location id, or null when unreadable — each card then says so.
 */
async function loadLocationMedia(storyId: string): Promise<Record<string, LocationMedia> | null> {
  try {
    return Object.fromEntries(await listStoryLocationMedia(storyId));
  } catch (error) {
    logger.warn("media.detail_location_references_failed", { error });
    return null;
  }
}

/**
 * The looks drafted with AI for the story's cast (R-15; the user's own runs,
 * through RLS), or null when unreadable — the section then says so and
 * offers no drafting.
 */
async function loadLookDrafts(
  storyId: string,
  currentVersionId: string | null,
  minors: ReadonlyMap<string, string>,
): Promise<StoryLookDrafts | null> {
  try {
    return await getStoryLookDrafts(storyId, currentVersionId, minors);
  } catch (error) {
    logger.warn("visual_bible.detail_drafts_failed", { error });
    return null;
  }
}

/**
 * The story's locations and their scenes (R-15 phase 2; the user's own rows,
 * through RLS), for the episodes of the current version's outline, or null
 * when unreadable — the Locations subsection then says so and offers
 * nothing.
 */
async function loadLocations(storyId: string, outlineEpisodeNumbers: readonly number[]): Promise<StoryLocations | null> {
  try {
    return await getStoryLocations(storyId, outlineEpisodeNumbers);
  } catch (error) {
    logger.warn("visual_bible.detail_locations_failed", { error });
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

export default async function StoryPage(props: PageProps<"/dashboard/stories/[id]">) {
  const { user } = await requireUser();
  const { id } = await props.params;
  const searchParams = await props.searchParams;
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.stories.storyPage;

  const [, media] = await Promise.all([settleInterrupted(user.id), loadMediaAvailability(user.id, id)]);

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
  // The cast's drafted looks (R-15) and the story's locations (phase 2) go with its references: same gate, same version.
  const outlineEpisodeNumbers = currentVersion?.content?.outline?.episodes.map((episode) => episode.number) ?? [];
  const [characterMedia, lookDrafts, storyLocations, locationMedia] = referenceCast
    ? await Promise.all([
        loadCharacterMedia(story.id),
        // The characters the current bible makes minors (lib/visual-bible/minors.ts): no suggestion is ever shown for them.
        loadLookDrafts(story.id, story.currentVersionId, currentVersion?.content ? bibleMinors(currentVersion.content.bible, lookNameKey) : new Map()),
        loadLocations(story.id, outlineEpisodeNumbers),
        // The locations' reference images (phase 3): the same gate.
        loadLocationMedia(story.id),
      ])
    : [null, null, null, null];

  const processing = versions.find((version) => version.status === "processing") ?? null;
  const failure = processing ? null : unresolvedFailure(story, versions);
  const available = isAIConfigured();
  const blockedReason = !available ? m.unavailableReason : processing ? m.runningReason : null;
  const balance = credits.status === "ready" ? credits.balance : null;
  const looksCopy = i18n.m.media.looks.gate;
  const lookBlockedReason = !available ? looksCopy.aiUnavailable : processing ? looksCopy.storyRunning : null;
  const locationsCopy = i18n.m.media.locations.gate;
  const locationBlockedReason = !available ? locationsCopy.aiUnavailable : processing ? locationsCopy.storyRunning : null;

  const project = story.projectId ? (projects.find((p) => p.id === story.projectId) ?? null) : null;
  const projectOptions = withCurrentOption(
    projects.map((p) => ({ id: p.id, label: p.name })),
    story.projectId,
    i18n.m.stories.brief.currentProject,
  );
  const analysisOptions = withCurrentOption(
    recentAnalyses.map((analysis) => ({ id: analysis.id, label: analysis.title })),
    story.sourceAnalysisId,
    inspiration?.title ?? i18n.m.stories.brief.currentInspiration,
  );

  const state: StoryState = processing
    ? { kind: "generating" }
    : currentVersion
      ? { kind: "generated", versionNumber: currentVersion.versionNumber }
      : { kind: "draft" };
  const announcement = processing
    ? m.announcement.processing
    : failure
      ? m.announcement.failed
      : currentVersion?.versionNumber
        ? t(m.announcement.current, { number: currentVersion.versionNumber })
        : m.announcement.draft;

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
              <StoryStatusBadge state={state} i18n={i18n} />
              {project ? (
                <span className="min-w-0 break-words">
                  {rich(m.project, {
                    link: () => (
                      <Link
                        href={`/dashboard/projects/${project.id}`}
                        className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        {project.name}
                      </Link>
                    ),
                  })}
                </span>
              ) : null}
              <span>
                {rich(
                  m.updated,
                  { time: (date) => <time dateTime={story.updatedAt}>{date}</time> },
                  { date: formatDateTime(story.updatedAt, i18n.locale) },
                )}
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
              i18n={i18n}
            />
          </div>

          <div className="min-w-0 space-y-6 xl:col-start-1 xl:row-span-2 xl:row-start-1">
            {versionMissing ? (
              <Alert role="status">
                <CircleAlert />
                <AlertDescription>{m.versionMissing}</AlertDescription>
              </Alert>
            ) : null}

            {viewing ? (
              <Alert role="status">
                <Eye />
                <AlertTitle>
                  {currentVersion?.versionNumber
                    ? t(m.viewingWithCurrent, { number: viewing.versionNumber ?? "", current: currentVersion.versionNumber })
                    : t(m.viewing, { number: viewing.versionNumber ?? "" })}
                </AlertTitle>
                <AlertDescription>
                  <p>{m.viewingBody}</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <RestoreVersionButton
                      storyId={story.id}
                      versionId={viewing.id}
                      versionNumber={viewing.versionNumber ?? 0}
                      disabledReason={processing ? m.runningReason : null}
                    />
                    <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                      <Link href={`/dashboard/stories/${story.id}`}>{m.backToCurrent}</Link>
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {!available && !viewing ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>{m.unavailableTitle}</AlertTitle>
                <AlertDescription>{m.unavailableBody}</AlertDescription>
              </Alert>
            ) : null}

            {processing ? <GenerationProcessing label={generatingLabel(processing, characterNames, i18n)} /> : null}
            {failure ? (
              <FailedGeneration
                version={failure}
                characterNames={characterNames}
                hasOutline={Boolean(currentVersion?.content?.outline)}
                episodeCount={story.episodeCount}
                retryCost={retryCost}
                i18n={i18n}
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
                i18n={i18n}
                meta={
                  <>
                    {t(viewing ? m.metaReadOnly : m.metaCurrent, { number: shown.versionNumber ?? "" })}
                    {shown.completedAt ? (
                      <>
                        {" · "}
                        <time dateTime={shown.completedAt}>{formatDateTime(shown.completedAt, i18n.locale)}</time>
                      </>
                    ) : null}
                  </>
                }
              />
            ) : shown ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>{m.unreadableTitle}</AlertTitle>
                <AlertDescription>{m.unreadableBody}</AlertDescription>
              </Alert>
            ) : processing ? null : (
              <DraftState cost={storyCost} i18n={i18n} />
            )}

            {referenceCast && media.available ? (
              <CharacterReferences
                storyId={story.id}
                characters={referenceCast}
                media={characterMedia}
                imageProvider={media.imageProvider}
                balance={balance}
                creditPath={creditPath}
                i18n={i18n}
                looks={
                  story.currentVersionId
                    ? {
                        drafts: lookDrafts,
                        baseStoryVersionId: story.currentVersionId,
                        costs: {
                          cast: VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS,
                          character: VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK,
                        },
                        blockedReason: lookBlockedReason,
                      }
                    : undefined
                }
                locations={
                  story.currentVersionId
                    ? {
                        data: storyLocations,
                        baseStoryVersionId: story.currentVersionId,
                        cost: VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS,
                        blockedReason: locationBlockedReason,
                        images: locationMedia,
                      }
                    : undefined
                }
              />
            ) : null}

            {separateScripts ? (
              <EpisodeScriptList
                storyId={story.id}
                scripts={separateScripts.scripts}
                reason={separateScripts.reason}
                i18n={i18n}
              />
            ) : null}
          </div>

          <div className="min-w-0 xl:col-start-2 xl:row-start-2">
            <VersionHistory
              storyId={story.id}
              versions={versions}
              currentVersionId={story.currentVersionId}
              shownVersionId={shown?.id ?? null}
              characterNames={characterNames}
              i18n={i18n}
            />
          </div>
        </div>
      </div>
    </StoryGenerationProvider>
  );
}

/** Nothing generated yet: the brief is saved, the story is one (paid) step away. */
function DraftState({ cost, i18n }: { cost: number; i18n: AppI18n }) {
  const m = i18n.m.stories.storyPage;
  const { actions, directionPlaceholders } = i18n.m.stories;
  return (
    <section aria-labelledby="generated-story-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-brand/10 text-brand dark:bg-brand/20">
            <Sparkles className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>
            <h2 id="generated-story-heading" className="text-lg font-semibold">
              {m.draftTitle}
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t(m.draftBody, {
              cost: creditsLabel(cost, i18n),
              scriptCost: creditsLabel(episodeOperationCost("episode"), i18n),
            })}
          </p>
        </CardHeader>
        <CardContent>
          <GenerateDialog
            operation="story"
            cost={cost}
            title={m.generateTitle}
            description={storyGenerationDescription({ regenerate: false, hasOutline: false }, i18n)}
            triggerLabel={actions.generateStory}
            confirmLabel={actions.generateStory}
            directionPlaceholder={directionPlaceholders.storyGenerate}
            variant="default"
            className="w-full sm:w-auto"
          />
        </CardContent>
      </Card>
    </section>
  );
}
