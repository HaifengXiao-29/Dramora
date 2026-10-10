import { creditsLabel, type CreditOutcome } from "@/components/analyzer/labels";
import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { StoryOperation } from "@/lib/config/stories";
import type { StoryVersionSummary } from "@/lib/db/stories";

/**
 * Display labels for the Story Generator (client-safe). Values come from the
 * story schema and the version rows; this file only names them for people.
 */

export { creditsLabel };

export const CHARACTER_ROLE_LABELS: Record<(typeof CHARACTER_ROLES)[number], string> = {
  protagonist: "Protagonist",
  antagonist: "Antagonist",
  love_interest: "Love interest",
  ally: "Ally",
  rival: "Rival",
  family: "Family",
  mentor: "Mentor",
  other: "Supporting",
};

/** Where a story stands, for badges. */
export type StoryState =
  | { kind: "draft" }
  | { kind: "generating" }
  | { kind: "generated"; versionNumber: number | null };

export function storyStateLabel(state: StoryState): string {
  switch (state.kind) {
    case "draft":
      return "Draft";
    case "generating":
      return "Generating…";
    case "generated":
      return state.versionNumber ? `Generated · v${state.versionNumber}` : "Generated";
  }
}

type VersionLike = Pick<StoryVersionSummary, "kind" | "target" | "baseVersionId">;

/**
 * What a generation changed, e.g. "Original story", "Regenerated outline
 * entry: episode 4", "Regenerated character: Mara". `characterNames` are the
 * names in the story as it is shown (regenerating a character keeps its name
 * unless directed otherwise). An "episode" generation rewrites one entry of
 * the outline — never the episode's script, which is written separately.
 */
export function versionChangeLabel(version: VersionLike, characterNames: readonly string[] = []): string {
  switch (version.kind) {
    case "story":
      return version.baseVersionId ? "Regenerated story" : "Original story";
    case "outline":
      return "New episode outline";
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      if (name) return `Regenerated character: ${name}`;
      return version.target !== null ? `Regenerated character ${version.target + 1}` : "Regenerated character";
    }
    case "episode":
      return version.target !== null
        ? `Regenerated outline entry: episode ${version.target}`
        : "Regenerated outline entry";
  }
}

/** What is being written while a generation runs. */
export function generatingLabel(version: VersionLike, characterNames: readonly string[] = []): string {
  switch (version.kind) {
    case "story":
      return version.baseVersionId ? "Rewriting the story" : "Writing the story";
    case "outline":
      return "Writing the episode outline";
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      return name ? `Rewriting ${name}` : "Rewriting a character";
    }
    case "episode":
      return version.target !== null
        ? `Rewriting the outline entry for episode ${version.target}`
        : "Rewriting an outline entry";
  }
}

export const OPERATION_NOUNS: Record<StoryOperation, string> = {
  story: "story",
  outline: "episode outline",
  character: "character",
  episode: "outline entry",
};

/**
 * What generating the story does, for its dialogs (the first generation, the
 * story page's "Regenerate story", and trying either again). Regenerating it
 * replaces the visible outline — the new version starts without one — so a
 * story that has an outline says so.
 */
export function storyGenerationDescription({
  regenerate,
  hasOutline,
}: {
  /** There is a current version (this rewrites it). */
  regenerate: boolean;
  /** The current version has an episode outline. */
  hasOutline: boolean;
}): string {
  if (!regenerate) {
    return "Writes the overview, characters, world and season arc from your brief. The episode outline is the next step.";
  }
  return hasOutline
    ? "Writes a new overview, characters, world and season arc from your brief. This starts a new episode outline — the current story and its outline stay in the version history."
    : "Writes a new overview, characters, world and season arc from your brief. The current version stays in the version history.";
}

/**
 * What generating the episode outline does, for its dialogs. `episodeCount`
 * is the brief's (it sets the outline's size and cost).
 */
export function outlineGenerationDescription({
  hasOutline,
  episodeCount,
}: {
  /** The current version already has an outline (this replaces it). */
  hasOutline: boolean;
  episodeCount: number;
}): string {
  return hasOutline
    ? `Writes a new ${episodeCount}-episode outline for the current story. The current outline stays in the version history.`
    : `Plans ${episodeCount} episodes — hook, conflict, key events, reveal and cliffhanger for each — from the current story and your brief.`;
}

/** The dialog copy for trying a failed generation again (a new, separately charged run). */
export type RetryCopy = { title: string; description: string; confirmLabel: string; directionPlaceholder: string };

/** The current version a retry works from, as the page shows it. */
export type RetryContext = {
  /** The current version has an episode outline. */
  hasOutline: boolean;
  /** Episodes the brief asks for (an outline's size and cost). */
  episodeCount: number;
};

const RETRY_NOTE =
  "This is a new generation, charged when it starts and refunded automatically if it fails; you can change the direction first.";

export function retryCopy(version: VersionLike, characterNames: readonly string[], context: RetryContext): RetryCopy {
  switch (version.kind) {
    case "story":
      return {
        title: version.baseVersionId ? "Try regenerating the story again?" : "Try generating the story again?",
        description: `${storyGenerationDescription({ regenerate: version.baseVersionId !== null, hasOutline: context.hasOutline })} ${RETRY_NOTE}`,
        confirmLabel: version.baseVersionId ? "Regenerate story" : "Generate story",
        directionPlaceholder: "e.g. Keep it grounded — no supernatural twists",
      };
    case "outline":
      return {
        title: "Try the episode outline again?",
        description: `${outlineGenerationDescription(context)} ${RETRY_NOTE}`,
        confirmLabel: context.hasOutline ? "Regenerate outline" : "Generate outline",
        directionPlaceholder: "e.g. Put the first big reveal in episode 3",
      };
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      return {
        title: name ? `Try regenerating ${name} again?` : "Try regenerating the character again?",
        description: `Rewrites this character to fit the rest of the story. ${RETRY_NOTE}`,
        confirmLabel: "Regenerate character",
        directionPlaceholder: "e.g. Make them more sympathetic, with a secret tied to the protagonist",
      };
    }
    case "episode":
      return {
        title:
          version.target !== null
            ? `Try regenerating the outline entry for episode ${version.target} again?`
            : "Try regenerating the outline entry again?",
        description: `Rewrites this episode's outline entry to fit the episodes around it (its script isn't changed). ${RETRY_NOTE}`,
        confirmLabel: "Regenerate outline entry",
        directionPlaceholder: "e.g. End on a stronger cliffhanger",
      };
  }
}

/**
 * What a generation cost the user. A failed one is refunded (or was never
 * charged); both read as "not charged".
 */
export function generationCreditOutcome(
  version: Pick<StoryVersionSummary, "status" | "creditsCharged" | "creditsRefunded">,
): CreditOutcome {
  const amount = creditsLabel(version.creditsCharged);
  if (version.status === "failed") {
    return version.creditsRefunded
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
  if (version.status === "processing") {
    return {
      label: amount,
      description: `${amount} charged. They're refunded automatically if the generation doesn't finish.`,
      tone: "default",
    };
  }
  return { label: amount, description: `${amount} charged.`, tone: "default" };
}
