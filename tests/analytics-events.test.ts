import { describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  ANALYTICS_EVENTS,
  ANALYTICS_EVENT_NAMES,
  creditUsage,
  isAnalyticsEventName,
  isUserEventName,
  parseEventProperties,
  type AnalyticsEventName,
  type AnalyticsProperties,
} from "@/lib/analytics/events";
import { EPISODE_OPERATIONS } from "@/lib/config/episodes";
import { MEDIA_JOB_KINDS } from "@/lib/config/media";
import { MEDIA_ERROR_MESSAGES } from "@/lib/media/errors";
import { VISUAL_BIBLE_ERROR_MESSAGES } from "@/lib/visual-bible/errors";

/** One valid property set per event — adding an event without a sample fails to compile. */
const SAMPLES: { [E in AnalyticsEventName]: AnalyticsProperties<E> } = {
  signup: { method: "email" },
  project_created: {},
  analyzer_started: { source_kind: "transcript", with_project: true },
  analyzer_completed: { source_kind: "script" },
  analyzer_failed: { source_kind: "other", reason: "INSUFFICIENT_CREDITS" },
  story_generated: { operation: "outline", new_story: false },
  story_generation_failed: { operation: "character", reason: "GENERATOR_BUSY" },
  episode_generated: { operation: "scene" },
  episode_generation_failed: { operation: "episode", reason: "INTERNAL" },
  episode_edited: {},
  visual_bible_generated: { operation: "cast_looks" },
  visual_bible_generation_failed: { operation: "character_look", reason: "REFUSED" },
  media_job_started: { kind: "character_reference" },
  media_job_start_failed: { kind: "character_reference", reason: "INSUFFICIENT_CREDITS" },
  media_reference_approved: {},
  media_location_reference_approved: {},
  media_keyframe_approved: {},
  media_take_selected: {},
  credits_used: { amount: 10, type: "generation", feature: "analyzer", operation: "analyze_drama" },
  credits_refunded: { amount: 10, feature: "story" },
  checkout_started: { plan: "pro" },
  checkout_completed: { plan: "creator", status: "active" },
  subscription_paid: { plan: "studio" },
  page_viewed: {},
};

const REQUIRED_EVENTS = [
  "signup",
  "project_created",
  "analyzer_started",
  "analyzer_completed",
  "analyzer_failed",
  "story_generated",
  "story_generation_failed",
  "episode_generated",
  "episode_generation_failed",
  "episode_edited",
  "visual_bible_generated",
  "visual_bible_generation_failed",
  "media_job_started",
  "media_job_start_failed",
  "media_reference_approved",
  "media_location_reference_approved",
  "media_keyframe_approved",
  "media_take_selected",
  "credits_used",
  "checkout_started",
  "checkout_completed",
  "subscription_paid",
  "page_viewed",
];

/** Keys that would carry personal data or user content. */
const FORBIDDEN_KEY =
  /email|name|title|premise|script|^ip$|ip_?address|user_?agent|useragent|cookie|text|description|direction|prompt|password|token|phone|address|url|referr?er|content|message|query|search/i;

type Def = { type: string; innerType?: z.ZodType; values?: unknown[]; entries?: Record<string, unknown> };
const defOf = (schema: z.ZodType) => (schema as unknown as { def: Def }).def;

/** The leaf type of a property schema, unwrapping optional(). */
function leafType(schema: z.ZodType): string {
  const def = defOf(schema);
  return def.type === "optional" && def.innerType ? leafType(def.innerType) : def.type;
}

describe("analytics event catalog", () => {
  it("defines every required funnel event", () => {
    for (const event of REQUIRED_EVENTS) expect(ANALYTICS_EVENT_NAMES).toContain(event);
  });

  it("uses snake_case event names that fit the database check", () => {
    for (const event of ANALYTICS_EVENT_NAMES) expect(event).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
  });

  it("gives every event a scope, a description and an object schema", () => {
    for (const event of ANALYTICS_EVENT_NAMES) {
      const definition = ANALYTICS_EVENTS[event];
      expect(["user", "anonymous"]).toContain(definition.scope);
      expect(definition.description.length).toBeGreaterThan(10);
      expect(defOf(definition.properties).type).toBe("object");
    }
  });

  it("keeps page_viewed anonymous and aggregate (no properties) and every other event per user", () => {
    expect(ANALYTICS_EVENTS.page_viewed.scope).toBe("anonymous");
    expect(Object.keys(ANALYTICS_EVENTS.page_viewed.properties.shape)).toEqual([]);
    for (const event of ANALYTICS_EVENT_NAMES.filter((name) => name !== "page_viewed")) {
      expect(ANALYTICS_EVENTS[event].scope).toBe("user");
      expect(isUserEventName(event)).toBe(true);
    }
    expect(isUserEventName("page_viewed")).toBe(false);
  });

  it("accepts each event's sample properties", () => {
    for (const event of ANALYTICS_EVENT_NAMES) {
      expect(parseEventProperties(event, SAMPLES[event])).toEqual({ success: true, data: SAMPLES[event] });
    }
  });

  it("is strict: unknown keys are rejected for every event", () => {
    for (const event of ANALYTICS_EVENT_NAMES) {
      const result = parseEventProperties(event, { ...SAMPLES[event], email: "someone@example.com" });
      expect(result).toEqual({ success: false, fields: ["email"] });
    }
  });

  it("never contains keys for personal data or user content", () => {
    for (const event of ANALYTICS_EVENT_NAMES) {
      for (const key of Object.keys(ANALYTICS_EVENTS[event].properties.shape)) {
        expect(key, `${event}.${key}`).not.toMatch(FORBIDDEN_KEY);
      }
    }
  });

  it("allows no free text: properties are enums, booleans or numbers only", () => {
    for (const event of ANALYTICS_EVENT_NAMES) {
      const shape = ANALYTICS_EVENTS[event].properties.shape as Record<string, z.ZodType>;
      for (const [key, schema] of Object.entries(shape)) {
        expect(["enum", "boolean", "number"], `${event}.${key}`).toContain(leafType(schema));
      }
    }
  });

  it("uses error codes (not messages) as failure reasons", () => {
    for (const event of [
      "analyzer_failed",
      "story_generation_failed",
      "episode_generation_failed",
      "media_job_start_failed",
      "visual_bible_generation_failed",
    ] as const) {
      const reason = (ANALYTICS_EVENTS[event].properties.shape as Record<string, z.ZodType>).reason;
      const values = Object.keys(defOf(reason).entries ?? {});
      expect(values.length).toBeGreaterThan(3);
      expect(values).toContain("INTERNAL");
      for (const value of values) expect(value).toMatch(/^[A-Z_]+$/);
    }
  });

  it("bounds numbers and rejects wrong types", () => {
    const amount = (value: unknown) =>
      parseEventProperties("credits_used", { ...SAMPLES.credits_used, amount: value }).success;
    expect(amount(1)).toBe(true);
    expect(amount(0)).toBe(false);
    expect(amount(-5)).toBe(false);
    expect(amount(1.5)).toBe(false);
    expect(amount(10_000_000)).toBe(false);
    expect(amount("10")).toBe(false);
    expect(parseEventProperties("checkout_started", { plan: "free" }).success).toBe(false);
    expect(parseEventProperties("story_generated", { operation: "anything", new_story: true }).success).toBe(false);
  });

  it("records subscription_paid with a paid plan only", () => {
    expect(Object.keys(ANALYTICS_EVENTS.subscription_paid.properties.shape)).toEqual(["plan"]);
    expect(parseEventProperties("subscription_paid", { plan: "pro" }).success).toBe(true);
    expect(parseEventProperties("subscription_paid", {}).success).toBe(false);
    expect(parseEventProperties("subscription_paid", { plan: "free" }).success).toBe(false);
    expect(parseEventProperties("subscription_paid", { plan: "pro", status: "active" })).toEqual({
      success: false,
      fields: ["status"],
    });
  });

  it("reports only field names (never values) for invalid properties", () => {
    const result = parseEventProperties("analyzer_failed", { source_kind: "my secret premise", reason: "oops" });
    expect(result).toEqual({ success: false, fields: ["source_kind", "reason"] });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("recognizes only catalog event names", () => {
    expect(isAnalyticsEventName("signup")).toBe(true);
    expect(isAnalyticsEventName("toString")).toBe(false);
    expect(isAnalyticsEventName("signup_completed")).toBe(false);
    expect(isAnalyticsEventName(42)).toBe(false);
  });
});

describe("media events", () => {
  it("record the job kind (an enum of the media kinds) and nothing else", () => {
    for (const kind of MEDIA_JOB_KINDS) {
      expect(parseEventProperties("media_job_started", { kind }).success, kind).toBe(true);
      expect(parseEventProperties("media_job_start_failed", { kind, reason: "INTERNAL" }).success, kind).toBe(true);
    }
    expect(parseEventProperties("media_job_started", { kind: "portrait" }).success).toBe(false);
    expect(parseEventProperties("media_job_started", {}).success).toBe(false);
    expect(parseEventProperties("media_job_started", { kind: "keyframe", character_id: "c" })).toEqual({
      success: false,
      fields: ["character_id"],
    });
    expect(parseEventProperties("media_reference_approved", {}).success).toBe(true);
    expect(parseEventProperties("media_reference_approved", { asset_id: "a" })).toEqual({ success: false, fields: ["asset_id"] });
  });

  it("record an approved keyframe and a selected take with no properties (no ids, prompts or files)", () => {
    for (const event of ["media_keyframe_approved", "media_take_selected"] as const) {
      expect(parseEventProperties(event, {}).success, event).toBe(true);
      expect(parseEventProperties(event, { shot_id: "s" }), event).toEqual({ success: false, fields: ["shot_id"] });
      expect(parseEventProperties(event, { asset_id: "a", prompt: "p" }), event).toEqual({ success: false, fields: ["asset_id", "prompt"] });
      expect(isUserEventName(event), event).toBe(true);
    }
  });

  it("use every media error code (and INTERNAL) as a start failure reason, never a message", () => {
    for (const reason of [...Object.keys(MEDIA_ERROR_MESSAGES), "INTERNAL"]) {
      expect(parseEventProperties("media_job_start_failed", { kind: "character_reference", reason }).success, reason).toBe(true);
    }
    expect(
      parseEventProperties("media_job_start_failed", { kind: "character_reference", reason: MEDIA_ERROR_MESSAGES.PROFILE_CHANGED }).success,
    ).toBe(false);
  });
});

describe("visual bible events", () => {
  it("record the operation (cast_looks, character_look or locations) and nothing else: never a name, look, place or direction", () => {
    for (const operation of ["cast_looks", "character_look", "locations"] as const) {
      expect(parseEventProperties("visual_bible_generated", { operation }).success, operation).toBe(true);
      expect(parseEventProperties("visual_bible_generation_failed", { operation, reason: "INTERNAL" }).success, operation).toBe(true);
    }
    // Only the catalog's kinds: an unknown one (a later phase's) is refused.
    expect(parseEventProperties("visual_bible_generated", { operation: "location_reference" }).success).toBe(false);
    expect(parseEventProperties("visual_bible_generated", { operation: "locations", location: "宴会厅" })).toEqual({
      success: false,
      fields: ["location"],
    });
    expect(parseEventProperties("visual_bible_generated", {}).success).toBe(false);
    expect(parseEventProperties("visual_bible_generated", { operation: "cast_looks", character: "Mara" })).toEqual({
      success: false,
      fields: ["character"],
    });
    expect(isUserEventName("visual_bible_generated")).toBe(true);
    expect(isUserEventName("visual_bible_generation_failed")).toBe(true);
  });

  it("use every visual bible error code as a failure reason, never a message", () => {
    const reasons = Object.keys(VISUAL_BIBLE_ERROR_MESSAGES);
    expect(reasons).toContain("INTERNAL");
    for (const reason of reasons) {
      expect(parseEventProperties("visual_bible_generation_failed", { operation: "cast_looks", reason }).success, reason).toBe(true);
    }
    expect(
      parseEventProperties("visual_bible_generation_failed", { operation: "cast_looks", reason: VISUAL_BIBLE_ERROR_MESSAGES.REFUSED }).success,
    ).toBe(false);
  });
});

describe("creditUsage", () => {
  it("maps the credit metadata written by each paid feature", () => {
    expect(creditUsage({ analysis_id: "a", operation: "analyze_drama" })).toEqual({
      feature: "analyzer",
      operation: "analyze_drama",
    });
    expect(creditUsage({ story_id: "s", story_version_id: "v", operation: "outline" })).toEqual({
      feature: "story",
      operation: "outline",
    });
    expect(creditUsage({ story_id: "s", episode_id: "e", episode_version_id: "v", operation: "scene" })).toEqual({
      feature: "episode",
      operation: "scene",
    });
    expect(creditUsage({ story_id: "s", episode_id: "e", episode_version_id: "v", operation: "dialogue" })).toEqual({
      feature: "episode",
      operation: "dialogue",
    });
  });

  it("knows every paid episode operation (episode_generated, its failures and credits_used)", () => {
    for (const operation of EPISODE_OPERATIONS) {
      expect(parseEventProperties("episode_generated", { operation }).success, operation).toBe(true);
      expect(parseEventProperties("episode_generation_failed", { operation, reason: "INTERNAL" }).success, operation).toBe(true);
      expect(parseEventProperties("credits_used", { ...SAMPLES.credits_used, feature: "episode", operation }).success, operation).toBe(true);
    }
    expect(parseEventProperties("episode_generation_failed", { operation: "dialogue", reason: "NO_DIALOGUE" }).success).toBe(true);
    expect(parseEventProperties("episode_generated", { operation: "edit" }).success).toBe(false);
  });

  it("maps media jobs (lib/media/service.ts) to the media feature first, whatever else the metadata carries", () => {
    expect(creditUsage({ media_job_id: "j", operation: "image" })).toEqual({ feature: "media", operation: "image" });
    expect(creditUsage({ media_job_id: "j", operation: "video" })).toEqual({ feature: "media", operation: "video" });
    // Refunds (createSettlement) carry only the job id and a reason.
    expect(creditUsage({ media_job_id: "j", reason: "REFUSED" })).toEqual({ feature: "media", operation: "other" });
    // A media charge is never counted as a story, episode or analysis.
    expect(creditUsage({ media_job_id: "j", episode_id: "e", episode_version_id: "v", story_version_id: "s", analysis_id: "a", operation: "video" })).toEqual({
      feature: "media",
      operation: "video",
    });
    expect(creditUsage({ media_job_id: "j", operation: "make me a movie" })).toEqual({ feature: "media", operation: "other" });
    for (const operation of ["image", "video"] as const) {
      expect(parseEventProperties("credits_used", { ...SAMPLES.credits_used, feature: "media", operation }).success, operation).toBe(true);
    }
    expect(parseEventProperties("credits_refunded", { amount: 10, feature: "media" }).success).toBe(true);
  });

  it("maps visual bible runs (lib/visual-bible/service.ts) to their feature, charges and refunds alike", () => {
    expect(creditUsage({ story_id: "s", visual_bible_run_id: "r", operation: "cast_looks" })).toEqual({
      feature: "visual_bible",
      operation: "cast_looks",
    });
    expect(creditUsage({ story_id: "s", visual_bible_run_id: "r", operation: "character_look" })).toEqual({
      feature: "visual_bible",
      operation: "character_look",
    });
    // Refunds (createSettlement) carry only the run id and a reason.
    expect(creditUsage({ visual_bible_run_id: "r", reason: "REFUSED" })).toEqual({ feature: "visual_bible", operation: "other" });
    expect(creditUsage({ visual_bible_run_id: "r", operation: "draw me a face" })).toEqual({ feature: "visual_bible", operation: "other" });
    // Never a story charge, although it names the story.
    expect(creditUsage({ story_id: "s", story_version_id: "v", visual_bible_run_id: "r", operation: "cast_looks" }).feature).toBe("visual_bible");
    expect(creditUsage({ story_id: "s", visual_bible_run_id: "r", operation: "locations" })).toEqual({
      feature: "visual_bible",
      operation: "locations",
    });
    for (const operation of ["cast_looks", "character_look", "locations"] as const) {
      expect(parseEventProperties("credits_used", { ...SAMPLES.credits_used, feature: "visual_bible", operation }).success, operation).toBe(true);
    }
    expect(parseEventProperties("credits_refunded", { amount: 3, feature: "visual_bible" }).success).toBe(true);
  });

  it("never copies unknown metadata through", () => {
    expect(creditUsage({ story_version_id: "v", operation: "write my secret premise" })).toEqual({
      feature: "story",
      operation: "other",
    });
    expect(creditUsage({ note: "manual" })).toEqual({ feature: "other", operation: "other" });
    expect(creditUsage(undefined)).toEqual({ feature: "other", operation: "other" });
  });
});
