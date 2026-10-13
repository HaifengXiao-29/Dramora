import type { TimeOfDay } from "@/lib/config/episodes";
import type { ProjectGenre, ProjectStatus } from "@/lib/projects/constants";

/**
 * English copy: the `labels` namespace (review item R-14) — display names of
 * configuration values, keyed by the stored value. The English equals the
 * `label` fields in lib/config/* (which the AI prompts use and which stay
 * English); the public pages and the app read these instead (the app through
 * the display helpers in lib/i18n/app.ts).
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
  /** A length that isn't in EPISODE_LENGTHS (episodeLengthLabel's fallback). */
  episodeLengthOther: "About {minutes} minutes",
  /** lib/projects/constants.ts PROJECT_GENRES (projects and stories). */
  genres: {
    romance: "Romance",
    revenge: "Revenge",
    family: "Family",
    mystery: "Mystery",
    thriller: "Thriller",
    comedy: "Comedy",
    fantasy: "Fantasy",
    sci_fi: "Sci-Fi",
    crime: "Crime",
    historical: "Historical",
    other: "Other",
  } satisfies Record<ProjectGenre, string>,
  /** lib/projects/constants.ts PROJECT_STATUSES. */
  projectStatuses: {
    draft: "Draft",
    in_progress: "In progress",
    completed: "Completed",
    archived: "Archived",
  } satisfies Record<ProjectStatus, string>,
  /** lib/config/episodes.ts TIMES_OF_DAY (a scene's time of day on screen; the stored script keeps its own words). */
  timesOfDay: {
    day: "Day",
    night: "Night",
    dawn: "Dawn",
    dusk: "Dusk",
    continuous: "Continuous",
  } satisfies Record<TimeOfDay, string>,
};
