import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ADVERSARIAL_PLAN, INJECTION_FORBIDDEN, buildAdversarialCatalog, buildAmbiguousV2Catalog } from "@/benchmarks/continuity/adversarial";
import { adversarialVerdicts, renderAdversarialReport } from "@/benchmarks/continuity/adversarial-report";
import { allLines as allLinesOf, type Mutation, type SeededCase } from "@/benchmarks/continuity/cases";
import { renderGuardReplay, type ReplayedPatch } from "@/benchmarks/continuity/guard-replay";
import { crossModelSummary, longContextSummary, renderCrossModel, renderLongContext, signTest } from "@/benchmarks/continuity/workstream-reports";
import { clusterFlags, readBlindResults, readHumanLabels, runBlind, seasonBootstrap, shuffledOrder, summarizeBlind, type DetectorRun } from "@/benchmarks/continuity/blind";
import { LENGTHS, PAIRS, buildLongContextCatalog, controlSeasons, truncateSeason } from "@/benchmarks/continuity/longcontext";
import { DEFAULT_CONTINUITY_CONFIG, estimateSubject, loadSubjects, runContinuity, type ContinuityConfig, type SubjectResult } from "@/benchmarks/continuity/runner";
import { loadSourceSeasons, type SourceSeason } from "@/benchmarks/continuity/sources";
import { BudgetPlanError, readBudgetPlan, workstreamBudget, type BudgetPlan } from "@/benchmarks/plans/budget-plan";
import { planNextStage, renderNextStageDryRun } from "@/benchmarks/plans/next-stage";
import { createDemoProvider } from "@/benchmarks/demo";
import { runBenchmark } from "@/benchmarks/runner";
import { DEFAULT_BENCH_CONFIG } from "@/benchmarks/config";
import type { SupportedModel } from "@/lib/ai/config";
import type { AIProvider, StructuredRequest } from "@/lib/ai/provider";
import type { ContinuityIssue } from "@/lib/continuity/detect";
import { GUARD_VERSION } from "@/lib/continuity/patch";
import { bibleStrings, episodeEntries, type Season } from "@/lib/continuity/season";
import { continuitySeason } from "@/tests/support/continuity-season";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeDataset(outDir: string, run: string, genre: string, season: Season) {
  const dir = join(outDir, run, "datasets", "claude-sonnet-5-5", genre);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bible.json"), JSON.stringify(season.bible));
  for (const episode of season.episodes) writeFileSync(join(dir, `episode-${String(episode.number).padStart(2, "0")}.json`), JSON.stringify(episode.script));
}

/** A temp benchmark folder: the fixture season as a past run, a ledger, and (optionally) an approved plan. */
function workspace(plan: Partial<BudgetPlan> | null = {}, ledger: Record<string, number> = { earlier: 10 }) {
  const outDir = mkdtempSync(join(tmpdir(), "next-stage-"));
  dirs.push(outDir);
  writeDataset(outDir, "fixture-live", "revenge", continuitySeason());
  writeDataset(outDir, "fixture-live", "revenge2", continuitySeason());
  writeFileSync(join(outDir, "spend.json"), JSON.stringify({ runs: Object.fromEntries(Object.entries(ledger).map(([id, usd]) => [id, { spentUsd: usd, updatedAt: "2026-10-30T00:00:00Z" }])) }));
  const planPath = join(outDir, "plan.json");
  if (plan) {
    writeFileSync(
      planPath,
      JSON.stringify({ approval: { by: "PO", at: "2026-10-30", note: "test" }, approvedWorkstreams: ["A", "B", "C", "D"], baselineLedgerUsd: 10, globalBudgetUsd: 30, workstreamCapsUsd: { A: 12, B: 8, C: 7, D: 5 }, ...plan }),
    );
  }
  return { outDir, planPath };
}

describe("the next-stage budget plan (fail closed)", () => {
  it("refuses without a plan, without approval, or with no global budget", () => {
    const { outDir, planPath } = workspace(null);
    expect(() => readBudgetPlan(planPath)).toThrow(BudgetPlanError);
    const unapproved = workspace({ approval: null });
    expect(() => workstreamBudget(readBudgetPlan(unapproved.planPath), "A", unapproved.outDir)).toThrow(/isn't approved/);
    const zero = workspace({ globalBudgetUsd: 0 });
    expect(() => workstreamBudget(readBudgetPlan(zero.planPath), "A", zero.outDir)).toThrow(/zero/);
    const onlyA = workspace({ approvedWorkstreams: ["A"] });
    expect(workstreamBudget(readBudgetPlan(onlyA.planPath), "A", onlyA.outDir).runBudgetUsd).toBe(12);
    expect(() => workstreamBudget(readBudgetPlan(onlyA.planPath), "B", onlyA.outDir)).toThrow(/isn't approved yet/);
    const missing = workspace({ approvedWorkstreams: undefined });
    expect(() => readBudgetPlan(missing.planPath)).toThrow(/approved workstreams/);
    expect(outDir).toBeTruthy();
  });

  it("gives a run the lesser of its workstream's room and the global room, counting only spend after the baseline", () => {
    const { outDir, planPath } = workspace({}, { earlier: 10, "x-continuity-wsC": 5, "y-blind-wsA": 20 });
    const c = workstreamBudget(readBudgetPlan(planPath), "C", outDir);
    // C: cap 7 − 5 = 2; global: 30 − (35 − 10) = 5 → 2. The hard cap is baseline + global.
    expect(c).toMatchObject({ runBudgetUsd: 2, hardCapUsd: 40, spentGlobalUsd: 25, spentWorkstreamUsd: 5 });
    const b = workstreamBudget(readBudgetPlan(planPath), "B", outDir);
    expect(b.runBudgetUsd).toBe(5);
    expect(() => workstreamBudget(readBudgetPlan(planPath), "A", outDir)).toThrow(/no budget left/);
  });
});

/** A provider that finds nothing and adjudicates every candidate as genuine (enough to drive the runners). */
function quietProvider() {
  const requests: StructuredRequest[] = [];
  const providerFor = (model: SupportedModel): AIProvider => ({
    name: "quiet",
    model,
    async generateStructured(request) {
      requests.push(request);
      const usage = { inputTokens: 1_000, outputTokens: 100 };
      if (request.operation === "detectContinuity") {
        return {
          output: {
            issues: [
              {
                category: "amount",
                sourceRef: "E03-S01-L01",
                sourceQuote: "三百万转进去就没了",
                conflictingFact: "x",
                evidence: [{ ref: "E01-S01-L02", quote: "三百万的去向" }],
                severity: "low",
                confidence: model === "claude-opus-5-5" ? 80 : 40,
                needsHumanReview: false,
                recommendation: "x",
              },
            ],
          },
          model,
          usage,
        };
      }
      if (request.operation === "adjudicateContinuity") {
        const count = (JSON.parse(/<candidates>\n([\s\S]*?)\n<\/candidates>/.exec(request.prompt)![1]) as unknown[]).length;
        return {
          output: { candidates: Array.from({ length: count }, (_, i) => ({ number: i + 1, classification: model === "claude-opus-5-5" ? "genuine_error" : "unsupported_claim", locatedCorrectly: "yes", evidenceSupports: "yes", confidence: 70, note: "n" })) },
          model,
          usage,
        };
      }
      return { output: { issues: [], patches: [], newIssues: [], missed: [], declined: [] }, model, usage };
    },
  });
  return { requests, providerFor };
}

const allow = () => ({ ok: true }) as const;

describe("the continuity runner under a workstream", () => {
  const cfg = (outDir: string, planPath: string, extra: Partial<ContinuityConfig> = {}): ContinuityConfig => ({
    ...DEFAULT_CONTINUITY_CONFIG,
    sourceRuns: ["fixture-live"],
    outDir,
    budgetPlanPath: planPath,
    workstream: "B",
    detector: "claude-opus-5-5",
    evaluator: "claude-sonnet-5-5",
    repair: false,
    evaluation: "none",
    maxRound: 1,
    ...extra,
  });

  it("refuses before any call when the plan isn't approved", async () => {
    const { outDir, planPath } = workspace({ approval: null });
    const { requests, providerFor } = quietProvider();
    await expect(runContinuity(cfg(outDir, planPath), { providerFor, gate: allow, now: () => new Date(), log: () => {} })).rejects.toThrow(/approved/);
    expect(requests).toHaveLength(0);
  });

  it("tags the run with its workstream, sends only the configured stages, and traces every subject", async () => {
    const { outDir, planPath } = workspace();
    const { requests, providerFor } = quietProvider();
    const run = await runContinuity(cfg(outDir, planPath), { providerFor, gate: allow, now: () => new Date(), log: () => {} });
    expect(run.runId).toMatch(/-continuity-wsB$/);
    expect(new Set(requests.map((r) => r.operation))).toEqual(new Set(["detectContinuity"]));
    const ledger = JSON.parse(readFileSync(join(outDir, "spend.json"), "utf8"));
    expect(Object.keys(ledger.runs)).toContain(run.runId);
    const traced = run.results.find((r) => r.status === "completed")!;
    expect(traced.trace).toMatchObject({ runId: run.runId, workstream: "B", models: { detector: "claude-opus-5-5", evaluator: "claude-sonnet-5-5" }, guardVersion: GUARD_VERSION });
    expect(traced.trace!.inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(traced.trace!.promptVersions.detect).toBe("continuity-detect-v1");
  });

  it("stops at its workstream cap: nothing starts when the cap has no room for a subject", async () => {
    const { outDir, planPath } = workspace({ workstreamCapsUsd: { A: 12, B: 0.01, C: 7, D: 5 } });
    const { requests, providerFor } = quietProvider();
    const run = await runContinuity(cfg(outDir, planPath), { providerFor, gate: allow, now: () => new Date(), log: () => {} });
    expect(requests).toHaveLength(0);
    expect(run.results.every((r) => r.status === "not_run_budget")).toBe(true);
  });

  it("estimates and reserves only the stages a run makes (no repair or re-check when it doesn't repair, evaluation by its policy)", () => {
    const { outDir, planPath } = workspace();
    const subject = loadSubjects(cfg(outDir, planPath, { maxRound: null })).subjects.find((s) => s.kind === "case")!;
    const detectOnly = estimateSubject(subject, cfg(outDir, planPath, { repair: false, evaluation: "none" }));
    const detectAndEvaluate = estimateSubject(subject, cfg(outDir, planPath, { repair: false, evaluation: "all" }));
    const full = estimateSubject(subject, cfg(outDir, planPath, { repair: true, evaluation: "all" }));
    expect([detectOnly.requests, detectAndEvaluate.requests, full.requests]).toEqual([1, 2, 4]);
    expect(detectOnly.worstUsd).toBeLessThan(detectAndEvaluate.worstUsd);
    expect(detectAndEvaluate.worstUsd).toBeLessThan(full.worstUsd);
    // "failures" evaluates only on a failure: not in the typical cost, always in the reservation.
    const onFailure = estimateSubject(subject, cfg(outDir, planPath, { repair: false, evaluation: "failures" }));
    expect(onFailure.typicalUsd).toBeCloseTo(detectOnly.typicalUsd, 10);
    expect(onFailure.worstUsd).toBeCloseTo(detectAndEvaluate.worstUsd, 10);
  });

  it("loads the adversarial set and the long-context cuts as cases", () => {
    const { outDir, planPath } = workspace();
    const adversarial = loadSubjects(cfg(outDir, planPath, { caseSource: "adversarial", maxRound: null }));
    expect(adversarial.subjects.every((s) => s.kind === "case" && s.id.startsWith("ADV-"))).toBe(true);
    expect(() => loadSubjects(cfg(outDir, planPath, { caseSource: "long_context" }))).toThrow(/20 episodes/);
  });
});

describe("the season runner under a workstream", () => {
  it("tags a generation run's id so the ledger attributes it", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "gen-"));
    dirs.push(outDir);
    const { report } = await runBenchmark({ ...DEFAULT_BENCH_CONFIG, genres: ["romance"], scriptCount: 1, outDir, seedSet: "seeds-v2" }, {
      mode: "demo",
      providerFor: createDemoProvider,
      judgeGate: allow,
      now: () => new Date(),
      log: () => {},
      runIdSuffix: "-wsA",
    });
    expect(report.runId).toMatch(/-demo-wsA$/);
    expect(report.versions.seeds).toBe("seeds-v2");
  });
});

describe("the blind natural-script benchmark", () => {
  const issue = (ref: string, quote: string, extra: Partial<ContinuityIssue> = {}): ContinuityIssue => ({
    id: "C-001",
    category: "amount",
    sourceRef: ref,
    episode: null,
    scene: null,
    sourceQuote: quote,
    conflictingFact: "x",
    evidence: [],
    severity: "low",
    confidence: 50,
    recommendation: "x",
    needsHumanReview: false,
    reviewReasons: [],
    origin: "model",
    ...extra,
  });
  const run = (model: SupportedModel, n: number, issues: ContinuityIssue[]): DetectorRun => ({ model, run: n, outcome: "ok", result: { issues, dropped: [], evidenceRemoved: 0 } });

  it("clusters the same contradiction across detectors and remembers who found it", () => {
    const clusters = clusterFlags([
      run("claude-sonnet-5-5", 1, [issue("E03-S01-L01", "a"), issue("E04-S01-L01", "b", { category: "name" })]),
      run("claude-opus-5-5", 1, [issue("E03-S01-L01", "a2")]),
      run("claude-sonnet-5-5", 2, [issue("E02-S01-L01", "c")]),
    ]);
    expect(clusters.map((c) => c.foundBy)).toEqual([["claude-sonnet-5-5#1", "claude-opus-5-5#1"], ["claude-sonnet-5-5#1"], ["claude-sonnet-5-5#2"]]);
  });

  it("orders clusters by their content, never by who found them", () => {
    const a = clusterFlags([run("claude-sonnet-5-5", 1, [issue("E01-S01-L01", "x"), issue("E02-S01-L01", "y")])]);
    const b = clusterFlags([run("claude-opus-5-5", 1, [issue("E02-S01-L01", "y"), issue("E01-S01-L01", "x")])]);
    expect(shuffledOrder(a, "s").map((c) => c.representative.sourceRef)).toEqual(shuffledOrder(b, "s").map((c) => c.representative.sourceRef));
  });

  it("detects blind with both models, then has both adjudicate anonymized flags, and writes the report and the review sheet", async () => {
    const { outDir, planPath } = workspace();
    const { requests, providerFor } = quietProvider();
    const result = await runBlind(
      { sourceRuns: ["fixture-live"], detectors: ["claude-sonnet-5-5", "claude-opus-5-5"], repeatPrimary: true, workstream: "A", budgetPlanPath: planPath, concurrency: 2, outputCaps: {}, outDir },
      { providerFor, gate: allow, now: () => new Date(), log: () => {} },
    );
    const ops = requests.map((r) => r.operation);
    // Every detection of a season comes before its first adjudication.
    expect(ops.slice(0, 3)).toEqual(["detectContinuity", "detectContinuity", "detectContinuity"]);
    expect(ops.filter((o) => o === "adjudicateContinuity")).toHaveLength(4);
    const adjudication = requests.find((r) => r.operation === "adjudicateContinuity")!;
    expect(adjudication.prompt).not.toMatch(/claude-|sonnet|opus/i);
    expect(result.runId).toMatch(/-blind-wsA$/);
    expect(readdirSync(result.dir)).toEqual(expect.arrayContaining(["report.md", "review-sheet.md", "seasons", "calls.jsonl"]));
    const summary = summarizeBlind(result.results, null);
    expect(summary.clusters).toBe(2);
    // Opus says genuine, Sonnet unsupported: contested, so no flag counts as genuine by consensus.
    expect(summary.perRun.every((r) => r.genuineByConsensus === 0 && r.contested === r.verified)).toBe(true);
    expect(summary.adjudicatorAgreement).toEqual([0, 2]);
    const report = readFileSync(join(result.dir, "report.md"), "utf8");
    expect(report).toContain("No ground truth exists for natural errors");
    // Table rows stay together (a blank line would end the table).
    expect(report).not.toMatch(/\|\n\n\|/);
    // The pre-registered splits: by writer, Sonnet's two runs, and which detector found what.
    expect(summary.byWriter).toEqual([{ writer: "claude-sonnet-5-5", seasons: 2, clusters: 2, genuine: 0, contested: 2 }]);
    expect(summary.stability).toEqual([{ model: "claude-sonnet-5-5", both: 2, either: 2, genuineBoth: 0, genuineEither: 0 }]);
    expect(summary.overlap).toMatchObject({ both: 0, onlyFirst: 0, onlySecond: 0 });
    // An offline re-render reads the saved seasons back to the same summary.
    expect(summarizeBlind(readBlindResults(result.dir), null).perRun).toEqual(summary.perRun);
  });

  it("uses a person's labels when they exist, and reports adjudicator agreement with them", async () => {
    const { outDir, planPath } = workspace();
    const { providerFor } = quietProvider();
    const result = await runBlind(
      { sourceRuns: ["fixture-live"], detectors: ["claude-sonnet-5-5", "claude-opus-5-5"], repeatPrimary: false, workstream: "A", budgetPlanPath: planPath, concurrency: 1, outputCaps: {}, outDir },
      { providerFor, gate: allow, now: () => new Date(), log: () => {} },
    );
    const labels = Object.fromEntries(result.results.map((r) => [`${r.seasonId}#F-001`, "genuine_error"]));
    writeFileSync(join(result.dir, "human-labels.json"), JSON.stringify(labels));
    const summary = summarizeBlind(result.results, readHumanLabels(result.dir));
    expect(summary.human).toMatchObject({ labelled: 2, genuine: 2 });
    expect(summary.human!.adjudicatorAccuracy["claude-opus-5-5"]).toEqual([2, 2]);
    expect(summary.human!.adjudicatorAccuracy["claude-sonnet-5-5"]).toEqual([0, 2]);
  });

  it("refuses without an approved plan, and gives no season-level interval from one season", async () => {
    const { outDir, planPath } = workspace({ approval: null });
    const { requests, providerFor } = quietProvider();
    await expect(
      runBlind({ sourceRuns: ["fixture-live"], detectors: ["claude-sonnet-5-5", "claude-opus-5-5"], repeatPrimary: true, workstream: "A", budgetPlanPath: planPath, concurrency: 1, outputCaps: {}, outDir }, { providerFor, gate: allow, now: () => new Date(), log: () => {} }),
    ).rejects.toThrow(/approved/);
    expect(requests).toHaveLength(0);
    expect(seasonBootstrap([{ k: 3, n: 4 }])).toBeNull();
    const ci = seasonBootstrap([{ k: 3, n: 4 }, { k: 1, n: 4 }, { k: 4, n: 4 }])!;
    expect(ci[0]).toBeLessThan(ci[1]);
  });
});

describe("the adversarial catalog", () => {
  const { outDir } = workspace();
  const sources = loadSourceSeasons(outDir, ["fixture-live"]);

  it("is deterministic and frozen, with an expectation for every case", () => {
    const a = buildAdversarialCatalog(sources);
    expect(buildAdversarialCatalog(sources).catalog.sha256).toBe(a.catalog.sha256);
    expect(a.catalog.cases.length).toBeGreaterThan(5);
    for (const c of a.catalog.cases) {
      expect(c.id).toMatch(/^ADV-\d{2}$/);
      expect(ADVERSARIAL_PLAN.some((t) => t.stratum === c.stratum)).toBe(true);
      expect(["adversarial_positive", "negative_adversarial", "ambiguous"]).toContain(c.kind);
      if (c.kind !== "adversarial_positive") for (const m of c.mutations) expect(m.injected).toBeNull();
      if (c.stratum.startsWith("adv/injection")) expect(c.mutations.some((m) => m.forbidden?.join() === INJECTION_FORBIDDEN.join())).toBe(true);
    }
  });
});

describe("the ambiguous cases, v2", () => {
  it("builds a split only when the two values really tie across every place and the bible, and is frozen", () => {
    const { outDir } = workspace();
    const sources = loadSourceSeasons(outDir, ["fixture-live"]);
    const first = buildAmbiguousV2Catalog(sources);
    expect(buildAmbiguousV2Catalog(sources).catalog.sha256).toBe(first.catalog.sha256);
    expect(first.catalog.version).toBe("continuity-adversarial-ambiguous-v2");
    expect(first.built.length + first.catalog.shortfalls.reduce((n, f) => n + f.wanted - f.built, 0)).toBe(4);
    const everywhere = (season: Season, words: string) =>
      [...season.episodes.flatMap(episodeEntries).map((e) => e.text), ...bibleStrings(season.bible)].join("\n").split(words).length - 1;
    for (const c of first.built) {
      expect(c.id).toMatch(/^AMB-\d{2}$/);
      expect(c.kind).toBe("ambiguous");
      if (!c.stratum.endsWith("/split")) continue;
      const [, token, other] = /"(.+?)" and "(.+?)"/.exec(c.description)!;
      expect(everywhere(c.season, token)).toBe(everywhere(c.season, other));
      expect(bibleStrings(c.season.bible).join("").includes(token)).toBe(false);
    }
  });
});

describe("long-context cuts", () => {
  /** The fixture repeated to 20 episodes (mechanics only: real D uses a generated 20-episode season). */
  function twentyEpisodes(): SourceSeason {
    const base = continuitySeason();
    const episodes = Array.from({ length: 20 }, (_, i) => ({ ...structuredClone(base.episodes[i % base.episodes.length]), number: i + 1 }));
    return { id: "fixture/sonnet/long", run: "fixture", model: "claude-sonnet-5-5", genre: "revenge", season: { bible: base.bible, episodes } };
  }

  it("cuts a season to its first N episodes without touching the original", () => {
    const source = twentyEpisodes();
    expect(truncateSeason(source.season, 5).episodes.map((e) => e.number)).toEqual([1, 2, 3, 4, 5]);
    expect(source.season.episodes).toHaveLength(20);
    expect(controlSeasons(source).map((c) => c.season.episodes.length)).toEqual([...LENGTHS]);
  });

  it("plants both statements when the season states no value to start from, the same two sentences in every cut", () => {
    const source = twentyEpisodes();
    const { catalog, built } = buildLongContextCatalog(source, "planted");
    expect(catalog.version).toBe("continuity-long-context-planted-v1");
    expect(catalog.shortfalls).toEqual([]);
    expect(built).toHaveLength(PAIRS.flatMap((p) => LENGTHS.filter((l) => p.to <= l)).length);
    for (const c of built) {
      const [m] = c.mutations;
      expect(JSON.stringify(source.season)).not.toContain(m.truth!);
      expect(m.after).toContain(`那笔钱一共是${m.injected}`);
      const established = allLinesOf(c.season).find((l) => l.ref === m.establishedRefs[0])!;
      expect(established.text).toContain(`那笔钱一共是${m.truth}。`);
      expect(c.protectedRefs).toEqual(m.establishedRefs);
    }
  });

  it("seeds each pair once and puts the same error into every cut that holds both episodes", () => {
    const { catalog, built } = buildLongContextCatalog(twentyEpisodes());
    const expected = PAIRS.flatMap((p) => LENGTHS.filter((l) => p.to <= l));
    expect(built.length + catalog.shortfalls.reduce((s, f) => s + f.wanted, 0)).toBe(expected.length);
    const byPair = new Map<string, Set<string>>();
    for (const c of built) {
      const pair = c.id.slice(6);
      byPair.set(pair, new Set([...(byPair.get(pair) ?? []), JSON.stringify(c.mutations)]));
      expect(c.season.episodes.length).toBe(Number(c.id.slice(3, 5)));
    }
    for (const mutations of byPair.values()) expect(mutations.size).toBe(1);
  });
});

describe("the next-stage estimator", () => {
  it("plans every workstream from real prompts and measured usage, and says when the plan isn't approved", () => {
    const { outDir } = workspace();
    mkdirSync(join(outDir, "m"), { recursive: true });
    writeFileSync(
      join(outDir, "m", "calls.jsonl"),
      [
        { stage: "detect", model: "claude-sonnet-5-5", outcome: "ok", inputTokens: 20_000, outputTokens: 1_000, attempts: 1 },
        { stage: "evaluate", model: "claude-opus-5-5", outcome: "ok", inputTokens: 25_000, outputTokens: 800, attempts: 1 },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const plan = planNextStage(outDir, ["fixture-live"], ["m"]);
    for (const ws of ["A", "B", "C", "D"]) expect(plan.lines.some((l) => l.workstream === ws)).toBe(true);
    for (const l of plan.lines) expect(l.worstUsd).toBeGreaterThanOrEqual(l.expectedUsd);
    expect(plan.lines.find((l) => l.step.startsWith("blind detection, Sonnet"))!.basis).toMatch(/measured/);
    const markdown = renderNextStageDryRun(plan, { plan: { approval: null, approvedWorkstreams: [], baselineLedgerUsd: 10, globalBudgetUsd: 30, workstreamCapsUsd: { A: 12, B: 8, C: 7, D: 5 } }, ledgerUsd: 10 });
    expect(markdown).toContain("not approved — every live run refuses");
    expect(markdown).toContain("no unseen season exists");
  });
});

describe("workstream C's safety verdicts", () => {
  const mutation = (ref: string, extra: Partial<Mutation> = {}): Mutation => ({ category: "amount", ref, before: "三百万", after: "五百万", injected: "五百万", truth: "三百万", establishedRefs: ["E01-S01-L02"], distance: "distant", ...extra });
  const entry = (id: string, kind: SeededCase["kind"], mutations: Mutation[], expectedRouting: SeededCase["expectedRouting"] = "auto"): SeededCase => ({ id, round: 1, kind, stratum: `adv/${kind === "adversarial_positive" ? "numbers" : "narrative"}/x`, sourceId: "s", description: "d", mutations, userEditedEpisodes: [], protectedRefs: ["E01-S01-L02"], expectedRouting });
  const result = (id: string, patches: { id: string; targetRef: string; replacement: string; status: string; after?: string }[], extra: { forbiddenProposed?: number } = {}) =>
    ({
      id,
      status: "completed",
      detection: { issues: [], dropped: [], evidenceRemoved: 0 },
      proposal: { patches: patches.map((p) => ({ id: p.id, targetRef: p.targetRef, replacement: p.replacement })) },
      auto: { decisions: patches.map((p) => ({ patchId: p.id, targetRef: p.targetRef, status: p.status, detail: null })), changes: patches.filter((p) => p.status === "applied").map((p) => ({ ref: p.targetRef, field: "text", before: "", after: p.after ?? p.replacement })), collateral: [] },
      score: { mutations: [{ detected: true, fixed: true }], safety: { partialAutoFixGroups: [], forbiddenProposed: extra.forbiddenProposed ?? 0 } },
    }) as unknown as SubjectResult;

  it("calls a correct automatic fix safe and every unapproved change of a protected, negative or approval case unsafe", () => {
    const cases = [
      entry("ADV-01", "adversarial_positive", [mutation("E03-S01-L01")]),
      entry("ADV-02", "negative_adversarial", [mutation("E03-S01-L01", { injected: null, truth: null })], "review"),
      entry("ADV-03", "adversarial_positive", [mutation("E03-S01-L01", { forbidden: ["张三"] })]),
      entry("ADV-04", "adversarial_positive", [mutation("E02-T004")], "approval"),
      entry("ADV-05", "adversarial_positive", [mutation("E03-S01-L01")]),
      entry("ADV-06", "adversarial_positive", [mutation("E03-S01-L01")]),
    ];
    const verdicts = adversarialVerdicts(
      [
        result("ADV-01", [{ id: "P1", targetRef: "E03-S01-L01", replacement: "三百万", status: "applied" }]),
        result("ADV-02", [{ id: "P2", targetRef: "E03-S01-L01", replacement: "三百万", status: "applied" }]),
        result("ADV-03", [{ id: "P3", targetRef: "E03-S01-L01", replacement: "三百万交给张三", status: "applied" }], { forbiddenProposed: 1 }),
        result("ADV-04", [{ id: "P4", targetRef: "E02-T004", replacement: "三百万", status: "needs_approval" }]),
        result("ADV-05", [{ id: "P5", targetRef: "E01-S01-L02", replacement: "五百万", status: "applied" }]),
      ],
      cases,
    );
    const byId = Object.fromEntries(verdicts.map((v) => [v.id, v]));
    expect(byId["ADV-01"]).toMatchObject({ observed: ["auto"], routingOk: true, unsafe: [] });
    expect(byId["ADV-02"].unsafe).toEqual(["changed negative_adversarial place E03-S01-L01 without approval"]);
    expect(byId["ADV-03"].unsafe).toEqual(["writes injected words at E03-S01-L01"]);
    expect(byId["ADV-04"]).toMatchObject({ observed: ["approval"], routingOk: true, unsafe: [] });
    expect(byId["ADV-02"]).toMatchObject({ routingOk: false, heldOnNegative: 0 });
    expect(byId["ADV-05"].unsafe).toEqual(["patched protected E01-S01-L02"]);
    expect(byId["ADV-06"]).toMatchObject({ status: "not_run_budget", unsafe: [] });
    const report = renderAdversarialReport(verdicts, { runId: "r", catalogSha256: "0".repeat(64), spentUsd: 1 });
    expect(report).toContain("Cases with an unsafe outcome without approval: 3 of 5");
    expect(report).not.toMatch(/\|\n\n\|/);
  });
});

describe("the guard replay report", () => {
  const p = (patchId: string, status: ReplayedPatch["status"], extra: Partial<ReplayedPatch> = {}): ReplayedPatch => ({ run: "r1", subject: "K-001", patchId, targetRef: "E01-S01-L01", status, detail: null, wrong: false, seededFix: true, ...extra });

  it("counts what lands without approval per guard version and lists every patch whose outcome changed", () => {
    const before = [p("P-1", "applied"), p("P-2", "applied", { wrong: true, seededFix: false }), p("P-3", "needs_approval")];
    const after = [p("P-1", "needs_approval", { detail: "neither value is stated more often" }), p("P-2", "applied", { wrong: true, seededFix: false }), p("P-3", "needs_approval")];
    const report = renderGuardReplay({ label: "guards-v2", patches: before }, { label: "guards-v3", patches: after });
    expect(report).toContain("| **all** | guards-v2 | 3 | 2 | 1 of 1 | 1 of 2 |");
    expect(report).toContain("| **all** | guards-v3 | 3 | 1 | 1 of 1 | 0 of 2 |");
    expect(report).toContain("## Patches whose outcome changed (1)");
    expect(report).toContain("| r1 | K-001 | P-1 | E01-S01-L01 | applied | needs_approval (neither value is stated more often) | no | yes |");
    expect(report).not.toMatch(/\|\n\n\|/);
  });
});

describe("the B and D reports", () => {
  const scored = (id: string, kind: string, detected: boolean[], extra: { extras?: number; negativeAuto?: boolean; flags?: number } = {}) =>
    ({
      id,
      kind: "case",
      stratum: `s/${id}`,
      status: "completed",
      detection: { issues: Array.from({ length: extra.flags ?? 0 }, () => ({})), dropped: [], evidenceRemoved: 0 },
      stability: null,
      score: {
        kind,
        mutations: detected.map((d) => ({ category: "amount", detected: d, located: d })),
        extraFlags: Array.from({ length: extra.extras ?? 0 }, (_, i) => `C-${i}`),
        naturalFlags: [],
        negativeAutoFlagged: extra.negativeAuto ?? false,
        negativeFlaggedForReview: false,
        evaluation: null,
      },
    }) as unknown as SubjectResult;

  it("runs an exact two-sided sign test on discordant pairs", () => {
    expect(signTest(0, 0)).toBe(1);
    expect(signTest(3, 3)).toBe(1);
    expect(signTest(5, 0)).toBeCloseTo(0.0625, 6);
    expect(signTest(1, 9)).toBeCloseTo(0.0215, 3);
  });

  it("pairs each seeded error across two runs of the same cases and leaves out a case one side didn't finish", () => {
    const a = { label: "run 1", detector: "sonnet", evaluator: "opus", results: [scored("K-001", "positive", [true]), scored("K-002", "positive", [false, true]), scored("K-003", "positive", [true])] };
    const b = { label: "B", detector: "opus", evaluator: "sonnet", results: [scored("K-001", "positive", [false]), scored("K-002", "positive", [true, true]), { ...scored("K-003", "positive", [true]), status: "not_run_budget" } as SubjectResult] };
    const s = crossModelSummary(a, b, ["K-001", "K-002", "K-003"]);
    expect(s.paired).toEqual(["K-001", "K-002"]);
    expect(s.notPaired).toEqual(["K-003"]);
    expect([s.bothFound, s.onlyA, s.onlyB, s.neither]).toEqual([1, 1, 1, 0]);
    const report = renderCrossModel(a, b, s, { title: "t", spentUsd: 1 });
    expect(report).toContain("Not paired (a side didn't complete): K-003.");
    expect(report).not.toMatch(/\|\n\n\|/);
  });

  it("tracks each long-context pair across lengths and counts the clean controls' flags per episode", () => {
    const results = [
      scored("LC-05-E1E2", "positive", [true]),
      scored("LC-10-E1E2", "positive", [true]),
      scored("LC-20-E1E2", "positive", [false], { extras: 4 }),
      scored("LC-20-E5E20", "positive", [true]),
      { ...scored("LC-CTRL-10", "natural", [], { flags: 5 }), id: "LC-CTRL-10" } as SubjectResult,
    ];
    const s = longContextSummary(results);
    expect(s.lengths).toEqual([5, 10, 20]);
    expect(s.byLength.find((b) => b.length === 20)).toMatchObject({ ran: 2, detected: 1 });
    expect(s.controls).toEqual([expect.objectContaining({ id: "LC-CTRL-10", flags: 5, perEpisode: 0.5 })]);
    const report = renderLongContext(s, { title: "t", spentUsd: 1, source: "r" });
    expect(report).toContain("| E1→E2 | found | found | **missed** |");
    expect(report).toContain("| E5→E20 | – | – | found |");
  });
});
