import { cancelHint, creditsLabel, isActiveJob, nameKey, profileForName, quotedName, type JobStatusCopy } from "@/components/media/labels";
import type { EpisodeScript, Scene } from "@/lib/ai/schemas/episode";
import { MEDIA_CREDIT_COSTS, mediaJobCost } from "@/lib/config/credits";
import { MEDIA_LIMITS, type VideoAudioMode } from "@/lib/config/media";
import type { CharacterMedia, ShotJob, ShotJobKind } from "@/lib/db/media";
import { EN_APP, timeOfDayDisplay, type AppI18n } from "@/lib/i18n/app";
import { joinList, t } from "@/lib/i18n/format";
import { describeMediaFailure } from "@/lib/media/errors";

/**
 * Display rules for the episode page's "Video shots" section (client-safe,
 * pure). The server decides everything that matters (access, cost, limits,
 * balance, what a start uses); these only say it to people, and never fake
 * progress: a status says what state the job is in and nothing more. Copy
 * comes from the `media` dictionary in the language `i18n` names (English by
 * default); failure explanations come from describeMediaFailure() as they
 * are. The prompt a new shot starts from (shotPromptDraft) is the script's
 * own text — data, never translated.
 */

export { creditsLabel, isActiveJob };

/** Who makes the clips (the server's answer, getAvailability().video.provider). */
export type VideoProviderKind = "kling" | "simulated";

/** The keyframe's cost (display only — the server charges). */
export const KEYFRAME_COST = mediaJobCost({ kind: "keyframe" });

/**
 * A clip's cost for a length and sound (display only — the server charges
 * the same function's answer), or null for a combination it doesn't price.
 */
export function clipCost(durationSeconds: number, audioMode: VideoAudioMode): number | null {
  try {
    return mediaJobCost({ kind: "video_clip", durationSeconds, audioMode });
  } catch {
    return null;
  }
}

/** The per-second clip prices, for the section's summary. */
export function clipPriceSummary(i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shots.clipPrices, {
    silent: creditsLabel(MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_SILENT, i18n),
    native: creditsLabel(MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_NATIVE_AUDIO, i18n),
  });
}

/** The per-second clip prices in English (kept for older imports; the UI uses clipPriceSummary(i18n)). */
export const CLIP_PRICE_SUMMARY = clipPriceSummary();

export function audioLabel(mode: VideoAudioMode, i18n: AppI18n = EN_APP): string {
  return i18n.m.media.shared.audio[mode === "native" ? "native" : "off"];
}

/** The same inside a sentence ("with sound" / "silent"). */
export function audioInline(mode: VideoAudioMode, i18n: AppI18n = EN_APP): string {
  return i18n.m.media.shared.audioInline[mode === "native" ? "native" : "off"];
}

export function durationLabel(seconds: number, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shared.duration, { seconds });
}

/** A clip's measured length, e.g. "5.0 s" (unknown: null). */
export function measuredDuration(durationMs: number | null, i18n: AppI18n = EN_APP): string | null {
  return durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0
    ? null
    : t(i18n.m.media.shared.duration, { seconds: (durationMs / 1000).toFixed(1) });
}

/** Generations left of one kind for a shot before the regeneration limit. */
export function shotGenerationsLeft(used: number): number {
  return Math.max(0, MEDIA_LIMITS.regenerationsPerSubject - used);
}

/** Action lines a new shot's prompt starts from (after the scene's visual direction). */
const PREFILL_ACTION_LINES = 2;

/**
 * The prompt a new shot of the scene starts with: the scene's visual
 * direction, then its first action lines — what the viewer sees. The user
 * edits it before adding the shot; the scene itself is never changed.
 */
export function shotPromptDraft(scene: Pick<Scene, "visualDirection" | "lines">): string {
  const actions = scene.lines
    .filter((line) => line.kind === "action")
    .slice(0, PREFILL_ACTION_LINES)
    .map((line) => line.text.trim())
    .filter(Boolean);
  return [scene.visualDirection.trim(), ...actions].filter(Boolean).join("\n").slice(0, MEDIA_LIMITS.promptMaxChars);
}

/** One of a scene's characters as the add-shot form offers it. */
export type SceneCastMember = {
  name: string;
  /** The character's visual profile (media_characters id), or null when none was saved yet. */
  characterId: string | null;
  /** Has an approved reference: only then can it be put in a shot (its keyframes use the reference). */
  selectable: boolean;
  /** Why it can't be chosen (null when it can). */
  reason: string | null;
};

/** A scene of the pinned version as the add-shot form shows it. */
export type ShotScene = {
  number: number;
  /** e.g. "Scene 2 · Town archive · Day". */
  label: string;
  promptDraft: string;
  cast: SceneCastMember[];
};

/** e.g. "Scene 2 · Town archive · Day": the location is the script's own text; the time of day is shown in the page's language. */
export function sceneLabel(scene: Pick<Scene, "number" | "location" | "timeOfDay">, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shared.sceneLabel, { number: scene.number, location: scene.location, time: timeOfDayDisplay(scene.timeOfDay, i18n) });
}

/** A scene by its number only (its script couldn't be read), e.g. "Scene 2". */
export function sceneNumberLabel(number: number, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shared.sceneNumber, { number });
}

/** A shot's place in its scene, e.g. "Shot 2". */
export function shotTitle(number: number, i18n: AppI18n = EN_APP): string {
  return t(i18n.m.media.shots.shotTitle, { number });
}

/**
 * The scene's characters (bible names) matched to the story's visual
 * profiles the way the server matches them (by name, case-insensitively);
 * only those with an approved reference can be chosen. `media` null (the
 * profiles couldn't be read): none can.
 */
export function sceneCast(names: readonly string[], media: readonly CharacterMedia[] | null, i18n: AppI18n = EN_APP): SceneCastMember[] {
  const m = i18n.m.media.shots.cast;
  const seen = new Set<string>();
  const cast: SceneCastMember[] = [];
  for (const name of names) {
    const key = nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const profile = media ? profileForName(media, name)?.profile ?? null : null;
    const approved = Boolean(profile?.approvedAssetId);
    cast.push({
      name: name.trim(),
      characterId: profile?.id ?? null,
      selectable: approved,
      reason: media === null ? m.unreadable : !profile ? m.noProfile : approved ? null : m.notApproved,
    });
  }
  return cast;
}

/** The pinned version's scenes for the add-shot form. */
export function shotScenes(script: EpisodeScript, media: readonly CharacterMedia[] | null, i18n: AppI18n = EN_APP): ShotScene[] {
  return script.scenes.map((scene) => ({
    number: scene.number,
    label: sceneLabel(scene, i18n),
    promptDraft: shotPromptDraft(scene),
    cast: sceneCast(scene.characters, media, i18n),
  }));
}

/**
 * The characters a new shot starts with: the scene's first ones that can be
 * chosen, up to the per-shot maximum (the user changes them before adding).
 */
export function defaultCharacters(cast: readonly SceneCastMember[]): string[] {
  return cast
    .filter((member) => member.selectable && member.characterId)
    .slice(0, MEDIA_LIMITS.maxCharactersPerShot)
    .map((member) => member.characterId as string);
}

export type ShotStatusCopy = JobStatusCopy & {
  /** A Cancel button applies (the server checks again): a job never sent to the provider. */
  cancellable: boolean;
  /** Why there is no Cancel for a job still running (a clip at the provider), or null. */
  noCancel: string | null;
};

/**
 * Cancelling works only until a generation is FIRST sent to the provider (the
 * server checks): a keyframe queued again after a provider hiccup was already
 * sent once and can't be cancelled, and the page can't tell the two apart —
 * so the hint never promises more than that (P1.2's CANCEL_HINT wording).
 */
export function shotCancelHint(i18n: AppI18n = EN_APP): string {
  return cancelHint(i18n);
}

/** The hint in English (kept for older imports; the UI uses shotCancelHint(i18n)). */
export const SHOT_CANCEL_HINT = shotCancelHint();

/** Clips can't be cancelled once submitted: Kling has no cancel. */
export function noCancelCopy(provider: VideoProviderKind, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.status.noCancel;
  return provider === "kling" ? m.kling : m.other;
}

/**
 * What a shot's newest keyframe or clip job is doing, or null when there is
 * nothing to say (none yet, or it completed — the result is in the list). A
 * clip waits for a free generation slot before it is sent, then renders at
 * the provider (often several minutes); once it was sent it can't be
 * cancelled. Never a progress figure: there is none to report.
 */
export function shotJobStatusCopy(
  job: ShotJob | null,
  kind: ShotJobKind,
  provider: VideoProviderKind,
  i18n: AppI18n = EN_APP,
): ShotStatusCopy | null {
  if (!job) return null;
  const m = i18n.m.media.status;
  const sentences = { updates: m.updates, refund: m.refundedIfFails };
  const sent = job.submittedAt !== null;
  const noCancel = noCancelCopy(provider, i18n);
  // A keyframe's running states all read the same ("Generating…").
  const keyframeRunning: ShotStatusCopy = {
    tone: "progress",
    title: m.generating,
    description: t(m.keyframeRunning, sentences),
    cancellable: false,
    noCancel: null,
  };
  switch (job.status) {
    case "claimed":
      return {
        tone: "progress",
        title: m.starting,
        description: t(m.claimedDetail, sentences),
        cancellable: false,
        noCancel: null,
      };
    case "queued":
      if (kind === "keyframe") {
        // A job goes back to the queue after a provider hiccup too (the page can't tell): never promise it hasn't run.
        return {
          tone: "progress",
          title: m.queued,
          description: t(m.queuedDetail, sentences),
          cancellable: true,
          noCancel: null,
        };
      }
      return sent
        ? {
            tone: "progress",
            title: m.checkingProvider,
            description: t(m.clipSentQueued, sentences),
            cancellable: false,
            noCancel,
          }
        : {
            tone: "progress",
            title: m.waitingSlot,
            description: t(m.clipWaiting, sentences),
            cancellable: true,
            noCancel: null,
          };
    case "running":
      return kind === "keyframe"
        ? keyframeRunning
        : {
            tone: "progress",
            title: m.sending,
            description: t(m.clipSending, sentences),
            cancellable: false,
            noCancel,
          };
    case "provider_processing":
      return kind === "keyframe"
        ? keyframeRunning
        : {
            tone: "progress",
            title: m.rendering,
            description: t(m.clipRendering, sentences),
            cancellable: false,
            noCancel,
          };
    case "reconciling":
      return kind === "keyframe"
        ? keyframeRunning
        : {
            tone: "progress",
            title: m.checkingProvider,
            description: t(m.clipReconciling, sentences),
            cancellable: false,
            noCancel,
          };
    case "failed":
      return {
        tone: "failed",
        title: kind === "keyframe" ? m.failedKeyframe : m.failedClip,
        // The server's explanation (lib/media/errors.ts; its translation is phase 3's).
        description: describeMediaFailure(job.errorCode, { refunded: job.creditsRefunded }),
        cancellable: false,
        noCancel: null,
      };
    case "cancelled":
      return {
        tone: "cancelled",
        title: m.cancelled,
        description: describeMediaFailure("CANCELLED", { refunded: job.creditsRefunded }),
        cancellable: false,
        noCancel: null,
      };
    default:
      return null;
  }
}

export type ShotGenerateState = {
  /** Why the button is disabled (other than the balance), or null. */
  reason: string | null;
  /** Nothing else blocks it but the balance is below the cost: the card says so and how to get more credits. */
  insufficient: boolean;
};

/**
 * Whether "Generate keyframe" can be used, and if not why (the first reason
 * that applies). The server checks all of it again before charging.
 */
export function keyframeGenerateState(input: {
  /** The direction has edits that aren't saved yet. */
  dirty: boolean;
  /** Names of the shot's characters without an approved reference. */
  missingReferences: readonly string[];
  job: ShotJob | null;
  used: number;
  /** Null when the balance couldn't be read (the server still checks). */
  balance: number | null;
  cost: number;
}, i18n: AppI18n = EN_APP): ShotGenerateState {
  const m = i18n.m.media.shots.keyframeGate;
  const reason = input.dirty
    ? m.dirty
    : input.missingReferences.length > 0
      ? t(m.missing, { names: listNames(input.missingReferences.map((name) => quotedName(name, i18n)), i18n) })
      : isActiveJob(input.job)
        ? m.active
        : shotGenerationsLeft(input.used) === 0
          ? t(m.limit, { limit: MEDIA_LIMITS.regenerationsPerSubject })
          : null;
  return { reason, insufficient: reason === null && input.balance !== null && input.balance < input.cost };
}

/**
 * Whether "Generate clip" can be used, and if not why (the first reason that
 * applies). A clip starts from the shot's approved keyframe. `cost` null:
 * the saved length and sound can't be priced (the server refuses it too).
 */
export function clipGenerateState(input: {
  dirty: boolean;
  keyframeApproved: boolean;
  job: ShotJob | null;
  used: number;
  balance: number | null;
  cost: number | null;
}, i18n: AppI18n = EN_APP): ShotGenerateState {
  const m = i18n.m.media.shots.clipGate;
  const reason = input.dirty
    ? m.dirty
    : !input.keyframeApproved
      ? m.noKeyframe
      : isActiveJob(input.job)
        ? m.active
        : shotGenerationsLeft(input.used) === 0
          ? t(m.limit, { limit: MEDIA_LIMITS.regenerationsPerSubject })
          : input.cost === null
            ? m.unpriced
            : null;
  return {
    reason,
    insufficient: reason === null && input.cost !== null && input.balance !== null && input.balance < input.cost,
  };
}

/** "Mara", "Mara and Jonah", "Mara, Jonah and Wynn" (Chinese: "Mara、Jonah和Wynn"). */
export function listNames(names: readonly string[], i18n: AppI18n = EN_APP): string {
  return joinList(names, "and", i18n.locale);
}

/** A card element that keyboard focus moves to after an action (data-shot-focus). */
export type ShotFocusTarget =
  | "heading"
  | "prompt"
  | "save"
  | "remove"
  | `status:${ShotJobKind}`
  | `generate:${ShotJobKind}`
  | `keyframe:${string}`
  | `take:${string}`;

export type ShotAction =
  | { kind: "approve-keyframe"; assetId: string }
  | { kind: "select-take"; assetId: string }
  | { kind: "cancel"; job: ShotJobKind }
  | { kind: "load-saved" }
  | { kind: "save"; ok: boolean }
  | { kind: "generate"; job: ShotJobKind; ok: boolean }
  /** A removal that was refused or never confirmed: the card stays (a removed one goes: shotRemovalFocusOrder). */
  | { kind: "remove" };

/**
 * Where keyboard focus goes once a shot card's action has finished, so it
 * never drops to the page when the control that was used is disabled
 * meanwhile or goes away: an image's or take's button stays focused (one
 * button per item whatever its label), a cancel moves to the job status
 * (the button disappears), loading the saved direction to the prompt, a
 * saved direction back to Save, a started generation to its status and a
 * refused one back to its button, a refused removal back to Remove. The
 * card's heading is the fallback.
 */
export function focusAfterShotAction(action: ShotAction): ShotFocusTarget {
  switch (action.kind) {
    case "approve-keyframe":
      return `keyframe:${action.assetId}`;
    case "select-take":
      return `take:${action.assetId}`;
    case "cancel":
      return `status:${action.job}`;
    case "load-saved":
      return "prompt";
    case "save":
      return "save";
    case "generate":
      return action.ok ? `status:${action.job}` : `generate:${action.job}`;
    case "remove":
      return "remove";
  }
}

/** The "Video shots" section's focus targets outside the shot cards (data-shots-focus). */
export const SHOTS_FOCUS = { addShot: "add-shot", section: "section" } as const;

/** Shot ids as the page has them (uuids): anything else is never put into a selector. */
const SHOT_ID = /^[0-9A-Za-z-]{1,64}$/;

/**
 * Where keyboard focus goes once a shot was removed — its card goes away
 * with everything in it, so focus must leave it first or it drops to the
 * page: the next shot of the same scene, else the previous one, else the
 * add-shot form, else the section's heading. CSS selectors, in order.
 */
export function shotRemovalFocusOrder(neighbours: { next: string | null; previous: string | null }): string[] {
  const card = (id: string | null) => (id && SHOT_ID.test(id) ? [`[data-shot-id="${id}"] [data-shot-focus="heading"]`] : []);
  return [
    ...card(neighbours.next),
    ...card(neighbours.previous),
    `[data-shots-focus="${SHOTS_FOCUS.addShot}"]`,
    `[data-shots-focus="${SHOTS_FOCUS.section}"]`,
  ];
}

type FocusableLike = { focus(options?: { preventScroll?: boolean }): void };

/** Focuses the first of `selectors` that is on the page and takes focus; false when none did. */
export function focusFirst(root: { querySelector(selector: string): unknown; readonly activeElement: unknown }, selectors: readonly string[]): boolean {
  for (const selector of selectors) {
    const element = root.querySelector(selector) as FocusableLike | null;
    if (!element || typeof element.focus !== "function") continue;
    element.focus();
    if (root.activeElement === element) return true;
  }
  return false;
}
