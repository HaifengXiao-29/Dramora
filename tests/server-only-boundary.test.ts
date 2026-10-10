import { describe, expect, it } from "vitest";

import {
  appSourceFiles,
  clientGraph,
  parseModule,
  parseSource,
  type SourceModule,
} from "@/tests/support/source-graph";

/**
 * The server/client boundary, checked statically. vitest aliases
 * `server-only` to a stub (vitest.config.mts) and only `next build` refuses a
 * client import of a server-only module, so without this test a module that
 * reads a secret but forgot `import "server-only"`, or a client component
 * that pulls one in, would pass lint, typecheck and the unit tests.
 *
 *  1. Every module under app/, lib/, components/ (and the root files) that
 *     reads a server-side environment variable or imports a module that holds
 *     secrets starts with `import "server-only";`.
 *  2. No "use client" module reaches, through runtime imports, a module that
 *     imports `server-only` ("use server" modules become action references
 *     in the client bundle, so the walk stops there).
 */

/**
 * Environment variables any module may read: NEXT_PUBLIC_* (inlined into the
 * browser bundle by design), Next.js/Vercel runtime flags, and the two
 * documented, non-secret build guards (README → Environment variables).
 */
const NON_SECRET_ENV = new Set(["NODE_ENV", "VERCEL_ENV", "NEXT_RUNTIME", "REQUIRE_PUBLIC_APP_URL", "EXPECT_BILLING_LIVE"]);
const isNonSecretEnv = (name: string) => name.startsWith("NEXT_PUBLIC_") || NON_SECRET_ENV.has(name);

/** Modules that read or hand out secrets: the service-role key, the admin client, the Stripe SDK. */
const SECRET_MODULES = ["lib/env.server.ts", "lib/supabase/admin.ts", "lib/billing/stripe.ts"];

/**
 * Modules that are server-only by construction and can't (or needn't) start
 * with `import "server-only"`. Keep this list to genuine exceptions.
 */
function exemption(module: SourceModule): string | null {
  // The directive must be the first statement, and Next.js runs the module
  // only on the server (client code gets references to its actions).
  if (module.directive === "use server") return "'use server' module";
  // Route handlers run only on the server and are never imported by a page.
  if (/^app\/(?:.+\/)?route\.(?:ts|tsx)$/.test(module.path)) return "route handler";
  // Loaded by Next.js itself on the server (register() / the build), never bundled for the browser.
  if (module.path === "instrumentation.ts" || module.path === "next.config.ts") return "Next.js server entry";
  return null;
}

/** Why the module must be server-only, or null when it needn't be. */
function serverOnlyReasons(module: SourceModule): string[] {
  const reasons: string[] = [];
  for (const read of module.envReads) {
    if (read.kind === "dynamic") reasons.push("reads process.env with a computed name");
    else if (!isNonSecretEnv(read.name)) reasons.push(`reads process.env.${read.name}`);
  }
  for (const { resolved } of module.imports) {
    if (resolved && SECRET_MODULES.includes(resolved)) reasons.push(`imports ${resolved}`);
  }
  return [...new Set(reasons)];
}

/** Modules that must start with import "server-only" but don't, with the reasons. */
function missingServerOnly(modules: SourceModule[]): string[] {
  return modules
    .filter((module) => !module.startsWithServerOnly && !exemption(module))
    .flatMap((module) => {
      const reasons = serverOnlyReasons(module);
      return reasons.length > 0 ? [`${module.path}: ${reasons.join(", ")}`] : [];
    });
}

/**
 * "use client" modules that reach a server-only module, with the import chain
 * to the first server-only module on it (what lies beyond it isn't reported).
 */
function clientLeaks(entries: string[], load: (path: string) => SourceModule): string[] {
  return entries.flatMap((entry) =>
    [...clientGraph(entry, load).values()]
      .filter((chain) => chain.findIndex((path) => load(path).importsServerOnly) === chain.length - 1)
      .map((chain) => chain.join(" → ")),
  );
}

const files = appSourceFiles();
const modules = files.map(parseModule);
const clientEntries = modules.filter((module) => module.directive === "use client").map((module) => module.path);

describe("the source scan", () => {
  it("sees the whole app", () => {
    expect(files.length).toBeGreaterThan(250);
    expect(clientEntries.length).toBeGreaterThan(40);
    expect(files).toEqual(expect.arrayContaining(["proxy.ts", "instrumentation.ts", "next.config.ts", ...SECRET_MODULES]));
  });

  it("parses directives, runtime imports and environment reads, ignoring comments, strings and types", () => {
    const parsed = parseSource(
      "components/example.tsx",
      [
        '"use client";',
        "// import { createAdminClient } from \"@/lib/supabase/admin\";",
        "/* process.env.STRIPE_SECRET_KEY */",
        'import type { Database } from "@/types/database";',
        'import { type StoryDetail } from "@/lib/db/stories";',
        'export type { AuthContext } from "@/lib/auth/session";',
        'import { cn } from "@/lib/utils";',
        'export { logger } from "@/lib/logger";',
        'const text = "process.env.CRON_SECRET import \\"server-only\\"";',
        'const lazy = () => import("@/lib/env.server");',
        "const a = process.env.NEXT_PUBLIC_APP_URL;",
        'const b = process.env["RATE_LIMIT_SALT"];',
        "const { STRIPE_SECRET_KEY } = process.env;",
      ].join("\n"),
    );
    expect(parsed.directive).toBe("use client");
    expect(parsed.startsWithServerOnly).toBe(false);
    expect(parsed.importsServerOnly).toBe(false);
    expect(parsed.imports).toEqual([
      { specifier: "@/lib/utils", resolved: "lib/utils.ts", reexport: false },
      { specifier: "@/lib/logger", resolved: "lib/logger.ts", reexport: true },
      { specifier: "@/lib/env.server", resolved: "lib/env.server.ts", reexport: false },
    ]);
    expect(parsed.envReads).toEqual([
      { kind: "name", name: "NEXT_PUBLIC_APP_URL" },
      { kind: "name", name: "RATE_LIMIT_SALT" },
      { kind: "dynamic" },
    ]);

    const server = parseSource("lib/example.ts", '/** Docs. */\nimport "server-only";\n\nexport const x = 1;\n');
    expect(server).toMatchObject({ directive: null, startsWithServerOnly: true, importsServerOnly: true });
    expect(parseSource("lib/example.ts", 'export const x = 1;\nimport "server-only";\n')).toMatchObject({
      startsWithServerOnly: false,
      importsServerOnly: true,
    });
  });
});

describe("environment reads", () => {
  const reads = (source: string) => parseSource("lib/example.ts", source).envReads;

  it("are found however process.env is reached (globalThis, node:process, its bindings)", () => {
    const named = (name: string) => [{ kind: "name", name }];
    expect(reads('import { env } from "node:process";\nexport const k = env.STRIPE_SECRET_KEY;')).toEqual(
      named("STRIPE_SECRET_KEY"),
    );
    expect(reads('import { env as vars } from "process";\nexport const k = vars["CRON_SECRET"];')).toEqual(named("CRON_SECRET"));
    expect(reads('import proc from "node:process";\nexport const k = proc.env.CRON_SECRET;')).toEqual(named("CRON_SECRET"));
    expect(reads('import * as p from "node:process";\nexport const k = p.env.CRON_SECRET;')).toEqual(named("CRON_SECRET"));
    expect(reads("export const k = globalThis.process.env.STRIPE_SECRET_KEY;")).toEqual(named("STRIPE_SECRET_KEY"));
    expect(reads('export const k = global["process"].env.STRIPE_SECRET_KEY;')).toEqual(named("STRIPE_SECRET_KEY"));
    expect(reads('export const k = globalThis.process["env"].CRON_SECRET;')).toEqual(named("CRON_SECRET"));
  });

  it("count as any name when process or process.env is handed on or loaded at runtime", () => {
    for (const source of [
      'import { env } from "node:process";\nexport const vars = env;',
      'import { env } from "node:process";\nexport { env };',
      "const { env } = process;\nexport const k = env.STRIPE_SECRET_KEY;",
      "export const p = globalThis.process;",
      "export const read = (key: string) => process[key];",
      "export const vars = read(process);",
      'export const p = require("node:process");',
      'export const p = () => import("process");',
    ]) {
      expect(reads(source), source).toEqual([{ kind: "dynamic" }]);
    }
  });

  it("aren't seen in code that only names process or uses another part of it", () => {
    for (const source of [
      'import { cwd } from "node:process";\nexport const dir = cwd();',
      "export const dir = process.cwd();",
      'export const server = typeof process !== "undefined";',
      "function process(x: number) {\n  return x;\n}\nexport const y = { process: 1 }.process + process(1);",
      "const env = { A: 1 };\nexport const a = env.A;",
      "export const a = settings.env.A;",
    ]) {
      expect(reads(source), source).toEqual([]);
    }
  });
});

describe("modules that touch secrets", () => {
  it("start with import \"server-only\"", () => {
    expect(missingServerOnly(modules)).toEqual([]);
  });

  it("include every module that reads a secret or holds the service role", () => {
    const flagged = modules.filter((module) => serverOnlyReasons(module).length > 0).map((module) => module.path);
    expect(flagged).toEqual(
      expect.arrayContaining([
        "lib/env.server.ts",
        "lib/ai/config.ts",
        "lib/billing/config.ts",
        "lib/billing/plans.ts",
        "lib/ops/cron-auth.ts",
        "lib/rate-limit/index.ts",
        "lib/supabase/admin.ts",
        "app/api/stripe/webhook/route.ts",
      ]),
    );
  });

  it("are flagged without the marker, unless they are server-only by construction", () => {
    const reader = (path: string, source: string) => parseSource(path, source);
    expect(
      missingServerOnly([
        reader("lib/secret.ts", "export const key = process.env.STRIPE_SECRET_KEY;"),
        reader("lib/dynamic.ts", "export const read = (name: string) => process.env[name];"),
        reader("lib/admin-user.ts", 'import { createAdminClient } from "@/lib/supabase/admin";\nexport { createAdminClient };'),
        reader("lib/public.ts", "export const url = process.env.NEXT_PUBLIC_APP_URL ?? process.env.VERCEL_ENV;"),
        reader("lib/marked.ts", 'import "server-only";\nexport const key = process.env.STRIPE_SECRET_KEY;'),
        reader("lib/actions.ts", '"use server";\nimport { createAdminClient } from "@/lib/supabase/admin";'),
        reader("app/api/x/route.ts", "export const key = process.env.CRON_SECRET;"),
        reader("app/route-like.ts", "export const key = process.env.CRON_SECRET;"),
        reader("lib/node-env.ts", 'import { env } from "node:process";\nexport const key = env.STRIPE_SECRET_KEY;'),
        reader("lib/global-env.ts", "export const key = globalThis.process.env.STRIPE_SECRET_KEY;"),
        reader("lib/public-node-env.ts", 'import { env } from "node:process";\nexport const url = env.NEXT_PUBLIC_APP_URL;'),
      ]),
    ).toEqual([
      "lib/secret.ts: reads process.env.STRIPE_SECRET_KEY",
      "lib/dynamic.ts: reads process.env with a computed name",
      "lib/admin-user.ts: imports lib/supabase/admin.ts",
      "app/route-like.ts: reads process.env.CRON_SECRET",
      "lib/node-env.ts: reads process.env.STRIPE_SECRET_KEY",
      "lib/global-env.ts: reads process.env.STRIPE_SECRET_KEY",
    ]);
  });
});

describe("client components", () => {
  it("never reach a server-only module", () => {
    expect(clientLeaks(clientEntries, parseModule)).toEqual([]);
  });

  it("are checked through every runtime import, but not into server actions", () => {
    const fixture = new Map<string, SourceModule>(
      (
        [
          ["components/a.tsx", "use client", ["components/b.ts", "lib/actions.ts"]],
          ["components/b.ts", null, ["lib/c.ts"]],
          ["lib/c.ts", null, ["lib/secret.ts"]],
          ["lib/secret.ts", null, []],
          ["lib/actions.ts", "use server", ["lib/secret.ts"]],
          ["components/d.tsx", "use client", ["lib/actions.ts"]],
        ] as const
      ).map(([path, directive, imports]) => [
        path,
        {
          path,
          directive,
          startsWithServerOnly: path === "lib/secret.ts",
          importsServerOnly: path === "lib/secret.ts",
          imports: imports.map((resolved) => ({ specifier: `@/${resolved}`, resolved, reexport: false })),
          envReads: [],
          envNameStrings: [],
        },
      ]),
    );
    const load = (path: string) => fixture.get(path) as SourceModule;
    expect(clientLeaks(["components/a.tsx", "components/d.tsx"], load)).toEqual([
      "components/a.tsx → components/b.ts → lib/c.ts → lib/secret.ts",
    ]);
  });

  it("pull in real modules (the walk isn't vacuous)", () => {
    const reached = new Set(clientEntries.flatMap((entry) => [...clientGraph(entry).keys()]));
    expect(reached.size).toBeGreaterThan(clientEntries.length);
    expect(reached.has("lib/utils.ts")).toBe(true);
  });
});
