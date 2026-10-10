import { creditsLabel, type CreditOutcome } from "@/components/analyzer/labels";
import type { SceneOperation } from "@/lib/config/episodes";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";

/**
 * Display labels for the Episode Generator (client-safe). Values come from the
 * episode schema and the version rows; this file only names them for people.
 */

export { creditsLabel };

/** What a full script includes (shown before writing or rewriting one). */
export const EPISODE_INCLUDES = [
  "An opening hook and the episode's objective",
  "Short scenes with location, time of day and characters",
  "Action and concise dialogue with emotional direction",
  "Visual and audio direction, transitions and scene hooks",
  "An ending cliffhanger",
] as const;

/** The copy of a paid script change's dialog (what it's called, what it does, what it writes). */
export type ChangeDialogCopy = {
  title: string;
  description: string;
  includes: readonly string[];
  confirmLabel: string;
  directionPlaceholder: string;
};

/** Writing the episode's first script, or rewriting the whole episode. */
export function episodeDialogCopy(episodeNumber: number, hasScript: boolean): ChangeDialogCopy {
  return hasScript
    ? {
        title: `Rewrite episode ${episodeNumber}?`,
        description:
          "Writes a new script for this episode from the story and its current outline. The current version stays in the version history.",
        includes: EPISODE_INCLUDES,
        confirmLabel: "Rewrite episode",
        directionPlaceholder: "e.g. Open on the slap, and give the rival the last word",
      }
    : {
        title: `Write episode ${episodeNumber}'s script`,
        description: "Writes the screenplay and its production breakdown from the story and this episode's outline.",
        includes: EPISODE_INCLUDES,
        confirmLabel: "Write script",
        directionPlaceholder: "e.g. Open on the wedding toast, and keep the dialogue sharp and short",
      };
}

/** Regenerating one scene, or only its dialogue (the scene's own buttons and "Try again" share it). */
export function sceneDialogCopy(operation: SceneOperation, sceneNumber: number): ChangeDialogCopy {
  return operation === "scene"
    ? {
        title: `Regenerate scene ${sceneNumber}?`,
        description:
          "Rewrites this scene to fit the scenes around it. The rest of the script stays the same, and the current version stays in the version history.",
        includes: [
          "Location, time of day and characters",
          "Action and dialogue with emotional direction",
          "Visual and audio direction, transition and scene hook",
        ],
        confirmLabel: "Regenerate scene",
        directionPlaceholder: "e.g. Make the confrontation quieter and colder",
      }
    : {
        title: `Regenerate the dialogue in scene ${sceneNumber}?`,
        description:
          "Rewrites only what the characters say in this scene. Action, staging and directions stay the same, and the current version stays in the version history.",
        includes: ["New words for each dialogue line, said by the same characters", "Emotional and delivery direction for each line"],
        confirmLabel: "Regenerate dialogue",
        directionPlaceholder: "e.g. Make her answers shorter and colder",
      };
}

/** Why a scene's dialogue can't be rewritten (shown next to its disabled button). */
export const NO_DIALOGUE_REASON = "This scene has no dialogue.";

/**
 * Shown in the rewrite, scene and dialogue dialogs when the current version
 * is a text edit: generated changes start from the production breakdown.
 */
export const TEXT_EDITS_WARNING =
  "The current version has text edits. The new version is built from the production breakdown, not your edited text, so it won't include those edits — earlier versions keep them.";

/** Where an episode's script stands, for badges. */
export type EpisodeState = { kind: "empty" } | { kind: "writing" } | { kind: "ready"; versionNumber: number | null };

export function episodeStateLabel(state: EpisodeState): string {
  switch (state.kind) {
    case "empty":
      return "No script";
    case "writing":
      return "Writing…";
    case "ready":
      return state.versionNumber ? `Version ${state.versionNumber}` : "Script ready";
  }
}

type VersionLike = Pick<EpisodeVersionSummary, "kind" | "target" | "baseVersionId">;

/** What a version is, e.g. "Written by AI", "Regenerated scene 4", "Regenerated dialogue in scene 2", "Edited script". */
export function episodeVersionLabel(version: VersionLike): string {
  switch (version.kind) {
    case "episode":
      return version.baseVersionId ? "Rewritten by AI" : "Written by AI";
    case "scene":
      return version.target !== null ? `Regenerated scene ${version.target}` : "Regenerated a scene";
    case "dialogue":
      return version.target !== null ? `Regenerated dialogue in scene ${version.target}` : "Regenerated a scene's dialogue";
    case "edit":
      return "Edited script";
  }
}

/** What is happening while a script change runs. */
export function episodeWorkingLabel(version: VersionLike): string {
  switch (version.kind) {
    case "episode":
      return version.baseVersionId ? "Rewriting the script" : "Writing the script";
    case "scene":
      return version.target !== null ? `Regenerating scene ${version.target}` : "Regenerating a scene";
    case "dialogue":
      return version.target !== null ? `Rewriting the dialogue in scene ${version.target}` : "Rewriting a scene's dialogue";
    case "edit":
      return "Saving your edit";
  }
}

/**
 * What a script change cost the user. Edits are free; a failed generation is
 * refunded (or was never charged) — both read as "not charged".
 */
export function episodeCreditOutcome(
  version: Pick<EpisodeVersionSummary, "kind" | "status" | "creditsCharged" | "creditsRefunded">,
): CreditOutcome {
  const amount = creditsLabel(version.creditsCharged);
  if (version.status === "failed") {
    return version.creditsRefunded || version.creditsCharged === 0
      ? {
          label: "Not charged",
          description: "You weren't charged for this attempt — any credits taken were refunded.",
          tone: "muted",
        }
      : {
          label: "Refund pending",
          description: `A refund of ${amount} for this attempt is pending and is retried automatically.`,
          tone: "warning",
        };
  }
  if (version.kind === "edit" || version.creditsCharged === 0) {
    return { label: "Free", description: "Edits are free.", tone: "muted" };
  }
  if (version.status === "processing") {
    return {
      label: amount,
      description: `${amount} charged. They're refunded automatically if the change doesn't finish.`,
      tone: "default",
    };
  }
  return { label: amount, description: `${amount} charged.`, tone: "default" };
}

/** The episode workspace URL (optionally showing an earlier version). */
export function episodePath(storyId: string, episodeNumber: number, versionId?: string | null): string {
  const base = `/dashboard/stories/${storyId}/episodes/${episodeNumber}`;
  return versionId ? `${base}?version=${encodeURIComponent(versionId)}` : base;
}

/**
 * A safe, readable download name, e.g. "the-heiress-returns-ep3-v2.txt".
 * Titles without Latin letters or digits fall back to "episode".
 */
export function scriptFileName(
  storyTitle: string,
  episodeNumber: number,
  versionNumber: number | null,
  extension: "txt" | "json",
): string {
  const slug = storyTitle
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  const version = versionNumber ? `-v${versionNumber}` : "";
  return `${slug || "episode"}-ep${episodeNumber}${version}.${extension}`;
}
