import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * scripts/test-db.sh (npm run test:db) must run every database suite and
 * fail — never skip — when one is missing, so "All database tests passed"
 * always means every suite ran.
 */

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = readFileSync(`${ROOT}scripts/test-db.sh`, "utf8");
const DB_DIR = `${ROOT}scripts/db/`;

/** The run_suite function exactly as the script defines it. */
function runSuiteFunction(): string {
  const match = /^run_suite\(\) \{\n[\s\S]*?\n\}$/m.exec(SCRIPT);
  if (!match) throw new Error("scripts/test-db.sh defines no run_suite()");
  return match[0];
}

describe("scripts/test-db.sh", () => {
  it("has no way to skip a suite", () => {
    expect(SCRIPT).not.toMatch(/run_suite_if_present|: skipped/);
  });

  it("runs every SQL suite in scripts/db as a required suite", () => {
    const suites = readdirSync(DB_DIR).filter((file) => file.endsWith("-test.sql")).sort();
    expect(suites).toEqual(expect.arrayContaining(["billing-mode-test.sql", "ops-test.sql", "anonymous-test.sql"]));
    for (const suite of suites) {
      expect(SCRIPT, suite).toMatch(new RegExp(String.raw`^run_suite "[^"]+" "\$ROOT/scripts/db/${suite}"$`, "m"));
    }
  });

  it("runs every concurrency script in scripts/db", () => {
    const scripts = readdirSync(DB_DIR).filter((file) => file.endsWith(".sh"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(SCRIPT, script).toMatch(new RegExp(String.raw`^PSQL_ARGS="\$\{PSQL\[\*\]\}" bash "\$ROOT/scripts/db/${script}"$`, "m"));
    }
  });

  it("fails the run when a suite file is missing", () => {
    // run_suite as defined in the script, with psql stubbed out.
    const program = `set -euo pipefail\nPSQL=(true)\n${runSuiteFunction()}\nrun_suite "Running missing tests" /nonexistent/missing-test.sql\necho "continued"\n`;
    let status = 0;
    let stdout = "";
    let stderr = "";
    try {
      stdout = execFileSync("bash", ["-c", program], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      const failure = error as { status: number; stdout: string; stderr: string };
      ({ status, stdout, stderr } = failure);
    }
    expect(status).not.toBe(0);
    expect(stdout).not.toContain("continued");
    expect(stderr).toContain("missing-test.sql not found");
  });

  it("runs a suite that exists", () => {
    const program = `set -euo pipefail\nPSQL=(true)\n${runSuiteFunction()}\nrun_suite "Running RLS tests" "${DB_DIR}rls-test.sql"\necho "continued"\n`;
    const stdout = execFileSync("bash", ["-c", program], { encoding: "utf8" });
    expect(stdout).toContain("Running RLS tests");
    expect(stdout).toContain("continued");
  });
});
