import { SUPPORTED_MODELS, type SupportedModel } from "@/lib/ai/config";
import { SEED_SETS, type SeedSet } from "@/benchmarks/seeds";

/**
 * Benchmark configuration (benchmarks/README.md). Read from BENCH_* variables
 * by readBenchConfig(); the API key is never read here — the runner takes it
 * from the app's own AI configuration (lib/ai/config.ts, ANTHROPIC_API_KEY).
 */

export const BENCH_GENRES = ["romance", "revenge", "suspense", "comedy", "fantasy"] as const;
export type BenchGenre = (typeof BENCH_GENRES)[number];

export const BENCH_STAGES = ["bible", "outline", "scripts", "looks", "judge"] as const;
export type BenchStage = (typeof BENCH_STAGES)[number];

/**
 * USD per million tokens (input, output). claude-sonnet-5-5 is the price the
 * credit costs assume; opus twice and fable five times as much per token
 * (lib/ai/config.ts). A model without a price here is refused, never guessed.
 */
export const MODEL_PRICES: Readonly<Record<SupportedModel, { inputPerMillion: number; outputPerMillion: number }>> = {
  "claude-sonnet-5-5": { inputPerMillion: 2, outputPerMillion: 10 },
  "claude-opus-5-5": { inputPerMillion: 4, outputPerMillion: 20 },
  "claude-fable-5-1": { inputPerMillion: 10, outputPerMillion: 50 },
};

export type BenchConfig = {
  /** Models that generate the datasets (compared in the report). */
  models: SupportedModel[];
  /** The independent judge. */
  judgeModel: SupportedModel;
  genres: BenchGenre[];
  /** Which fixed seed set the briefs come from (benchmarks/seeds.ts). */
  seedSet: SeedSet;
  /** Episodes planned in each outline (3–20) and scripts written (the first N). */
  episodeCount: number;
  scriptCount: number;
  episodeLengthSeconds: number;
  stages: BenchStage[];
  /** Requests in flight at once, across every dataset. */
  concurrency: number;
  /** Optional lower output caps (tokens) per stage; never above the operation's own cap. */
  maxOutputTokens: Partial<Record<BenchStage, number>>;
  /** This run's budget, USD; scheduling stops when the next request's worst case doesn't fit. */
  runBudgetUsd: number;
  /** Hard cap across every recorded run (benchmarks/runs/spend.json), USD. */
  hardCapUsd: number;
  dryRun: boolean;
  /** A previous run's directory name to compare against (regression). */
  baselineRunId: string | null;
  outDir: string;
};

export const DEFAULT_BENCH_CONFIG: BenchConfig = {
  models: ["claude-sonnet-5-5"],
  judgeModel: "claude-opus-5-5",
  genres: [...BENCH_GENRES],
  seedSet: "seeds-v1",
  episodeCount: 10,
  scriptCount: 3,
  episodeLengthSeconds: 90,
  stages: [...BENCH_STAGES],
  concurrency: 3,
  maxOutputTokens: {},
  // The PO's budget (2026-10-29): $90 in all; one run may use all of what is left.
  runBudgetUsd: 90,
  hardCapUsd: 90,
  dryRun: true,
  baselineRunId: null,
  outDir: "benchmarks/runs",
};

export class BenchConfigError extends Error {}

function list<T extends string>(raw: string | undefined, allowed: readonly T[], name: string): T[] | null {
  if (!raw?.trim()) return null;
  const values = raw.split(",").map((value) => value.trim()).filter(Boolean);
  for (const value of values) if (!(allowed as readonly string[]).includes(value)) throw new BenchConfigError(`${name}: unknown value "${value}"`);
  return [...new Set(values)] as T[];
}

function number(raw: string | undefined, name: string, min: number, max: number): number | null {
  if (!raw?.trim()) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new BenchConfigError(`${name}: expected a number from ${min} to ${max}`);
  return value;
}

function model(raw: string | undefined, name: string): SupportedModel | null {
  const values = list(raw, SUPPORTED_MODELS, name);
  if (values && values.length !== 1) throw new BenchConfigError(`${name}: expected one model`);
  return values?.[0] ?? null;
}

/** The configuration from BENCH_* variables over the defaults; throws BenchConfigError on anything invalid. */
export function readBenchConfig(env: Readonly<Record<string, string | undefined>>): BenchConfig {
  const d = DEFAULT_BENCH_CONFIG;
  const episodeCount = number(env.BENCH_EPISODES, "BENCH_EPISODES", 3, 20) ?? d.episodeCount;
  const scriptCount = number(env.BENCH_SCRIPTS, "BENCH_SCRIPTS", 1, 20) ?? d.scriptCount;
  if (!Number.isInteger(episodeCount) || !Number.isInteger(scriptCount)) throw new BenchConfigError("BENCH_EPISODES / BENCH_SCRIPTS: whole numbers");
  if (scriptCount > episodeCount) throw new BenchConfigError("BENCH_SCRIPTS: at most BENCH_EPISODES");
  const maxOutputTokens: Partial<Record<BenchStage, number>> = {};
  for (const stage of BENCH_STAGES) {
    const cap = number(env[`BENCH_MAX_OUTPUT_${stage.toUpperCase()}`], `BENCH_MAX_OUTPUT_${stage.toUpperCase()}`, 256, 16_000);
    if (cap !== null) maxOutputTokens[stage] = Math.floor(cap);
  }
  const config: BenchConfig = {
    models: list(env.BENCH_MODELS, SUPPORTED_MODELS, "BENCH_MODELS") ?? d.models,
    judgeModel: model(env.BENCH_JUDGE_MODEL, "BENCH_JUDGE_MODEL") ?? d.judgeModel,
    genres: list(env.BENCH_GENRES, BENCH_GENRES, "BENCH_GENRES") ?? d.genres,
    seedSet: list(env.BENCH_SEED_SET, Object.keys(SEED_SETS) as SeedSet[], "BENCH_SEED_SET")?.[0] ?? d.seedSet,
    episodeCount,
    scriptCount,
    episodeLengthSeconds: number(env.BENCH_EPISODE_SECONDS, "BENCH_EPISODE_SECONDS", 60, 180) ?? d.episodeLengthSeconds,
    stages: list(env.BENCH_STAGES, BENCH_STAGES, "BENCH_STAGES") ?? d.stages,
    concurrency: Math.floor(number(env.BENCH_CONCURRENCY, "BENCH_CONCURRENCY", 1, 8) ?? d.concurrency),
    maxOutputTokens,
    runBudgetUsd: number(env.BENCH_RUN_BUDGET_USD, "BENCH_RUN_BUDGET_USD", 0, 1000) ?? d.runBudgetUsd,
    hardCapUsd: number(env.BENCH_HARD_CAP_USD, "BENCH_HARD_CAP_USD", 0, 1000) ?? d.hardCapUsd,
    // Live only when asked for in so many words: anything else is a dry run.
    dryRun: env.BENCH_LIVE?.trim() !== "true",
    baselineRunId: env.BENCH_BASELINE?.trim() || null,
    outDir: env.BENCH_OUT_DIR?.trim() || d.outDir,
  };
  if (config.stages.includes("scripts") && !config.stages.includes("outline")) throw new BenchConfigError("BENCH_STAGES: scripts need the outline");
  if (config.stages.includes("outline") && !config.stages.includes("bible")) throw new BenchConfigError("BENCH_STAGES: the outline needs the bible");
  return config;
}
