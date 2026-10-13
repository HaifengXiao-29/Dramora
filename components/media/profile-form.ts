/**
 * The character profile form's state (client-safe, pure): the saved profile
 * the form started from (`base` — its revision goes with every save and
 * generation, so the server refuses a stale page with PROFILE_CHANGED) and
 * the user's edits (`draft`). A newer saved profile (another tab, a refresh)
 * replaces the form only while it has no unsaved edits; otherwise the edits
 * stay and the card offers to load it — and once they're gone (saved, loaded
 * or undone by hand) the form starts from the newest saved profile.
 * Revisions only go up (every save bumps profile_revision), so an older one
 * is a page that hasn't caught up yet (e.g. right after this form's own
 * save): ignored. The same rules as the shot form (shot-form.ts).
 */

export type ProfileFields = { appearance: string; wardrobe: string; consistentTraits: string };
/** A saved profile as the page showed it: revision 0 = none saved yet. */
export type ProfileSnapshot = ProfileFields & { revision: number };

export type ProfileFormState = {
  base: ProfileSnapshot;
  draft: ProfileFields;
  /** The newest saved revision the page has shown (to notice a newer one). */
  seen: number;
};

export const fieldsOf = ({ appearance, wardrobe, consistentTraits }: ProfileFields): ProfileFields => ({
  appearance,
  wardrobe,
  consistentTraits,
});

const sameFields = (a: ProfileFields, b: ProfileFields) =>
  a.appearance === b.appearance && a.wardrobe === b.wardrobe && a.consistentTraits === b.consistentTraits;

export function initialProfileForm(saved: ProfileSnapshot): ProfileFormState {
  return { base: { ...saved }, draft: fieldsOf(saved), seen: saved.revision };
}

/** The form has edits that aren't saved. */
export function isDirty(state: ProfileFormState): boolean {
  return !sameFields(state.draft, state.base);
}

/**
 * The page now shows `saved` (a refresh, another tab's save, this form's own
 * save): the form takes it unless it has unsaved edits — also when a newer
 * revision arrived while it had edits that were then undone by hand (else
 * the form would keep the old description and send the old revision for
 * good). A newer revision that arrives while there are edits is only
 * recorded (`seen`). An older revision than the form started from is
 * ignored. Returns the same state when there is nothing to take, so a
 * caller can compare by identity.
 */
export function receiveSaved(state: ProfileFormState, saved: ProfileSnapshot): ProfileFormState {
  // Older than what the form started from: the page hasn't caught up (e.g. right after this form's own save).
  if (saved.revision < state.base.revision) return state;
  if (isDirty(state)) return saved.revision > state.seen ? { ...state, seen: saved.revision } : state;
  return saved.revision === state.base.revision ? state : initialProfileForm(saved);
}

/** The form's edits started from an older revision than the page now shows. */
export function changedElsewhere(state: ProfileFormState, saved: ProfileSnapshot): boolean {
  return isDirty(state) && saved.revision > state.base.revision;
}

/** This form's save went through: what was saved is the new starting point. */
export function afterSave(state: ProfileFormState, saved: ProfileSnapshot): ProfileFormState {
  return { base: { ...saved }, draft: fieldsOf(saved), seen: Math.max(state.seen, saved.revision) };
}

/** The user chose to drop their edits and load the saved profile the page shows. */
export function loadSaved(saved: ProfileSnapshot): ProfileFormState {
  return initialProfileForm(saved);
}

export function editField(state: ProfileFormState, field: keyof ProfileFields, value: string): ProfileFormState {
  return { ...state, draft: { ...state.draft, [field]: value } };
}

/**
 * The user moved an AI suggestion (review item R-15) into the form: the
 * given fields are edits like any typed ones — the form becomes dirty and
 * nothing is saved until the user's own Save (with the revision the form
 * started from, so a description saved meanwhile is never overwritten).
 */
export function applySuggestion(state: ProfileFormState, fields: Partial<ProfileFields>): ProfileFormState {
  let next = state;
  for (const key of ["appearance", "wardrobe", "consistentTraits"] as const) {
    const value = fields[key];
    if (value !== undefined) next = editField(next, key, value);
  }
  return next;
}
