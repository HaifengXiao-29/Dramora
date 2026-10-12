import { creditsLabel } from "@/components/analyzer/labels";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMediaJob, CharacterMediaProfile } from "@/lib/db/media";
import { MEDIA_ERROR_MESSAGES, describeMediaFailure } from "@/lib/media/errors";

/**
 * Display rules for the story page's character references (client-safe).
 * The server decides everything that matters (access, cost, limits,
 * balance); these only say it to people, and never fake progress.
 */

export { creditsLabel };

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
 * What the card says about its newest job, or null when there is nothing to
 * say (none yet, or it completed — the new image is in the grid). Running
 * jobs get no progress figure: there is none to report.
 */
export function jobStatusCopy(job: CharacterMediaJob | null): JobStatusCopy | null {
  if (!job) return null;
  switch (job.status) {
    case "claimed":
    case "queued":
      // A job goes back to the queue after a provider hiccup too (the page can't tell): never promise it hasn't run.
      return {
        tone: "progress",
        title: "Queued",
        description:
          "Waiting for its turn, or for another try after a provider hiccup. This section updates on its own — you can leave and come back. If it fails, your credits are refunded automatically.",
      };
    case "running":
    case "provider_processing":
    case "reconciling":
      return {
        tone: "progress",
        title: "Generating…",
        description:
          "The image is being generated. This section updates on its own — you can leave and come back. If it fails, your credits are refunded automatically.",
      };
    case "failed":
      return {
        tone: "failed",
        title: "The last generation failed",
        description: describeMediaFailure(job.errorCode, { refunded: job.creditsRefunded }),
      };
    case "cancelled":
      return {
        tone: "cancelled",
        title: "Cancelled",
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
export function generateState(input: {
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
}): GenerateState {
  const reason = !input.saved
    ? `Describe how ${input.name} looks and save it first: the image is made from the saved description.`
    : input.dirty
      ? "Save your changes first: the image is made from the saved description."
      : input.saved.appearance.trim() === ""
        ? MEDIA_ERROR_MESSAGES.APPEARANCE_REQUIRED
        : isActiveJob(input.job)
          ? "A reference image is being generated. Wait for it to finish."
          : generationsLeft(input.generationsUsed) === 0
            ? `You've generated ${MEDIA_LIMITS.regenerationsPerSubject} reference images for ${input.name}, the most allowed.`
            : null;
  const insufficient = reason === null && input.balance !== null && input.balance < input.cost;
  return { reason, insufficient };
}

/**
 * Cancelling works only until the job is first sent to the provider (the
 * server checks; a job queued again after a provider hiccup can't be
 * cancelled, and the page can't tell the two apart), so the button says so.
 */
export const CANCEL_HINT = "You can cancel it until it's first sent to the provider. Cancelled generations are refunded.";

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
