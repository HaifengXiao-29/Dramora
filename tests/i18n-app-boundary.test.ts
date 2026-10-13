import { describe, expect, it } from "vitest";

import { appSourceFiles, clientGraph, parseModule } from "@/tests/support/source-graph";

/*
 * Where the dictionaries may reach the browser (review item R-14):
 *
 * 1. No "use client" module pulls in a Chinese dictionary or the server's
 *    dictionary index: Chinese copy reaches the browser only as the props the
 *    root layouts hand to the providers (lib/i18n/client.tsx,
 *    lib/i18n/app-client.tsx), so English pages never download it.
 * 2. The public site's client code never pulls in the app's strings
 *    (lib/i18n/app.ts, lib/i18n/app-client.tsx, lib/i18n/messages/en/app/*):
 *    its bundle stays what it was before the app was translated.
 */

const files = appSourceFiles();
const clientEntries = files.filter((path) => parseModule(path).directive === "use client");

const isChineseOrIndex = (path: string) => path.startsWith("lib/i18n/messages/zh-CN/") || path === "lib/i18n/messages/index.ts";
const isAppCopy = (path: string) =>
  path === "lib/i18n/app.ts" || path === "lib/i18n/app-client.tsx" || path.startsWith("lib/i18n/messages/en/app/");

/** Chains from `entry` to every reached module matching `bad`. */
function reaching(entry: string, bad: (path: string) => boolean): string[] {
  return [...clientGraph(entry).entries()].filter(([path]) => bad(path)).map(([, chain]) => chain.join(" → "));
}

/** The "use client" modules a server entry renders: runtime imports followed until a client boundary. */
function clientBoundaries(entries: string[]): string[] {
  const seen = new Set<string>();
  const boundaries = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    const parsed = parseModule(current);
    if (parsed.directive === "use client") {
      boundaries.add(current);
      continue;
    }
    if (parsed.directive === "use server") continue;
    for (const { resolved } of parsed.imports) if (resolved) queue.push(resolved);
  }
  return [...boundaries].sort();
}

const PUBLIC_ENTRIES = files.filter(
  (path) => path.startsWith("app/(site)/") || path.startsWith("app/(site-zh)/") || path === "app/global-not-found.tsx",
);

describe("client bundles", () => {
  it("never include a Chinese dictionary or the dictionary index", () => {
    expect(clientEntries.length).toBeGreaterThan(40);
    expect(clientEntries.flatMap((entry) => reaching(entry, isChineseOrIndex))).toEqual([]);
  });

  it("of the public site never include the app's strings", () => {
    const boundaries = clientBoundaries(PUBLIC_ENTRIES);
    // The site's own client components: the mobile menu, the language switcher, the page-view beacon…
    expect(boundaries).toEqual(expect.arrayContaining(["components/marketing/mobile-nav.tsx", "components/i18n/language-switcher.tsx"]));
    expect(boundaries.flatMap((entry) => reaching(entry, isAppCopy))).toEqual([]);
  });
});
