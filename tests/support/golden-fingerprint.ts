import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect } from "vitest";

/*
 * Golden English renders as fingerprints (review item R-14, reviewer G-1).
 * The repository keeps one sha256 per render in tests/golden/fingerprints.json
 * — captured from the code before each i18n phase — never the renders
 * themselves (they would stay in git history for good). The golden tests
 * (tests/i18n-english-golden*.test.ts) compare every English render with
 * its fingerprint.
 *
 * - To see what changed: scripts/golden-renders.sh <commit> renders the
 *   working tree and that commit (GOLDEN_RENDER=1) into tests/golden/renders/
 *   (gitignored) and diffs them.
 * - GOLDEN_CAPTURE=1 rewrites the fingerprints of the renders a run
 *   produces. Only for a deliberate change of the English copy, reviewed in
 *   the JSON's diff — never to make a failing test pass. Run it with
 *   --no-file-parallelism (the files share one JSON).
 */

export const FINGERPRINTS = join(__dirname, "..", "golden", "fingerprints.json");
export const RENDERS = join(__dirname, "..", "golden", "renders");

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

let table: Readonly<Record<string, string>> | null = null;

function read(): Record<string, string> {
  return JSON.parse(readFileSync(FINGERPRINTS, "utf8")) as Record<string, string>;
}

/** Writes the fingerprints sorted by key, one per line, so a deliberate change reads as a small diff. */
function write(entries: Record<string, string>): void {
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(FINGERPRINTS, `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * Checks one English render against its fingerprint (`key`, e.g.
 * "en/home.html" or "en-app/shell/login-page.html").
 */
export function checkGolden(key: string, actual: string): void {
  if (process.env.GOLDEN_RENDER === "1") {
    const file = join(process.env.GOLDEN_RENDER_DIR ?? join(RENDERS, "working"), key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, actual);
  }
  const digest = sha256(actual);
  if (process.env.GOLDEN_CAPTURE === "1") {
    write({ ...read(), [key]: digest });
    return;
  }
  table ??= read();
  expect(table[key], `${key} has no fingerprint in tests/golden/fingerprints.json`).toBeDefined();
  expect(
    digest,
    `${key} differs from its pre-i18n English render — scripts/golden-renders.sh <last good commit> shows the difference`,
  ).toBe(table[key]);
}
