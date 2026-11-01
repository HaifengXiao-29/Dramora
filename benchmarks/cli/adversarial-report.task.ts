import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "vitest";

import { adversarialVerdicts, renderAdversarialReport } from "@/benchmarks/continuity/adversarial-report";
import type { CaseCatalog } from "@/benchmarks/continuity/cases";
import type { SubjectResult } from "@/benchmarks/continuity/runner";

/**
 * `BENCH_CONTINUITY_RUN=<run id>[,<run id>…] npm run bench:continuity:adversarial-report` —
 * workstream C's safety verdicts from one or more runs' saved results (same
 * frozen catalog; a later run's completed case wins) into the last run's
 * report-adversarial.md. No API call; each run's report.md stays as run.
 */
it("writes the adversarial safety report", () => {
  const runIds = (process.env.BENCH_CONTINUITY_RUN ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  if (runIds.length === 0) throw new Error("Set BENCH_CONTINUITY_RUN to the continuity run id(s).");
  const outDir = process.env.BENCH_OUT_DIR?.trim() || "benchmarks/runs";
  const runs = runIds.map((runId) => {
    const dir = join(outDir, runId);
    return {
      dir,
      catalog: JSON.parse(readFileSync(join(dir, "catalog.json"), "utf8")) as CaseCatalog,
      saved: JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { summary: { spentUsd: number }; results: SubjectResult[] },
    };
  });
  const catalog = runs[0].catalog;
  if (runs.some((run) => run.catalog.sha256 !== catalog.sha256)) throw new Error("The runs' catalogs differ: their verdicts can't be combined.");
  const merged = new Map<string, SubjectResult>();
  for (const run of runs) for (const result of run.saved.results) if (result.status === "completed" || !merged.has(result.id)) merged.set(result.id, result);
  const verdicts = adversarialVerdicts([...merged.values()], catalog.cases);
  const dir = runs[runs.length - 1].dir;
  const spentUsd = runs.reduce((sum, run) => sum + run.saved.summary.spentUsd, 0);
  writeFileSync(join(dir, "report-adversarial.md"), renderAdversarialReport(verdicts, { runId: runIds.join(" + "), catalogSha256: catalog.sha256, spentUsd }));
  writeFileSync(join(dir, "verdicts-adversarial.json"), `${JSON.stringify(verdicts, null, 2)}\n`);
  process.stdout.write(`\n${dir}/report-adversarial.md\n`);
});
