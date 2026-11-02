"use client";

import { MapPin } from "lucide-react";

import { Label } from "@/components/ui/label";
import type { ShotLocationChoice } from "@/lib/db/media";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";

/**
 * A shot's location (review item R-15, phase 4): the select of the add-shot
 * form and of a shot's direction form ("No location" or one of the story's
 * locations, sent as `locationId` — the server checks it is one of the
 * shot's story), and the line a shot card shows under its characters. The
 * choices come from the server (lib/db/media.ts listShotLocations); without
 * them the forms have no location field at all, and the server then keeps
 * a shot's location as it is.
 */

/** The select's value for "No location" (a location id is a UUID, never this). */
export const NO_SHOT_LOCATION = "";

export function ShotLocationField({
  id,
  choices,
  value,
  onChange,
  disabled,
  note,
}: {
  id: string;
  choices: readonly ShotLocationChoice[];
  value: string | null;
  onChange: (locationId: string | null) => void;
  disabled: boolean;
  /** An extra line under the hint (the add-shot form's "chosen from the scene"), or null. */
  note?: string | null;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.shotLocation;
  // A location removed meanwhile isn't offered; the server refuses a stale one anyway.
  const known = value !== null && choices.some((choice) => choice.id === value) ? value : NO_SHOT_LOCATION;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{m.label}</Label>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {m.hint}
        {note ? ` ${note}` : null}
      </p>
      <select
        id={id}
        name="locationId"
        value={known}
        onChange={(event) => onChange(event.target.value === NO_SHOT_LOCATION ? null : event.target.value)}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        className="h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 lg:h-9"
      >
        <option value={NO_SHOT_LOCATION}>{m.none}</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** What a shot card says about its location, or null for none (or one the page couldn't read). */
export function shotLocationLine(
  choices: readonly ShotLocationChoice[],
  locationId: string | null,
  i18n: AppI18n = EN_APP,
): string | null {
  const choice = locationId ? choices.find((candidate) => candidate.id === locationId) : undefined;
  if (!choice) return null;
  const m = i18n.m.media.shotLocation;
  return t(m.line, { name: choice.name, detail: choice.hasReference ? m.withReference : m.textOnly });
}

export function ShotLocationLine({ line }: { line: string }) {
  return (
    <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
      <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{line}</span>
    </p>
  );
}
