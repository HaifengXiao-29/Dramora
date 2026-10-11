/**
 * The character profile form's state (client-safe, pure): the saved profile
 * the form started from (`base` — its revision goes with every save and
 * generation, so the server refuses a stale page with PROFILE_CHANGED) and
 * the user's edits (`draft`). A newer saved profile replaces the form only
 * while it has no unsaved edits; otherwise the edits stay and the card
 * offers to load it.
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
 * save): the form takes it unless it has unsaved edits. Returns the same
 * state when nothing new arrived.
 */
export function receiveSaved(state: ProfileFormState, saved: ProfileSnapshot): ProfileFormState {
  if (saved.revision === state.seen) return state;
  if (isDirty(state)) return { ...state, seen: saved.revision };
  return { base: { ...saved }, draft: fieldsOf(saved), seen: saved.revision };
}

/** The form's edits started from an older revision than the page now shows. */
export function changedElsewhere(state: ProfileFormState, saved: ProfileSnapshot): boolean {
  return isDirty(state) && saved.revision !== state.base.revision;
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
