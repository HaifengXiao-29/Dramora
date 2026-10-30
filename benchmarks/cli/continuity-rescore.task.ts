import { join } from "node:path";

import { it } from "vitest";

import { writeRescore } from "@/benchmarks/continuity/rescore";
import { DEFAULT_CONTINUITY_CONFIG } from "@/benchmarks/continuity/runner";

/** `BENCH_RESCORE_RUN=<runId> npm run bench:continuity:rescore` — re-scores a finished run offline (no API call). */
it("re-scores a Script Doctor run", () => {
  const runId = process.env.BENCH_RESCORE_RUN?.trim();
  if (!runId) throw new Error("Set BENCH_RESCORE_RUN to the run's directory name.");
  const outDir = process.env.BENCH_OUT_DIR?.trim() || DEFAULT_CONTINUITY_CONFIG.outDir;
  const { rescued, notAttempted } = writeRescore(join(outDir, runId), runId, { ...DEFAULT_CONTINUITY_CONFIG, outDir });
  process.stdout.write(`\nRe-scored → ${join(outDir, runId, "report-rescored.md")} (${rescued} rescued issue(s); ${notAttempted.length} repair(s) not attempted).\n`);
});
