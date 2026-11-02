import { ArrowLeft, ChevronLeft, ChevronRight, CircleAlert, Eye, Info } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { PageHeader } from "@/components/dashboard/page-header";
import { EmptyScript } from "@/components/episodes/empty-script";
import { EpisodeProcessing } from "@/components/episodes/episode-processing";
import { EpisodeScriptView } from "@/components/episodes/episode-script-view";
import { EpisodeStatusBadge } from "@/components/episodes/episode-status-badge";
import { EpisodeVersionHistory } from "@/components/episodes/episode-version-history";
import { FailedChange } from "@/components/episodes/failed-change";
import { EpisodeGenerationProvider } from "@/components/episodes/generate-episode-dialog";
import { episodePath, episodeVersionLabel, episodeWorkingLabel, type EpisodeState } from "@/components/episodes/labels";
import { OutlineBriefCard } from "@/components/episodes/outline-brief-card";
import { RestoreEpisodeVersionButton } from "@/components/episodes/restore-episode-version-button";
import { failedChangeRetry } from "@/components/episodes/retry";
import { VideoShots } from "@/components/media/video-shots";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { isAIConfigured } from "@/lib/ai/config";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { requireUser } from "@/lib/auth/session";
import { getCreditTopUpPath } from "@/lib/billing/credit-path.server";
import { episodeOperationCost } from "@/lib/config/episodes";
import { getCreditSummary } from "@/lib/db/credits";
import {
  listEpisodeVersions,
  readEpisode,
  readEpisodeVersion,
  type EpisodeSummary,
  type EpisodeVersionSummary,
} from "@/lib/db/episodes";
import {
  listShotLocations,
  listStoryCharacterMedia,
  listVersionShots,
  type CharacterMedia,
  type ShotLocations,
  type ShotMedia,
} from "@/lib/db/media";
import { readStory, readStoryVersion } from "@/lib/db/stories";
import { EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { nearMissNames } from "@/lib/episodes/continuity";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { getEpisodeService } from "@/lib/episodes/service";
import { formatDateTime } from "@/lib/format";
import { creditsLabel } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";
import { getMediaService, type MediaAvailability } from "@/lib/media/service";
import { episodeNumberSchema } from "@/lib/validation/episode";

/**
 * Script changes run as server actions on this page and wait for the model
 * (up to two attempts, see lib/ai/operations.ts), so give them room beyond the
 * platform default. Changes still running past this are settled as interrupted.
 */
export const maxDuration = 300;

/** "1"…"20" only (no "01"), so every episode has one URL. */
function parseEpisodeNumber(value: string): number | null {
  const parsed = episodeNumberSchema.safeParse(value);
  return parsed.success && String(parsed.data) === value ? parsed.data : null;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Lazy recovery: fail and refund this user's interrupted script changes (and
 * retry pending refunds) before reading, so the episode, its history and the
 * balance are accurate. Idempotent; never blocks the page.
 */
async function settleInterrupted(userId: string) {
  try {
    await getEpisodeService().settleUnfinished(userId);
  } catch (error) {
    logger.error("episodes.page_settle_failed", { userId, error });
  }
}

/**
 * Whether media (and video clips) are available to this user (invite-only,
 * media enabled, an image provider; clips: a video provider the user may
 * use). Never throws: anything unexpected is "unavailable", and then the
 * page shows nothing about shots. Only when available, the same lazy
 * recovery as above for media: settle this user's interrupted starts and
 * retry pending refunds before reading.
 */
async function loadMediaAvailability(userId: string): Promise<MediaAvailability> {
  let availability: MediaAvailability;
  try {
    availability = await getMediaService().getAvailability(userId);
  } catch (error) {
    logger.error("media.episode_availability_failed", { userId, error });
    return { available: false, reason: "disabled" };
  }
  if (availability.available) {
    try {
      await getMediaService().settleUnfinished(userId);
    } catch (error) {
      logger.error("media.episode_settle_failed", { userId, error });
    }
  }
  return availability;
}

/** The pinned version's shots with their keyframes, clips and jobs (through RLS), or null when unreadable. */
/** The story's locations and the version's scene mappings for its shots (R-15 phase 4), or null when unreadable. */
async function loadShotLocations(storyId: string, versionId: string): Promise<ShotLocations | null> {
  try {
    return await listShotLocations(storyId, versionId);
  } catch (error) {
    logger.warn("media.detail_shot_locations_failed", { error });
    return null;
  }
}

async function loadShots(versionId: string): Promise<ShotMedia[] | null> {
  try {
    return await listVersionShots(versionId);
  } catch (error) {
    logger.warn("media.episode_shots_failed", { error });
    return null;
  }
}

/** The story's character profiles (names, approved references), or null when unreadable. */
async function loadCharacterMedia(storyId: string): Promise<CharacterMedia[] | null> {
  try {
    return await listStoryCharacterMedia(storyId);
  } catch (error) {
    logger.warn("media.episode_characters_failed", { error });
    return null;
  }
}

/** A generated version's script (another than the one shown: an edit's ancestor), or null when unreadable. */
async function loadVersionScript(episodeId: string, versionId: string): Promise<EpisodeScript | null> {
  try {
    const version = await readEpisodeVersion(episodeId, versionId);
    return version?.status === "completed" ? version.script : null;
  } catch (error) {
    logger.warn("media.episode_pin_script_failed", { error });
    return null;
  }
}

/**
 * Everything the workspace shows: the user's story (RLS), its current outline
 * entry for this episode, and the episode's script and history, and whether
 * media is available to the user. Memoized per request, so generateMetadata
 * and the page share one settle and one set of reads.
 */
const loadWorkspace = cache(async (storyId: string, episodeNumber: number) => {
  const { user } = await requireUser();
  const [, media] = await Promise.all([settleInterrupted(user.id), loadMediaAvailability(user.id)]);

  // Uncached: settling may have just changed things.
  const story = await readStory(storyId);
  if (!story) return null;

  const [storyVersion, episode] = await Promise.all([
    story.currentVersionId ? readStoryVersion(story.id, story.currentVersionId) : null,
    readEpisode(story.id, episodeNumber),
  ]);
  const outline = storyVersion?.content?.outline ?? null;
  const [versions, current] = await Promise.all([
    episode ? listEpisodeVersions(episode.id) : ([] as EpisodeVersionSummary[]),
    episode?.currentVersionId ? readEpisodeVersion(episode.id, episode.currentVersionId) : null,
  ]);

  return {
    media,
    story,
    /** The current bible, for the name check (lib/episodes/continuity.ts); null when unreadable. */
    bible: storyVersion?.content?.bible ?? null,
    outline,
    hasOutline: outline !== null,
    outlineNumbers: outline?.episodes.map((entry) => entry.number) ?? [],
    outlineEpisode: outline?.episodes.find((entry) => entry.number === episodeNumber) ?? null,
    episode,
    versions,
    current: current?.status === "completed" ? current : null,
  };
});

export async function generateMetadata(
  props: PageProps<"/dashboard/stories/[id]/episodes/[number]">,
): Promise<Metadata> {
  const { id, number } = await props.params;
  const copy = getAppI18n(await getRequestLocale()).m.episodes.page;
  const episodeNumber = parseEpisodeNumber(number);
  if (!episodeNumber) return { title: copy.notFoundTitle };
  const workspace = await loadWorkspace(id, episodeNumber).catch(() => null);
  if (!workspace) return { title: copy.notFoundTitle };
  const title = workspace.current?.script?.title ?? workspace.outlineEpisode?.title;
  return {
    title: title ? t(copy.titleWithName, { number: episodeNumber, title }) : t(copy.episode, { number: episodeNumber }),
  };
}

/**
 * The latest attempt was a failed AI change and nothing changed on the
 * episode since (a later version or a restore updates the episode), so the
 * user still needs to know about it. Failed edits were reported in the editor.
 */
function unresolvedFailure(
  episode: EpisodeSummary | null,
  versions: EpisodeVersionSummary[],
): EpisodeVersionSummary | null {
  const latest = versions[0];
  if (!episode || latest?.status !== "failed" || latest.kind === "edit") return null;
  return Date.parse(latest.completedAt ?? latest.updatedAt) >= Date.parse(episode.updatedAt) ? latest : null;
}

/** The generated version an edit's production breakdown comes from (edits copy it from their base). */
function generatedAncestor(
  version: EpisodeVersionSummary,
  versions: EpisodeVersionSummary[],
): EpisodeVersionSummary | null {
  let cursor: EpisodeVersionSummary | undefined = version;
  for (let step = 0; cursor && cursor.kind === "edit" && step < versions.length; step += 1) {
    const baseId: string | null = cursor.baseVersionId;
    cursor = baseId ? versions.find((candidate) => candidate.id === baseId) : undefined;
  }
  return cursor && cursor.kind !== "edit" ? cursor : null;
}

export default async function EpisodePage(props: PageProps<"/dashboard/stories/[id]/episodes/[number]">) {
  const i18n = getAppI18n(await getRequestLocale());
  const copy = i18n.m.episodes.page;
  const { id, number } = await props.params;
  const searchParams = await props.searchParams;
  const episodeNumber = parseEpisodeNumber(number);
  if (!episodeNumber) notFound();

  const workspace = await loadWorkspace(id, episodeNumber);
  if (!workspace) notFound();
  const { media, story, bible, outline, hasOutline, outlineNumbers, outlineEpisode, episode, versions, current } = workspace;

  const processing = versions.find((version) => version.status === "processing") ?? null;
  // Episodes come from the outline; one that left it stays reachable while it has a script.
  if (!outlineEpisode && !current && !processing) notFound();

  const requestedVersionId = firstParam(searchParams.version);
  const wantsEarlierVersion = Boolean(requestedVersionId && requestedVersionId !== episode?.currentVersionId);
  const [credits, creditPath, requestedVersion] = await Promise.all([
    getCreditSummary(),
    // Where "not enough credits" messages send the user (never throws).
    getCreditTopUpPath(),
    wantsEarlierVersion && episode && requestedVersionId ? readEpisodeVersion(episode.id, requestedVersionId) : null,
  ]);

  // An earlier version is shown read-only; anything else falls back to the current one.
  const viewing = requestedVersion?.status === "completed" ? requestedVersion : null;
  const versionMissing = wantsEarlierVersion && !viewing;
  const shown = viewing ?? current;

  const failure = processing ? null : unresolvedFailure(episode, versions);
  const available = isAIConfigured();
  const blockedReason = !available ? copy.unavailableReason : processing ? copy.runningReason : null;
  const rewriteDisabledReason = outlineEpisode
    ? null
    : hasOutline
      ? EPISODE_ERROR_MESSAGES.EPISODE_NOT_FOUND
      : EPISODE_ERROR_MESSAGES.OUTLINE_REQUIRED;
  const balance = credits.status === "ready" ? credits.balance : null;
  const costs = {
    episode: episodeOperationCost("episode"),
    scene: episodeOperationCost("scene"),
    dialogue: episodeOperationCost("dialogue"),
  };

  const title = shown?.script?.title ?? outlineEpisode?.title ?? null;
  const ancestor = shown ? (generatedAncestor(shown, versions) ?? shown) : null;
  const storyChanged = Boolean(
    ancestor?.storyVersionId && story.currentVersionId && ancestor.storyVersionId !== story.currentVersionId,
  );
  const scriptText = shown
    ? (shown.scriptText ?? (shown.script ? renderScreenplay(shown.script, { episodeNumber }) : null))
    : null;

  const state: EpisodeState = processing
    ? { kind: "writing" }
    : current
      ? { kind: "ready", versionNumber: current.versionNumber }
      : { kind: "empty" };
  const announcement = processing
    ? t(copy.announcement.working, { label: episodeWorkingLabel(processing, i18n) })
    : failure
      ? copy.announcement.failed
      : current?.versionNumber
        ? t(copy.announcement.current, { number: current.versionNumber })
        : copy.announcement.none;

  // Video shots: only for a user who may make clips, and for a shown script. They belong to a generated
  // version — the one shown, or an edit's generated ancestor (null when it isn't in the loaded history).
  const video = media.available && media.video.available ? { imageProvider: media.imageProvider, videoProvider: media.video.provider } : null;
  const pinCandidate = shown ? (shown.kind === "edit" ? generatedAncestor(shown, versions) : shown) : null;
  const pin = pinCandidate?.status === "completed" ? pinCandidate : null;
  const showShots = video !== null && shown !== null && episode !== null && scriptText !== null;
  // A name one character away from one the story established: a hint only, never a refusal.
  const nameMismatches = bible && scriptText !== null ? nearMissNames(bible, outline, scriptText) : [];
  const [shotList, characterMedia, pinScript, shotLocations] =
    showShots && pin && episode && shown
      ? await Promise.all([
          loadShots(pin.id),
          loadCharacterMedia(story.id),
          pin.id === shown.id ? shown.script : loadVersionScript(episode.id, pin.id),
          loadShotLocations(story.id, pin.id),
        ])
      : [null, null, null, null];

  const previousNumber = outlineNumbers.includes(episodeNumber - 1) ? episodeNumber - 1 : null;
  const nextNumber = outlineNumbers.includes(episodeNumber + 1) ? episodeNumber + 1 : null;
  const storyHref = `/dashboard/stories/${story.id}`;

  return (
    <EpisodeGenerationProvider
      storyId={story.id}
      episodeNumber={episodeNumber}
      baseVersionId={episode?.currentVersionId ?? null}
      balance={balance}
      creditPath={creditPath}
      blockedReason={blockedReason}
    >
      <div className="space-y-8">
        {/* Same element across refreshes, so a status change is announced. */}
        <p className="sr-only" role="status">
          {announcement}
        </p>

        <div className="space-y-2">
          <Link
            href={storyHref}
            className="-ml-1 inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8"
          >
            <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
            <span className="sr-only">{copy.backToStory} </span>
            <span className="truncate">{story.title}</span>
          </Link>
          <PageHeader
            title={
              <>
                {t(copy.episode, { number: episodeNumber })}
                {title ? <span className="font-normal text-muted-foreground"> — {title}</span> : null}
              </>
            }
            description={
              <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <EpisodeStatusBadge state={state} i18n={i18n} />
                {episode ? (
                  <span>
                    {rich(
                      copy.updated,
                      { time: (text) => <time dateTime={episode.updatedAt}>{text}</time> },
                      { date: formatDateTime(episode.updatedAt, i18n.locale) },
                    )}
                  </span>
                ) : null}
                <span>
                  {balance === null
                    ? copy.balanceUnavailable
                    : rich(
                        copy.balance,
                        { amount: (text) => <span className="font-medium text-foreground tabular-nums">{text}</span> },
                        { amount: creditsLabel(balance, i18n) },
                      )}
                </span>
              </span>
            }
            actions={
              previousNumber || nextNumber ? (
                <nav aria-label={copy.otherEpisodes} className="flex flex-wrap gap-2">
                  {previousNumber ? (
                    <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                      <Link href={episodePath(story.id, previousNumber)}>
                        <ChevronLeft aria-hidden="true" />
                        {t(copy.episode, { number: previousNumber })}
                      </Link>
                    </Button>
                  ) : null}
                  {nextNumber ? (
                    <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                      <Link href={episodePath(story.id, nextNumber)}>
                        {t(copy.episode, { number: nextNumber })}
                        <ChevronRight aria-hidden="true" />
                      </Link>
                    </Button>
                  ) : null}
                </nav>
              ) : null
            }
          />
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem] xl:grid-rows-[auto_1fr]">
          <div className="min-w-0 space-y-6 xl:col-start-1 xl:row-span-2 xl:row-start-1">
            {versionMissing ? (
              <Alert role="status">
                <CircleAlert />
                <AlertDescription>{copy.versionMissing}</AlertDescription>
              </Alert>
            ) : null}

            {viewing ? (
              <Alert role="status">
                <Eye />
                <AlertTitle>
                  {current?.versionNumber
                    ? t(copy.viewing.titleWithCurrent, { number: viewing.versionNumber ?? "", current: current.versionNumber })
                    : t(copy.viewing.title, { number: viewing.versionNumber ?? "" })}
                </AlertTitle>
                <AlertDescription>
                  <p>{copy.viewing.description}</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <RestoreEpisodeVersionButton
                      storyId={story.id}
                      episodeNumber={episodeNumber}
                      versionId={viewing.id}
                      versionNumber={viewing.versionNumber ?? 0}
                      disabledReason={processing ? copy.runningReason : null}
                    />
                    <Button asChild variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                      <Link href={episodePath(story.id, episodeNumber)}>{copy.viewing.backToCurrent}</Link>
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {!available && !viewing ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>{copy.unavailable.title}</AlertTitle>
                <AlertDescription>{copy.unavailable.description}</AlertDescription>
              </Alert>
            ) : null}

            {processing ? <EpisodeProcessing label={episodeWorkingLabel(processing, i18n)} /> : null}
            {failure ? (
              <FailedChange
                version={failure}
                hasScript={Boolean(current)}
                episodeNumber={episodeNumber}
                // Offered only on the current version: a retry changes it, not an earlier one on screen.
                retry={failedChangeRetry({ failure, current, rewriteDisabledReason, viewing: viewing !== null }, i18n)}
                balance={balance}
                creditPath={creditPath}
                blockedReason={blockedReason}
                i18n={i18n}
              />
            ) : null}

            {shown && storyChanged ? (
              <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{copy.storyChanged}</span>
              </p>
            ) : null}

            {shown && scriptText !== null ? (
              <EpisodeScriptView
                storyId={story.id}
                storyTitle={story.title}
                episodeNumber={episodeNumber}
                version={{ id: shown.id, versionNumber: shown.versionNumber, kind: shown.kind }}
                script={shown.script}
                scriptText={scriptText}
                breakdownFromVersion={shown.kind === "edit" && ancestor !== shown ? (ancestor?.versionNumber ?? null) : null}
                mode={viewing ? "viewing" : "current"}
                meta={
                  <>
                    {t(viewing ? copy.meta.viewing : copy.meta.current, {
                      number: shown.versionNumber ?? "",
                      change: episodeVersionLabel(shown, i18n),
                    })}
                    {shown.completedAt ? (
                      <>
                        {" · "}
                        <time dateTime={shown.completedAt}>{formatDateTime(shown.completedAt, i18n.locale)}</time>
                      </>
                    ) : null}
                  </>
                }
                balance={balance}
                creditPath={creditPath}
                costs={costs}
                blockedReason={blockedReason}
                rewriteDisabledReason={rewriteDisabledReason}
                changeRunning={processing !== null}
              />
            ) : shown ? (
              <Alert>
                <CircleAlert />
                <AlertTitle>{copy.unreadable.title}</AlertTitle>
                <AlertDescription>{copy.unreadable.description}</AlertDescription>
              </Alert>
            ) : processing ? null : (
              <EmptyScript
                episodeNumber={episodeNumber}
                cost={costs.episode}
                balance={balance}
                creditPath={creditPath}
                blockedReason={blockedReason ?? rewriteDisabledReason}
                i18n={i18n}
              />
            )}

            {showShots && video && shown ? (
              <VideoShots
                storyId={story.id}
                shown={{ id: shown.id, versionNumber: shown.versionNumber, kind: shown.kind }}
                pin={pin ? { id: pin.id, versionNumber: pin.versionNumber } : null}
                script={pinScript}
                shots={shotList}
                characterMedia={characterMedia}
                imageProvider={video.imageProvider}
                videoProvider={video.videoProvider}
                balance={balance}
                creditPath={creditPath}
                i18n={i18n}
                locations={shotLocations}
              />
            ) : null}

            {/* Last in the column: a slot added above would shift the shot form's generated ids. */}
            {nameMismatches.length > 0 ? (
              <Alert role="status">
                <CircleAlert />
                <AlertTitle>{copy.nameCheck.title}</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-1 pl-5">
                    {nameMismatches.map((mismatch) => (
                      <li key={mismatch.written}>{t(copy.nameCheck.item, { written: mismatch.written, known: mismatch.known })}</li>
                    ))}
                  </ul>
                  <p className="mt-2">{copy.nameCheck.hint}</p>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>

          <div className="min-w-0 xl:col-start-2 xl:row-start-1">
            <OutlineBriefCard storyId={story.id} episodeNumber={episodeNumber} episode={outlineEpisode} i18n={i18n} />
          </div>

          <div className="min-w-0 xl:col-start-2 xl:row-start-2">
            <EpisodeVersionHistory
              storyId={story.id}
              episodeNumber={episodeNumber}
              versions={versions}
              currentVersionId={episode?.currentVersionId ?? null}
              shownVersionId={shown?.id ?? null}
              i18n={i18n}
            />
          </div>
        </div>
      </div>
    </EpisodeGenerationProvider>
  );
}
