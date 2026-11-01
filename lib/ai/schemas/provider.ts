import type { z } from "zod";

import type { AIOperationName } from "@/lib/ai/operations";
import { seasonJudgeSchema } from "@/lib/ai/schemas/benchmark";
import { continuityAdjudicationSchema, continuityDetectionSchema, continuityEvaluationSchema, continuityRepairSchema } from "@/lib/ai/schemas/continuity";
import { dramaAnalysisProviderSchema } from "@/lib/ai/schemas/drama-analysis";
import { dialogueRegenerationSchema, episodeScriptSchema, sceneRegenerationSchema } from "@/lib/ai/schemas/episode";
import {
  characterRegenerationSchema,
  episodeOutlineSchema,
  episodeRegenerationSchema,
  storyBibleSchema,
} from "@/lib/ai/schemas/story";
import { castLooksSchema, locationExtractionSchema } from "@/lib/ai/schemas/visual-bible";

/**
 * The output schema each paid AI operation sends the provider (the adapter
 * turns it into output_config.format's JSON schema, lib/ai/anthropic.ts). The
 * provider compiles it into a grammar and refuses one that is too large
 * (review item R-13), so this may be simpler than the schema that validates
 * the answer: the services always validate with the full schemas.
 *
 * Every entry is checked against the real API with a max_tokens: 1 compile
 * check on each of SUPPORTED_MODELS (lib/ai/config.ts) before
 * tests/ai-provider-schemas.test.ts pins the JSON it sends (the first eight
 * on 2026-10-11, the visual bible's looks operations, R-15, on 2026-10-13,
 * its location extraction, R-15 phase 2, on 2026-10-18):
 * changing any of them (or the zod or SDK version that renders them), or
 * adding a model, means checking them again before updating the pin.
 */
export const PROVIDER_SCHEMAS = {
  // Its retention lists as text (one item per line): the full schema didn't compile.
  analyzeDrama: dramaAnalysisProviderSchema,
  generateStoryBible: storyBibleSchema,
  generateEpisodeOutline: episodeOutlineSchema,
  regenerateStoryCharacter: characterRegenerationSchema,
  regenerateOutlineEpisode: episodeRegenerationSchema,
  generateEpisodeScript: episodeScriptSchema,
  regenerateEpisodeScene: sceneRegenerationSchema,
  regenerateEpisodeDialogue: dialogueRegenerationSchema,
  // The visual bible's looks (R-15): one answer contract, keyed by the character's number in <cast>.
  draftCastLooks: castLooksSchema,
  redraftCharacterLook: castLooksSchema,
  // The visual bible's locations (R-15 phase 2, 2026-10-18): groups and saved locations by number, all fields required, no union.
  extractLocations: locationExtractionSchema,
  // The benchmark judge (benchmarks/, not a product operation): scores, transitions and issues; all fields required.
  judgeBenchmarkSeason: seasonJudgeSchema,
  // Script Doctor V2 (benchmark only so far): refs, quotes and enums; all fields required, no union.
  detectContinuity: continuityDetectionSchema,
  repairContinuity: continuityRepairSchema,
  evaluateContinuity: continuityEvaluationSchema,
  // Next-stage benchmark: classes, verdicts and a note per candidate; all fields required, no union.
  adjudicateContinuity: continuityAdjudicationSchema,
} as const satisfies Record<AIOperationName, z.ZodType>;
