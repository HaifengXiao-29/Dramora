import type { z } from "zod";

import type { AIOperationName } from "@/lib/ai/operations";
import { dramaAnalysisProviderSchema } from "@/lib/ai/schemas/drama-analysis";
import { dialogueRegenerationSchema, episodeScriptSchema, sceneRegenerationSchema } from "@/lib/ai/schemas/episode";
import {
  characterRegenerationSchema,
  episodeOutlineSchema,
  episodeRegenerationSchema,
  storyBibleSchema,
} from "@/lib/ai/schemas/story";

/**
 * The output schema each paid AI operation sends the provider (the adapter
 * turns it into output_config.format's JSON schema, lib/ai/anthropic.ts). The
 * provider compiles it into a grammar and refuses one that is too large
 * (review item R-13), so this may be simpler than the schema that validates
 * the answer: the services always validate with the full schemas.
 *
 * Every entry was checked against the real API with a max_tokens: 1 compile
 * check on each of SUPPORTED_MODELS (lib/ai/config.ts; 2026-10-11), and
 * tests/ai-provider-schemas.test.ts pins the JSON each one sends: changing
 * any of them (or the zod or SDK version that renders them), or adding a
 * model, means checking them again before updating the pin.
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
} as const satisfies Record<AIOperationName, z.ZodType>;
