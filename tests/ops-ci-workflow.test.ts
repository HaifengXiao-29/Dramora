import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
/**
 * The workflow is committed inactive (.github/pending-workflows/) until it is
 * pushed with a token that has GitHub's `workflow` scope (README → CI); then
 * it moves to .github/workflows/. Either way it must be the same checked file.
 */
const WORKFLOW_PATHS = [".github/workflows/ci.yml", ".github/pending-workflows/ci.yml"];
const workflowPath = WORKFLOW_PATHS.find((path) => existsSync(join(root, path)));
if (!workflowPath) throw new Error(`CI workflow missing: expected one of ${WORKFLOW_PATHS.join(", ")}`);
const workflow = readFileSync(join(root, workflowPath), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };

/** The top-level `on:` block's trigger names. */
function triggers(): string[] {
  const block = /^on:\n((?:[ \t]+.*\n|\n)+)/m.exec(workflow)?.[1] ?? "";
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
}

describe("CI workflow", () => {
  it("runs only on pull requests and manual dispatch, never on push", () => {
    expect(triggers()).toEqual(["pull_request", "workflow_dispatch"]);
    expect(workflow).not.toMatch(/^\s*push:/m);
    expect(workflow).not.toMatch(/pull_request_target|schedule:/);
  });

  it("uses no secrets and only reads the repository", () => {
    expect(workflow).not.toMatch(/secrets\./);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).toContain("persist-credentials: false");
  });

  it("runs every completion gate, with Node from .nvmrc and PostgreSQL 17", () => {
    expect(workflow).toContain("node-version-file: .nvmrc");
    for (const step of ["npm ci", "npm run lint", "npm run typecheck", "npm test", "npm run build"]) {
      expect(workflow).toContain(`run: ${step}`);
    }
    for (const script of ["lint", "typecheck", "test", "build", "test:db"]) expect(pkg.scripts[script]).toBeTruthy();
    expect(workflow).toContain("postgres:17 bash scripts/test-db.sh");
    expect(workflow).toContain("PG_BIN=/usr/lib/postgresql/17/bin");
  });

  it("builds with dummy public values only", () => {
    for (const name of ["SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "ANTHROPIC_API_KEY", "CRON_SECRET"]) {
      expect(workflow).not.toMatch(new RegExp(`^\\s+${name}:`, "m"));
    }
    expect(workflow).toMatch(/NEXT_PUBLIC_APP_URL: http:\/\/localhost:3000/);
  });
});
