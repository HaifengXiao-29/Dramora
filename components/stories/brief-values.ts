import { DEFAULT_EPISODE_COUNT, DEFAULT_EPISODE_LENGTH, STORY_LIMITS } from "@/lib/config/stories";
import type { StoryDetail } from "@/lib/db/stories";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import type { StoryBriefField } from "@/lib/validation/story";

/**
 * The story brief as form values (strings, "" for none), shared by the "New
 * story" form, the "Edit brief" dialog and the pages that prefill them.
 * Client- and server-safe.
 */

export type BriefField = Exclude<StoryBriefField, "requestId" | "intent">;
export type StoryBriefValues = Record<BriefField, string>;
export type BriefErrors = Partial<Record<StoryBriefField, string[]>>;
export type BriefOption = { id: string; label: string };

export const EMPTY_BRIEF: StoryBriefValues = {
  projectId: "",
  sourceAnalysisId: "",
  title: "",
  premise: "",
  genre: "",
  tone: "",
  targetAudience: "",
  platform: "",
  episodeCount: String(DEFAULT_EPISODE_COUNT),
  episodeLengthSeconds: String(DEFAULT_EPISODE_LENGTH),
};

/** The saved brief of a story, as form values. */
export function briefValues(story: StoryDetail): StoryBriefValues {
  return {
    projectId: story.projectId ?? "",
    sourceAnalysisId: story.sourceAnalysisId ?? "",
    title: story.title,
    premise: story.premise,
    genre: story.genre ?? "",
    tone: story.tone ?? "",
    targetAudience: story.targetAudience ?? "",
    platform: story.platform ?? "",
    episodeCount: String(story.episodeCount),
    episodeLengthSeconds: String(story.episodeLengthSeconds),
  };
}

/** Visible fields in page order (for focusing the first error). */
export const BRIEF_FIELD_ORDER: BriefField[] = [
  "title",
  "premise",
  "genre",
  "platform",
  "tone",
  "targetAudience",
  "episodeCount",
  "episodeLengthSeconds",
  "projectId",
  "sourceAnalysisId",
];

/**
 * What makes a "New story" submission a retry of the previous one (same
 * request id): the brief alone. The intent (save, or create & generate) is
 * deliberately not part of it: the server finds the story it already created
 * by the request id and claims the generation under that same id, so a retry
 * with the other button never creates a second story or charges twice.
 */
export function briefFingerprint(formData: FormData): string {
  return BRIEF_FIELD_ORDER.map((field) => String(formData.get(field) ?? "")).join("\u0000");
}

const FIELD_SUFFIX: Record<BriefField, string> = {
  title: "title",
  premise: "premise",
  genre: "genre",
  platform: "platform",
  tone: "tone",
  targetAudience: "audience",
  episodeCount: "episodes",
  episodeLengthSeconds: "length",
  projectId: "project",
  sourceAnalysisId: "analysis",
};

export function briefFieldId(prefix: string, field: BriefField): string {
  return `${prefix}-${FIELD_SUFFIX[field]}`;
}

/** Errors found before submitting (the server checks the same rules), in the page's language. */
export function checkBrief(values: StoryBriefValues, i18n: AppI18n = EN_APP): BriefErrors {
  const m = i18n.m.stories.brief.errors;
  const errors: BriefErrors = {};
  const premise = values.premise.trim().length;
  if (!values.title.trim()) errors.title = [m.title];
  if (premise < STORY_LIMITS.premiseMin) {
    errors.premise = [t(m.premiseShort, { min: STORY_LIMITS.premiseMin })];
  } else if (premise > STORY_LIMITS.premiseMax) {
    errors.premise = [t(m.premiseLong, { max: formatNumber(STORY_LIMITS.premiseMax, i18n.locale) })];
  }
  return errors;
}

/**
 * Select options that always include the brief's current choice, so saving
 * the brief never silently drops a project or analysis that isn't in the
 * (bounded) list.
 */
export function withCurrentOption(options: BriefOption[], currentId: string | null, fallbackLabel: string): BriefOption[] {
  if (!currentId || options.some((option) => option.id === currentId)) return options;
  return [{ id: currentId, label: fallbackLabel }, ...options];
}
