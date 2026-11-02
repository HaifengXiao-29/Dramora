import { generationsLeft, isActiveJob, joined, type GenerateState } from "@/components/media/labels";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import type { LocationMediaJob } from "@/lib/db/media";
import { EN_APP, creditsLabel, timeOfDayDisplay, type AppI18n } from "@/lib/i18n/app";
import { plural, t } from "@/lib/i18n/format";
import { describeLocationFailure } from "@/lib/visual-bible/errors";
import type {
  ExtractLocationsActionResult,
  FailedLookRun,
  LocationEditActionResult,
  LocationScene,
  LocationSceneSummary,
  StoryLocations,
} from "@/lib/visual-bible/types";

/**
 * Display rules for the story page's Locations subsection (review item
 * R-15, phase 2; client-safe, pure): the paid extraction's button and gate,
 * the header's scene counts, a scene's label and its "Move to…" choices,
 * and what a failed extraction or a finished edit says. The server decides
 * everything that matters — access, cost, the run in progress, the balance,
 * the revisions — and checks it again; these only say it. Copy: the
 * `media.locations` dictionary; failure explanations come from
 * describeLocationFailure() as they are (lib/visual-bible/errors.ts,
 * translated in i18n phase 3).
 */

/** The visual-bible run in progress for the story (any kind: one at a time per story). */
export type VisualBibleRunInProgress = NonNullable<StoryLocations["processing"]>;

/** The "Move to…" choice that puts a scene under "No location" (a location id is a UUID, never this). */
export const NO_LOCATION_VALUE = "no-location";

/** The header's button: "Extract locations" before the story has any, "Extract again" after. */
export function extractLabel(hasLocations: boolean, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.locations;
  return hasLocations ? m.extractAgain : m.extract;
}

/** The dialog's title and confirm label, for a first or a later extraction. */
export function extractDialogCopy(hasLocations: boolean, i18n: AppI18n = EN_APP): { title: string; confirm: string } {
  const m = i18n.m.media.locations.dialog;
  return hasLocations ? { title: m.againTitle, confirm: m.againConfirm } : { title: m.title, confirm: m.confirm };
}

/**
 * The header's counts of the current scripts' scenes: how many aren't
 * mapped yet and how many are based on an earlier script (both are what an
 * extraction maps), "every scene is mapped", or — with no scene at all —
 * that there is no script to read yet.
 */
export function locationSummaryLines(summary: LocationSceneSummary, i18n: AppI18n = EN_APP): string[] {
  const m = i18n.m.media.locations.summary;
  if (summary.scenes === 0) return [m.noScenes];
  const lines: string[] = [];
  if (summary.notMapped > 0) lines.push(plural(m.notMapped, summary.notMapped, i18n.locale));
  if (summary.outdated > 0) lines.push(plural(m.outdated, summary.outdated, i18n.locale));
  return lines.length > 0 ? lines : [m.allMapped];
}

export type LocationExtractGate = {
  /** Why the button is disabled (other than the balance), or null. */
  reason: string | null;
  /** Nothing else blocks it but the balance is below the cost: the dialog says so and how to get more credits. */
  insufficient: boolean;
};

/**
 * Whether an extraction can be started, and if not why (the first reason
 * that applies). `blockedReason` is the page's (no AI provider, a story
 * generation running). The server checks all of it again before charging
 * (GENERATION_IN_PROGRESS, NO_SCRIPTS, NOTHING_TO_EXTRACT, LOCATION_LIMIT).
 */
export function locationExtractGate(
  input: {
    blockedReason: string | null;
    /** Another AI draft started in this tab is running (its actions run one at a time). */
    runningHere: boolean;
    /** The kind of the visual-bible run in progress on the server (another tab, or before a reload), or null. */
    processing: VisualBibleRunInProgress["kind"] | null;
    summary: LocationSceneSummary;
    /** Locations the story has. */
    locationCount: number;
    /** Null when the balance couldn't be read (the server still checks). */
    balance: number | null;
    cost: number;
  },
  i18n: AppI18n = EN_APP,
): LocationExtractGate {
  const m = i18n.m.media.locations.gate;
  const reason =
    input.blockedReason ??
    (input.runningHere
      ? m.runningHere
      : input.processing === "locations"
        ? m.processing
        : input.processing !== null
          ? m.looksProcessing
          : input.summary.scenes === 0
            ? m.noScenes
            : input.summary.unmapped === 0
              ? m.allMapped
              : input.locationCount >= VISUAL_BIBLE_LOCATION_LIMITS.perStory
                ? t(m.limit, { limit: VISUAL_BIBLE_LOCATION_LIMITS.perStory })
                : null);
  return { reason, insufficient: reason === null && input.balance !== null && input.balance < input.cost };
}

/**
 * Why the cast's AI drafts can't start because of locations: the page's own
 * reason first, then an extraction running in this tab or on the server
 * (one visual-bible run per story at a time), else null.
 */
export function looksBlockedReason(
  pageReason: string | null,
  input: { extractingHere: boolean; locationsProcessing: boolean },
  i18n: AppI18n = EN_APP,
): string | null {
  return pageReason ?? (input.extractingHere || input.locationsProcessing ? i18n.m.media.locations.busy.looks : null);
}

/** "Episode 2 · Scene 3" — a scene's name in lists, links and labels. */
export function locationSceneLabel(scene: Pick<LocationScene, "episodeNumber" | "sceneNumber">, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.locations.scene.label, { episode: scene.episodeNumber, scene: scene.sceneNumber });
}

/**
 * What the script says about the scene's place and time, e.g. "Su family
 * ballroom · Night": the current script's, or — `earlier`, for a scene shown
 * as based on an earlier script — what that script said (its mapping's
 * snapshot; never shown as current).
 */
export function locationSceneDetail(
  scene: Pick<LocationScene, "location" | "timeOfDay" | "earlier">,
  i18n: AppI18n = EN_APP,
  earlier = false,
): string {
  const source = earlier && scene.earlier ? scene.earlier : scene;
  return t(i18n.m.media.locations.scene.detail, { location: source.location, time: timeOfDayDisplay(source.timeOfDay, i18n) });
}

/** Where a listed scene stands now: under a location, under "No location", or with no mapping of its current script. */
export type ScenePlacement = { kind: "location"; locationId: string } | { kind: "none" } | { kind: "unmapped" };

export type MoveOption = { value: string; label: string };

/**
 * A scene's "Move to…" choices: every location of the story except the one
 * it is mapped to, then "No location" unless it is already there. A scene
 * with no mapping of its current script (not mapped yet, or based on an
 * earlier script) can go anywhere — choosing the location an earlier script
 * gave it confirms that location for the current script.
 */
export function moveOptions(
  placement: ScenePlacement,
  locations: readonly { id: string; name: string }[],
  i18n: AppI18n = EN_APP,
): MoveOption[] {
  const options = locations
    .filter((location) => !(placement.kind === "location" && placement.locationId === location.id))
    .map((location) => ({ value: location.id, label: location.name }));
  if (placement.kind !== "none") options.push({ value: NO_LOCATION_VALUE, label: i18n.m.media.locations.scene.noLocation });
  return options;
}

/** What a "Move to…" choice sends as the scene's location (null: "No location"). */
export function moveTarget(value: string): string | null {
  return value === NO_LOCATION_VALUE ? null : value;
}

/** Locations a location can be merged into: every other location of the story. */
export function mergeTargets(locationId: string, locations: readonly { id: string; name: string }[]): MoveOption[] {
  return locations.filter((location) => location.id !== locationId).map((location) => ({ value: location.id, label: location.name }));
}

/**
 * The line about a failed extraction: what happened (the server's
 * explanation) and what it means for the user's credits, worded as the
 * run's refund state says — nothing charged, refunded (the looks' credit
 * sentences: the same paid flow), or a refund of this extraction pending.
 */
export function locationFailureCopy(failure: FailedLookRun, i18n: AppI18n = EN_APP): { title: string; description: string } {
  const credits = i18n.m.media.looks.failure;
  const sentence =
    failure.creditsCharged <= 0
      ? credits.notCharged
      : failure.refunded
        ? credits.refunded
        : t(i18n.m.media.locations.failure.pending, { amount: creditsLabel(failure.creditsCharged, i18n) });
  return {
    title: i18n.m.media.locations.failure.title,
    description: joined(describeLocationFailure(failure.errorCode), sentence, i18n),
  };
}

/** The toast after an extraction the server accepted (a replay says the same), with the scenes it couldn't place. */
export function extractOutcomeMessage(result: Extract<ExtractLocationsActionResult, { status: "ok" }>, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.locations.outcome;
  const unplaced = result.summary?.unplacedScenes ?? 0;
  return unplaced > 0 ? joined(m.extracted, plural(m.unplaced, unplaced, i18n.locale), i18n) : m.extracted;
}

/** The toast after a free location change the server accepted ("Nothing changed." when it changed nothing). */
export function editOutcomeMessage(result: Extract<LocationEditActionResult, { status: "ok" }>, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.locations.outcome;
  if (!result.changed) return m.unchanged;
  switch (result.outcome) {
    case "location_created":
      return m.created;
    case "location_saved":
      return m.saved;
    case "scene_moved":
      return m.moved;
    case "locations_merged":
      return m.merged;
    case "location_removed":
      return m.removed;
  }
}

/**
 * Whether a location's "Generate reference" (R-15 phase 3) can be used, and
 * if not why (the first reason that applies): the image is made from the
 * saved text, so unsaved edits and an empty saved description block it, as
 * do a job in progress and the regeneration limit; the balance last. The
 * server checks all of it again before charging (LOCATION_CHANGED,
 * DESCRIPTION_REQUIRED, …).
 */
export function locationGenerateState(
  input: {
    name: string;
    /** The saved description (what the image is made from). */
    savedDescription: string;
    /** The card's form has changes that aren't saved yet. */
    dirty: boolean;
    job: Pick<LocationMediaJob, "status"> | null;
    generationsUsed: number;
    /** Null when the balance couldn't be read (the server still checks). */
    balance: number | null;
    cost: number;
  },
  i18n: AppI18n = EN_APP,
): GenerateState {
  const m = i18n.m.media.locations.card.references.gate;
  const reason = input.dirty
    ? m.dirty
    : input.savedDescription.trim() === ""
      ? m.noDescription
      : isActiveJob(input.job)
        ? m.active
        : generationsLeft(input.generationsUsed) === 0
          ? t(m.limit, { limit: MEDIA_LIMITS.regenerationsPerSubject, name: input.name })
          : null;
  const insufficient = reason === null && input.balance !== null && input.balance < input.cost;
  return { reason, insufficient };
}
