import { globSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { scanFile, type Finding } from "@/tests/support/i18n-scan";

/*
 * Every user-visible string in a migrated file comes from the dictionaries
 * (lib/i18n/messages; review item R-14): no JSX text, text attribute, toast
 * or — in copy modules — phrase written into the source. The migrated set
 * grows phase by phase until it is all of app/ and components/.
 *
 * I18N_SCAN_ONLY=a.tsx,b.ts scans just those files (pending or not), to
 * check a file while migrating it.
 */

/** Components and pages: JSX text, text attributes and toasts. */
const UI_FILES = [
  "app/(site)/**/*.tsx",
  "app/(site-zh)/**/*.tsx",
  "app/global-not-found.tsx",
  "components/marketing/**/*.tsx",
  "components/brand/logo.tsx",
  "components/i18n/*.tsx",
  "components/settings/language-settings.tsx",
  "components/layout/root-document.tsx",
  // Phase 2: the app.
  "app/(app)/**/*.tsx",
  "components/{dashboard,projects,settings,auth,credits,billing,analyzer,stories,episodes,media}/**/*.tsx",
];

/** Copy modules: any phrase in a string literal too. */
const COPY_FILES = [
  "lib/content/tools.ts",
  "lib/config/release.ts",
  "components/marketing/sample-production.ts",
  "lib/billing/public-pricing.ts",
  "lib/seo.ts",
  // Phase 2: the app's label and copy modules.
  "lib/i18n/app.ts",
  "components/analyzer/labels.ts",
  "components/stories/labels.ts",
  "components/stories/brief-values.ts",
  "components/episodes/labels.ts",
  "components/media/labels.ts",
  "components/media/shot-labels.ts",
  "components/media/project-media-labels.ts",
  // R-15: the visual bible's looks.
  "components/media/look-labels.ts",
  // R-15 phase 2: the story's locations.
  "components/media/location-labels.ts",
  "components/dashboard/credit-costs.ts",
  "components/projects/delete-copy.ts",
  "lib/onboarding.ts",
  "lib/billing/display.ts",
];

/** Not migrated yet, with the phase that migrates them. */
const PENDING: Readonly<Record<string, string>> = {
  // The error boundaries (Phase 3, with the server's error messages).
  "app/(app)/error.tsx": "phase 3",
  "app/(app)/dashboard/error.tsx": "phase 3",
  "app/(app)/billing/error.tsx": "phase 3",
};

/**
 * Literals that are not UI copy, by file and exact text, with the reason.
 * Keep this short: anything someone reads belongs in a dictionary.
 */
const ALLOWED: readonly { file: string; text: string; reason: string }[] = [];

const only = process.env.I18N_SCAN_ONLY?.split(",").map((file) => file.trim()).filter(Boolean);

function files(patterns: readonly string[]): string[] {
  return [...new Set(patterns.flatMap((pattern) => globSync(pattern)))].sort();
}

function unexplained(findings: Finding[]): string[] {
  return findings
    .filter((finding) => !ALLOWED.some((allowed) => allowed.file === finding.file && finding.text.startsWith(allowed.text)))
    .map((finding) => `${finding.file}:${finding.line} ${finding.kind}: ${finding.text}`);
}

const uiFiles = only ? only.filter((file) => !COPY_FILES.includes(file)) : files(UI_FILES).filter((file) => !(file in PENDING));
const copyFiles = only ? only.filter((file) => COPY_FILES.includes(file)) : COPY_FILES.filter((file) => !(file in PENDING));

describe("no hard-coded user-visible strings in migrated files", () => {
  it.each(uiFiles.length ? uiFiles : ["(none)"])("%s", (file) => {
    if (file === "(none)") return;
    expect(unexplained(scanFile(file))).toEqual([]);
  });

  it.each(copyFiles.length ? copyFiles : ["(none)"])("%s (copy module)", (file) => {
    if (file === "(none)") return;
    expect(unexplained(scanFile(file, { sentences: true }))).toEqual([]);
  });

  it("lists only files that exist as pending", () => {
    const known = new Set([...files(UI_FILES), ...COPY_FILES]);
    expect(Object.keys(PENDING).filter((file) => !known.has(file))).toEqual([]);
  });
});
