import { it } from "vitest";

import { liveProviders } from "@/benchmarks/cli/providers";
import { COMPILE_CHECKS_PATH, runCompileChecks } from "@/benchmarks/compile-checks";

/**
 * `npm run bench:compile-check`: one max_tokens: 1 request per supported
 * model with the judge's provider schema; results go to
 * benchmarks/compile-checks.json (commit it — it is the record the pin and
 * the runner rely on).
 */
it("checks that the judge schema compiles on every supported model", async () => {
  const results = await runCompileChecks({ providerFor: liveProviders(), path: COMPILE_CHECKS_PATH, now: () => new Date() });
  for (const result of results) process.stdout.write(`${result.model}: ${result.result}${result.detail ? ` (${result.detail})` : ""}\n`);
});
