/**
 * A location card's form state (review item R-15, phase 2; client-safe,
 * pure): the saved location the form started from (`base` — its revision
 * goes with every save, merge and removal, so the server refuses a stale
 * page with LOCATION_CHANGED instead of overwriting what the user didn't
 * see) and the user's edits (`draft`). The character profile form's rules
 * (profile-form.ts): a newer saved location replaces the form only while it
 * has no unsaved edits; otherwise the edits stay and the card offers to load
 * it. Revisions only go up (every change of the text bumps it, owned by the
 * database), so an older one is a page that hasn't caught up yet: ignored.
 */

export type LocationFields = { name: string; description: string; dayNotes: string; nightNotes: string };
/** A saved location as the page showed it (revision ≥ 1). */
export type LocationSnapshot = LocationFields & { revision: number };

export type LocationFormState = {
  base: LocationSnapshot;
  draft: LocationFields;
  /** The newest saved revision the page has shown (to notice a newer one). */
  seen: number;
};

/** The form's fields, in the card's order. */
export const LOCATION_FIELDS = ["name", "description", "dayNotes", "nightNotes"] as const satisfies readonly (keyof LocationFields)[];

export type LocationField = (typeof LOCATION_FIELDS)[number];

export const locationFieldsOf = ({ name, description, dayNotes, nightNotes }: LocationFields): LocationFields => ({
  name,
  description,
  dayNotes,
  nightNotes,
});

const sameFields = (a: LocationFields, b: LocationFields) => LOCATION_FIELDS.every((field) => a[field] === b[field]);

export function initialLocationForm(saved: LocationSnapshot): LocationFormState {
  return { base: { ...saved }, draft: locationFieldsOf(saved), seen: saved.revision };
}

/** The form has edits that aren't saved. */
export function isLocationDirty(state: LocationFormState): boolean {
  return !sameFields(state.draft, state.base);
}

/**
 * The page now shows `saved` (a refresh, another tab's save, this form's own
 * save): taken unless the form has unsaved edits — also when a newer
 * revision arrived while it had edits that were then undone by hand. A newer
 * revision that arrives while there are edits is only recorded (`seen`); an
 * older one than the form started from is ignored. Returns the same state
 * when there is nothing to take (compare by identity).
 */
export function receiveSavedLocation(state: LocationFormState, saved: LocationSnapshot): LocationFormState {
  if (saved.revision < state.base.revision) return state;
  if (isLocationDirty(state)) return saved.revision > state.seen ? { ...state, seen: saved.revision } : state;
  if (saved.revision === state.base.revision && sameFields(state.base, saved)) return state;
  return initialLocationForm(saved);
}

/** The form's edits started from an older revision than the page now shows. */
export function locationChangedElsewhere(state: LocationFormState, saved: LocationSnapshot): boolean {
  return isLocationDirty(state) && saved.revision > state.base.revision;
}

/**
 * This form's save went through: what it sent is the new starting point.
 * The action answers only whether the text changed, so the new revision is
 * the one the database gives a changed location — the shown one plus one
 * (media_locations_guard bumps it by exactly one when the name, description
 * or notes change; an unchanged save keeps it). When the page catches up
 * with the same revision, the saved text (as the server normalized it)
 * replaces the form's; if the guess were ever wrong, the card shows the
 * "changed somewhere else" notice — the next save is still refused rather
 * than overwriting anything.
 */
export function afterLocationSave(state: LocationFormState, sent: LocationFields, changed: boolean): LocationFormState {
  const revision = changed ? state.base.revision + 1 : state.base.revision;
  return { base: { ...locationFieldsOf(sent), revision }, draft: locationFieldsOf(sent), seen: Math.max(state.seen, revision) };
}

/** The user chose to drop their edits and load the saved location the page shows. */
export function loadSavedLocation(saved: LocationSnapshot): LocationFormState {
  return initialLocationForm(saved);
}

export function editLocationField(state: LocationFormState, field: LocationField, value: string): LocationFormState {
  return { ...state, draft: { ...state.draft, [field]: value } };
}
