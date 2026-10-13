/**
 * English copy: the `labels` namespace (review item R-14) — display names of
 * configuration values, keyed by the stored value. The English equals the
 * `label` fields in lib/config/* (which the AI prompts use and which stay
 * English); the public pages read these instead. Phase 2 adds more.
 */
export const labels = {
  /** lib/config/analyzer.ts SOURCE_KINDS. */
  sourceKinds: {
    script: "Script",
    transcript: "Transcript",
    synopsis: "Synopsis",
    other: "Other",
  },
  /** lib/config/stories.ts STORY_PLATFORMS. */
  storyPlatforms: {
    tiktok: "TikTok",
    youtube_shorts: "YouTube Shorts",
    instagram_reels: "Instagram Reels",
    short_drama_app: "Short-drama app",
    other: "Other",
  },
  /** lib/config/stories.ts EPISODE_LENGTHS, by seconds. */
  episodeLengths: {
    60: "About 1 minute",
    90: "About 1½ minutes",
    120: "About 2 minutes",
    180: "About 3 minutes",
  },
};
