import { costUsd, worstCaseUsd } from "@/benchmarks/budget";
import type { BenchConfig, BenchStage } from "@/benchmarks/config";
import { estimateRequestTokens, operationConfig } from "@/benchmarks/engine";
import { seedBrief } from "@/benchmarks/seeds";
import type { SupportedModel } from "@/lib/ai/config";
import type { AIOperationName } from "@/lib/ai/operations";
import { STORY_SYSTEM_PROMPT, buildStoryBiblePrompt } from "@/lib/ai/prompts/story";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";

/**
 * The dry run's cost estimate: every request the configuration would send,
 * with a typical and a worst-case cost. The story bible's prompt is built for
 * real (its input is known); later prompts depend on earlier answers, so
 * their input comes from typical sizes — measured averages of the latest live
 * run when there is one (`observed`), else the assumed sizes below (Chinese
 * seeds, low effort). The worst case is what the budget guard reserves:
 * every attempt sending the whole prompt and writing its full output cap.
 */

export const STAGE_OPERATIONS: Record<BenchStage, AIOperationName> = {
  bible: "generateStoryBible",
  outline: "generateEpisodeOutline",
  scripts: "generateEpisodeScript",
  looks: "draftCastLooks",
  judge: "judgeBenchmarkSeason",
};

/** Assumed typical sizes, tokens, when no live run has measured them. */
export const ASSUMED = {
  bibleOutput: 5_000,
  outlineOutputPerEpisode: 650,
  scriptOutput: 6_000,
  looksOutput: 2_500,
  judgeOutput: 3_500,
  /** A rendered screenplay is about this share of its script's JSON tokens. */
  screenplayShare: 0.8,
  /** Prompt text around the data (task, rules, fences) per stage. */
  overhead: 2_500,
  /** The previous episode's ending (EPISODE_LIMITS.previousEndingMax CJK characters). */
  previousEnding: 2_000,
  /** The looks digest's script excerpts. */
  looksDigest: 3_000,
  /** Output tokens a second, for the rough duration. */
  tokensPerSecond: 60,
} as const;

export type Observed = Partial<Record<string, { inputTokens: number; outputTokens: number }>>;

export type EstimateLine = {
  model: SupportedModel;
  stage: BenchStage;
  calls: number;
  typicalInputTokens: number;
  typicalOutputTokens: number;
  typicalUsd: number;
  worstUsd: number;
  /** Whether the typical sizes came from a live run. */
  measured: boolean;
};

export type RunEstimate = {
  lines: EstimateLine[];
  typicalUsd: number;
  worstUsd: number;
  compileCheckUsd: number;
  /** Rough wall time, minutes. */
  minutes: number;
  datasets: number;
  requests: number;
};

const key = (model: SupportedModel, stage: BenchStage) => `${model}/${stage}`;

export function estimateRun(config: BenchConfig, observed: Observed = {}): RunEstimate {
  const lines: EstimateLine[] = [];
  const brief = seedBrief(config.genres[0] ?? "romance", config.episodeCount, config.episodeLengthSeconds, config.seedSet);
  const bibleInput = estimateRequestTokens(
    STORY_SYSTEM_PROMPT,
    buildStoryBiblePrompt({ brief, inspiration: null, previous: null, direction: null }),
    PROVIDER_SCHEMAS.generateStoryBible,
  );
  const schemaTokens = (stage: BenchStage) => estimateRequestTokens("", "", PROVIDER_SCHEMAS[STAGE_OPERATIONS[stage]]);
  const n = config.scriptCount;
  const bible = ASSUMED.bibleOutput;
  const outline = ASSUMED.outlineOutputPerEpisode * config.episodeCount;

  const assumed: Record<BenchStage, { input: number; output: number }> = {
    bible: { input: bibleInput, output: bible },
    outline: { input: schemaTokens("outline") + ASSUMED.overhead + bible, output: outline },
    // The script prompt carries this, the previous and the next episode of the outline.
    scripts: {
      input: schemaTokens("scripts") + ASSUMED.overhead + bible + ASSUMED.outlineOutputPerEpisode * 3 + ASSUMED.previousEnding,
      output: ASSUMED.scriptOutput,
    },
    looks: { input: schemaTokens("looks") + ASSUMED.overhead + bible + ASSUMED.looksDigest, output: ASSUMED.looksOutput },
    judge: {
      input:
        schemaTokens("judge") + ASSUMED.overhead + bible + ASSUMED.outlineOutputPerEpisode * n + Math.ceil(n * ASSUMED.scriptOutput * ASSUMED.screenplayShare),
      output: ASSUMED.judgeOutput,
    },
  };

  const stageCalls: Record<BenchStage, number> = { bible: 1, outline: 1, scripts: n, looks: 1, judge: 1 };
  const generators = config.models;
  for (const stage of config.stages) {
    const models = stage === "judge" ? generators.map(() => config.judgeModel) : generators;
    generators.forEach((generator, index) => {
      const model = models[index];
      const measured = observed[key(generator, stage)];
      const sizes = measured ? { input: measured.inputTokens, output: measured.outputTokens } : assumed[stage];
      const op = operationConfig(STAGE_OPERATIONS[stage], config.maxOutputTokens[stage]);
      const calls = stageCalls[stage] * config.genres.length;
      const output = Math.min(sizes.output, op.maxOutputTokens);
      lines.push({
        model,
        stage,
        calls,
        typicalInputTokens: sizes.input,
        typicalOutputTokens: output,
        typicalUsd: calls * costUsd(model, { inputTokens: sizes.input, outputTokens: output }),
        worstUsd: calls * worstCaseUsd(model, Math.max(sizes.input, assumed[stage].input), op.maxOutputTokens, op.maxAttempts),
        measured: Boolean(measured),
      });
    });
  }

  // One max_tokens: 1 request per supported model, the judge schema only.
  const compileCheckUsd = costUsd("claude-fable-5-1", { inputTokens: schemaTokens("judge") * 3, outputTokens: 3 });
  const perDatasetSeconds = (config.stages.includes("bible") ? bible : 0) / ASSUMED.tokensPerSecond
    + (config.stages.includes("outline") ? outline : 0) / ASSUMED.tokensPerSecond
    + (config.stages.includes("scripts") ? n * ASSUMED.scriptOutput : 0) / ASSUMED.tokensPerSecond
    + (config.stages.includes("looks") ? ASSUMED.looksOutput : 0) / ASSUMED.tokensPerSecond
    + (config.stages.includes("judge") ? ASSUMED.judgeOutput : 0) / ASSUMED.tokensPerSecond;
  const datasets = config.models.length * config.genres.length;
  const waves = Math.ceil(datasets / config.concurrency);
  return {
    lines,
    typicalUsd: lines.reduce((sum, line) => sum + line.typicalUsd, 0),
    worstUsd: lines.reduce((sum, line) => sum + line.worstUsd, 0),
    compileCheckUsd,
    minutes: Math.ceil((perDatasetSeconds * waves) / 60),
    datasets,
    requests: lines.reduce((sum, line) => sum + line.calls, 0),
  };
}
