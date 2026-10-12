import { describe, expect, it } from "vitest";

import { AI_QUOTA_MESSAGES } from "@/lib/ai/quota-messages";
import { MEDIA_LIMITS } from "@/lib/config/media";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import {
  MEDIA_ERROR_MESSAGES,
  MEDIA_FAILURE_CODES,
  MediaError,
  describeMediaFailure,
  isMediaError,
  isRetryableMediaFailure,
  type MediaFailureCode,
} from "@/lib/media/errors";
import { MediaProviderError, isMediaProviderError } from "@/lib/media/providers/types";

describe("MEDIA_ERROR_MESSAGES", () => {
  it("has its own quota refusals for every shared quota code, quoting the media limits (not the text tools' copy)", () => {
    for (const code of Object.keys(AI_QUOTA_MESSAGES) as (keyof typeof AI_QUOTA_MESSAGES)[]) {
      expect(MEDIA_ERROR_MESSAGES[code], code).toBeDefined();
      expect(MEDIA_ERROR_MESSAGES[code]).not.toBe(AI_QUOTA_MESSAGES[code]);
      expect(MEDIA_ERROR_MESSAGES[code]).not.toMatch(/AI generations/);
      expect(MEDIA_ERROR_MESSAGES[code]).toMatch(/image or video generations/);
    }
    expect(MEDIA_ERROR_MESSAGES.RUNNING_LIMIT).toContain(`${RATE_LIMITS.mediaInFlight.limit} image or video generations`);
    expect(MEDIA_ERROR_MESSAGES.ATTEMPT_LIMIT).toContain(`${RATE_LIMITS.mediaAttempts.limit} image or video generations today`);
  });

  it("quotes the configured limits", () => {
    expect(MEDIA_ERROR_MESSAGES.TOO_MANY_CHARACTERS).toContain(String(MEDIA_LIMITS.maxCharactersPerShot));
    expect(MEDIA_ERROR_MESSAGES.SHOT_LIMIT).toContain(String(MEDIA_LIMITS.shotsPerVersion));
    expect(MEDIA_ERROR_MESSAGES.REGENERATION_LIMIT).toContain(String(MEDIA_LIMITS.regenerationsPerSubject));
    expect(MEDIA_ERROR_MESSAGES.STORY_BUSY).toContain(`${MEDIA_LIMITS.inFlightPerStory} image or video generations in progress`);
  });

  it("tells users that refusals before a charge cost nothing", () => {
    for (const code of [
      "MEDIA_UNAVAILABLE",
      "NO_VIDEO_ACCESS",
      "SPEND_LIMIT",
      "GENERATION_IN_PROGRESS",
      "REGENERATION_LIMIT",
      "KEYFRAME_REQUIRED",
      "REFERENCE_REQUIRED",
      "START_FAILED",
      "RUNNING_LIMIT",
      "ATTEMPT_LIMIT",
      "STORY_BUSY",
      "QUOTA_UNAVAILABLE",
    ] as const) {
      expect(MEDIA_ERROR_MESSAGES[code], code).toMatch(/You haven't been charged\./);
    }
  });

  it("has the per-story limit and the fail-closed quota refusals (R-3, R-7)", () => {
    expect(MEDIA_ERROR_MESSAGES.STORY_BUSY).toBe(
      "This story already has 2 image or video generations in progress. Wait for one to finish, then try again. You haven't been charged.",
    );
    expect(MEDIA_ERROR_MESSAGES.QUOTA_UNAVAILABLE).toBe(
      "Image and video generation is briefly unavailable. You haven't been charged. Please try again in a minute.",
    );
    for (const code of ["STORY_BUSY", "QUOTA_UNAVAILABLE"] as const) {
      const error = new MediaError(code);
      expect(error.code).toBe(code);
      expect(error.message).toBe(MEDIA_ERROR_MESSAGES[code]);
    }
  });

  it("has the invite-only, stale-profile, appearance and approval refusals (P1.2)", () => {
    const expected = {
      NO_MEDIA_ACCESS: "Media generation is invite-only for now.",
      PROFILE_CHANGED: "This character's description changed (another tab?). Reload to see the latest, then try again.",
      APPEARANCE_REQUIRED: "Describe how the character looks before generating a reference.",
      REFERENCE_NOT_APPROVABLE: "That image can't be used as this character's reference.",
    } as const;
    for (const [code, message] of Object.entries(expected) as [keyof typeof expected, string][]) {
      expect(MEDIA_ERROR_MESSAGES[code], code).toBe(message);
      const error = new MediaError(code);
      expect(error.code).toBe(code);
      expect(error.message).toBe(message);
    }
  });

  it("has the video-access, stale-shot, keyframe, take and removal refusals (P1.3)", () => {
    const expected = {
      NO_VIDEO_ACCESS: "Video clips are open only to testers for now. You haven't been charged.",
      SHOT_CHANGED: "This shot changed (another tab?). Reload to see the latest, then try again.",
      KEYFRAME_NOT_APPROVABLE: "That image can't be used as this shot's keyframe.",
      TAKE_NOT_SELECTABLE: "That clip can't be used as this shot's take.",
      SHOT_IN_USE: "This shot already has generations, so it can't be removed. Add a new shot instead.",
    } as const;
    for (const [code, message] of Object.entries(expected) as [keyof typeof expected, string][]) {
      expect(MEDIA_ERROR_MESSAGES[code], code).toBe(message);
      const error = new MediaError(code);
      expect(error.code).toBe(code);
      expect(error.message).toBe(message);
    }
    // The shot refusals the start and the edits share already exist (P1.1).
    for (const code of ["SHOT_NOT_FOUND", "REFERENCE_REQUIRED", "KEYFRAME_REQUIRED"] as const) {
      expect(MEDIA_ERROR_MESSAGES[code], code).toEqual(expect.any(String));
    }
  });

  it("reveals no internals (no provider, model, storage or database names)", () => {
    for (const message of Object.values(MEDIA_ERROR_MESSAGES)) {
      expect(message).not.toMatch(/kling|gemini|veo|supabase|postgres|bucket|stripe|anthropic|sql|\bnull\b|undefined/i);
    }
  });
});

describe("MediaError", () => {
  it("carries a typed code and its user message", () => {
    const cause = new Error("db down");
    const error = new MediaError("SPEND_LIMIT", { cause });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("MediaError");
    expect(error.code).toBe("SPEND_LIMIT");
    expect(error.message).toBe(MEDIA_ERROR_MESSAGES.SPEND_LIMIT);
    expect(error.cause).toBe(cause);
    expect(isMediaError(error)).toBe(true);
    expect(isMediaError(new Error("SPEND_LIMIT"))).toBe(false);
    expect(isMediaError({ code: "SPEND_LIMIT" })).toBe(false);
  });
});

describe("media failures", () => {
  it("lists every stored failure code", () => {
    expect([...MEDIA_FAILURE_CODES]).toEqual([
      "REFUSED",
      "INVALID_OUTPUT",
      "TIMEOUT",
      "PROVIDER_REJECTED",
      "PROVIDER_FAILED",
      "PROVIDER_UNAVAILABLE",
      "EXPIRED",
      "INTERRUPTED",
      "SAVE_FAILED",
      "CREDITS_FAILED",
      "CANCELLED",
    ]);
  });

  it("separates failures worth retrying from those that need a change first", () => {
    const permanent: MediaFailureCode[] = ["REFUSED", "PROVIDER_REJECTED"];
    for (const code of MEDIA_FAILURE_CODES) {
      expect(isRetryableMediaFailure(code), code).toBe(!permanent.includes(code));
    }
    expect(isRetryableMediaFailure(null)).toBe(false);
    expect(isRetryableMediaFailure("SOMETHING_NEW")).toBe(false);
  });

  it.each(MEDIA_FAILURE_CODES.map((code) => [code]))("describes %s with the right retry advice", (code) => {
    const text = describeMediaFailure(code, { refunded: true });
    if (code === "REFUSED" || code === "PROVIDER_REJECTED") {
      expect(text).toMatch(/Change the prompt or description before trying again\.$/);
      expect(text).not.toMatch(/You can try again/);
    } else if (code === "CANCELLED") {
      expect(text).toMatch(/^You cancelled this generation\./);
      expect(text).toMatch(/You can start it again\.$/);
    } else {
      expect(text).toMatch(/You can try again\.$/);
    }
  });

  it("says 'refunded' only when the job was refunded", () => {
    for (const code of [...MEDIA_FAILURE_CODES, null, "UNKNOWN"]) {
      const pending = describeMediaFailure(code, { refunded: false });
      expect(pending, String(code)).not.toMatch(/refunded/i);
      expect(describeMediaFailure(code), String(code)).not.toMatch(/refunded/i);
      if (code !== "CREDITS_FAILED") {
        expect(pending).toContain("Your refund is pending.");
        expect(describeMediaFailure(code, { refunded: true })).toContain("Your credits were refunded.");
      }
    }
  });

  it("never claims a refund for a charge that may not have happened", () => {
    expect(describeMediaFailure("CREDITS_FAILED", { refunded: true })).toBe(
      "The charge for the generation couldn't be completed. You haven't been charged. You can try again.",
    );
    expect(describeMediaFailure("CREDITS_FAILED", { refunded: false })).toBe(
      "The charge for the generation couldn't be completed. If a charge went through, your credits will be returned. You can try again.",
    );
  });

  it("describes EXPIRED as an answer that never came — also a Kling submit two lookups couldn't find, not only a slow task", () => {
    expect(describeMediaFailure("EXPIRED", { refunded: true })).toBe(
      "The provider didn't confirm or finish the generation in time. Your credits were refunded. You can try again.",
    );
  });

  it("describes unknown codes generically, without advice it can't back", () => {
    expect(describeMediaFailure("SOMETHING_NEW", { refunded: true })).toBe(
      "Something went wrong with this generation. Your credits were refunded.",
    );
  });
});

describe("MediaProviderError", () => {
  it("has a fixed message and a retryable flag by code", () => {
    const retryable = ["RATE_LIMITED", "CONCURRENCY_LIMITED", "UNAVAILABLE", "TIMEOUT", "AMBIGUOUS"] as const;
    const final = ["CONTENT_REJECTED", "INVALID_REQUEST", "NOT_FOUND"] as const;
    for (const code of retryable) expect(new MediaProviderError(code).retryable, code).toBe(true);
    for (const code of final) expect(new MediaProviderError(code).retryable, code).toBe(false);
    expect(new MediaProviderError("UNAVAILABLE", { retryable: false }).retryable).toBe(false);

    const error = new MediaProviderError("CONTENT_REJECTED", { cause: new Error("prompt: JANE kisses BOB") });
    expect(error.message).toBe("Media provider error: CONTENT_REJECTED");
    expect(error.name).toBe("MediaProviderError");
    expect(isMediaProviderError(error)).toBe(true);
    expect(isMediaProviderError(new Error("x"))).toBe(false);
  });

  it("keeps a provider request id only when it looks like an id", () => {
    expect(new MediaProviderError("UNAVAILABLE", { providerRequestId: "req_123-abc.9" }).providerRequestId).toBe("req_123-abc.9");
    for (const value of ["", "has space", "x".repeat(129), "https://host/?token=abc", "a\nb"]) {
      expect(new MediaProviderError("UNAVAILABLE", { providerRequestId: value }).providerRequestId, value).toBeUndefined();
    }
  });
});
