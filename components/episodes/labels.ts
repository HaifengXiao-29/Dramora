import type { CreditOutcome } from "@/components/analyzer/labels";
import type { SceneOperation } from "@/lib/config/episodes";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { creditsLabel, EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * Display labels for the Episode Generator (client-safe). Values come from the
 * episode schema and the version rows; this file only names them for people,
 * in the page's language (`i18n`, English by default; review item R-14).
 */

export { creditsLabel };

/** What a full script includes (shown before writing or rewriting one). */
export function episodeIncludes(i18n: AppI18n = EN_APP): readonly string[] {
  return Object.values(i18n.m.episodes.includes.episode);
}

/** What a full script includes, in English (tests read it; the UI uses episodeIncludes()). */
export const EPISODE_INCLUDES = episodeIncludes();

/** The copy of a paid script change's dialog (what it's called, what it does, what it writes). */
export type ChangeDialogCopy = {
  title: string;
  description: string;
  includes: readonly string[];
  confirmLabel: string;
  directionPlaceholder: string;
};

/** Writing the episode's first script, or rewriting the whole episode. */
export function episodeDialogCopy(episodeNumber: number, hasScript: boolean, i18n: AppI18n = EN_APP): ChangeDialogCopy {
  const copy = hasScript ? i18n.m.episodes.dialogs.rewrite : i18n.m.episodes.dialogs.write;
  return {
    title: t(copy.title, { number: episodeNumber }),
    description: copy.description,
    includes: episodeIncludes(i18n),
    confirmLabel: copy.confirmLabel,
    directionPlaceholder: copy.directionPlaceholder,
  };
}

/** Regenerating one scene, or only its dialogue (the scene's own buttons and "Try again" share it). */
export function sceneDialogCopy(operation: SceneOperation, sceneNumber: number, i18n: AppI18n = EN_APP): ChangeDialogCopy {
  const { dialogs, includes } = i18n.m.episodes;
  const copy = operation === "scene" ? dialogs.scene : dialogs.dialogue;
  return {
    title: t(copy.title, { number: sceneNumber }),
    description: copy.description,
    includes: Object.values(operation === "scene" ? includes.scene : includes.dialogue),
    confirmLabel: copy.confirmLabel,
    directionPlaceholder: copy.directionPlaceholder,
  };
}

/** Why a scene's dialogue can't be rewritten (shown next to its disabled button). */
export function noDialogueReason(i18n: AppI18n = EN_APP): string {
  return i18n.m.episodes.noDialogueReason;
}

/** noDialogueReason() in English (tests read it). */
export const NO_DIALOGUE_REASON = noDialogueReason();

/**
 * Shown in the rewrite, scene and dialogue dialogs when the current version
 * is a text edit: generated changes start from the production breakdown.
 */
export function textEditsWarning(i18n: AppI18n = EN_APP): string {
  return i18n.m.episodes.textEditsWarning;
}

/** textEditsWarning() in English (tests read it). */
export const TEXT_EDITS_WARNING = textEditsWarning();

/** Where an episode's script stands, for badges. */
export type EpisodeState = { kind: "empty" } | { kind: "writing" } | { kind: "ready"; versionNumber: number | null };

export function episodeStateLabel(state: EpisodeState, i18n: AppI18n = EN_APP): string {
  const labels = i18n.m.episodes.state;
  switch (state.kind) {
    case "empty":
      return labels.empty;
    case "writing":
      return labels.writing;
    case "ready":
      return state.versionNumber ? t(labels.version, { number: state.versionNumber }) : labels.ready;
  }
}

type VersionLike = Pick<EpisodeVersionSummary, "kind" | "target" | "baseVersionId">;

/** What a version is, e.g. "Written by AI", "Regenerated scene 4", "Regenerated dialogue in scene 2", "Edited script". */
export function episodeVersionLabel(version: VersionLike, i18n: AppI18n = EN_APP): string {
  const labels = i18n.m.episodes.versionLabel;
  switch (version.kind) {
    case "episode":
      return version.baseVersionId ? labels.rewritten : labels.written;
    case "scene":
      return version.target !== null ? t(labels.scene, { number: version.target }) : labels.anyScene;
    case "dialogue":
      return version.target !== null ? t(labels.dialogue, { number: version.target }) : labels.anyDialogue;
    case "edit":
      return labels.edit;
  }
}

/** What is happening while a script change runs. */
export function episodeWorkingLabel(version: VersionLike, i18n: AppI18n = EN_APP): string {
  const labels = i18n.m.episodes.working;
  switch (version.kind) {
    case "episode":
      return version.baseVersionId ? labels.rewrite : labels.write;
    case "scene":
      return version.target !== null ? t(labels.scene, { number: version.target }) : labels.anyScene;
    case "dialogue":
      return version.target !== null ? t(labels.dialogue, { number: version.target }) : labels.anyDialogue;
    case "edit":
      return labels.edit;
  }
}

/**
 * What a script change cost the user. Edits are free; a failed generation is
 * refunded (or was never charged) — both read as "not charged".
 */
export function episodeCreditOutcome(
  version: Pick<EpisodeVersionSummary, "kind" | "status" | "creditsCharged" | "creditsRefunded">,
  i18n: AppI18n = EN_APP,
): CreditOutcome {
  const copy = i18n.m.episodes.creditOutcome;
  const amount = creditsLabel(version.creditsCharged, i18n);
  if (version.status === "failed") {
    return version.creditsRefunded || version.creditsCharged === 0
      ? { label: copy.notCharged.label, description: copy.notCharged.description, tone: "muted" }
      : {
          label: copy.refundPending.label,
          description: t(copy.refundPending.description, { amount }),
          tone: "warning",
        };
  }
  if (version.kind === "edit" || version.creditsCharged === 0) {
    return { label: copy.free.label, description: copy.free.description, tone: "muted" };
  }
  if (version.status === "processing") {
    return { label: amount, description: t(copy.processing, { amount }), tone: "default" };
  }
  return { label: amount, description: t(copy.charged, { amount }), tone: "default" };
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
