"use client";

import { CircleAlert, Loader2 } from "lucide-react";
import { useState } from "react";

import { sentenceGap } from "@/components/media/labels";
import { MergeLocationDialog, RemoveLocationDialog } from "@/components/media/location-dialogs";
import {
  LOCATION_FIELDS,
  afterLocationSave,
  editLocationField,
  initialLocationForm,
  isLocationDirty,
  loadSavedLocation,
  locationChangedElsewhere,
  receiveSavedLocation,
  type LocationField,
  type LocationSnapshot,
} from "@/components/media/location-form";
import { LocationReference } from "@/components/media/location-reference";
import { useLocationRun } from "@/components/media/location-run";
import { SceneList } from "@/components/media/location-scenes";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import type { LocationMedia } from "@/lib/db/media";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { mergeLocationsAction, removeLocationAction, updateLocationAction } from "@/lib/visual-bible/actions";
import type { StoryLocationWithScenes } from "@/lib/visual-bible/types";

/**
 * One location of the story (review item R-15, phase 2): its name,
 * description and day/night notes in a form with a free Save, the scenes
 * mapped to it (each with "Move to…"), the scenes an earlier script mapped
 * here ("Based on an earlier script", never shown as current), and
 * "Merge into…" / "Remove", each confirmed in a dialog.
 *
 * Revisions: the form starts from the saved location and every save, merge
 * and removal sends the revision the page showed, so a change made
 * meanwhile (another tab) is never overwritten — the server refuses with
 * LOCATION_CHANGED, and the card offers to load the saved location
 * (location-form.ts: the character card's rules).
 *
 * Reference images (R-15 phase 3; location-reference.tsx): when the page
 * passes `images`, the card also generates and approves the location's
 * reference images, from its saved text (the revision the form started
 * from), and only while the form has no unsaved changes.
 *
 * Focus: after a save, focus moves to the card's heading (Save is disabled
 * once nothing is left to save); a removed or merged card's focus goes to
 * the subsection's heading or the location it was merged into.
 */

export type LocationCardProps = {
  location: StoryLocationWithScenes;
  /** Every location of the story (move and merge choices). */
  locations: readonly { id: string; name: string }[];
  /** Why the card's changes wait (an AI draft running in this tab), or null. */
  busyReason: string | null;
  /** The id of the element that says why (busyReason). */
  busyId: string;
  /** The location's reference images (R-15 phase 3); absent: the card has none. */
  images?: LocationCardImages;
};

/** What a card needs for its reference images: its images (null: unreadable), the price, the balance. */
export type LocationCardImages = {
  media: LocationMedia | null;
  /** The server's cost of one reference image (display only — the server charges). */
  cost: number;
  balance: number | null;
  creditPath: CreditTopUpPath;
};

const MAX: Record<LocationField, number> = {
  name: VISUAL_BIBLE_LOCATION_LIMITS.nameMax,
  description: VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax,
  dayNotes: VISUAL_BIBLE_LOCATION_LIMITS.notesMax,
  nightNotes: VISUAL_BIBLE_LOCATION_LIMITS.notesMax,
};

const ROWS: Record<Exclude<LocationField, "name">, number> = { description: 4, dayNotes: 2, nightNotes: 2 };

/** The id of a location card's heading (a focus target). */
export const locationHeadingId = (id: string) => `location-${id}-heading`;

function snapshotOf(location: StoryLocationWithScenes): LocationSnapshot {
  return {
    revision: location.revision,
    name: location.name,
    description: location.description,
    dayNotes: location.dayNotes,
    nightNotes: location.nightNotes,
  };
}

function focusSoon(id: string) {
  window.requestAnimationFrame(() => (document.getElementById(id) ?? document.getElementById("character-references-locations-heading"))?.focus());
}

export function LocationCard({ location, locations, busyReason, busyId, images }: LocationCardProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations;
  const shared = i18n.m.media.shared;
  const run = useLocationRun();
  const incoming = snapshotOf(location);
  const idPrefix = `location-${location.id}`;
  const headingId = locationHeadingId(location.id);

  const [form, setForm] = useState(() => initialLocationForm(incoming));
  // A newer saved location arrived (a save here, another tab, a refresh): taken unless there are unsaved edits.
  const received = receiveSavedLocation(form, incoming);
  if (received !== form) setForm(received);
  const { base, draft } = form;
  const dirty = isLocationDirty(form);
  const saving = run.editingKey === `save:${location.id}`;
  const staleEdits = !saving && locationChangedElsewhere(form, incoming);
  // The revision the page has shown last (a save here may be newer than the props until the page catches up).
  const shownRevision = Math.max(base.revision, location.revision);
  const saveDisabled = saving || !dirty || busyReason !== null;

  async function save() {
    if (saveDisabled) return;
    const sent = { ...draft };
    const result = await run.edit(
      `save:${location.id}`,
      () => updateLocationAction({ storyId: run.storyId, locationId: location.id, shownRevision: base.revision, ...sent }),
      m.card.saveConnectionError,
    );
    if (result?.status === "ok") {
      setForm((current) => afterLocationSave(current, sent, result.changed));
      focusSoon(headingId);
    }
  }

  async function merge(targetId: string): Promise<boolean> {
    const result = await run.edit(`merge:${location.id}`, () =>
      mergeLocationsAction({ storyId: run.storyId, sourceId: location.id, sourceRevision: shownRevision, targetId }),
    );
    if (result?.status !== "ok") return false;
    focusSoon(locationHeadingId(targetId));
    return true;
  }

  async function remove(): Promise<boolean> {
    const result = await run.edit(`remove:${location.id}`, () =>
      removeLocationAction({ storyId: run.storyId, locationId: location.id, shownRevision }),
    );
    if (result?.status !== "ok") return false;
    focusSoon("character-references-locations-heading");
    return true;
  }

  return (
    <li className="flex min-w-0 flex-col gap-5 rounded-lg border p-4" aria-labelledby={headingId}>
      <h4 id={headingId} className="font-semibold break-words outline-none" tabIndex={-1}>
        {location.name}
      </h4>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="space-y-4"
        noValidate
        aria-busy={saving}
      >
        {LOCATION_FIELDS.map((field) => {
          const id = `${idPrefix}-${field}`;
          const copy = m.card.fields[field];
          const common = {
            id,
            name: field,
            maxLength: MAX[field],
            value: draft[field],
            disabled: saving,
            "aria-describedby": `${id}-hint ${id}-count`,
          };
          const onChange = (event: { target: { value: string } }) => {
            const value = event.target.value;
            setForm((current) => editLocationField(current, field, value));
          };
          return (
            <div key={field} className="space-y-2">
              <Label htmlFor={id}>
                {copy.label}
                {field === "name" ? null : (
                  <>
                    {sentenceGap(i18n)}
                    <span className="font-normal text-muted-foreground">{shared.optional}</span>
                  </>
                )}
              </Label>
              <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                {copy.hint}
              </p>
              {field === "name" ? (
                <Input {...common} required className="h-11 lg:h-8" onChange={onChange} />
              ) : (
                <Textarea {...common} rows={ROWS[field]} className="min-h-16 resize-y leading-relaxed" onChange={onChange} />
              )}
              <p id={`${id}-count`} className="text-xs text-muted-foreground tabular-nums">
                {t(shared.characterCount, { count: draft[field].length, max: MAX[field] })}
              </p>
            </div>
          );
        })}

        {staleEdits ? (
          <Alert role="status">
            <CircleAlert />
            <AlertTitle>{m.card.stale.title}</AlertTitle>
            <AlertDescription>
              <p>{m.card.stale.body}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
                onClick={() => {
                  setForm(loadSavedLocation(incoming));
                  focusSoon(`${idPrefix}-name`);
                }}
              >
                {m.card.stale.load}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="outline"
            className="h-11 px-4 lg:h-8 lg:px-2.5"
            disabled={saveDisabled}
            aria-disabled={saveDisabled}
            aria-describedby={busyReason ? busyId : undefined}
          >
            {saving ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {shared.saving}
              </>
            ) : (
              m.card.save
            )}
          </Button>
          <span className="text-xs text-muted-foreground">{dirty ? shared.unsaved : shared.savingFree}</span>
        </div>
      </form>

      {images ? (
        <LocationReference
          location={{ id: location.id, name: location.name }}
          shownRevision={base.revision}
          savedDescription={base.description}
          dirty={dirty}
          media={images.media}
          cost={images.cost}
          balance={images.balance}
          creditPath={images.creditPath}
          busyReason={busyReason}
          busyId={busyId}
        />
      ) : null}

      <section aria-labelledby={`${idPrefix}-scenes-heading`} className="space-y-2">
        <h5 id={`${idPrefix}-scenes-heading`} className="text-sm font-medium outline-none" tabIndex={-1}>
          {m.card.scenesTitle}
        </h5>
        {location.scenes.length > 0 ? (
          <SceneList
            scenes={location.scenes}
            placement={{ kind: "location", locationId: location.id }}
            variant="current"
            locations={locations}
            label={t(m.card.scenesLabel, { name: location.name })}
            busyReason={busyReason}
            busyId={busyId}
            focusAfterMove={`${idPrefix}-scenes-heading`}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{m.card.noScenes}</p>
        )}
      </section>

      {location.earlierScenes.length > 0 ? (
        <section aria-labelledby={`${idPrefix}-earlier-heading`} className="space-y-2">
          <h5 id={`${idPrefix}-earlier-heading`} className="text-sm font-medium outline-none" tabIndex={-1}>
            {m.card.earlierTitle}
          </h5>
          <p className="text-xs text-muted-foreground">{m.card.earlierHint}</p>
          <SceneList
            scenes={location.earlierScenes}
            placement={{ kind: "unmapped" }}
            variant="earlier"
            locations={locations}
            label={m.card.earlierTitle}
            busyReason={busyReason}
            busyId={busyId}
            focusAfterMove={`${idPrefix}-scenes-heading`}
          />
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <MergeLocationDialog
          locationId={location.id}
          name={location.name}
          locations={locations}
          busyReason={busyReason}
          busyId={busyId}
          onMerge={merge}
        />
        <RemoveLocationDialog locationId={location.id} name={location.name} busyReason={busyReason} busyId={busyId} onRemove={remove} />
      </div>
    </li>
  );
}
