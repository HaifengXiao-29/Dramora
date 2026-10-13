import { noDialogueReason, textEditsWarning } from "@/components/episodes/labels";
import { dialogueLineIndices } from "@/lib/ai/schemas/episode";
import { episodeOperationCost } from "@/lib/config/episodes";
import type { EpisodeVersionDetail, EpisodeVersionSummary } from "@/lib/db/episodes";
import { EPISODE_ERROR_MESSAGES } from "@/lib/episodes/errors";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

/** A paid retry of the failed change, as the server decided it. */
export type FailedChangeRetry = {
  /** Server-decided cost of the same operation now (display only — the server charges). */
  cost: number;
  /** Why this change can't run now, beyond the page-wide reasons (e.g. the episode left the outline), or null. */
  disabledReason: string | null;
  /** Shown in the dialog (e.g. text edits won't carry over), or null. */
  warning: string | null;
};

type RetryInput = {
  /** The episode's unresolved failed change. */
  failure: EpisodeVersionSummary;
  /** The current completed version (what the retry builds on), or null. */
  current: EpisodeVersionDetail | null;
  /** Why the whole episode can't be (re)written now (it left the outline, no outline), or null. */
  rewriteDisabledReason: string | null;
  /** The page shows an earlier version read-only: no changing controls there. */
  viewing: boolean;
};

/**
 * What "Try again" on the failed change would run now — the same operation
 * on the same scene, built on the current version: its cost (from config) and
 * why it can't run, beyond the page-wide reasons (no AI provider, a change
 * running, credits). Null when nothing is offered: a failed edit (the editor
 * reported it), a scene change without a scene number, or while an earlier
 * version is on screen (a retry would change the current version, not the
 * one shown). The server checks all of this again when the run is submitted.
 * The reasons and warning are in the page's language (`i18n`); the server's
 * own messages (EPISODE_ERROR_MESSAGES) come as they are.
 */
export function failedChangeRetry(
  { failure, current, rewriteDisabledReason, viewing }: RetryInput,
  i18n: AppI18n = EN_APP,
): FailedChangeRetry | null {
  if (viewing || failure.kind === "edit") return null;
  const warning = current?.kind === "edit" ? textEditsWarning(i18n) : null;
  if (failure.kind === "episode") {
    return { cost: episodeOperationCost("episode"), disabledReason: rewriteDisabledReason, warning };
  }
  if (failure.target === null) return null;
  const scene = current?.script?.scenes.find((candidate) => candidate.number === failure.target) ?? null;
  const disabledReason = !current
    ? EPISODE_ERROR_MESSAGES.NOT_READY
    : !scene
      ? EPISODE_ERROR_MESSAGES.TARGET_NOT_FOUND
      : failure.kind === "dialogue" && dialogueLineIndices(scene).length === 0
        ? noDialogueReason(i18n)
        : null;
  return { cost: episodeOperationCost(failure.kind), disabledReason, warning };
}
