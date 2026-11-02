import { VIDEO_DURATIONS, type MediaJobKind, type VideoAudioMode } from "@/lib/config/media";
import type { PlanId } from "@/lib/config/plans";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * Credit configuration — the single place to change credit amounts. Business
 * logic lives in lib/credits; this file only holds values and formatting.
 */

/** Credits every new account receives once, at signup. */
export const FREE_SIGNUP_CREDITS = 100;

/** Credits each plan includes. Paid plans renew monthly once billing ships. */
export const PLAN_CREDIT_ALLOWANCES: Record<
  PlanId,
  { credits: number; period: "signup" | "month" }
> = {
  free: { credits: FREE_SIGNUP_CREDITS, period: "signup" },
  creator: { credits: 1_000, period: "month" },
  pro: { credits: 3_000, period: "month" },
  studio: { credits: 7_500, period: "month" },
};

/**
 * Cost per AI operation (PROJECT_SPEC.md §14), charged through the credit
 * service. Release status per tool lives in lib/config/release.ts.
 */
export const CREDIT_COSTS = {
  ANALYZE_DRAMA: 10,
  /** A story bible (overview, characters, world, season arc); also a full regeneration. */
  GENERATE_STORY: 15,
  /** Per started block of EPISODES_PER_OUTLINE_CHARGE episodes. */
  GENERATE_EPISODE_OUTLINE: 20,
  /** Regenerating one character of a story. */
  REGENERATE_STORY_CHARACTER: 5,
  /** Regenerating one episode of an outline. */
  REGENERATE_OUTLINE_EPISODE: 5,
  /** An episode script with its production breakdown; also a full rewrite. */
  GENERATE_EPISODE_SCRIPT: 10,
  /** Regenerating one scene of an episode script; also rewriting only one scene's dialogue. */
  REGENERATE_EPISODE_SCENE: 3,
} as const;

/** Episodes covered by one GENERATE_EPISODE_OUTLINE charge ("per 10-episode outline"). */
export const EPISODES_PER_OUTLINE_CHARGE = 10;

/** Cost of an episode outline: 1–10 episodes = 20, 11–20 = 40, … */
export function episodeOutlineCost(episodeCount: number): number {
  return CREDIT_COSTS.GENERATE_EPISODE_OUTLINE * Math.max(1, Math.ceil(episodeCount / EPISODES_PER_OUTLINE_CHARGE));
}

/**
 * Media generation costs (M11; PROVISIONAL until the Product Owner confirms
 * them — docs/milestones/M11-decision-record.md D-4). Kept apart from
 * CREDIT_COSTS so public pages and their tests don't change. Charged once per
 * media job (one provider task) through the credit service.
 */
export const MEDIA_CREDIT_COSTS = {
  /** A character's or a location's reference image, or a shot's keyframe. */
  IMAGE: 10,
  /** Per second of a clip generated with native audio. */
  VIDEO_PER_SECOND_NATIVE_AUDIO: 20,
  /** Per second of a silent clip. */
  VIDEO_PER_SECOND_SILENT: 15,
} as const;

/**
 * Server-controlled cost of one media job (the UI shows the same number).
 * Throws on anything the media tables would refuse (an unknown kind, a clip
 * duration outside VIDEO_DURATIONS or an unknown audio mode): a cost is never
 * guessed.
 */
export function mediaJobCost(job: { kind: MediaJobKind; durationSeconds?: number; audioMode?: VideoAudioMode }): number {
  switch (job.kind) {
    case "character_reference":
    case "location_reference":
    case "keyframe":
      return MEDIA_CREDIT_COSTS.IMAGE;
    case "video_clip": {
      const duration = job.durationSeconds;
      if (duration === undefined || !(VIDEO_DURATIONS as readonly number[]).includes(duration)) {
        throw new RangeError("mediaJobCost: unsupported clip duration");
      }
      if (job.audioMode === "native") return MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_NATIVE_AUDIO * duration;
      if (job.audioMode === "off") return MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_SILENT * duration;
      throw new RangeError("mediaJobCost: unsupported audio mode");
    }
    default:
      throw new RangeError("mediaJobCost: unknown media job kind");
  }
}

/**
 * Visual bible costs (review item R-15; PROVISIONAL until the Product Owner
 * confirms them — the PO set 10 / 3 / 10 for the plan, 2026-10-13). Text
 * operations (Anthropic) on the story page, behind the media gate: kept apart
 * from CREDIT_COSTS so public pages and their tests don't change, and from
 * MEDIA_CREDIT_COSTS, which prices media jobs (one job = one provider task).
 * A location's reference image is a media job (MEDIA_CREDIT_COSTS.IMAGE).
 */
export const VISUAL_BIBLE_CREDIT_COSTS = {
  /** Looks (appearance, default wardrobe, consistent traits) drafted for every character of the story bible. */
  DRAFT_CAST_LOOKS: 10,
  /** One character's look redrafted, with an optional direction. */
  REDRAFT_CHARACTER_LOOK: 3,
  /** The story's locations extracted from its scripts (phase 2). */
  EXTRACT_LOCATIONS: 10,
} as const;

/**
 * Server-controlled cost of a visual-bible run (the UI shows the same number).
 * Throws on a kind it doesn't know: a cost is never guessed.
 */
export function visualBibleOperationCost(kind: VisualBibleRunKind): number {
  switch (kind) {
    case "cast_looks":
      return VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS;
    case "character_look":
      return VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK;
    case "locations":
      return VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS;
    default:
      throw new RangeError("visualBibleOperationCost: unknown visual bible run kind");
  }
}

export const CREDIT_LIMITS = {
  /** Largest single grant/deduction the app will request (the DB allows more). */
  maxOperationAmount: 1_000_000,
  referenceIdMaxLength: 200,
  descriptionMaxLength: 500,
  /** Serialized metadata size cap (the DB enforces 8 KB). */
  metadataMaxBytes: 4_096,
} as const;

/** Transactions per page on the credit history screen. */
export const CREDIT_HISTORY_PAGE_SIZE = 20;

const creditFormatter = new Intl.NumberFormat("en-US");

/** e.g. 1000 → "1,000". */
export function formatCredits(amount: number): string {
  return creditFormatter.format(amount);
}

/** Signed amount for ledgers, e.g. +100 / −20 (uses a true minus sign). */
export function formatCreditDelta(amount: number): string {
  const magnitude = creditFormatter.format(Math.abs(amount));
  return amount < 0 ? `−${magnitude}` : `+${magnitude}`;
}

/** e.g. "1,000 credits / month" or "100 credits on signup". */
export function formatPlanAllowance(planId: PlanId): string {
  const { credits, period } = PLAN_CREDIT_ALLOWANCES[planId];
  const amount = `${formatCredits(credits)} credits`;
  return period === "month" ? `${amount} / month` : `${amount} on signup`;
}
