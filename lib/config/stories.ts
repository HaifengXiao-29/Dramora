import { CREDIT_COSTS, episodeOutlineCost } from "@/lib/config/credits";

/**
 * Story Generator configuration (client-safe). Credit costs live in
 * lib/config/credits.ts; model settings in lib/ai/operations.ts. Limits must
 * match the CHECK constraints on public.stories and public.story_versions.
 */

export const STORY_LIMITS = {
  titleMax: 120,
  /** Below this there isn't enough of an idea to build on. */
  premiseMin: 20,
  premiseMax: 4_000,
  toneMax: 80,
  audienceMax: 200,
  /** The user's note for a regeneration ("make the rival more sympathetic"). */
  directionMax: 500,
  /** Bounded so an outline's size (and cost) stays predictable. */
  episodesMin: 3,
  episodesMax: 20,
} as const;

export const DEFAULT_EPISODE_COUNT = 10;

export const STORY_PLATFORMS = [
  { value: "tiktok", label: "TikTok" },
  { value: "youtube_shorts", label: "YouTube Shorts" },
  { value: "instagram_reels", label: "Instagram Reels" },
  { value: "short_drama_app", label: "Short-drama app" },
  { value: "other", label: "Other" },
] as const;

export type StoryPlatform = (typeof STORY_PLATFORMS)[number]["value"];

export const PLATFORM_VALUES = STORY_PLATFORMS.map((p) => p.value) as [StoryPlatform, ...StoryPlatform[]];

export function platformLabel(value: string | null): string | null {
  if (!value) return null;
  return STORY_PLATFORMS.find((p) => p.value === value)?.label ?? null;
}

/** Approximate episode lengths offered (seconds). */
export const EPISODE_LENGTHS = [
  { value: 60, label: "About 1 minute" },
  { value: 90, label: "About 1½ minutes" },
  { value: 120, label: "About 2 minutes" },
  { value: 180, label: "About 3 minutes" },
] as const;

export const EPISODE_LENGTH_VALUES = EPISODE_LENGTHS.map((l) => l.value) as number[];

export const DEFAULT_EPISODE_LENGTH = 90;

export function episodeLengthLabel(seconds: number): string {
  return EPISODE_LENGTHS.find((l) => l.value === seconds)?.label ?? `About ${Math.round(seconds / 60)} minutes`;
}

/** What a generation produces (story_versions.kind). */
export type StoryOperation = "story" | "outline" | "character" | "episode";

export const STORY_OPERATIONS: readonly StoryOperation[] = ["story", "outline", "character", "episode"];

/** Stories per page in lists. */
export const STORY_LIST_PAGE_SIZE = 20;

/** Versions listed on a story (newest first). */
export const STORY_VERSION_HISTORY_LIMIT = 30;

/**
 * A generation still "processing" after this long was interrupted (the request
 * can't legitimately run this long); it is marked failed and refunded.
 */
export const STORY_GENERATION_STALE_AFTER_MS = 6 * 60 * 1000;

/** Server-controlled cost of a story operation (the UI shows the same numbers). */
export function storyOperationCost(operation: StoryOperation, episodeCount: number): number {
  switch (operation) {
    case "story":
      return CREDIT_COSTS.GENERATE_STORY;
    case "outline":
      return episodeOutlineCost(episodeCount);
    case "character":
      return CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
    case "episode":
      return CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;
  }
}
