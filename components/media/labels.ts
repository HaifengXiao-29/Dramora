import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMediaJob, CharacterMediaProfile } from "@/lib/db/media";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { MEDIA_ERROR_MESSAGES, describeMediaFailure } from "@/lib/media/errors";

/**
 * Display rules for the story page's character references (client-safe).
 * The server decides everything that matters (access, cost, limits,
 * balance); these only say it to people, and never fake progress. Copy
 * comes from the `media` dictionary (lib/i18n/messages/<locale>/app/media.ts)
 * in the language `i18n` names (English by default); failure explanations
 * come from describeMediaFailure() as they are (lib/media/errors.ts).
 */

export { creditsLabel };

/**
 * Two sentences in a row — a space between them in English, none in
 * Chinese (the dictionary's `shared.join`). With an empty `first` it is the
 * gap before a screen-reader suffix (" of …" / "：…").
 */
export function joined(first: string, second: string, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shared.join, { first, second });
}

/** The gap between two sentences rendered side by side (a space in English, nothing in Chinese). */
export function sentenceGap(i18n: AppI18n = EN_APP): string {
  return joined("", "", i18n);
}

/** A name inside a sentence (as it is in English; Chinese quotes it: 「林夏」). */
export function quotedName(name: string, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shared.quoted, { name });
}

/** Job statuses that aren't finished: the card shows them as running and the section polls. */
const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["claimed", "queued", "running", "provider_processing", "reconciling"]);

export function isActiveJob(job: Pick<CharacterMediaJob, "status"> | null | undefined): boolean {
  return Boolean(job && ACTIVE_STATUSES.has(job.status));
}

/** Matches the database's name_key (lower(btrim(name))) and the service's lookup. */
export function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The profile of a bible character, matched by name the way the server matches it. */
export function profileForName<T extends { profile: Pick<CharacterMediaProfile, "nameKey" | "displayName"> }>(
  media: readonly T[],
  name: string,
): T | null {
  const key = nameKey(name);
  return media.find((entry) => entry.profile.nameKey === key || nameKey(entry.profile.displayName) === key) ?? null;
}

export type JobStatusCopy = { tone: "progress" | "failed" | "cancelled"; title: string; description: string };

/**
 * What a reference card (a character's or a location's) says about its
 * newest job, or null when there is nothing to say (none yet, or it completed — the new image is in the grid). Running
 * jobs get no progress figure: there is none to report.
 */
export function jobStatusCopy(
  job: Pick<CharacterMediaJob, "status" | "errorCode" | "creditsRefunded"> | null,
  i18n: AppI18n = EN_APP,
): JobStatusCopy | null {
  if (!job) return null;
  const m = i18n.m.media.status;
  const sentences = { updates: m.updates, refund: m.refundedIfFails };
  switch (job.status) {
    case "claimed":
    case "queued":
      // A job goes back to the queue after a provider hiccup too (the page can't tell): never promise it hasn't run.
      return { tone: "progress", title: m.queued, description: t(m.queuedDetail, sentences) };
    case "running":
    case "provider_processing":
    case "reconciling":
      return { tone: "progress", title: m.generating, description: t(m.imageRunning, sentences) };
    case "failed":
      return {
        tone: "failed",
        title: m.failedReference,
        // The server's explanation (lib/media/errors.ts; its translation is phase 3's).
        description: describeMediaFailure(job.errorCode, { refunded: job.creditsRefunded }),
      };
    case "cancelled":
      return {
        tone: "cancelled",
        title: m.cancelled,
        description: describeMediaFailure("CANCELLED", { refunded: job.creditsRefunded }),
      };
    default:
      return null;
  }
}

/** Generations left for this character before the regeneration limit. */
export function generationsLeft(used: number): number {
  return Math.max(0, MEDIA_LIMITS.regenerationsPerSubject - used);
}

export type GenerateState = {
  /** Why the button is disabled (other than the balance), or null. */
  reason: string | null;
  /** Nothing else blocks it but the balance is below the cost: the card says so and how to get more credits. */
  insufficient: boolean;
};

/**
 * Whether "Generate reference" can be used, and if not why (the first reason
 * that applies). The server checks all of it again before charging.
 */
export function generateState(
  input: {
    name: string;
    /** The saved profile, or null before the first save. */
    saved: { appearance: string } | null;
    /** The form has changes that aren't saved yet. */
    dirty: boolean;
    job: CharacterMediaJob | null;
    generationsUsed: number;
    /** Null when the balance couldn't be read (the server still checks). */
    balance: number | null;
    cost: number;
  },
  i18n: AppI18n = EN_APP,
): GenerateState {
  const m = i18n.m.media.references.gate;
  const { name } = input;
  const reason = !input.saved
    ? t(m.noProfile, { name })
    : input.dirty
      ? m.dirty
      : input.saved.appearance.trim() === ""
        ? // The server's own refusal (lib/media/errors.ts; its translation is phase 3's).
          MEDIA_ERROR_MESSAGES.APPEARANCE_REQUIRED
        : isActiveJob(input.job)
          ? m.active
          : generationsLeft(input.generationsUsed) === 0
            ? t(m.limit, { limit: MEDIA_LIMITS.regenerationsPerSubject, name })
            : null;
  const insufficient = reason === null && input.balance !== null && input.balance < input.cost;
  return { reason, insufficient };
}

/**
 * Cancelling works only until the job is first sent to the provider (the
 * server checks; a job queued again after a provider hiccup can't be
 * cancelled, and the page can't tell the two apart), so the button says so.
 */
export function cancelHint(i18n: AppI18n = EN_APP): string {
  return i18n.m.media.status.cancelHint;
}

/** The hint in English (kept for older imports; the UI uses cancelHint(i18n)). */
export const CANCEL_HINT = cancelHint();

/** A card element that keyboard focus moves to after an action (data-card-focus). */
export type CardFocusTarget = "heading" | "status" | "appearance" | "save" | "generate" | `tile:${string}`;

export type CardAction =
  | { kind: "approve" | "clear"; imageId: string }
  | { kind: "cancel" }
  | { kind: "load-saved" }
  | { kind: "save" | "generate"; ok: boolean };

/**
 * Where keyboard focus goes once a card action has finished, so it never
 * drops to the page when the control that was used is disabled meanwhile or
 * goes away: an image's approve / use instead / clear stays on that image's
 * button (one button per image whatever its label), a cancel moves to the
 * job status (the Cancel button disappears), loading the saved description
 * to its first field, a started generation to its status and a saved
 * description to Generate (the next step); a refused save or generation
 * back to its button. The card's heading is the fallback whenever the
 * target is gone or can't take focus (e.g. a disabled Generate).
 */
export function focusAfterAction(action: CardAction): CardFocusTarget {
  switch (action.kind) {
    case "approve":
    case "clear":
      return `tile:${action.imageId}`;
    case "cancel":
      return "status";
    case "load-saved":
      return "appearance";
    case "save":
      return action.ok ? "generate" : "save";
    case "generate":
      return action.ok ? "status" : "generate";
  }
}
