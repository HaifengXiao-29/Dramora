import { CircleAlert } from "lucide-react";

import { CharacterReferenceCard } from "@/components/media/character-reference-card";
import { creditsLabel, isActiveJob, jobStatusCopy, nameKey, profileForName } from "@/components/media/labels";
import { ExtractionCastNotice, LocationRunProvider, LookRunWithLocations } from "@/components/media/location-run";
import { LocationSection } from "@/components/media/location-section";
import { cardLookFor, lookProcessingTitle, sectionLookFailure } from "@/components/media/look-labels";
import { LookRunProvider, type LookCosts } from "@/components/media/look-run";
import { LookSectionBar } from "@/components/media/look-section";
import { MediaProcessing } from "@/components/media/media-processing";
import { SimulatedBanner } from "@/components/media/simulated-banner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_CREDIT_COSTS } from "@/lib/config/credits";
import type { CharacterMedia, LocationMedia } from "@/lib/db/media";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import type { StoryLocations, StoryLookDrafts } from "@/lib/visual-bible/types";

/**
 * The story page's "Characters & locations" section (M11 P1.2; review item
 * R-15). The page renders it only when media is available to the user
 * (invite-only, enabled, an image provider) and only for the story's current
 * version — never a teaser or a disabled button for anyone else.
 *
 * Its "Characters" subsection holds the character references: one card per
 * character of the current bible; profiles of characters the current bible
 * no longer has are listed read-only, with their images and their newest
 * job's status (a job may still finish for one, e.g. after an earlier
 * version was restored). Polls only while a listed character's image is
 * queued or generating. A server component: its copy comes from `i18n` (the
 * page's language); the client cards read the same strings from
 * AppMessagesProvider.
 *
 * AI looks (review item R-15, phase 1): when the page passes `looks`, the
 * Characters subsection also offers drafting every character's look (and
 * each card one character's), shows each card's latest suggestion and what
 * is running or failed. Drafts are suggestions — a profile changes only
 * through its own Save. Without `looks` it renders as it did before.
 *
 * Locations (review item R-15, phase 2): when the page passes `locations`,
 * a "Locations" subsection follows (location-section.tsx), and one provider
 * (LocationRunProvider) lets the extraction, the location changes and the
 * cast's drafts know about each other — one visual-bible run per story at a
 * time, and a tab's server actions run one at a time. With `locations.images`
 * (phase 3) each location card also has reference images, and the section
 * polls while one of them is queued or generating too.
 */

/** What the story page knows about drafting looks with AI (R-15). */
export type CharacterLooksProps = {
  /** The story's drafted looks (lib/db/visual-bible.ts), or null when they couldn't be read. */
  drafts: StoryLookDrafts | null;
  /** The story version the page shows as current (sent with every draft; the server refuses a stale page). */
  baseStoryVersionId: string;
  /** The server's costs (display only — the server charges). */
  costs: LookCosts;
  /** Why no draft can start (no AI provider, a story generation running), or null. */
  blockedReason: string | null;
};

/** What the story page knows about the story's locations (R-15 phase 2). */
export type CharacterLocationsProps = {
  /** The story's locations with their scenes (lib/db/visual-bible.ts getStoryLocations), or null when they couldn't be read. */
  data: StoryLocations | null;
  /** The story version the page shows as current (sent with an extraction; the server refuses a stale page). */
  baseStoryVersionId: string;
  /** The server's cost of an extraction (display only — the server charges). */
  cost: number;
  /** Why no extraction can start (no AI provider, a story generation running), or null. */
  blockedReason: string | null;
  /**
   * The locations' reference images (R-15 phase 3; lib/db/media.ts listStoryLocationMedia), by location id, or
   * null when they couldn't be read. Absent: the cards show none.
   */
  images?: Readonly<Record<string, LocationMedia>> | null;
};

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
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
  /** AI-drafted looks (the story page; R-15). */
  looks?: CharacterLooksProps;
  /** The story's locations (the story page; R-15 phase 2): the section's second subsection. */
  locations?: CharacterLocationsProps;
};

export function CharacterReferences({
  storyId,
  characters,
  media,
  imageProvider,
  balance,
  creditPath,
  i18n = EN_APP,
  looks,
  locations,
}: CharacterReferencesProps) {
  const m = i18n.m.media;
  const cost = MEDIA_CREDIT_COSTS.IMAGE;
  const cast = characters.map((character) => ({ ...character, media: media ? profileForName(media, character.name) : null }));
  const castKeys = new Set(characters.map((character) => nameKey(character.name)));
  const departed = (media ?? []).filter(
    (entry) => !castKeys.has(entry.profile.nameKey) && !castKeys.has(nameKey(entry.profile.displayName)),
  );
  const locationImages = locations?.images ?? null;
  const polling =
    cast.some((character) => isActiveJob(character.media?.latestJob)) ||
    departed.some((entry) => isActiveJob(entry.latestJob)) ||
    Object.values(locationImages ?? {}).some((entry) => isActiveJob(entry.latestJob));
  const drafts = looks?.drafts ?? null;
  const names = characters.map((character) => character.name);
  // The cast's own drafts only: a location extraction is the Locations subsection's to show.
  const lookRun = drafts?.processing && drafts.processing.kind !== "locations" ? drafts.processing : null;
  const lookFailure = drafts ? sectionLookFailure(drafts, names) : null;
  const locationData = locations?.data ?? null;
  // One visual-bible run per story: a location extraction in progress blocks the cast's drafts too.
  const locationsProcessing = locationData?.processing?.kind === "locations";

  // One element, so each branch below keeps the tree shape (and React's ids) it had before looks existed.
  const castList = (
    <div className="@container">
      <ul className="grid gap-4 @3xl:grid-cols-2" aria-label={m.shared.characters}>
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
            look={drafts ? cardLookFor(drafts, character.name) : undefined}
          />
        ))}
      </ul>
    </div>
  );

  // The Characters subsection's content: Phase 1's, unchanged.
  const castContent =
    media === null ? (
      <Alert>
        <CircleAlert />
        <AlertTitle>{m.references.unreadableTitle}</AlertTitle>
        <AlertDescription>{m.shared.reloadUnchanged}</AlertDescription>
      </Alert>
    ) : looks && drafts ? (
      <>
        <LookSectionBar
          castCount={characters.length}
          processingTitle={lookRun ? lookProcessingTitle(lookRun, names, i18n) : null}
          poll={!polling}
          // A failed location extraction is shown in the Locations subsection, not as a look's.
          failure={lookFailure?.kind === "locations" ? null : lookFailure}
        />
        {polling ? <MediaProcessing /> : null}
        {castList}
        {departed.length > 0 ? <NotInCurrentStory media={departed} i18n={i18n} /> : null}
      </>
    ) : looks ? (
      // The drafts couldn't be read: the section as before, without drafting (its results couldn't be shown).
      <>
        <Alert>
          <CircleAlert />
          <AlertTitle>{m.looks.unreadable}</AlertTitle>
          <AlertDescription>{m.shared.reloadUnchanged}</AlertDescription>
        </Alert>
        {polling ? <MediaProcessing /> : null}
        {castList}
        {departed.length > 0 ? <NotInCurrentStory media={departed} i18n={i18n} /> : null}
      </>
    ) : (
      <>
        {polling ? <MediaProcessing /> : null}

        {castList}

        {departed.length > 0 ? <NotInCurrentStory media={departed} i18n={i18n} /> : null}
      </>
    );

  const subsections = (
    <>
      <section aria-labelledby="character-references-cast-heading" className="space-y-6">
        <div className="space-y-1">
          <h3 id="character-references-cast-heading" className="text-base font-semibold">
            {m.references.charactersTitle}
          </h3>
          <p className="text-sm text-muted-foreground">{t(m.references.description, { cost: creditsLabel(cost, i18n) })}</p>
        </div>
        {locations && locationData ? <ExtractionCastNotice /> : null}
        {castContent}
      </section>

      {locations ? (
        <section aria-labelledby="character-references-locations-heading" className="space-y-5 border-t pt-6">
          <div className="space-y-1">
            <h3 id="character-references-locations-heading" className="text-base font-semibold outline-none" tabIndex={-1}>
              {m.locations.title}
            </h3>
            <p className="text-sm text-muted-foreground">{m.locations.description}</p>
          </div>
          {locationData ? (
            <LocationSection
              data={locationData}
              poll={!polling}
              images={locations.images === undefined ? undefined : { media: locationImages, cost, balance, creditPath }}
            />
          ) : (
            <Alert>
              <CircleAlert />
              <AlertTitle>{m.locations.unreadable}</AlertTitle>
              <AlertDescription>{m.shared.reloadUnchanged}</AlertDescription>
            </Alert>
          )}
        </section>
      ) : null}
    </>
  );

  // The cast's drafts' provider wraps both subsections, so the location changes know when a draft runs in this tab.
  const lookProps =
    looks && drafts && media !== null
      ? {
          storyId,
          baseStoryVersionId: looks.baseStoryVersionId,
          balance,
          creditPath,
          costs: looks.costs,
          blockedReason: looks.blockedReason,
          processing: lookRun !== null,
        }
      : null;
  const body = !lookProps ? (
    subsections
  ) : locations ? (
    <LookRunWithLocations {...lookProps} locationsProcessing={locationsProcessing}>
      {subsections}
    </LookRunWithLocations>
  ) : (
    <LookRunProvider {...lookProps}>{subsections}</LookRunProvider>
  );

  return (
    <section aria-labelledby="character-references-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="character-references-heading" className="text-lg font-semibold">
              {m.references.sectionTitle}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {imageProvider === "simulated" ? <SimulatedBanner i18n={i18n} /> : null}

          {locations && locationData ? (
            <LocationRunProvider
              storyId={storyId}
              baseStoryVersionId={locations.baseStoryVersionId}
              balance={balance}
              creditPath={creditPath}
              cost={locations.cost}
              blockedReason={locations.blockedReason}
              processing={locationData.processing}
            >
              {body}
            </LocationRunProvider>
          ) : (
            body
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
function NotInCurrentStory({ media, i18n }: { media: readonly CharacterMedia[]; i18n: AppI18n }) {
  const m = i18n.m.media.references;
  return (
    <section aria-labelledby="character-references-departed-heading" className="space-y-3 border-t pt-5">
      <div className="space-y-1">
        <h3 id="character-references-departed-heading" className="text-base font-semibold">
          {m.departed.title}
        </h3>
        <p className="text-sm text-muted-foreground">{m.departed.body}</p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {media.map(({ profile, references, latestJob }) => {
          const approved = references.find((image) => image.id === profile.approvedAssetId) ?? null;
          const others = references
            .map((image, index) => ({ image, number: references.length - index }))
            .filter(({ image }) => image.id !== approved?.id);
          const status = jobStatusCopy(latestJob, i18n);
          const details = [
            { key: "appearance", label: m.fields.appearance.label, value: profile.appearance },
            { key: "wardrobe", label: m.fields.wardrobe.label, value: profile.wardrobe },
            { key: "consistentTraits", label: m.fields.consistentTraits.label, value: profile.consistentTraits },
          ].filter((detail) => detail.value.trim() !== "");
          return (
            <li key={profile.id} className="min-w-0 space-y-3 rounded-lg border p-3">
              <div className="flex min-w-0 gap-3">
                {approved ? (
                  // eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session
                  <img
                    src={`/api/media/assets/${approved.id}`}
                    loading="lazy"
                    alt={t(m.departed.approvedAlt, { name: profile.displayName })}
                    width={approved.width}
                    height={approved.height}
                    className="aspect-[9/16] h-auto w-16 shrink-0 rounded-md border object-cover"
                  />
                ) : null}
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-medium break-words">{profile.displayName}</h4>
                    {approved ? <Badge variant="outline">{i18n.m.media.shared.approvedReference}</Badge> : null}
                  </div>
                  {details.length > 0 ? (
                    <dl className="space-y-1 text-sm">
                      {details.map((detail) => (
                        <div key={detail.key}>
                          <dt className="text-xs font-medium text-muted-foreground">{detail.label}</dt>
                          <dd className="break-words whitespace-pre-line">{detail.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">{m.departed.noDescription}</p>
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
                <ul className="flex flex-wrap gap-2" aria-label={t(m.departed.othersLabel, { name: profile.displayName })}>
                  {others.map(({ image, number }) => (
                    <li key={image.id}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session */}
                      <img
                        src={`/api/media/assets/${image.id}`}
                        loading="lazy"
                        alt={t(m.imageLabel, { name: profile.displayName, number })}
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
