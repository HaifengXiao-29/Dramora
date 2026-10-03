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
 * What a generation changed, e.g. "Original story", "Regenerated episode 4",
 * "Regenerated character: Mara". `characterNames` are the names in the story
 * as it is shown (regenerating a character keeps its name unless directed otherwise).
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
      return version.target !== null ? `Regenerated episode ${version.target}` : "Regenerated episode";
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
      return version.target !== null ? `Rewriting episode ${version.target}` : "Rewriting an episode";
  }
}

export const OPERATION_NOUNS: Record<StoryOperation, string> = {
  story: "story",
  outline: "episode outline",
  character: "character",
  episode: "episode",
};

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
