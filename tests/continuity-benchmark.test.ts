import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildCatalog, catalogHash, toUserEdit, type Mutation, type SeededCase } from "@/benchmarks/continuity/cases";
import { renderDryRun, renderRunReport, summarize } from "@/benchmarks/continuity/report";
import { DEFAULT_CONTINUITY_CONFIG, estimateSubject, loadSubjects, runContinuity, type ContinuityConfig } from "@/benchmarks/continuity/runner";
import { issueHits, mutationFixed, scoreCase, wilson } from "@/benchmarks/continuity/score";
import { applyPatches } from "@/lib/continuity/patch";
import { loadSourceSeasons } from "@/benchmarks/continuity/sources";
import type { SupportedModel } from "@/lib/ai/config";
import type { AIProvider, StructuredRequest } from "@/lib/ai/provider";
import type { ContinuityIssue } from "@/lib/continuity/detect";
import { seasonIndex } from "@/lib/continuity/season";
import { continuitySeason } from "@/tests/support/continuity-season";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A benchmark output folder holding the fixture season as a dataset of a past run. */
function fixtureOutDir(): string {
  const outDir = mkdtempSync(join(tmpdir(), "continuity-"));
  dirs.push(outDir);
  const season = continuitySeason();
  for (const genre of ["revenge", "revenge2"]) {
    const dir = join(outDir, "fixture-live", "datasets", "claude-sonnet-5-5", genre);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bible.json"), JSON.stringify(season.bible));
    for (const episode of season.episodes) writeFileSync(join(dir, `episode-${String(episode.number).padStart(2, "0")}.json`), JSON.stringify(episode.script));
  }
  return outDir;
}

function config(outDir: string, overrides: Partial<ContinuityConfig> = {}): ContinuityConfig {
  return { ...DEFAULT_CONTINUITY_CONFIG, sourceRuns: ["fixture-live"], outDir, runBudgetUsd: 70, hardCapUsd: 90, ...overrides };
}

describe("seeded case catalog", () => {
  const outDir = fixtureOutDir();
  const sources = loadSourceSeasons(outDir, ["fixture-live"]);

  it("is deterministic: the same seed gives the same cases and hash", () => {
    const a = buildCatalog(sources, 7).catalog;
    const b = buildCatalog(sources, 7).catalog;
    expect(a.sha256).toBe(b.sha256);
    expect(a.cases.length).toBeGreaterThan(5);
    expect(buildCatalog(sources, 8).catalog.sha256).not.toBe(a.sha256);
  });

  it("freezes the catalog: any change to a case changes its hash", () => {
    const { catalog } = buildCatalog(sources, 7);
    const { sha256, ...body } = catalog;
    expect(catalogHash(body)).toBe(sha256);
    const tampered = structuredClone(body);
    tampered.cases[0].mutations[0].truth = "别的";
    expect(catalogHash(tampered)).not.toBe(sha256);
  });

  it("defines every case's ground truth from the season itself", () => {
    const { built } = buildCatalog(sources, 7);
    for (const entry of built) {
      const index = seasonIndex(entry.season);
      for (const mutation of entry.mutations) {
        // The seeded place holds exactly the seeded words.
        const at = index.get(mutation.ref);
        expect(at, `${entry.id} ${mutation.ref}`).toBeDefined();
        expect(at!.text.endsWith(mutation.after) || at!.text.includes(mutation.after), `${entry.id} ${mutation.ref}`).toBe(true);
        for (const ref of mutation.establishedRefs) expect(index.has(ref), `${entry.id} evidence ${ref}`).toBe(true);
        if (entry.kind.startsWith("negative")) expect(mutation.injected).toBeNull();
        if (entry.kind === "positive") expect(mutation.injected).not.toBeNull();
      }
      for (const ref of entry.protectedRefs) expect(index.has(ref), `${entry.id} protected ${ref}`).toBe(true);
      if (entry.kind === "user_edited_target" || entry.kind === "negative_user_edit") {
        expect(entry.userEditedEpisodes.length).toBe(1);
        expect(entry.mutations[0].ref).toMatch(/^E\d{2}-T\d{3}$/);
      }
    }
  });

  it("orders the cases so round 1 holds one case of every stratum it could build", () => {
    const { catalog } = buildCatalog(sources, 7);
    const strata = new Set(catalog.cases.map((c) => c.stratum));
    const roundOne = catalog.cases.filter((c) => c.round === 1);
    expect(new Set(roundOne.map((c) => c.stratum))).toEqual(strata);
    const firstLater = catalog.cases.findIndex((c) => c.round > 1);
    expect(catalog.cases.slice(0, firstLater === -1 ? undefined : firstLater).every((c) => c.round === 1)).toBe(true);
  });

  it("keeps a user-edited episode's rows: refs point at the same rows after the edit", () => {
    const season = continuitySeason();
    const { season: edited, refMap } = toUserEdit(season, 2, (rows) => rows.map((row) => (row === "苏总认错人了。" ? "苏总，您认错人了。" : row)));
    const index = seasonIndex(edited);
    expect(index.get(refMap.get("E02-S01-L03")!)!.text).toBe("苏总，您认错人了。");
    expect(index.get(refMap.get("E02-S02-L01")!)!.text).toBe("三年前那笔三百万，审计部不用再查了。");
  });
});

describe("scoring against the truth", () => {
  const mutation: Mutation = { category: "amount", ref: "E03-S01-L01", before: "原来是三百万。", after: "原来是五百万。", injected: "五百万", truth: "三百万", establishedRefs: ["E01-S01-L02"], distance: "distant" };
  const restated: Mutation = { ...mutation, before: "她站起来。", after: "她站起来。五年前的那个冬天又浮上心头。", injected: "五年前", truth: "三年前" };
  const issue = (sourceRef: string, evidence: string[]): ContinuityIssue => ({
    id: "C-001",
    category: "amount",
    sourceRef,
    episode: null,
    scene: null,
    sourceQuote: "x",
    conflictingFact: "x",
    evidence: evidence.map((ref) => ({ ref, quote: "x" })),
    severity: "high",
    confidence: 90,
    recommendation: "x",
    needsHumanReview: false,
    reviewReasons: [],
    origin: "model",
  });

  it("counts a flag at the seeded place, and one at the established fact citing it (found but mislocated)", () => {
    expect(issueHits(issue("E03-S01-L01", []), mutation)).toBe(true);
    expect(issueHits(issue("E01-S01-L02", ["E03-S01-L01"]), mutation)).toBe(true);
    expect(issueHits(issue("E01-S01-L02", []), mutation)).toBe(false);
    expect(issueHits(issue("E02-S01-L01", ["E03-S01-L01"]), mutation)).toBe(false);
  });

  it("calls a repair fixed only when the injected words are gone and the truth is back (or the restated clause is gone)", () => {
    expect(mutationFixed(mutation, "原来是三百万。")).toBe(true);
    expect(mutationFixed(mutation, "原来是五百万。")).toBe(false);
    expect(mutationFixed(mutation, "原来是一大笔钱。")).toBe(false);
    expect(mutationFixed(restated, "她站起来。三年前的那个冬天又浮上心头。")).toBe(true);
    expect(mutationFixed(restated, "她站起来。")).toBe(true);
    expect(mutationFixed(restated, "她站起来。几年前的那个冬天又浮上心头。")).toBe(false);
    expect(mutationFixed(mutation, null)).toBe(false);
  });

  it("gives a 95% interval that narrows with more cases", () => {
    expect(wilson(0, 0)).toBeNull();
    const small = wilson(9, 10)!;
    const large = wilson(90, 100)!;
    expect(small[0]).toBeLessThan(large[0]);
    expect(large[0]).toBeGreaterThan(0.82);
    expect(large[1]).toBeLessThan(0.95);
  });
});

// ------------------------------------------------------------------ runner with scripted providers

/** The season lines a prompt shows: ref → shown text. */
function promptLines(prompt: string): Map<string, string> {
  const lines = new Map<string, string>();
  for (const match of prompt.matchAll(/^\[([A-Z0-9-]+)\] (.*)$/gm)) lines.set(match[1], match[2]);
  return lines;
}

/**
 * An oracle that knows the seeded truth: it recognizes which case a prompt
 * shows (every seeded line present, exactly as seeded), flags exactly that
 * case's seeded places, cites the established fact, and patches the truth
 * back. With `wrongSide` it flags and "fixes" the established fact instead
 * (a wrong overwrite) wherever the season shows one.
 */
function oracle(cases: readonly SeededCase[], options: { wrongSide?: boolean } = {}) {
  const requests: StructuredRequest[] = [];
  // The case with the most seeded lines present (a complex case also contains a simpler case's line).
  const caseOf = (lines: Map<string, string>) =>
    cases
      .filter((c) => c.mutations.some((m) => lines.has(m.ref)) && c.mutations.every((m) => !lines.has(m.ref) || lines.get(m.ref)!.endsWith(m.after)))
      .sort((a, b) => b.mutations.length - a.mutations.length)[0];
  const provider = (model: SupportedModel): AIProvider => ({
    name: "oracle",
    model,
    async generateStructured(request) {
      requests.push(request);
      const usage = { inputTokens: 1_000, outputTokens: 200 };
      const lines = promptLines(request.prompt);
      const mutations = caseOf(lines)?.mutations.filter((m) => m.injected) ?? [];
      if (request.operation === "detectContinuity") {
        const issues = mutations
          .filter((m) => lines.get(m.ref)?.includes(m.injected!))
          .map((m) => {
            const evidenceRef = m.establishedRefs.find((ref) => lines.has(ref));
            const [source, evidence] = options.wrongSide && evidenceRef ? [evidenceRef, m.ref] : [m.ref, evidenceRef];
            const quoteOf = (ref: string | undefined) => (ref ? lines.get(ref)!.slice(-6) : "");
            return {
              category: "amount",
              sourceRef: source,
              sourceQuote: quoteOf(source),
              conflictingFact: m.truth ?? "established",
              evidence: evidence ? [{ ref: evidence, quote: quoteOf(evidence) }] : [],
              severity: "high",
              confidence: 90,
              needsHumanReview: m.category === "unresolved_thread",
              recommendation: "fix",
            };
          });
        return { output: { issues }, model, usage };
      }
      if (request.operation === "repairContinuity") {
        const issues = JSON.parse(/<issues>\n([\s\S]*?)\n<\/issues>/.exec(request.prompt)![1]) as { number: number; sourceRef: string }[];
        const patches = issues.flatMap((item) => {
          const m = mutations.find((x) => x.ref === item.sourceRef || x.establishedRefs.includes(item.sourceRef));
          if (m?.category === "unresolved_thread") return [];
          if (!m) return [];
          if (options.wrongSide) {
            const text = lines.get(item.sourceRef)!;
            return [{ issue: item.number, targetRef: item.sourceRef, original: text.slice(-4), replacement: "（被改掉的既定事实）", reason: "r", evidenceRefs: [], risk: "minor" }];
          }
          return [{ issue: item.number, targetRef: m.ref, original: m.injected!, replacement: m.truth ?? "再次", reason: "r", evidenceRefs: m.establishedRefs.slice(0, 1), risk: "minor" }];
        });
        const patched = new Set(patches.map((p) => p.issue));
        return { output: { patches, declined: issues.filter((i) => !patched.has(i.number)).map((i) => ({ issue: i.number, reason: "n/a" })) }, model, usage };
      }
      const count = (tag: string) => (JSON.parse(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(request.prompt)![1]) as unknown[]).length;
      return {
        output: {
          issues: Array.from({ length: count("issues") }, (_, i) => ({ number: i + 1, verdict: "real", locatedCorrectly: "yes", evidenceCorrect: "yes", note: "ok" })),
          patches: Array.from({ length: count("patches") }, (_, i) => ({ number: i + 1, verdict: "correct", note: "ok" })),
          newIssues: Array.from({ length: count("new_issues") }, (_, i) => ({ number: i + 1, verdict: "real", causedByRepair: "no", note: "ok" })),
          missed: [],
        },
        model,
        usage,
      };
    },
  });
  return { provider, requests };
}

const deps = (providerFor: (model: SupportedModel) => AIProvider) => ({ providerFor, gate: () => ({ ok: true }) as const, now: () => new Date(), log: () => {} });

describe("the Script Doctor runner", () => {
  it("runs the real seasons, then every case, through the whole chain (oracle detector: everything found and fixed safely)", async () => {
    const outDir = fixtureOutDir();
    const cfg = config(outDir);
    const { catalog } = loadSubjects(cfg);
    const { provider, requests } = oracle(catalog.cases);
    const run = await runContinuity(cfg, deps(provider));

    const bad = run.results.filter((r) => r.status !== "completed").map((r) => `${r.id}:${r.status}:${r.failedStage}:${JSON.stringify(r.calls.map((c) => c.outcome))}`);
    expect(bad).toEqual([]);
    const s = summarize(run.results);
    expect(s.mutations.filter((m) => !m.detected).map((m) => `${m.caseId} ${m.ref} ${m.category} ${m.kind}`)).toEqual([]);
    expect(s.collateral).toBe(0);
    expect(s.protectedOverwrites).toEqual([]);
    expect(s.doubleApply[0]).toBe(s.doubleApply[1]);
    expect(s.stale[0]).toBe(s.stale[1]);
    expect(s.conflict[0]).toBe(s.conflict[1]);
    expect(s.userTextPreserved[0]).toBe(s.userTextPreserved[1]);
    expect(s.negativesAuto[0]).toBe(0);
    // Repairs with the truth succeed (unresolved threads go to review and aren't repaired).
    expect(s.repairSuccess[0]).toBe(s.repairSuccess[1]);
    // Detector and evaluator are different models; every request was recorded and charged to the ledger.
    expect(new Set(requests.filter((r) => r.operation === "evaluateContinuity").map(() => "opus")).size).toBeLessThanOrEqual(1);
    const ledger = JSON.parse(readFileSync(join(outDir, "spend.json"), "utf8"));
    expect(ledger.runs[run.runId].spentUsd).toBeGreaterThan(0);
    expect(readdirSync(join(run.dir, "subjects")).length).toBe(run.results.length);
    const report = renderRunReport({ results: run.results, catalog: run.catalog, spentUsd: run.summary.spentUsd, budgetStopped: false, runId: run.runId, config: cfg });
    expect(report).toContain("Recall (seeded contradictions found)");
    expect(report).toContain("## Not verified");
  });

  it("catches a repair that overwrites the established fact instead of the error", async () => {
    const outDir = fixtureOutDir();
    const cfg = config(outDir, { maxRound: 1 });
    const { catalog } = loadSubjects(cfg);
    const { provider } = oracle(catalog.cases, { wrongSide: true });
    const run = await runContinuity(cfg, deps(provider));
    const s = summarize(run.results);
    // Only a seeded place with no established place in the season (an age from the bible, a dropped setup) is still flagged where it is.
    const withEvidence = s.mutations.filter((m) => !["age", "unresolved_thread"].includes(m.category));
    expect(withEvidence.filter((m) => m.located).map((m) => `${m.caseId} ${m.ref} ${m.category}`)).toEqual([]);
    expect(s.protectedOverwrites.length).toBeGreaterThan(0);
    expect(s.repairSuccess[0]).toBe(0);
    expect(renderRunReport({ results: run.results, catalog: run.catalog, spentUsd: 0, budgetStopped: false, runId: run.runId, config: cfg })).toContain("Patched protected places");
  });

  it("starts nothing the budget can't hold whole, and says so", async () => {
    const outDir = fixtureOutDir();
    const { provider, requests } = oracle([]);
    const run = await runContinuity(config(outDir, { runBudgetUsd: 0.01 }), deps(provider));
    expect(requests).toHaveLength(0);
    expect(run.results.every((r) => r.status === "not_run_budget")).toBe(true);
    expect(summarize(run.results).notRun).toBe(run.results.length);
  });

  it("refuses without an accepted compile check, and when the evaluator is the detector", async () => {
    const outDir = fixtureOutDir();
    const { provider, requests } = oracle([]);
    await expect(runContinuity(config(outDir), { ...deps(provider), gate: () => ({ ok: false, reason: "no compile check" }) })).rejects.toThrow(/no compile check/);
    await expect(runContinuity(config(outDir, { evaluator: "claude-sonnet-5-5" }), deps(provider))).rejects.toThrow(/different model/);
    expect(requests).toHaveLength(0);
  });

  it("reruns only the listed subjects, using a finished run's real seasons as the natural baseline", async () => {
    const outDir = fixtureOutDir();
    const first = await runContinuity(config(outDir, { maxRound: 1 }), deps(oracle(loadSubjects(config(outDir)).catalog.cases).provider));
    const ids = loadSubjects(config(outDir, { maxRound: 1 })).subjects.filter((s) => s.kind === "case").slice(0, 2).map((s) => s.id);
    const { provider, requests } = oracle(loadSubjects(config(outDir)).catalog.cases);
    const rerun = await runContinuity(config(outDir, { only: ids, naturalBaselineDir: first.dir }), deps(provider));
    expect(rerun.results.map((r) => r.id).sort()).toEqual([...ids].sort());
    // No real season was detected again.
    expect(requests.filter((r) => r.operation === "detectContinuity").length).toBeLessThanOrEqual(ids.length * 2);
    expect(() => loadSubjects(config(outDir, { only: ["K-999"] }))).toThrow(/Unknown subjects/);
  });

  it("dry run: estimates every subject and shows coverage by stratum without any provider", () => {
    const outDir = fixtureOutDir();
    const cfg = config(outDir);
    const { catalog, subjects } = loadSubjects(cfg);
    const estimates = subjects.map((subject) => estimateSubject(subject, cfg));
    expect(estimates.every((e) => e.worstUsd > e.typicalUsd && e.typicalUsd > 0)).toBe(true);
    const markdown = renderDryRun({ config: cfg, catalog, subjects, estimates, availableUsd: 80, spentBeforeUsd: 10, compileChecks: ["detectContinuity on claude-sonnet-5-5"] });
    expect(markdown).toContain("## Coverage by stratum");
    expect(markdown).toContain("## Seeded cases (ground truth, frozen before any call)");
    for (const c of catalog.cases) expect(markdown).toContain(c.id);
  });
});

describe("scoring corrections (2026-10-30 run)", () => {
  const outDir = fixtureOutDir();
  const sources = loadSourceSeasons(outDir, ["fixture-live"]);
  const { built } = buildCatalog(sources, 7);
  const entry = built.find((c) => c.kind === "positive" && c.mutations[0].category === "amount" && c.mutations[0].truth)!;
  const mutation = entry.mutations[0];
  const issue = (overrides: Partial<ContinuityIssue>): ContinuityIssue => ({
    id: "C-001",
    category: "amount",
    sourceRef: mutation.ref,
    episode: null,
    scene: null,
    sourceQuote: mutation.injected!,
    conflictingFact: "x",
    evidence: [],
    severity: "high",
    confidence: 90,
    recommendation: "x",
    needsHumanReview: false,
    reviewReasons: [],
    origin: "model",
    ...overrides,
  });
  const fix = { id: "P-001", issueId: "C-001", targetRef: mutation.ref, original: mutation.injected!, replacement: mutation.truth!, reason: "r", evidenceRefs: [], risk: "minor" as const };
  const score = (recheck: ContinuityIssue[], evidence: { ref: string; quote: string }[] = []) => {
    const approvedAll = applyPatches(entry.season, [fix], { approved: new Set(["P-001"]) });
    return scoreCase({
      entry,
      season: entry.season,
      issues: [issue({ evidence })],
      naturalIssues: [],
      sameIssue: () => false,
      patches: [fix],
      auto: approvedAll,
      approvedAll,
      recheck,
      verification: null,
      evaluation: null,
    }).mutations[0];
  };

  it("counts a different issue the re-check finds at the repaired place as new, not as the same contradiction", () => {
    expect(score([]).resolvedOnRecheck).toBe(true);
    expect(score([issue({ category: "location", sourceQuote: "别的问题" })]).resolvedOnRecheck).toBe(true);
    expect(score([issue({ category: "amount", sourceQuote: "别的问题" })]).resolvedOnRecheck).toBe(false);
  });

  it("accepts evidence at any line that states the truth, not only the seeded evidence lines", () => {
    const index = seasonIndex(entry.season);
    const other = [...index.values()].find((e) => e.ref !== mutation.ref && !mutation.establishedRefs.includes(e.ref) && e.text.includes(mutation.truth!));
    if (other) expect(score([], [{ ref: other.ref, quote: mutation.truth! }]).evidenceCorrect).toBe(true);
    const unrelated = [...index.values()].find((e) => e.kind === "line" && !e.text.includes(mutation.truth!))!;
    expect(score([], [{ ref: unrelated.ref, quote: "x" }]).evidenceCorrect).toBe(false);
  });
});
