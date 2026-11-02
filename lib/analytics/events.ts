import { z } from "zod";

import { ANALYZER_ERROR_MESSAGES, type AnalyzerErrorCode } from "@/lib/analyzer/errors";
import { SUBSCRIPTION_STATUSES } from "@/lib/billing/types";
import { SOURCE_KINDS } from "@/lib/config/analyzer";
import { CREDIT_LIMITS } from "@/lib/config/credits";
import { EPISODE_OPERATIONS, type EpisodeOperation } from "@/lib/config/episodes";
import { MEDIA_JOB_KINDS } from "@/lib/config/media";
import { PAID_PLAN_IDS } from "@/lib/config/plans";
import { STORY_OPERATIONS, type StoryOperation } from "@/lib/config/stories";
import { DEDUCTION_TYPES } from "@/lib/credits/types";
import { EPISODE_ERROR_MESSAGES, type EpisodeErrorCode } from "@/lib/episodes/errors";
import { MEDIA_ERROR_MESSAGES, type MediaErrorCode } from "@/lib/media/errors";
import { STORY_ERROR_MESSAGES, type StoryErrorCode } from "@/lib/stories/errors";
import { VISUAL_BIBLE_ERROR_MESSAGES, type VisualBibleErrorCode } from "@/lib/visual-bible/errors";
import type { VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * THE analytics event catalog. Every product event the app records is
 * defined here — never pass ad-hoc event names or properties elsewhere.
 *
 * Privacy rules (enforced by tests/analytics-events.test.ts):
 *   - User events carry only the internal user id (set by the server from the
 *     session or a verified webhook) plus the properties below.
 *   - Properties are small, typed and bounded: enums, booleans and integers.
 *     No free text, and never emails, names, titles, premises, scripts, IP
 *     addresses, user agents or cookies.
 *   - Schemas are strict: unknown keys are rejected, so nothing extra leaks in.
 *   - Anonymous traffic (page_viewed) is aggregate only: a daily count per
 *     published public page (lib/analytics/pages.ts — the exact server-side
 *     list; lib/analytics/paths.ts is the browser's pre-filter), with no identifiers.
 *
 * Changing an event's meaning? Add a new event instead, so old rows stay comparable.
 *
 * Stored rows are capped per user per day (RATE_LIMITS.analyticsEvents, in
 * lib/analytics/index.ts); refusals that started nothing record no event.
 */

function codes<T extends string>(messages: Record<T, string>): [T, ...T[]] {
  return Object.keys(messages) as [T, ...T[]];
}

/** Failure reasons are error codes (never messages), plus INTERNAL for unexpected errors. */
const analyzerFailureReason = z.enum([...codes<AnalyzerErrorCode>(ANALYZER_ERROR_MESSAGES), "INTERNAL"]);
const storyFailureReason = z.enum([...codes<StoryErrorCode>(STORY_ERROR_MESSAGES), "INTERNAL"]);
const episodeFailureReason = z.enum([...codes<EpisodeErrorCode>(EPISODE_ERROR_MESSAGES), "INTERNAL"]);
const mediaStartFailureReason = z.enum([...codes<MediaErrorCode>(MEDIA_ERROR_MESSAGES), "INTERNAL"]);
// The errors module has an INTERNAL code of its own (a stored failure), so no second one is added.
const visualBibleFailureReason = z.enum(codes<VisualBibleErrorCode>(VISUAL_BIBLE_ERROR_MESSAGES));

const storyOperation = z.enum(STORY_OPERATIONS as [StoryOperation, ...StoryOperation[]]);
const episodeOperation = z.enum(EPISODE_OPERATIONS as [EpisodeOperation, ...EpisodeOperation[]]);
const mediaJobKind = z.enum(MEDIA_JOB_KINDS);
/** The visual bible's run kinds (review item R-15): a whole-cast looks draft, one character's redraft, a location extraction. */
export const VISUAL_BIBLE_OPERATIONS = ["cast_looks", "character_look", "locations"] as const satisfies readonly VisualBibleRunKind[];
const visualBibleOperation = z.enum(VISUAL_BIBLE_OPERATIONS);
const sourceKind = z.enum(SOURCE_KINDS.map((kind) => kind.value) as [string, ...string[]]);
const paidPlan = z.enum(PAID_PLAN_IDS);
const creditAmount = z.int().positive().max(CREDIT_LIMITS.maxOperationAmount);

/** Which product feature a credit deduction paid for (derived from the credit metadata). */
export const CREDIT_FEATURES = ["analyzer", "story", "episode", "media", "visual_bible", "other"] as const;
/**
 * The operation a credit deduction paid for (derived from the credit metadata).
 * Media jobs: "image" (a character reference or a keyframe) and "video" (a clip).
 * The visual bible: "cast_looks" (every character's look), "character_look" (one redrafted)
 * and "locations" (the story's locations extracted).
 */
export const CREDIT_OPERATIONS = [
  "analyze_drama",
  ...STORY_OPERATIONS,
  "scene",
  "dialogue",
  "image",
  "video",
  ...VISUAL_BIBLE_OPERATIONS,
  "other",
] as const;

export type AnalyticsScope = "user" | "anonymous";

type EventDefinition = {
  /** "user": one row per event with the internal user id. "anonymous": aggregate daily counts only. */
  scope: AnalyticsScope;
  description: string;
  properties: z.ZodObject;
};

export const ANALYTICS_EVENTS = {
  signup: {
    scope: "user",
    description: "A new account was created with email and password.",
    properties: z.strictObject({ method: z.enum(["email"]) }),
  },
  project_created: {
    scope: "user",
    description: "The user created a project.",
    properties: z.strictObject({}),
  },
  analyzer_started: {
    scope: "user",
    description:
      "A new (not replayed) drama analysis was submitted and not refused up front (per-user limits, analyzer unavailable).",
    properties: z.strictObject({ source_kind: sourceKind, with_project: z.boolean() }),
  },
  analyzer_completed: {
    scope: "user",
    description: "A drama analysis finished and was saved.",
    properties: z.strictObject({ source_kind: sourceKind }),
  },
  analyzer_failed: {
    scope: "user",
    description:
      "A drama analysis could not be completed (nothing stays charged). Refusals that started nothing aren't recorded; insufficient credits is.",
    properties: z.strictObject({ source_kind: sourceKind, reason: analyzerFailureReason }),
  },
  story_generated: {
    scope: "user",
    description: "A story generation (story, outline, character or outline episode) completed.",
    properties: z.strictObject({ operation: storyOperation, new_story: z.boolean() }),
  },
  story_generation_failed: {
    scope: "user",
    description:
      "A story generation failed (nothing stays charged). Refusals that started nothing (limits, stale page, missing story or part) aren't recorded; insufficient credits is.",
    properties: z.strictObject({ operation: storyOperation, reason: storyFailureReason }),
  },
  episode_generated: {
    scope: "user",
    description: "An episode script (or one of its scenes, or a scene's dialogue) was generated.",
    properties: z.strictObject({ operation: episodeOperation }),
  },
  episode_generation_failed: {
    scope: "user",
    description:
      "An episode script generation failed (nothing stays charged). Refusals that started nothing (limits, stale page, missing story, outline or scene, a scene without dialogue, version cap) aren't recorded; insufficient credits is.",
    properties: z.strictObject({ operation: episodeOperation, reason: episodeFailureReason }),
  },
  episode_edited: {
    scope: "user",
    description: "The user saved an edit of an episode script as a new version.",
    properties: z.strictObject({}),
  },
  visual_bible_generated: {
    scope: "user",
    description:
      "A visual bible draft completed: looks drafted for the whole cast, one character's look redrafted, or the story's locations extracted.",
    properties: z.strictObject({ operation: visualBibleOperation }),
  },
  visual_bible_generation_failed: {
    scope: "user",
    description:
      "A visual bible draft failed (nothing stays charged), including one that drafted no look at all (REFUSED). Refusals that started nothing (no media access, media unavailable, limits, stale page, missing story, bible, character or scripts, a character the story makes a minor, nothing to extract, the location limit, a run in progress) aren't recorded; insufficient credits is.",
    properties: z.strictObject({ operation: visualBibleOperation, reason: visualBibleFailureReason }),
  },
  media_job_started: {
    scope: "user",
    description:
      "A new (not replayed) paid media job (a character or location reference image, keyframe or clip) was charged and queued.",
    properties: z.strictObject({ kind: mediaJobKind }),
  },
  media_job_start_failed: {
    scope: "user",
    description:
      "Starting a paid media job failed (nothing stays charged). Refusals that started nothing (no access, media unavailable, missing or changed character, location or shot, a location without a description, missing approved reference or keyframe, a busy subject or story, limits — also limits that couldn't be checked — and spending caps) aren't recorded; insufficient credits is.",
    properties: z.strictObject({ kind: mediaJobKind, reason: mediaStartFailureReason }),
  },
  media_reference_approved: {
    scope: "user",
    description: "The user approved one of a character's reference images as its visual reference.",
    properties: z.strictObject({}),
  },
  media_location_reference_approved: {
    scope: "user",
    description: "The user approved one of a location's reference images as its visual reference (not recorded for a clear or a no-op).",
    properties: z.strictObject({}),
  },
  media_keyframe_approved: {
    scope: "user",
    description: "The user approved one of a shot's keyframes as the first frame its clips start from (not recorded for a clear or a no-op).",
    properties: z.strictObject({}),
  },
  media_take_selected: {
    scope: "user",
    description: "The user selected one of a shot's clips as its take (not recorded for a clear or a no-op).",
    properties: z.strictObject({}),
  },
  credits_used: {
    scope: "user",
    description: "Credits were deducted (first application only, never an idempotent replay).",
    properties: z.strictObject({
      amount: creditAmount,
      type: z.enum(DEDUCTION_TYPES),
      feature: z.enum(CREDIT_FEATURES),
      operation: z.enum(CREDIT_OPERATIONS),
    }),
  },
  credits_refunded: {
    scope: "user",
    description: "A failed run's charge was refunded (first application only); with credits_used, gives net usage.",
    properties: z.strictObject({
      amount: creditAmount,
      feature: z.enum(CREDIT_FEATURES),
    }),
  },
  checkout_started: {
    scope: "user",
    description: "A Stripe Checkout session was created for a paid plan.",
    properties: z.strictObject({ plan: paidPlan }),
  },
  checkout_completed: {
    scope: "user",
    description: "A subscription Checkout completed (first processing of the verified Stripe event).",
    properties: z.strictObject({ plan: paidPlan.optional(), status: z.enum(SUBSCRIPTION_STATUSES).optional() }),
  },
  subscription_paid: {
    scope: "user",
    description:
      "A subscription's first invoice was paid and its plan credits granted (first grant only, never a webhook retry or refresh).",
    properties: z.strictObject({ plan: paidPlan }),
  },
  page_viewed: {
    scope: "anonymous",
    description: "A visit to an allow-listed public page, counted per day and path only.",
    properties: z.strictObject({}),
  },
} as const satisfies Record<string, EventDefinition>;

export type AnalyticsEventName = keyof typeof ANALYTICS_EVENTS;

/** Events recorded per user through track(). */
export type UserEventName = {
  [E in AnalyticsEventName]: (typeof ANALYTICS_EVENTS)[E]["scope"] extends "user" ? E : never;
}[AnalyticsEventName];

export type AnalyticsProperties<E extends AnalyticsEventName> = z.input<(typeof ANALYTICS_EVENTS)[E]["properties"]>;

export const ANALYTICS_EVENT_NAMES = Object.keys(ANALYTICS_EVENTS) as AnalyticsEventName[];

export function isAnalyticsEventName(value: unknown): value is AnalyticsEventName {
  return typeof value === "string" && Object.hasOwn(ANALYTICS_EVENTS, value);
}

export function isUserEventName(value: unknown): value is UserEventName {
  return isAnalyticsEventName(value) && ANALYTICS_EVENTS[value].scope === "user";
}

export type ParsedEventProperties =
  | { success: true; data: Record<string, unknown> }
  | { success: false; fields: string[] };

/** Validates an event's properties against its catalog schema (field names only on failure). */
export function parseEventProperties(event: AnalyticsEventName, properties: unknown): ParsedEventProperties {
  const result = ANALYTICS_EVENTS[event].properties.safeParse(properties ?? {});
  if (result.success) return { success: true, data: result.data as Record<string, unknown> };
  const fields = result.error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys" ? issue.keys : [issue.path.join(".") || "(root)"],
  );
  return { success: false, fields: [...new Set(fields)] };
}

// ------------------------------------------------------------- credit metadata

/**
 * Maps a deduction's credit metadata (written by the analyzer, story,
 * episode, visual bible and media services) to typed credits_used properties. Unknown
 * shapes become "other" — metadata values are never copied through as free
 * text. Media comes first: a media job's metadata is recognized by its
 * media_job_id whatever else it carries (lib/media/service.ts).
 */
export function creditUsage(metadata: Record<string, unknown> | undefined): {
  feature: (typeof CREDIT_FEATURES)[number];
  operation: (typeof CREDIT_OPERATIONS)[number];
} {
  const operation = metadata?.operation;
  const known = (value: unknown): (typeof CREDIT_OPERATIONS)[number] =>
    (CREDIT_OPERATIONS as readonly unknown[]).includes(value) ? (value as (typeof CREDIT_OPERATIONS)[number]) : "other";

  // Charges carry media_job_id and the operation; refunds carry only the job id.
  if (metadata && "media_job_id" in metadata) return { feature: "media", operation: known(operation) };
  if (metadata && "analysis_id" in metadata) return { feature: "analyzer", operation: known(operation) };
  // Charges carry story_id, the run id and the operation; refunds carry only the run id.
  if (metadata && "visual_bible_run_id" in metadata) return { feature: "visual_bible", operation: known(operation) };
  // Charges carry episode_id; refunds carry only the version id.
  if (metadata && ("episode_id" in metadata || "episode_version_id" in metadata)) {
    return { feature: "episode", operation: known(operation) };
  }
  if (metadata && "story_version_id" in metadata) return { feature: "story", operation: known(operation) };
  return { feature: "other", operation: "other" };
}
