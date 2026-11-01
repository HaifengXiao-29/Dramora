import { writeFileSync } from "node:fs";

import { it } from "vitest";

import { nextStageDryRun } from "@/benchmarks/plans/next-stage";

/** `npm run bench:next-stage:dry` — the next stage's cost and coverage estimate; no API call. */
it("estimates the next-stage evaluation", () => {
  const { plan, markdown } = nextStageDryRun("benchmarks/runs");
  writeFileSync("benchmarks/plans/next-stage-dry-run.md", markdown);
  writeFileSync("benchmarks/plans/next-stage-dry-run.json", `${JSON.stringify(plan, null, 2)}\n`);
  const total = plan.lines.reduce((sum, line) => sum + line.expectedUsd, 0);
  process.stdout.write(`\nNext-stage dry run → benchmarks/plans/next-stage-dry-run.md — expected $${total.toFixed(2)}.\n`);
});
