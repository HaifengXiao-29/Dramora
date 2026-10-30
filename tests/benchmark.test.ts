import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runAdversarialSuite } from "@/benchmarks/adversarial";
import { BudgetExhaustedError, BudgetGuard, ConcurrencyLimiter, costUsd, estimateTokens, worstCaseUsd } from "@/benchmarks/budget";
import { checkTransitions, halfWidthPunctuation, languageOf, latinWords, overlap } from "@/benchmarks/checks";
import { JUDGE_SCHEMA_SHA256, judgeCompileCheck, schemaHash } from "@/benchmarks/compile-checks";
import { BenchConfigError, DEFAULT_BENCH_CONFIG, readBenchConfig, type BenchConfig } from "@/benchmarks/config";
import { createDemoProvider } from "@/benchmarks/demo";
import { shotList, subtitleCues, subtitleRows, toSrt, ttsLines } from "@/benchmarks/derive";
import { createEngine, type CallRecord } from "@/benchmarks/engine";
import { estimateRun } from "@/benchmarks/estimate";
import { runDataset } from "@/benchmarks/pipeline";
import { compareWithBaseline, percentile, renderMarkdown, type RunReport } from "@/benchmarks/report";
import { runBenchmark, type RunMode } from "@/benchmarks/runner";
import { seedBrief } from "@/benchmarks/seeds";
import type { SupportedModel } from "@/lib/ai/config";
import type { AIProvider, StructuredRequest } from "@/lib/ai/provider";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { sampleEpisodeScript } from "@/tests/support/fake-ai";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bench-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function config(overrides: Partial<BenchConfig> = {}): BenchConfig {
  return { ...DEFAULT_BENCH_CONFIG, genres: ["romance"], scriptCount: 3, ...overrides };
}

/** The demo provider, recording every request. */
function recordingDemo() {
  const requests: StructuredRequest[] = [];
  const providerFor = (model: SupportedModel): AIProvider => {
    const demo = createDemoProvider(model);
    return {
      name: demo.name,
      model: demo.model,
      generateStructured: (request) => {
        requests.push(request);
        return demo.generateStructured(request);
      },
    };
  };
  return { requests, providerFor };
}

function engineWith(providerFor: (model: SupportedModel) => AIProvider, budgetUsd = 90, records: CallRecord[] = []) {
  return createEngine({
    providerFor,
    budget: new BudgetGuard(budgetUsd, 90, 0),
    limiter: new ConcurrencyLimiter(2),
    now: () => new Date(),
    outputCaps: {},
    onRecord: (record) => records.push(record),
  });
}

describe("benchmark configuration", () => {
  it("is a dry run of every genre and stage with a $90 cap unless told otherwise", () => {
    const read = readBenchConfig({});
    expect(read.dryRun).toBe(true);
    expect(read.hardCapUsd).toBe(90);
    expect(read.runBudgetUsd).toBe(90);
    expect(read.judgeModel).toBe("claude-opus-5-5");
    expect(read.genres).toHaveLength(5);
  });

  it("goes live only on BENCH_LIVE=true exactly", () => {
    expect(readBenchConfig({ BENCH_LIVE: "true" }).dryRun).toBe(false);
    expect(readBenchConfig({ BENCH_LIVE: "1" }).dryRun).toBe(true);
    expect(readBenchConfig({ BENCH_LIVE: "TRUE" }).dryRun).toBe(true);
  });

  it("refuses unknown models, genres and stages, impossible counts and broken stage chains", () => {
    expect(() => readBenchConfig({ BENCH_MODELS: "gpt-5" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_GENRES: "horror" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_EPISODES: "5", BENCH_SCRIPTS: "6" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_EPISODES: "2.5" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_STAGES: "bible,scripts" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_HARD_CAP_USD: "-1" })).toThrow(BenchConfigError);
    expect(() => readBenchConfig({ BENCH_JUDGE_MODEL: "claude-opus-5-5,claude-sonnet-5-5" })).toThrow(BenchConfigError);
  });

  it("reads lists, numbers and output caps", () => {
    const read = readBenchConfig({ BENCH_MODELS: "claude-sonnet-5-5, claude-opus-5-5", BENCH_SCRIPTS: "10", BENCH_MAX_OUTPUT_SCRIPTS: "8000" });
    expect(read.models).toEqual(["claude-sonnet-5-5", "claude-opus-5-5"]);
    expect(read.scriptCount).toBe(10);
    expect(read.maxOutputTokens).toEqual({ scripts: 8000 });
  });
});

describe("budget guard", () => {
  it("prices tokens per model and counts every attempt in the worst case", () => {
    expect(costUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12);
    expect(costUsd("claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 0 })).toBe(4);
    expect(worstCaseUsd("claude-sonnet-5-5", 10_000, 16_000, 2)).toBeCloseTo(0.36, 6);
  });

  it("estimates Chinese text at more tokens per character than English", () => {
    expect(estimateTokens("你".repeat(1000))).toBeGreaterThan(estimateTokens("a".repeat(1000)));
  });

  it("reserves against the run budget and what the hard cap leaves, and stops for good once a request doesn't fit", () => {
    const guard = new BudgetGuard(10, 90, 85);
    expect(guard.available()).toBe(5);
    const first = guard.reserve(3);
    expect(() => guard.reserve(3)).toThrow(BudgetExhaustedError);
    expect(guard.isStopped).toBe(true);
    guard.settle(first, 1);
    expect(guard.spentUsd).toBe(1);
    // Stopped: nothing new starts even though money was freed.
    expect(() => guard.reserve(0.5)).toThrow(BudgetExhaustedError);
  });

  it("settles a reservation once", () => {
    const guard = new BudgetGuard(10, 10, 0);
    const reservation = guard.reserve(2);
    guard.settle(reservation, 1.5);
    guard.settle(reservation, 1.5);
    expect(guard.spentUsd).toBe(1.5);
    expect(guard.available()).toBe(8.5);
  });

  it("never runs more tasks at once than the limit", async () => {
    const limiter = new ConcurrencyLimiter(2);
    let running = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        limiter.run(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running -= 1;
        }),
      ),
    );
    expect(peak).toBe(2);
  });
});

describe("engine", () => {
  it("sends nothing when the worst case doesn't fit", async () => {
    const { requests, providerFor } = recordingDemo();
    const engine = engineWith(providerFor, 0.001);
    const result = await engine.call({
      datasetId: "d",
      stage: "bible",
      model: "claude-sonnet-5-5",
      operation: "generateStoryBible",
      system: "s",
      prompt: "p",
      schema: PROVIDER_SCHEMAS.generateStoryBible,
      validate: (value) => ({ success: true, data: value }) as never,
    });
    expect(result.ok).toBe(false);
    expect(result.record.outcome).toBe("BUDGET");
    expect(requests).toHaveLength(0);
  });

  it("applies a lower output cap and records tokens, cost and attempts", async () => {
    const { requests, providerFor } = recordingDemo();
    const records: CallRecord[] = [];
    const engine = createEngine({
      providerFor,
      budget: new BudgetGuard(90, 90, 0),
      limiter: new ConcurrencyLimiter(1),
      now: () => new Date(),
      outputCaps: { bible: 4000 },
      onRecord: (record) => records.push(record),
    });
    const result = await engine.call({
      datasetId: "d",
      stage: "bible",
      model: "claude-sonnet-5-5",
      operation: "generateStoryBible",
      system: "s",
      prompt: "p",
      schema: PROVIDER_SCHEMAS.generateStoryBible,
      validate: (value) => ({ success: true, data: value }) as never,
    });
    expect(result.ok).toBe(true);
    expect(requests[0].maxOutputTokens).toBe(4000);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome: "ok", attempts: 1, inputTokens: 4000 });
    expect(records[0].costUsd).toBeGreaterThan(0);
  });
});

describe("derived exports", () => {
  const script = sampleEpisodeScript(3);

  it("puts an establishing shot and one shot per line on one increasing timeline", () => {
    const shots = shotList(script);
    expect(shots).toHaveLength(3 * (1 + 3));
    expect(shots[0]).toMatchObject({ id: "S01-00", kind: "establishing", startSeconds: 0 });
    for (let i = 1; i < shots.length; i += 1) expect(shots[i].startSeconds).toBeGreaterThan(shots[i - 1].startSeconds);
  });

  it("lists the dialogue for TTS with a stable voice per speaker", () => {
    const tts = ttsLines(script);
    expect(tts).toHaveLength(6);
    expect(new Set(tts.filter((line) => line.speaker === "Mara Quinn").map((line) => line.voice))).toEqual(new Set(["voice-1"]));
    expect(tts.find((line) => line.speaker === "Elias Venn")?.voice).toBe("voice-2");
  });

  it("splits Chinese subtitle rows at 16 characters, preferring punctuation", () => {
    const rows = subtitleRows("我知道你在骗我，从你第一次走进这间工作室开始，我就知道了。");
    expect(rows.every((row) => row.length <= 16)).toBe(true);
    expect(rows[0].endsWith("，")).toBe(true);
  });

  it("writes valid SRT cues in order", () => {
    const srt = toSrt(subtitleCues(ttsLines(script)));
    expect(srt).toMatch(/^1\n00:00:0\d,\d{3} --> 00:00:\d\d,\d{3}\n/);
    expect(srt.split("\n\n")).toHaveLength(6);
  });
});

describe("deterministic checks", () => {
  it("counts half-width punctuation next to Chinese and English words in Chinese text", () => {
    expect(halfWidthPunctuation("你好,我是谁?")).toBe(2);
    expect(halfWidthPunctuation("Hello, world?")).toBe(0);
    expect(latinWords("她很 observant，像 Mara 一样", new Set(["mara"]))).toEqual(["observant"]);
    expect(languageOf("28岁的建筑设计师林知夏")).toBe("zh");
    expect(languageOf("A courier signs a contract.")).toBe("en");
  });

  it("measures how much of a cliffhanger the next opening repeats", () => {
    expect(overlap("门外站着的是顾沉", "门外站着顾沉，他浑身湿透")).toBeGreaterThan(0.5);
    expect(overlap("门外站着的是顾沉", "第二天清晨，公司开会")).toBe(0);
    const a = sampleEpisodeScript(2);
    const b = { ...sampleEpisodeScript(2), openingHook: a.endingCliffhanger };
    expect(checkTransitions([{ number: 1, script: a }, { number: 2, script: b }])[0].overlap).toBeGreaterThan(0.5);
    expect(checkTransitions([{ number: 1, script: a }, { number: 3, script: b }])).toEqual([]);
  });
});

describe("judge compile check gate", () => {
  it("pins the schema the adapter sends", async () => {
    expect(await schemaHash(PROVIDER_SCHEMAS.judgeBenchmarkSeason)).toBe(JUDGE_SCHEMA_SHA256);
  });

  it("refuses the judge without an accepted check of the exact schema on its model", () => {
    const dir = tempDir();
    const path = join(dir, "compile-checks.json");
    expect(judgeCompileCheck(path, "claude-opus-5-5").ok).toBe(false);
    const check = (model: string, result: string, sha256 = JUDGE_SCHEMA_SHA256) => ({ operation: "judgeBenchmarkSeason", sha256, model, result, detail: null, checkedAt: "2026-10-29T00:00:00Z" });
    writeFileSync(path, JSON.stringify({ checks: [check("claude-opus-5-5", "accepted", "0".repeat(64)), check("claude-sonnet-5-5", "accepted")] }));
    expect(judgeCompileCheck(path, "claude-opus-5-5").ok).toBe(false);
    writeFileSync(path, JSON.stringify({ checks: [check("claude-opus-5-5", "refused")] }));
    expect(judgeCompileCheck(path, "claude-opus-5-5").ok).toBe(false);
    writeFileSync(path, JSON.stringify({ checks: [check("claude-opus-5-5", "refused"), check("claude-opus-5-5", "accepted")] }));
    expect(judgeCompileCheck(path, "claude-opus-5-5")).toEqual({ ok: true });
  });
});

describe("pipeline", () => {
  const plan = { id: "claude-sonnet-5-5/romance", genre: "romance" as const, model: "claude-sonnet-5-5" as const, brief: seedBrief("romance", 10, 90) };

  it("takes a seed through bible, outline, scripts in order, looks and the judge", async () => {
    const { requests, providerFor } = recordingDemo();
    const result = await runDataset(engineWith(providerFor), config(), plan, { judgeGate: () => ({ ok: true }) });
    expect(requests.map((request) => request.operation)).toEqual([
      "generateStoryBible",
      "generateEpisodeOutline",
      "generateEpisodeScript",
      "generateEpisodeScript",
      "generateEpisodeScript",
      "draftCastLooks",
      "judgeBenchmarkSeason",
    ]);
    expect(result.stoppedAt).toBeNull();
    expect(result.scripts.map((entry) => entry.number)).toEqual([1, 2, 3]);
    expect(result.judgement?.transitions).toHaveLength(2);
    // Episode 2 is written from episode 1's actual ending, as the Episode Generator does.
    expect(requests[2].prompt).not.toContain("writtenEnding");
    expect(requests[3].prompt).toContain("writtenEnding");
    // The judge runs on the judge model.
    expect(result.calls.at(-1)).toMatchObject({ stage: "judge", model: "claude-opus-5-5" });
  });

  it("skips the judge when its compile check is missing, and says why", async () => {
    const { requests, providerFor } = recordingDemo();
    const result = await runDataset(engineWith(providerFor), config(), plan, { judgeGate: () => ({ ok: false, reason: "no compile check" }) });
    expect(requests.some((request) => request.operation === "judgeBenchmarkSeason")).toBe(false);
    expect(result.judgeSkipped).toBe("no compile check");
  });

  it("stops the dataset at a failed script: later episodes would lose their continuity", async () => {
    const { providerFor } = recordingDemo();
    let scripts = 0;
    const failing = (model: SupportedModel): AIProvider => {
      const inner = providerFor(model);
      return {
        ...inner,
        generateStructured: async (request) => {
          if (request.operation === "generateEpisodeScript" && ++scripts >= 2) return { output: { title: "broken" }, model, usage: { inputTokens: 10, outputTokens: 10 } };
          return inner.generateStructured(request);
        },
      };
    };
    const result = await runDataset(engineWith(failing), config(), plan, { judgeGate: () => ({ ok: true }) });
    expect(result.scripts).toHaveLength(1);
    expect(result.stoppedAt).toEqual({ stage: "scripts", episode: 2, outcome: "INVALID_OUTPUT" });
    expect(result.judgement).toBeNull();
  });
});

describe("robustness suite", () => {
  it("passes every case", async () => {
    const results = await runAdversarialSuite();
    expect(results.length).toBeGreaterThanOrEqual(12);
    expect(results.filter((entry) => !entry.passed)).toEqual([]);
  });
});

describe("estimate", () => {
  it("counts every request and keeps the worst case above the typical cost", () => {
    const estimate = estimateRun(config({ genres: ["romance", "comedy"], scriptCount: 10 }));
    expect(estimate.requests).toBe(2 * (1 + 1 + 10 + 1 + 1));
    expect(estimate.worstUsd).toBeGreaterThan(estimate.typicalUsd);
    expect(estimate.lines.find((line) => line.stage === "judge")?.model).toBe("claude-opus-5-5");
  });

  it("uses measured sizes when a live run has them", () => {
    const estimate = estimateRun(config(), { "claude-sonnet-5-5/scripts": { inputTokens: 100, outputTokens: 100 } });
    const scripts = estimate.lines.find((line) => line.stage === "scripts")!;
    expect(scripts.measured).toBe(true);
    expect(scripts.typicalOutputTokens).toBe(100);
  });
});

describe("report", () => {
  it("takes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
  });
});

describe("runner", () => {
  async function run(mode: RunMode, outDir: string, overrides: Partial<BenchConfig> = {}, providerFor: ((model: SupportedModel) => AIProvider) | null = null) {
    return runBenchmark(config({ outDir, ...overrides }), { mode, providerFor, judgeGate: () => ({ ok: true }), now: () => new Date(), log: () => {} });
  }

  it("dry run: sends nothing and writes the estimate and the robustness results", async () => {
    const outDir = tempDir();
    const { report, dir } = await run("dry", outDir);
    expect(report.mode).toBe("dry");
    expect(report.models).toEqual([]);
    expect(report.estimate.requests).toBeGreaterThan(0);
    expect(readFileSync(join(dir, "report.md"), "utf8")).toContain("Dry run");
    expect(readdirSync(outDir)).not.toContain("spend.json");
  });

  it("gives runs started in the same second distinct directories", async () => {
    const outDir = tempDir();
    const now = () => new Date("2026-10-29T10:00:00Z");
    const deps = { mode: "dry" as const, providerFor: null, judgeGate: () => ({ ok: true }) as const, now, log: () => {} };
    const first = await runBenchmark(config({ outDir }), deps);
    const second = await runBenchmark(config({ outDir }), deps);
    expect(first.report.runId).toBe("20261029T100000Z-dry");
    expect(second.report.runId).toBe("20261029T100000Z-dry-2");
  });

  it("demo run: writes every dataset file and never records spend", async () => {
    const outDir = tempDir();
    const { report, dir } = await run("demo", outDir, {}, createDemoProvider);
    const files = readdirSync(join(dir, "datasets", "claude-sonnet-5-5", "romance"));
    expect(files).toEqual(expect.arrayContaining(["bible.json", "outline.json", "episode-01.json", "episode-01.shots.json", "episode-01.tts.json", "episode-01.srt", "character-profiles.json", "judgement.json", "checks.json"]));
    expect(report.models[0].stages.scripts?.ok).toBe(3);
    expect(readdirSync(outDir)).not.toContain("spend.json");
    // Markdown tables are single blocks (no blank line inside a table).
    expect(renderMarkdown(report)).not.toMatch(/\|\n\n\|/);
  });

  it("live run: records spend after every request and refuses once the hard cap is spent", async () => {
    const outDir = tempDir();
    const { report } = await run("live", outDir, {}, createDemoProvider);
    const ledger = JSON.parse(readFileSync(join(outDir, "spend.json"), "utf8"));
    expect(ledger.runs[report.runId].spentUsd).toBeCloseTo(report.spentUsd, 3);
    writeFileSync(join(outDir, "spend.json"), JSON.stringify({ runs: { earlier: { spentUsd: 90, updatedAt: "2026-10-29T00:00:00Z" } } }));
    await expect(run("live", outDir, {}, createDemoProvider)).rejects.toThrow(/hard cap/);
  });

  it("flags regressions against a baseline run", async () => {
    const outDir = tempDir();
    const { report } = await run("demo", outDir, {}, createDemoProvider);
    const worse: RunReport = structuredClone(report);
    worse.models[0].judge.overall = (report.models[0].judge.overall ?? 0) - 1;
    const comparison = compareWithBaseline(worse, report);
    expect(comparison.comparable).toBe(true);
    expect(comparison.regressions.find((entry) => entry.metric === "judge.overall")?.regression).toBe(true);
    expect(comparison.regressions.find((entry) => entry.metric === "failureRate")?.regression).toBe(false);
  });
});

describe("isolation", () => {
  it("never reaches the database, credits, billing, media or analytics", () => {
    const root = join(process.cwd(), "benchmarks");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(8);
    for (const name of files) {
      const source = readFileSync(join(root, name), "utf8");
      const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
      for (const path of imports) {
        expect(path, `${name} imports ${path}`).not.toMatch(/^@\/lib\/(db|credits|billing|supabase|media|analytics|rate-limit|stories|episodes\/(service|repository)|visual-bible\/(service|repository)|analyzer)/);
      }
      expect(source, name).not.toMatch(/createAdminClient|createClient\(/);
    }
  });
});
