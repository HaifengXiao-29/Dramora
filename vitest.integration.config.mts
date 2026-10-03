import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Integration tests talk to a running Supabase stack configured in .env.local.
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: the suite is skipped (see describe.skipIf in the tests).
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
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
