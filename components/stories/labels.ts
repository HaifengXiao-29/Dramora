import type { CreditOutcome } from "@/components/analyzer/labels";
import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { StoryOperation } from "@/lib/config/stories";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";

/**
 * Display labels for the Story Generator (client-safe). Values come from the
 * story schema and the version rows; this file only names them for people,
 * in the page's language (`i18n`, English by default — lib/i18n/app.ts).
 */

export { creditsLabel };

type CharacterRole = (typeof CHARACTER_ROLES)[number];

/** English role names (kept for old imports; the UI uses characterRoleLabel). */
export const CHARACTER_ROLE_LABELS: Record<CharacterRole, string> = { ...EN_APP.m.stories.labels.roles };

/** A character's role, e.g. "Protagonist". */
export function characterRoleLabel(role: CharacterRole, i18n: AppI18n = EN_APP): string {
  return i18n.m.stories.labels.roles[role];
}

/** Where a story stands, for badges. */
export type StoryState =
  | { kind: "draft" }
  | { kind: "generating" }
  | { kind: "generated"; versionNumber: number | null };

export function storyStateLabel(state: StoryState, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.stories.labels.state;
  switch (state.kind) {
    case "draft":
      return m.draft;
    case "generating":
      return m.generating;
    case "generated":
      return state.versionNumber ? t(m.generatedVersion, { version: state.versionNumber }) : m.generated;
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
export function versionChangeLabel(
  version: VersionLike,
  characterNames: readonly string[] = [],
  i18n: AppI18n = EN_APP,
): string {
  const m = i18n.m.stories.labels.change;
  switch (version.kind) {
    case "story":
      return version.baseVersionId ? m.storyRegenerated : m.storyOriginal;
    case "outline":
      return m.outline;
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      if (name) return t(m.characterNamed, { name });
      return version.target !== null ? t(m.characterNumbered, { number: version.target + 1 }) : m.character;
    }
    case "episode":
      return version.target !== null ? t(m.episodeNumbered, { number: version.target }) : m.episode;
  }
}

/** What is being written while a generation runs. */
export function generatingLabel(
  version: VersionLike,
  characterNames: readonly string[] = [],
  i18n: AppI18n = EN_APP,
): string {
  const m = i18n.m.stories.labels.generating;
  switch (version.kind) {
    case "story":
      return version.baseVersionId ? m.storyRewrite : m.storyWrite;
    case "outline":
      return m.outline;
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      return name ? t(m.characterNamed, { name }) : m.character;
    }
    case "episode":
      return version.target !== null ? t(m.episodeNumbered, { number: version.target }) : m.episode;
  }
}

/** English operation names (kept for old imports; the UI uses operationNouns). */
export const OPERATION_NOUNS: Record<StoryOperation, string> = { ...EN_APP.m.stories.labels.operationNouns };

/** What each operation writes, e.g. "episode outline", in the page's language. */
export function operationNouns(i18n: AppI18n = EN_APP): Readonly<Record<StoryOperation, string>> {
  return i18n.m.stories.labels.operationNouns;
}

/**
 * What generating the story does, for its dialogs (the first generation, the
 * story page's "Regenerate story", and trying either again). Regenerating it
 * replaces the visible outline — the new version starts without one — so a
 * story that has an outline says so.
 */
export function storyGenerationDescription(
  {
    regenerate,
    hasOutline,
  }: {
    /** There is a current version (this rewrites it). */
    regenerate: boolean;
    /** The current version has an episode outline. */
    hasOutline: boolean;
  },
  i18n: AppI18n = EN_APP,
): string {
  const m = i18n.m.stories.labels.storyDescription;
  if (!regenerate) return m.first;
  return hasOutline ? m.regenerateWithOutline : m.regenerate;
}

/**
 * What generating the episode outline does, for its dialogs. `episodeCount`
 * is the brief's (it sets the outline's size and cost).
 */
export function outlineGenerationDescription(
  {
    hasOutline,
    episodeCount,
  }: {
    /** The current version already has an outline (this replaces it). */
    hasOutline: boolean;
    episodeCount: number;
  },
  i18n: AppI18n = EN_APP,
): string {
  const m = i18n.m.stories.labels.outlineDescription;
  return t(hasOutline ? m.replace : m.new, { count: formatNumber(episodeCount, i18n.locale) });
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

export function retryCopy(
  version: VersionLike,
  characterNames: readonly string[],
  context: RetryContext,
  i18n: AppI18n = EN_APP,
): RetryCopy {
  const { retry: m } = i18n.m.stories.labels;
  const actions = i18n.m.stories.actions;
  const placeholders = i18n.m.stories.directionPlaceholders;
  const withNote = (description: string) => t(m.withNote, { description, note: m.note });
  switch (version.kind) {
    case "story":
      return {
        title: version.baseVersionId ? m.storyRegenerateTitle : m.storyGenerateTitle,
        description: withNote(
          storyGenerationDescription({ regenerate: version.baseVersionId !== null, hasOutline: context.hasOutline }, i18n),
        ),
        confirmLabel: version.baseVersionId ? actions.regenerateStory : actions.generateStory,
        directionPlaceholder: placeholders.storyGenerate,
      };
    case "outline":
      return {
        title: m.outlineTitle,
        description: withNote(outlineGenerationDescription(context, i18n)),
        confirmLabel: context.hasOutline ? actions.regenerateOutline : actions.generateOutline,
        directionPlaceholder: placeholders.outlineGenerate,
      };
    case "character": {
      const name = version.target !== null ? characterNames[version.target] : undefined;
      return {
        title: name ? t(m.characterNamedTitle, { name }) : m.characterTitle,
        description: withNote(m.characterDescription),
        confirmLabel: actions.regenerateCharacter,
        directionPlaceholder: placeholders.character,
      };
    }
    case "episode":
      return {
        title: version.target !== null ? t(m.episodeNumberedTitle, { number: version.target }) : m.episodeTitle,
        description: withNote(m.episodeDescription),
        confirmLabel: actions.regenerateOutlineEntry,
        directionPlaceholder: placeholders.episode,
      };
  }
}

/**
 * What a generation cost the user. A failed one is refunded (or was never
 * charged); both read as "not charged".
 */
export function generationCreditOutcome(
  version: Pick<StoryVersionSummary, "status" | "creditsCharged" | "creditsRefunded">,
  i18n: AppI18n = EN_APP,
): CreditOutcome {
  const m = i18n.m.stories.labels.credit;
  const amount = creditsLabel(version.creditsCharged, i18n);
  if (version.status === "failed") {
    return version.creditsRefunded
      ? { label: m.notCharged, description: m.notChargedDescription, tone: "muted" }
      : { label: m.refundPending, description: t(m.refundPendingDescription, { amount }), tone: "warning" };
  }
  if (version.status === "processing") {
    return { label: amount, description: t(m.processingDescription, { amount }), tone: "default" };
  }
  return { label: amount, description: t(m.chargedDescription, { amount }), tone: "default" };
}
