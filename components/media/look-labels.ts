import { joined, nameKey } from "@/components/media/labels";
import type { ProfileFields } from "@/components/media/profile-form";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { plural, t } from "@/lib/i18n/format";
import { describeLookFailure } from "@/lib/visual-bible/errors";
import type {
  CharacterLook,
  FailedLookRun,
  LookDraft,
  StoryLookDrafts,
  VisualBibleActionResult,
  VisualBibleRunKind,
} from "@/lib/visual-bible/types";

/**
 * Display rules for looks drafted with AI on the story page's cast cards
 * (review item R-15, phase 1; client-safe, pure). A draft is a suggestion:
 * it reaches a profile only when the user moves it into the form and saves
 * (the profile's revision compare-and-swap). The server decides everything
 * that matters — access, cost, the run in progress, the balance — and
 * checks it again; these only say it. Copy: the `media.looks` dictionary;
 * failure explanations come from describeLookFailure() as they are
 * (lib/visual-bible/errors.ts, translated in i18n phase 3).
 */

/** The profile fields a look fills, in the form's order. */
export const LOOK_FIELDS = ["appearance", "wardrobe", "consistentTraits"] as const satisfies readonly (keyof ProfileFields)[];

export type LookField = (typeof LOOK_FIELDS)[number];

/** The draft running for the story (lib/db/visual-bible.ts already leaves out one past the stale threshold). */
export type LookRunInProgress = NonNullable<StoryLookDrafts["processing"]>;

/** What one cast card knows about its character's drafted look. */
export type CardLook = {
  /** The latest completed draft for the character's name, or null. */
  draft: LookDraft | null;
  /**
   * The latest whole-cast draft, read on the current story version, left the
   * character out: the story makes them a minor (no redraft offered). A skip
   * from an earlier story version doesn't count — the story may have changed.
   */
  skipped: boolean;
  /** The newest run, when it was a redraft of this character and failed. */
  failure: FailedLookRun | null;
};

/** The drafts of one bible character, matched by name key the way the server keys them. */
export function cardLookFor(drafts: StoryLookDrafts, name: string): CardLook {
  const key = nameKey(name);
  const failure = drafts.lastFailure;
  return {
    draft: Object.hasOwn(drafts.drafts, key) ? drafts.drafts[key] : null,
    skipped: Object.hasOwn(drafts.skipped, key) && drafts.skipped[key].fromCurrentStoryVersion,
    failure: failure?.kind === "character_look" && failure.targetNameKey === key ? failure : null,
  };
}

/** The failure the section itself shows: a whole-cast draft's, or a redraft's whose character isn't on a card. */
export function sectionLookFailure(drafts: StoryLookDrafts, castNames: readonly string[]): FailedLookRun | null {
  const failure = drafts.lastFailure;
  if (!failure) return null;
  if (failure.kind !== "character_look") return failure;
  const keys = new Set(castNames.map(nameKey));
  return failure.targetNameKey !== null && keys.has(failure.targetNameKey) ? null : failure;
}

/** The run in progress, in words: the whole cast's looks, or one character's (by the name on its card). */
export function lookProcessingTitle(run: Pick<LookRunInProgress, "kind" | "targetNameKey">, castNames: readonly string[], i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.looks.processing;
  if (run.kind === "cast_looks") return m.cast;
  const name = castNames.find((candidate) => nameKey(candidate) === run.targetNameKey);
  return name === undefined ? m.otherCharacter : t(m.character, { name });
}

export type LookDraftGate = {
  /** Why the button is disabled (other than the balance), or null. */
  reason: string | null;
  /** Nothing else blocks it but the balance is below the cost: the dialog says so and how to get more credits. */
  insufficient: boolean;
};

/**
 * Whether a draft can be started, and if not why (the first reason that
 * applies). `blockedReason` is the page's (no AI provider, a story
 * generation running). The server checks all of it again before charging.
 */
export function lookDraftGate(
  input: {
    blockedReason: string | null;
    /** A visual-bible run of this story is in progress (another tab, or before a reload). */
    processing: boolean;
    /** Another draft started in this tab is still running. */
    runningHere: boolean;
    /** Null when the balance couldn't be read (the server still checks). */
    balance: number | null;
    cost: number;
  },
  i18n: AppI18n = EN_APP,
): LookDraftGate {
  const m = i18n.m.media.looks.gate;
  const reason = input.blockedReason ?? (input.runningHere ? m.runningHere : input.processing ? m.processing : null);
  return { reason, insufficient: reason === null && input.balance !== null && input.balance < input.cost };
}

/** The section's button: "Draft looks for all 3 characters". */
export function draftAllLabel(count: number, i18n: AppI18n = EN_APP): string {
  return plural(i18n.m.media.looks.draftAll, count, i18n.locale);
}

/** The whole-cast dialog's title. */
export function castDialogTitle(count: number, i18n: AppI18n = EN_APP): string {
  return plural(i18n.m.media.looks.castDialog.title, count, i18n.locale);
}

/** The saved profile a suggestion is compared with (null before the first save). */
export type SavedLook = { fields: ProfileFields; updatedAt: string };

/** The fields a draft fills (non-empty), in the form's order. */
export function suggestionFields(look: CharacterLook): LookField[] {
  return LOOK_FIELDS.filter((field) => look[field].trim() !== "");
}

/**
 * Whether the suggestion block starts open: the suggestion differs from the
 * saved profile and was drafted after the profile was last saved (a
 * description saved since then — by hand or from this suggestion — folds it
 * away; it stays one click away).
 */
export function suggestionExpanded(draft: Pick<LookDraft, "look" | "completedAt">, saved: SavedLook | null): boolean {
  if (!saved) return true;
  const differs = suggestionFields(draft.look).some((field) => draft.look[field] !== saved.fields[field]);
  if (!differs) return false;
  const drafted = Date.parse(draft.completedAt);
  const savedAt = Date.parse(saved.updatedAt);
  return !(Number.isFinite(drafted) && Number.isFinite(savedAt)) || drafted > savedAt;
}

/** A field's "Use" button: its label, and whether the form already holds the suggestion (then there's nothing to use). */
export function suggestionButton(current: string, suggestion: string, i18n: AppI18n = EN_APP): { label: string; inForm: boolean } {
  const m = i18n.m.media.looks.suggestion;
  if (current === suggestion) return { label: m.inForm, inForm: true };
  return { label: current.trim() === "" ? m.use : m.replace, inForm: false };
}

/** What "Use all" puts in the form: the suggested fields that differ from it (empty: nothing left to use). */
export function suggestionToApply(form: ProfileFields, look: CharacterLook): Partial<ProfileFields> {
  const fields: Partial<ProfileFields> = {};
  for (const field of suggestionFields(look)) if (form[field] !== look[field]) fields[field] = look[field];
  return fields;
}

/** The polite status after a "Use" (the field's label for one field, the form for several). */
export function suggestionUsedStatus(fields: readonly LookField[], i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.looks.suggestion;
  if (fields.length === 1) return t(m.usedOne, { field: i18n.m.media.references.fields[fields[0]].label });
  return m.usedAll;
}

/**
 * The line about a failed draft: what happened (the server's explanation)
 * and what it means for the user's credits, worded as the run's refund
 * state says — nothing charged, refunded, or a refund still pending. On a
 * card a redraft is "this look"; on the section (its character has no card)
 * it is "a character's look".
 */
export function lookFailureCopy(
  failure: FailedLookRun,
  i18n: AppI18n = EN_APP,
  where: "card" | "section" = "card",
): { title: string; description: string } {
  const m = i18n.m.media.looks.failure;
  const credits =
    failure.creditsCharged <= 0
      ? m.notCharged
      : failure.refunded
        ? m.refunded
        : t(m.pending, { amount: creditsLabel(failure.creditsCharged, i18n) });
  return {
    title: failure.kind === "cast_looks" ? m.cast : where === "card" ? m.character : m.otherCharacter,
    description: joined(describeLookFailure(failure.errorCode), credits, i18n),
  };
}

/** The toast after a draft the server accepted (a replay says the same). */
export function lookOutcomeMessage(
  result: Extract<VisualBibleActionResult, { status: "ok" }>,
  request: { kind: VisualBibleRunKind; name: string | null },
  i18n: AppI18n = EN_APP,
): string {
  const m = i18n.m.media.looks.outcome;
  if (request.kind === "character_look" && request.name !== null) {
    return t(result.outcome === "skipped" ? m.characterSkipped : m.character, { name: request.name });
  }
  return result.outcome === "skipped" ? m.castSkipped : m.cast;
}
