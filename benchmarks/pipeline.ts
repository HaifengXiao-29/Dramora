import type { BenchConfig, BenchGenre } from "@/benchmarks/config";
import type { BenchEngine, CallRecord } from "@/benchmarks/engine";
import type { SupportedModel } from "@/lib/ai/config";
import { BENCHMARK_JUDGE_SYSTEM_PROMPT, buildSeasonJudgePrompt } from "@/lib/ai/prompts/benchmark";
import { EPISODE_SYSTEM_PROMPT, buildEpisodeScriptPrompt } from "@/lib/ai/prompts/episode";
import { STORY_SYSTEM_PROMPT, buildEpisodeOutlinePrompt, buildStoryBiblePrompt, type StoryBrief } from "@/lib/ai/prompts/story";
import { VISUAL_BIBLE_SYSTEM_PROMPT, buildCastLooksPrompt } from "@/lib/ai/prompts/visual-bible";
import { parseSeasonJudgement, type SeasonJudgement } from "@/lib/ai/schemas/benchmark";
import { parseGeneratedEpisodeScript, type EpisodeScript } from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { parseEpisodeOutline, parseStoryBible, type EpisodeOutline, type StoryBible } from "@/lib/ai/schemas/story";
import { parseCastLooks, toVisualBibleResult, type VisualBibleResult } from "@/lib/ai/schemas/visual-bible";
import { establishedNames, previousEpisodeEnding } from "@/lib/episodes/continuity";
import { castForRun } from "@/lib/visual-bible/digest";
import { bibleMakesMinor, lookSuggestsMinor } from "@/lib/visual-bible/minors";

/**
 * One dataset: a seed brief taken through the product's own chain with one
 * model — story bible → episode outline → episode scripts in order (each with
 * the previous script's ending and the story's established names, as the
 * Episode Generator sends them) → the cast's looks (character profiles) —
 * then reviewed by the judge model. Same prompts, provider schemas and
 * validators as the product; nothing touches the database, credits or a user.
 * A failed stage ends the dataset there (everything after depends on it).
 */

export type DatasetPlan = { id: string; genre: BenchGenre; model: SupportedModel; brief: StoryBrief };

export type DatasetLooks = VisualBibleResult & { droppedAsMinor: number };

export type DatasetResult = {
  id: string;
  genre: BenchGenre;
  model: SupportedModel;
  brief: StoryBrief;
  bible: StoryBible | null;
  outline: EpisodeOutline | null;
  scripts: { number: number; script: EpisodeScript }[];
  looks: DatasetLooks | null;
  judgement: SeasonJudgement | null;
  /** Why the judge didn't run, when it didn't (no compile check, no scripts, an earlier failure). */
  judgeSkipped: string | null;
  /** The stage that ended the dataset early, if any. */
  stoppedAt: { stage: CallRecord["stage"]; episode: number | null; outcome: CallRecord["outcome"] } | null;
  calls: CallRecord[];
};

export function datasetId(model: SupportedModel, genre: BenchGenre): string {
  return `${model}/${genre}`;
}

/**
 * The cast's looks with the minors backstop the product applies before saving
 * (lib/visual-bible/minors.ts, as guardMinors does): a character the bible
 * makes a minor is skipped, and a look that reads as a minor is dropped.
 */
export function guardLooks(result: VisualBibleResult, bible: StoryBible): DatasetLooks {
  const minorKeys = new Set(
    castForRun(bible, null)!
      .filter((member) => bibleMakesMinor(bible, member.character) !== null)
      .map((member) => member.nameKey),
  );
  const others = result.characters.filter((look) => !minorKeys.has(look.nameKey));
  const skipped = [
    ...result.skipped,
    ...result.characters.filter((look) => minorKeys.has(look.nameKey)).map(({ nameKey, name }) => ({ nameKey, name })),
  ];
  const kept = others.filter((look) => lookSuggestsMinor(look) === null);
  return { characters: kept, skipped, droppedAsMinor: others.length - kept.length };
}

export async function runDataset(engine: BenchEngine, config: BenchConfig, plan: DatasetPlan, options: { judgeGate: (model: SupportedModel) => { ok: true } | { ok: false; reason: string } }): Promise<DatasetResult> {
  const result: DatasetResult = {
    id: plan.id,
    genre: plan.genre,
    model: plan.model,
    brief: plan.brief,
    bible: null,
    outline: null,
    scripts: [],
    looks: null,
    judgement: null,
    judgeSkipped: null,
    stoppedAt: null,
    calls: [],
  };
  const stages = new Set(config.stages);
  const base = { datasetId: plan.id, model: plan.model };
  const stop = (record: CallRecord) => {
    result.stoppedAt = { stage: record.stage, episode: record.episode, outcome: record.outcome };
    return result;
  };

  if (!stages.has("bible")) return result;
  const bible = await engine.call({
    ...base,
    stage: "bible",
    operation: "generateStoryBible",
    system: STORY_SYSTEM_PROMPT,
    prompt: buildStoryBiblePrompt({ brief: plan.brief, inspiration: null, previous: null, direction: null }),
    schema: PROVIDER_SCHEMAS.generateStoryBible,
    validate: parseStoryBible,
  });
  result.calls.push(bible.record);
  if (!bible.ok) return stop(bible.record);
  result.bible = bible.output;

  if (stages.has("outline")) {
    const outline = await engine.call({
      ...base,
      stage: "outline",
      operation: "generateEpisodeOutline",
      system: STORY_SYSTEM_PROMPT,
      prompt: buildEpisodeOutlinePrompt({ brief: plan.brief, bible: result.bible, inspiration: null, previous: null, direction: null }),
      schema: PROVIDER_SCHEMAS.generateEpisodeOutline,
      validate: (output) => parseEpisodeOutline(output, plan.brief.episodeCount),
    });
    result.calls.push(outline.record);
    if (!outline.ok) return stop(outline.record);
    result.outline = outline.output;
  }

  if (stages.has("scripts") && result.outline) {
    const names = establishedNames(result.bible, result.outline);
    for (let number = 1; number <= config.scriptCount; number += 1) {
      const previous = result.scripts.at(-1);
      const script = await engine.call({
        ...base,
        stage: "scripts",
        episode: number,
        operation: "generateEpisodeScript",
        system: EPISODE_SYSTEM_PROMPT,
        prompt: buildEpisodeScriptPrompt({
          brief: plan.brief,
          bible: result.bible,
          outline: result.outline,
          number,
          previous: null,
          previousEnding: previous ? previousEpisodeEnding({ number: previous.number, script: previous.script, scriptText: null }) : null,
          establishedNames: names,
          direction: null,
        }),
        schema: PROVIDER_SCHEMAS.generateEpisodeScript,
        validate: parseGeneratedEpisodeScript,
      });
      result.calls.push(script.record);
      // The next episode would be written without this one's ending: continuity would no longer be measured.
      if (!script.ok) return stop(script.record);
      result.scripts.push({ number, script: script.output });
    }
  }

  if (stages.has("looks")) {
    const cast = castForRun(result.bible, null)!;
    const looks = await engine.call({
      ...base,
      stage: "looks",
      operation: "draftCastLooks",
      system: VISUAL_BIBLE_SYSTEM_PROMPT,
      prompt: buildCastLooksPrompt({
        bible: result.bible,
        scripts: result.scripts.map(({ number, script }) => ({ episodeNumber: number, script })),
        savedLooks: [],
      }),
      schema: PROVIDER_SCHEMAS.draftCastLooks,
      validate: (output) => parseCastLooks(output, cast.length),
    });
    result.calls.push(looks.record);
    // Looks don't feed the judge: a failure is recorded and the review still runs.
    if (looks.ok) result.looks = guardLooks(toVisualBibleResult(looks.output, cast), result.bible);
  }

  if (!stages.has("judge")) return result;
  if (!result.outline || result.scripts.length === 0) {
    result.judgeSkipped = "no scripts to review";
    return result;
  }
  const check = options.judgeGate(config.judgeModel);
  if (!check.ok) {
    result.judgeSkipped = check.reason;
    return result;
  }
  const scripts = result.scripts;
  const judge = await engine.call({
    datasetId: plan.id,
    model: config.judgeModel,
    stage: "judge",
    operation: "judgeBenchmarkSeason",
    system: BENCHMARK_JUDGE_SYSTEM_PROMPT,
    prompt: buildSeasonJudgePrompt({ bible: result.bible, outline: result.outline, scripts }),
    schema: PROVIDER_SCHEMAS.judgeBenchmarkSeason,
    validate: (output) => parseSeasonJudgement(output, scripts.length),
  });
  result.calls.push(judge.record);
  if (judge.ok) result.judgement = judge.output;
  else result.judgeSkipped = `judge failed: ${judge.record.outcome}`;
  return result;
}
