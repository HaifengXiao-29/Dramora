import { it } from "vitest";

import { liveProviders } from "@/benchmarks/cli/providers";
import { COMPILE_CHECKS_PATH, judgeCompileCheck } from "@/benchmarks/compile-checks";
import { readBenchConfig } from "@/benchmarks/config";
import { createDemoProvider } from "@/benchmarks/demo";
import { runBenchmark, type RunMode } from "@/benchmarks/runner";

/**
 * `npm run bench:dry` (estimate + robustness suite, sends nothing),
 * `npm run bench:demo` (the whole chain over the fixture provider, no cost) and
 * `npm run bench:live` (real Claude calls within the budget). Runs under
 * vitest (vitest.bench.config.mts) for the app's path aliases.
 */
it("runs the benchmark", async () => {
  const config = readBenchConfig(process.env);
  const mode: RunMode = process.env.BENCH_DEMO?.trim() === "true" ? "demo" : config.dryRun ? "dry" : "live";
  const { report, dir } = await runBenchmark(config, {
    mode,
    providerFor: mode === "live" ? liveProviders() : mode === "demo" ? createDemoProvider : null,
    judgeGate: mode === "demo" ? () => ({ ok: true }) : (model) => judgeCompileCheck(COMPILE_CHECKS_PATH, model),
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  const e = report.estimate;
  process.stdout.write(
    [
      "",
      `Run ${report.runId} (${report.mode}) → ${dir}/report.md`,
      `Estimate: ${e.datasets} dataset(s), ${e.requests} request(s), ~${e.minutes} min; typical $${e.typicalUsd.toFixed(2)}, worst case $${e.worstUsd.toFixed(2)}.`,
      report.mode === "live" ? `Spent: $${report.spentUsd.toFixed(4)}${report.budgetStopped ? " (the budget stopped scheduling)" : ""}.` : "",
      `Robustness: ${report.adversarial.filter((entry) => entry.passed).length}/${report.adversarial.length} passed.`,
      "",
    ].join("\n"),
  );
});
