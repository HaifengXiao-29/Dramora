"use client";

import { Loader2, TriangleAlert } from "lucide-react";

import { AddLocationForm } from "@/components/media/location-add-form";
import { LocationCard } from "@/components/media/location-card";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { LocationMedia } from "@/lib/db/media";
import { ExtractLocationsDialog } from "@/components/media/location-dialogs";
import { locationFailureCopy, locationSummaryLines } from "@/components/media/location-labels";
import { LocationProcessing } from "@/components/media/location-processing";
import { useLocationRun } from "@/components/media/location-run";
import { SceneList } from "@/components/media/location-scenes";
import { useLookRunPending } from "@/components/media/look-run";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useAppI18n } from "@/lib/i18n/app-client";
import type { StoryLocations } from "@/lib/visual-bible/types";

/**
 * The Locations subsection's content (review item R-15, phase 2), inside
 * LocationRunProvider: the header (the paid extraction with its price, the
 * current scripts' scene counts, what is running and how the last
 * extraction ended), one card per location, "Add a location", and the
 * scenes no location covers ("Not mapped yet") or the user left without one
 * ("No location") — every current scene is listed once, so each can be
 * moved.
 *
 * While an AI draft runs in this tab (an extraction here, or a look draft
 * in the Characters subsection) the location changes wait with a reason:
 * the tab's server actions run one at a time.
 */

export type LocationSectionProps = {
  data: StoryLocations;
  /** Whether the extraction notice refreshes the page itself (false: the section's image poller already does). */
  poll: boolean;
  /**
   * The locations' reference images (R-15 phase 3): each location's by its id (`media` null: they couldn't be
   * read), with the price and the balance. Absent: the cards have none.
   */
  images?: { media: Readonly<Record<string, LocationMedia>> | null; cost: number; balance: number | null; creditPath: CreditTopUpPath };
};

const BUSY_ID = "location-busy";

/** A location the images read didn't list (added since): no images, no job. */
const EMPTY_IMAGES = (locationId: string): LocationMedia => ({
  locationId,
  approvedAssetId: null,
  references: [],
  latestJob: null,
  generationsUsed: 0,
});

export function LocationSection({ data, poll, images }: LocationSectionProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations;
  const run = useLocationRun();
  // A look draft started in this tab is running (LookRunProvider; false outside it).
  const lookBusy = useLookRunPending();
  const busyReason = run.extracting || lookBusy ? m.busy.here : null;
  const choices = data.locations.map(({ id, name }) => ({ id, name }));
  const extractionRunning = data.processing?.kind === "locations";
  const failure = data.lastFailure && !run.extracting && !extractionRunning ? locationFailureCopy(data.lastFailure, i18n) : null;

  return (
    <div className="space-y-5">
      <div className="space-y-3 rounded-lg border p-3 sm:p-4">
        <ul className="space-y-1 text-sm text-muted-foreground">
          {locationSummaryLines(data.summary, i18n).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <ExtractLocationsDialog summary={data.summary} locationCount={data.locations.length} runningHere={lookBusy} />
        {/* Same element across renders, so an extraction starting here is announced. */}
        <div role="status" aria-live="polite">
          {run.extracting ? (
            <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="font-medium">{m.runningTitle}</p>
                {/* Why the location changes wait (their controls point here). */}
                <p id={BUSY_ID} className="text-muted-foreground">
                  {m.busy.here}
                </p>
              </div>
            </div>
          ) : null}
        </div>
        {extractionRunning && !run.extracting ? <LocationProcessing poll={poll} /> : null}
        {failure ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>{failure.title}</AlertTitle>
            <AlertDescription>
              <p>{failure.description}</p>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      {/* A look draft runs in this tab: why the location changes wait (their controls point here). */}
      {busyReason && !run.extracting ? (
        <p id={BUSY_ID} className="text-sm text-muted-foreground">
          {busyReason}
        </p>
      ) : null}

      {data.locations.length > 0 ? (
        <div className="@container">
          <ul className="grid gap-4 @3xl:grid-cols-2" aria-label={m.title}>
            {data.locations.map((location) => (
              <LocationCard
                key={location.id}
                location={location}
                locations={choices}
                busyReason={busyReason}
                busyId={BUSY_ID}
                images={
                  images
                    ? {
                        media: images.media === null ? null : (images.media[location.id] ?? EMPTY_IMAGES(location.id)),
                        cost: images.cost,
                        balance: images.balance,
                        creditPath: images.creditPath,
                      }
                    : undefined
                }
              />
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{m.empty}</p>
      )}

      <AddLocationForm locationCount={data.locations.length} busyReason={busyReason} busyId={BUSY_ID} />

      {data.notMapped.length > 0 ? (
        <section aria-labelledby="locations-not-mapped-heading" className="space-y-2">
          <div className="space-y-1">
            <h4 id="locations-not-mapped-heading" className="text-base font-semibold outline-none" tabIndex={-1}>
              {m.notMapped.title}
            </h4>
            <p className="text-sm text-muted-foreground">{m.notMapped.body}</p>
          </div>
          <SceneList
            scenes={data.notMapped}
            placement={{ kind: "unmapped" }}
            variant="plain"
            locations={choices}
            label={m.notMapped.title}
            busyReason={busyReason}
            busyId={BUSY_ID}
            focusAfterMove="locations-not-mapped-heading"
          />
        </section>
      ) : null}

      {data.noLocation.length > 0 ? (
        <section aria-labelledby="locations-no-location-heading" className="space-y-2">
          <div className="space-y-1">
            <h4 id="locations-no-location-heading" className="text-base font-semibold outline-none" tabIndex={-1}>
              {m.noLocation.title}
            </h4>
            <p className="text-sm text-muted-foreground">{m.noLocation.body}</p>
          </div>
          <SceneList
            scenes={data.noLocation}
            placement={{ kind: "none" }}
            variant="plain"
            locations={choices}
            label={m.noLocation.title}
            busyReason={busyReason}
            busyId={BUSY_ID}
            focusAfterMove="locations-no-location-heading"
          />
        </section>
      ) : null}
    </div>
  );
}
