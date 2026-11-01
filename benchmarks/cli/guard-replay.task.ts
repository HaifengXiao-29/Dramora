import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { it } from "vitest";

import { renderGuardReplay, replayRun, type ReplayedPatch } from "@/benchmarks/continuity/guard-replay";
import { GUARD_VERSION } from "@/lib/continuity/patch";

/**
 * `BENCH_REPLAY_RUNS=<run>,<run>… BENCH_REPLAY_DIR=<new dir> npm run bench:continuity:guard-replay`
 * — re-applies the runs' real patches through the guards as they are now
 * (no API call) into <dir>/decisions-<guard version>.json; when the dir
 * already holds another version's decisions (BENCH_REPLAY_BASELINE=<version>),
 * it writes <dir>/report.md comparing the two.
 */
it("replays real patches through the current guards", () => {
  const runs = (process.env.BENCH_REPLAY_RUNS ?? "").split(",").map((run) => run.trim()).filter(Boolean);
  const dir = process.env.BENCH_REPLAY_DIR?.trim();
  if (runs.length === 0 || !dir) throw new Error("Set BENCH_REPLAY_RUNS and BENCH_REPLAY_DIR.");
  const outDir = process.env.BENCH_OUT_DIR?.trim() || "benchmarks/runs";
  const label = process.env.BENCH_REPLAY_LABEL?.trim() || GUARD_VERSION || "unversioned";
  const patches = runs.flatMap((run) => replayRun(outDir, run));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `decisions-${label}.json`), `${JSON.stringify(patches, null, 2)}\n`);
  const baseline = process.env.BENCH_REPLAY_BASELINE?.trim();
  if (baseline && existsSync(join(dir, `decisions-${baseline}.json`))) {
    const before = JSON.parse(readFileSync(join(dir, `decisions-${baseline}.json`), "utf8")) as ReplayedPatch[];
    writeFileSync(join(dir, "report.md"), renderGuardReplay({ label: baseline, patches: before }, { label, patches }));
  }
  process.stdout.write(`\n${patches.length} patches replayed with ${label} → ${dir}\n`);
});
