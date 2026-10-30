import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// The benchmark runner (benchmarks/README.md): run one task file at a time
// through the npm scripts. A live run needs ANTHROPIC_API_KEY (.env.local).
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: dry and demo runs need nothing; a live run refuses without a key.
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["benchmarks/cli/*.task.ts"],
    fileParallelism: false,
    // A live run of a full season per genre takes a while; the budget, not the clock, bounds it.
    testTimeout: 6 * 60 * 60 * 1000,
    reporters: ["default"],
  },
});
