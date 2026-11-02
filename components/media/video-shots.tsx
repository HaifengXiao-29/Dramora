import { CircleAlert, Info } from "lucide-react";

import { AddShotForm } from "@/components/media/add-shot-form";
import { ShotCard, type ShotCardCharacter } from "@/components/media/shot-card";
import {
  KEYFRAME_COST,
  SHOTS_FOCUS,
  clipPriceSummary,
  creditsLabel,
  isActiveJob,
  sceneLabel,
  sceneNumberLabel,
  shotScenes,
  shotTitle,
  type VideoProviderKind,
} from "@/components/media/shot-labels";
import { ShotsProcessing } from "@/components/media/shots-processing";
import { SimulatedBanner, type SimulatedMedia } from "@/components/media/simulated-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMedia, ShotLocations, ShotMedia } from "@/lib/db/media";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * The episode page's "Video shots" section (M11 P1.3). The page renders it
 * only when media AND video clips are available to the user (invite-only,
 * enabled, an image and a video provider the user may use) — never a teaser
 * or a disabled button for anyone else — and only for a version with a
 * script. Shots belong to an exact, generated script version: the one shown,
 * or for a text edit the generated version it came from (`pin`); without
 * one in the loaded history the section only explains why there are no
 * shots. Each shot goes keyframe → approved keyframe → clip → selected take;
 * the section polls (and asks the worker to run) only while one of its jobs
 * is queued or generating. A server component: its copy (and the scene
 * labels, shot titles and character reasons it hands the client cards)
 * comes from `i18n`, the page's language.
 */

export type VideoShotsProps = {
  storyId: string;
  /** The version the page shows. */
  shown: { id: string; versionNumber: number | null; kind: string };
  /** The version the shots belong to (shown, or an edit's generated ancestor), or null when none is loaded. */
  pin: { id: string; versionNumber: number | null } | null;
  /** The pinned version's script (its scenes), or null when it can't be read. */
  script: EpisodeScript | null;
  /** The pinned version's shots, or null when they couldn't be read. */
  shots: readonly ShotMedia[] | null;
  /** The story's character profiles (names and approved references), or null when they couldn't be read. */
  characterMedia: readonly CharacterMedia[] | null;
  /** Who makes images and clips (the server's answer): a simulator gets a banner. */
  imageProvider: "gemini" | "simulated";
  videoProvider: VideoProviderKind;
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** How this user can get more credits (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
  /**
   * The story's locations and the pinned version's scene mappings (R-15 phase 4), or null when they couldn't be
   * read. Shots get a location field only when the story has locations.
   */
  locations?: ShotLocations | null;
};

function simulated(imageProvider: VideoShotsProps["imageProvider"], videoProvider: VideoProviderKind): SimulatedMedia | null {
  if (imageProvider === "simulated" && videoProvider === "simulated") return "images-and-clips";
  if (imageProvider === "simulated") return "images";
  if (videoProvider === "simulated") return "clips";
  return null;
}

export function VideoShots({
  storyId,
  shown,
  pin,
  script,
  shots,
  characterMedia,
  imageProvider,
  videoProvider,
  balance,
  creditPath,
  i18n = EN_APP,
  locations,
}: VideoShotsProps) {
  const m = i18n.m.media;
  const banner = simulated(imageProvider, videoProvider);
  const storyHref = `/dashboard/stories/${storyId}`;
  const scenes = script ? shotScenes(script, characterMedia, i18n) : null;
  const byId = new Map((characterMedia ?? []).map((entry) => [entry.profile.id, entry.profile]));
  const charactersOf = (entry: ShotMedia): ShotCardCharacter[] =>
    entry.characterIds.map((id) => {
      const profile = byId.get(id);
      return {
        id,
        name: profile?.displayName ?? m.shots.unknownCharacter,
        approved: characterMedia === null || !profile ? null : profile.approvedAssetId !== null,
      };
    });

  const list = shots ?? [];
  const keyframeRunning = list.some((entry) => isActiveJob(entry.keyframeJob));
  const clipRunning = list.some((entry) => isActiveJob(entry.clipJob));
  // Shots grouped by scene, in scene order (each scene's shots by position, as read).
  const groups = [...new Set(list.map((entry) => entry.shot.sceneNumber))]
    .sort((a, b) => a - b)
    .map((number) => {
      const scene = script?.scenes.find((candidate) => candidate.number === number);
      return {
        number,
        label: scene ? sceneLabel(scene, i18n) : sceneNumberLabel(number, i18n),
        shots: list.filter((entry) => entry.shot.sceneNumber === number),
      };
    });
  const remaining = Math.max(0, MEDIA_LIMITS.shotsPerVersion - list.length);
  // Locations only when the story has some (a select of "No location" alone would be noise).
  const shotLocations = locations && locations.locations.length > 0 ? locations : undefined;
  const fromEdit = pin !== null && pin.id !== shown.id;

  return (
    <section aria-labelledby="video-shots-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            {/* Where focus goes after a removal when nothing nearer is left (shotRemovalFocusOrder). */}
            <h2 id="video-shots-heading" className="text-lg font-semibold outline-none" tabIndex={-1} data-shots-focus={SHOTS_FOCUS.section}>
              {m.shots.title}
            </h2>
          </CardTitle>
          <CardDescription>
            {t(m.shots.description, { keyframe: creditsLabel(KEYFRAME_COST, i18n), clipPrices: clipPriceSummary(i18n) })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {banner ? <SimulatedBanner media={banner} i18n={i18n} /> : null}

          {pin === null ? (
            <Alert role="status">
              <Info />
              <AlertTitle>{m.shots.noPin.title}</AlertTitle>
              <AlertDescription>{m.shots.noPin.body}</AlertDescription>
            </Alert>
          ) : (
            <>
              {fromEdit ? (
                <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{t(m.shots.fromEdit, { version: pin.versionNumber ?? "?" })}</span>
                </p>
              ) : null}

              {shots === null ? (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>{m.shots.unreadableTitle}</AlertTitle>
                  <AlertDescription>{m.shared.reloadUnchanged}</AlertDescription>
                </Alert>
              ) : (
                <>
                  {keyframeRunning || clipRunning ? <ShotsProcessing clip={clipRunning} /> : null}

                  {characterMedia === null ? (
                    <Alert>
                      <CircleAlert />
                      <AlertTitle>{m.shots.charactersUnreadable.title}</AlertTitle>
                      <AlertDescription>{m.shots.charactersUnreadable.body}</AlertDescription>
                    </Alert>
                  ) : null}

                  {groups.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{m.shots.empty}</p>
                  ) : (
                    <div className="space-y-6">
                      {groups.map((group) => (
                        <section key={group.number} aria-labelledby={`shots-scene-${group.number}-heading`} className="space-y-3">
                          <h3 id={`shots-scene-${group.number}-heading`} className="text-base font-semibold">
                            {group.label}
                          </h3>
                          <ul className="space-y-4" aria-label={t(m.shots.sceneShots, { scene: group.label })}>
                            {group.shots.map((entry, index) => (
                              <ShotCard
                                key={entry.shot.id}
                                entry={entry}
                                title={shotTitle(index + 1, i18n)}
                                sceneLabel={group.label}
                                characters={charactersOf(entry)}
                                balance={balance}
                                creditPath={creditPath}
                                videoProvider={videoProvider}
                                storyHref={storyHref}
                                neighbours={{
                                  next: group.shots[index + 1]?.shot.id ?? null,
                                  previous: group.shots[index - 1]?.shot.id ?? null,
                                }}
                                locations={shotLocations?.locations}
                              />
                            ))}
                          </ul>
                        </section>
                      ))}
                    </div>
                  )}

                  {scenes === null ? (
                    <Alert>
                      <CircleAlert />
                      <AlertTitle>{m.shots.scenesUnreadable.title}</AlertTitle>
                      <AlertDescription>{m.shots.scenesUnreadable.body}</AlertDescription>
                    </Alert>
                  ) : remaining === 0 ? (
                    <p className="text-sm text-muted-foreground">{t(m.shots.limit, { limit: MEDIA_LIMITS.shotsPerVersion })}</p>
                  ) : (
                    // Keyed by the version: another version (a ?version= link, a new current one) starts a fresh draft
                    // from its own scenes instead of keeping the previous version's scene and prompt.
                    <AddShotForm key={pin.id} episodeVersionId={pin.id} scenes={scenes} remaining={remaining} locations={shotLocations} />
                  )}
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
