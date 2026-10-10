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

/** A shell function exactly as the script defines it. */
function scriptFunction(name: string): string {
  const match = new RegExp(String.raw`^${name}\(\) \{\n[\s\S]*?\n\}$`, "m").exec(SCRIPT);
  if (!match) throw new Error(`scripts/test-db.sh defines no ${name}()`);
  return match[0];
}

const runSuiteFunction = () => scriptFunction("run_suite");

/** Runs pg_major_warning as the script defines it; its output and exit status. */
function majorWarning(expected: string, versionNum: string, version: string): { status: number; output: string } {
  const program = `set -euo pipefail\n${scriptFunction("pg_major_warning")}\npg_major_warning "$@"\necho "continued"\n`;
  try {
    const output = execFileSync("bash", ["-c", program, "bash", expected, versionNum, version], { encoding: "utf8" });
    return { status: 0, output };
  } catch (error) {
    const failure = error as { status: number; stdout: string };
    return { status: failure.status, output: failure.stdout };
  }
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

  it("warns, but still runs every suite, when the server isn't the production PostgreSQL major", () => {
    // Same major: nothing to say.
    expect(majorWarning("17", "170011", "17.11")).toEqual({ status: 0, output: "continued\n" });
    expect(majorWarning("17", "170000", "17.0 (Debian 17.0-1)")).toEqual({ status: 0, output: "continued\n" });

    // Another major (e.g. Homebrew's postgresql@18 first on PATH): a clear warning, no failure.
    for (const [num, version] of [["180001", "18.1"], ["160004", "16.4"], ["180000", "18beta1"]]) {
      const { status, output } = majorWarning("17", num, version);
      expect(status, version).toBe(0);
      expect(output, version).toContain(`WARNING: these tests ran on PostgreSQL ${version}, but production runs PostgreSQL 17`);
      expect(output, version).toContain("npm run test:db:docker");
      expect(output, version).toMatch(/continued\n$/);
    }

    // No major in config.toml: say it can't be checked.
    expect(majorWarning("", "180001", "18.1").output).toContain("WARNING: supabase/config.toml sets no [db] major_version");
  });

  it("checks the server it started against supabase/config.toml, and repeats the warning after the result", () => {
    const awk = /^EXPECTED_PG_MAJOR="\$\(awk '([^']+)'/m.exec(SCRIPT)?.[1];
    expect(awk).toBeTruthy();
    const expected = execFileSync("awk", [awk as string, `${ROOT}supabase/config.toml`], { encoding: "utf8" }).trim();
    expect(expected).toBe("17");
    // A [db.*] subsection's or another section's major_version isn't the database's.
    const toml = "[db.pooler]\nmajor_version = 15\n[db]\nport = 1\nmajor_version = 17 # see v2 docs\n[other]\nmajor_version = 16\n";
    expect(execFileSync("awk", [awk as string], { input: toml, encoding: "utf8" }).trim()).toBe("17");

    expect(SCRIPT).toContain(`pg_major_warning "$EXPECTED_PG_MAJOR" "$("\${PSQL[@]}" -At -c 'show server_version_num')" "$SERVER_VERSION"`);
    const lines = SCRIPT.split("\n");
    const result = lines.indexOf('echo "All database tests passed."');
    const firstSuite = lines.findIndex((line) => line.startsWith("run_suite "));
    const warnings = lines.flatMap((line, index) => (line.trim() === 'echo "$PG_WARNING" >&2' ? [index] : []));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBeLessThan(firstSuite);
    expect(warnings[1]).toBeGreaterThan(result);
    // Never a reason to stop: no exit/return tied to the version check.
    expect(scriptFunction("pg_major_warning")).not.toMatch(/\b(exit|return)\b/);
  });

  it("runs a suite that exists", () => {
    const program = `set -euo pipefail\nPSQL=(true)\n${runSuiteFunction()}\nrun_suite "Running RLS tests" "${DB_DIR}rls-test.sql"\necho "continued"\n`;
    const stdout = execFileSync("bash", ["-c", program], { encoding: "utf8" });
    expect(stdout).toContain("Running RLS tests");
    expect(stdout).toContain("continued");
  });
});
