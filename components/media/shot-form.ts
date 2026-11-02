import type { VideoAudioMode } from "@/lib/config/media";

/**
 * A shot's direction form state (client-safe, pure): the saved direction the
 * form started from (`base` — its revision goes with every save and every
 * keyframe or clip start, so the server refuses a stale page with
 * SHOT_CHANGED) and the user's edits (`draft`). A newer saved direction
 * (another tab, a refresh) replaces the form only while it has no unsaved
 * edits; otherwise the edits stay and the card offers to load it — and once
 * they're gone (saved, loaded or undone by hand) the form starts from the
 * newest saved direction. Revisions only go up (the shots guard bumps
 * them), so an older one is a page that hasn't caught up yet: ignored.
 */

/** `locationId`: the shot's location (R-15 phase 4), or null; part of the direction (it moves the revision). */
export type ShotDirection = { prompt: string; durationSeconds: number; audioMode: VideoAudioMode; locationId: string | null };
/** A saved direction as the page showed it. */
export type ShotSnapshot = ShotDirection & { revision: number };

export type ShotFormState = {
  base: ShotSnapshot;
  draft: ShotDirection;
  /** The newest saved revision the page has shown (to notice a newer one). */
  seen: number;
};

const directionOf = ({ prompt, durationSeconds, audioMode, locationId }: ShotDirection): ShotDirection => ({
  prompt,
  durationSeconds,
  audioMode,
  locationId,
});

const sameDirection = (a: ShotDirection, b: ShotDirection) =>
  a.prompt === b.prompt && a.durationSeconds === b.durationSeconds && a.audioMode === b.audioMode && a.locationId === b.locationId;

export function initialShotForm(saved: ShotSnapshot): ShotFormState {
  return { base: { ...saved }, draft: directionOf(saved), seen: saved.revision };
}

/** The form has edits that aren't saved. */
export function isShotDirty(state: ShotFormState): boolean {
  return !sameDirection(state.draft, state.base);
}

/**
 * The page now shows `saved` (a refresh, another tab's edit, this form's own
 * save): the form takes it unless it has unsaved edits — also when a newer
 * revision arrived while it had edits that were then undone by hand (else
 * the form would keep the old direction, price and revision for good).
 * Returns the same state when there is nothing to take, so a caller can
 * compare by identity.
 */
export function receiveShot(state: ShotFormState, saved: ShotSnapshot): ShotFormState {
  // Older than what the form started from: the page hasn't caught up (e.g. right after this form's own save).
  if (saved.revision < state.base.revision) return state;
  if (isShotDirty(state)) return saved.revision > state.seen ? { ...state, seen: saved.revision } : state;
  return saved.revision === state.base.revision ? state : initialShotForm(saved);
}

/** The form's edits started from an older revision than the page now shows. */
export function shotChangedElsewhere(state: ShotFormState, saved: ShotSnapshot): boolean {
  return isShotDirty(state) && saved.revision > state.base.revision;
}

/** This form's save went through: what was saved is the new starting point. */
export function afterShotSave(state: ShotFormState, saved: ShotSnapshot): ShotFormState {
  return { base: { ...saved }, draft: directionOf(saved), seen: Math.max(state.seen, saved.revision) };
}

export function editShot(state: ShotFormState, patch: Partial<ShotDirection>): ShotFormState {
  return { ...state, draft: { ...state.draft, ...patch } };
}
