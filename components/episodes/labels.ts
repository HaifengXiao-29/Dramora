import { creditsLabel, type CreditOutcome } from "@/components/analyzer/labels";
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

/** What a version is, e.g. "Written by AI", "Regenerated scene 4", "Edited script". */
export function episodeVersionLabel(version: VersionLike): string {
  switch (version.kind) {
    case "episode":
      return version.baseVersionId ? "Rewritten by AI" : "Written by AI";
    case "scene":
      return version.target !== null ? `Regenerated scene ${version.target}` : "Regenerated a scene";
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
