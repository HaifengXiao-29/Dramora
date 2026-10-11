import { CircleAlert } from "lucide-react";

import { CharacterReferenceCard } from "@/components/media/character-reference-card";
import { creditsLabel, isActiveJob, jobStatusCopy, nameKey, profileForName } from "@/components/media/labels";
import { MediaProcessing } from "@/components/media/media-processing";
import { SimulatedBanner } from "@/components/media/simulated-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_CREDIT_COSTS } from "@/lib/config/credits";
import type { CharacterMedia } from "@/lib/db/media";

/**
 * The story page's "Character references" section (M11 P1.2). The page
 * renders it only when media is available to the user (invite-only, enabled,
 * an image provider) and only for the story's current version — never a
 * teaser or a disabled button for anyone else. One card per character of the
 * current bible; profiles of characters the current bible no longer has are
 * listed read-only, with their images and their newest job's status (a job
 * may still finish for one, e.g. after an earlier version was restored).
 * Polls only while a listed character's image is queued or generating.
 */

export type CharacterReferencesProps = {
  storyId: string;
  /** The characters of the story's CURRENT version's bible (not an earlier version being viewed). */
  characters: readonly { name: string; role: (typeof CHARACTER_ROLES)[number] }[];
  /** Every profile saved for the story, or null when they couldn't be read. */
  media: readonly CharacterMedia[] | null;
  /** Who draws the images (the server's answer): the simulator gets a banner. */
  imageProvider: "gemini" | "simulated";
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** How this user can get more credits (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
};

export function CharacterReferences({ storyId, characters, media, imageProvider, balance, creditPath }: CharacterReferencesProps) {
  const cost = MEDIA_CREDIT_COSTS.IMAGE;
  const cast = characters.map((character) => ({ ...character, media: media ? profileForName(media, character.name) : null }));
  const castKeys = new Set(characters.map((character) => nameKey(character.name)));
  const departed = (media ?? []).filter(
    (entry) => !castKeys.has(entry.profile.nameKey) && !castKeys.has(nameKey(entry.profile.displayName)),
  );
  const polling =
    cast.some((character) => isActiveJob(character.media?.latestJob)) || departed.some((entry) => isActiveJob(entry.latestJob));

  return (
    <section aria-labelledby="character-references-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="character-references-heading" className="text-lg font-semibold">
              Character references
            </h2>
          </CardTitle>
          <CardDescription>
            Describe how each character looks, generate reference images ({creditsLabel(cost)} each) and approve the
            one that fits. Saving a description is free.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {imageProvider === "simulated" ? <SimulatedBanner /> : null}

          {media === null ? (
            <Alert>
              <CircleAlert />
              <AlertTitle>Character references couldn&apos;t be loaded</AlertTitle>
              <AlertDescription>Reload the page to try again. Nothing was changed or charged.</AlertDescription>
            </Alert>
          ) : (
            <>
              {polling ? <MediaProcessing /> : null}

              <div className="@container">
                <ul className="grid gap-4 @3xl:grid-cols-2" aria-label="Characters">
                  {cast.map((character) => (
                    <CharacterReferenceCard
                      key={nameKey(character.name)}
                      storyId={storyId}
                      name={character.name}
                      role={character.role}
                      media={character.media}
                      cost={cost}
                      balance={balance}
                      creditPath={creditPath}
                    />
                  ))}
                </ul>
              </div>

              {departed.length > 0 ? <NotInCurrentStory media={departed} /> : null}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/**
 * Profiles of characters the current bible no longer has: kept, read-only
 * (no approving, generating or cancelling here), back in use if the name
 * returns. Each shows its ready images and its newest job's status, so a
 * generation that finishes or fails for one is never out of sight.
 */
function NotInCurrentStory({ media }: { media: readonly CharacterMedia[] }) {
  return (
    <section aria-labelledby="character-references-departed-heading" className="space-y-3 border-t pt-5">
      <div className="space-y-1">
        <h3 id="character-references-departed-heading" className="text-base font-semibold">
          Not in the current story
        </h3>
        <p className="text-sm text-muted-foreground">
          These characters aren&apos;t in the story&apos;s current version. Their descriptions and images are kept and
          come back into use if a character of the same name returns.
        </p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {media.map(({ profile, references, latestJob }) => {
          const approved = references.find((image) => image.id === profile.approvedAssetId) ?? null;
          const others = references
            .map((image, index) => ({ image, number: references.length - index }))
            .filter(({ image }) => image.id !== approved?.id);
          const status = jobStatusCopy(latestJob);
          const details = [
            { label: "Appearance", value: profile.appearance },
            { label: "Wardrobe", value: profile.wardrobe },
            { label: "Consistent traits", value: profile.consistentTraits },
          ].filter((detail) => detail.value.trim() !== "");
          return (
            <li key={profile.id} className="min-w-0 space-y-3 rounded-lg border p-3">
              <div className="flex min-w-0 gap-3">
                {approved ? (
                  // eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session
                  <img
                    src={`/api/media/assets/${approved.id}`}
                    loading="lazy"
                    alt={`${profile.displayName} — approved reference image`}
                    width={approved.width}
                    height={approved.height}
                    className="aspect-[9/16] h-auto w-16 shrink-0 rounded-md border object-cover"
                  />
                ) : null}
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-medium break-words">{profile.displayName}</h4>
                    {approved ? <Badge variant="outline">Approved reference</Badge> : null}
                  </div>
                  {details.length > 0 ? (
                    <dl className="space-y-1 text-sm">
                      {details.map((detail) => (
                        <div key={detail.label}>
                          <dt className="text-xs font-medium text-muted-foreground">{detail.label}</dt>
                          <dd className="break-words whitespace-pre-line">{detail.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">No description saved.</p>
                  )}
                </div>
              </div>
              {status ? (
                <div className={status.tone === "failed" ? "space-y-0.5 text-sm text-destructive" : "space-y-0.5 text-sm text-muted-foreground"}>
                  <p className="font-medium">{status.title}</p>
                  <p>{status.description}</p>
                </div>
              ) : null}
              {others.length > 0 ? (
                <ul className="flex flex-wrap gap-2" aria-label={`Other reference images of ${profile.displayName}`}>
                  {others.map(({ image, number }) => (
                    <li key={image.id}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session */}
                      <img
                        src={`/api/media/assets/${image.id}`}
                        loading="lazy"
                        alt={`${profile.displayName} — reference image ${number}`}
                        width={image.width}
                        height={image.height}
                        className="aspect-[9/16] h-auto w-12 rounded-md border object-cover"
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
