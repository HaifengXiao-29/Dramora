import { CircleAlert, Info } from "lucide-react";

import { AddShotForm } from "@/components/media/add-shot-form";
import { ShotCard, type ShotCardCharacter } from "@/components/media/shot-card";
import {
  CLIP_PRICE_SUMMARY,
  KEYFRAME_COST,
  SHOTS_FOCUS,
  creditsLabel,
  isActiveJob,
  sceneLabel,
  shotScenes,
  type VideoProviderKind,
} from "@/components/media/shot-labels";
import { ShotsProcessing } from "@/components/media/shots-processing";
import { SimulatedBanner, type SimulatedMedia } from "@/components/media/simulated-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMedia, ShotMedia } from "@/lib/db/media";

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
 * is queued or generating.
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
}: VideoShotsProps) {
  const banner = simulated(imageProvider, videoProvider);
  const storyHref = `/dashboard/stories/${storyId}`;
  const scenes = script ? shotScenes(script, characterMedia) : null;
  const byId = new Map((characterMedia ?? []).map((entry) => [entry.profile.id, entry.profile]));
  const charactersOf = (entry: ShotMedia): ShotCardCharacter[] =>
    entry.characterIds.map((id) => {
      const profile = byId.get(id);
      return {
        id,
        name: profile?.displayName ?? "A character",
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
      return { number, label: scene ? sceneLabel(scene) : `Scene ${number}`, shots: list.filter((entry) => entry.shot.sceneNumber === number) };
    });
  const remaining = Math.max(0, MEDIA_LIMITS.shotsPerVersion - list.length);
  const fromEdit = pin !== null && pin.id !== shown.id;

  return (
    <section aria-labelledby="video-shots-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            {/* Where focus goes after a removal when nothing nearer is left (shotRemovalFocusOrder). */}
            <h2 id="video-shots-heading" className="text-lg font-semibold outline-none" tabIndex={-1} data-shots-focus={SHOTS_FOCUS.section}>
              Video shots
            </h2>
          </CardTitle>
          <CardDescription>
            Turn this script&apos;s scenes into vertical clips: add a shot (free), generate its keyframe (
            {creditsLabel(KEYFRAME_COST)}), approve the one you like, then generate a clip that starts from it ({CLIP_PRICE_SUMMARY}).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {banner ? <SimulatedBanner media={banner} /> : null}

          {pin === null ? (
            <Alert role="status">
              <Info />
              <AlertTitle>Shots need a generated script version</AlertTitle>
              <AlertDescription>
                Shots belong to a version the Episode Generator wrote. This version is a text edit, and the generated version it was
                edited from isn&apos;t among this episode&apos;s recent versions, so it has no shots here. Open or regenerate a
                generated version to add shots.
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {fromEdit ? (
                <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    You&apos;re looking at a text edit. Its shots belong to version {pin.versionNumber ?? "?"}, the generated version
                    it was edited from: text edits don&apos;t change the scenes.
                  </span>
                </p>
              ) : null}

              {shots === null ? (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>Shots couldn&apos;t be loaded</AlertTitle>
                  <AlertDescription>Reload the page to try again. Nothing was changed or charged.</AlertDescription>
                </Alert>
              ) : (
                <>
                  {keyframeRunning || clipRunning ? <ShotsProcessing clip={clipRunning} /> : null}

                  {characterMedia === null ? (
                    <Alert>
                      <CircleAlert />
                      <AlertTitle>Characters couldn&apos;t be loaded</AlertTitle>
                      <AlertDescription>
                        New shots can&apos;t use character references until they load. Reload the page to try again.
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {groups.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No shots yet. Add the first one below.</p>
                  ) : (
                    <div className="space-y-6">
                      {groups.map((group) => (
                        <section key={group.number} aria-labelledby={`shots-scene-${group.number}-heading`} className="space-y-3">
                          <h3 id={`shots-scene-${group.number}-heading`} className="text-base font-semibold">
                            {group.label}
                          </h3>
                          <ul className="space-y-4" aria-label={`Shots of ${group.label}`}>
                            {group.shots.map((entry, index) => (
                              <ShotCard
                                key={entry.shot.id}
                                entry={entry}
                                title={`Shot ${index + 1}`}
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
                      <AlertTitle>This version&apos;s scenes can&apos;t be read</AlertTitle>
                      <AlertDescription>New shots can&apos;t be added to it. Your other versions are unaffected.</AlertDescription>
                    </Alert>
                  ) : remaining === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      This script version has reached its limit of {MEDIA_LIMITS.shotsPerVersion} shots.
                    </p>
                  ) : (
                    // Keyed by the version: another version (a ?version= link, a new current one) starts a fresh draft
                    // from its own scenes instead of keeping the previous version's scene and prompt.
                    <AddShotForm key={pin.id} episodeVersionId={pin.id} scenes={scenes} remaining={remaining} />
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
