import { describe, expect, it } from "vitest";

import { appSourceFiles, parseModule, parseSource, type SourceModule } from "@/tests/support/source-graph";

/**
 * The service-role client bypasses RLS, so only the modules AGENTS.md names
 * may create it (lib/supabase/admin.ts): the service-role modules, the four
 * AI services, lib/ai/quota.ts and the Stripe webhook route, which hand it to
 * the repositories. Everything else queries through lib/db/* with the user's
 * RLS client. A new importer must be agreed and added to AGENTS.md first.
 *
 * The client is only as contained as its key: a module that gets
 * SUPABASE_SERVICE_ROLE_KEY can build its own client with createClient(), so
 * who may read the key, and import lib/env.server.ts (getServiceRoleKey), is
 * pinned too.
 */

const ADMIN_MODULE = "lib/supabase/admin.ts";

/** AGENTS.md → Project conventions: who may import the admin client. */
const ALLOWED_IMPORTERS: (string | RegExp)[] = [
  /^lib\/credits\/[^/]+\.ts$/,
  /^lib\/billing\/[^/]+\.ts$/,
  "lib/analyzer/repository.ts",
  "lib/stories/repository.ts",
  "lib/episodes/repository.ts",
  "lib/analytics/index.ts",
  /^lib\/rate-limit\/[^/]+\.ts$/,
  "lib/ops/maintenance.ts",
  // Media (M11): the repository's production instance, the service, and private storage (signed with the service role).
  "lib/media/repository.ts",
  "lib/media/service.ts",
  "lib/media/storage.ts",
  // The four AI services and the shared quota create it and hand it to their repositories.
  "lib/analyzer/service.ts",
  "lib/stories/service.ts",
  "lib/episodes/service.ts",
  // The visual bible (R-15): its repository (lib/visual-bible/repository.ts) creates none and gets it from here.
  "lib/visual-bible/service.ts",
  "lib/ai/quota.ts",
  // Verified by signature; no user session.
  "app/api/stripe/webhook/route.ts",
];

const ENV_SERVER_MODULE = "lib/env.server.ts";

/** Who may import lib/env.server.ts: the admin client, and the config status (it logs only whether the key is set). */
const ENV_SERVER_IMPORTERS = ["lib/supabase/admin.ts", "lib/ops/config-status.ts"];

const SERVICE_ROLE_KEY = "SUPABASE_SERVICE_ROLE_KEY";

/** Who may read the key: lib/env.server.ts, and the rate limiter's fallback salt for hashed subjects. */
const SERVICE_ROLE_KEY_READERS = ["lib/env.server.ts", "lib/rate-limit/index.ts"];

const isAllowed = (path: string) =>
  ALLOWED_IMPORTERS.some((entry) => (typeof entry === "string" ? entry === path : entry.test(path)));

/** process.env.SUPABASE_SERVICE_ROLE_KEY, or its name handed to a process.env[name] helper. */
const readsServiceRoleKey = (module: SourceModule) =>
  module.envReads.some((read) => read.kind === "name" && read.name === SERVICE_ROLE_KEY) ||
  module.envNameStrings.includes(SERVICE_ROLE_KEY);

const importsAdmin = (module: SourceModule) => module.imports.some(({ resolved }) => resolved === ADMIN_MODULE);

function offenders(modules: SourceModule[]): string[] {
  return modules.flatMap((module) => {
    const found: string[] = [];
    const admin = module.imports.filter(({ resolved }) => resolved === ADMIN_MODULE);
    if (admin.length > 0 && module.path !== ADMIN_MODULE) {
      if (!isAllowed(module.path)) found.push(`${module.path} imports the admin client`);
      // An allowed module must not pass the client on to modules that aren't.
      else if (admin.some(({ reexport }) => reexport)) found.push(`${module.path} re-exports the admin client`);
    }
    const envServer = module.imports.filter(({ resolved }) => resolved === ENV_SERVER_MODULE);
    if (envServer.length > 0) {
      if (!ENV_SERVER_IMPORTERS.includes(module.path)) found.push(`${module.path} imports ${ENV_SERVER_MODULE}`);
      else if (envServer.some(({ reexport }) => reexport)) found.push(`${module.path} re-exports ${ENV_SERVER_MODULE}`);
    }
    if (readsServiceRoleKey(module) && !SERVICE_ROLE_KEY_READERS.includes(module.path)) {
      found.push(`${module.path} reads ${SERVICE_ROLE_KEY}`);
    }
    return found;
  });
}

const modules = appSourceFiles().map(parseModule);

describe("the service-role (admin) client", () => {
  it("is imported only by the modules AGENTS.md allows", () => {
    expect(offenders(modules)).toEqual([]);
  });

  it("can't be rebuilt elsewhere: the service-role key stays in lib/env.server.ts and its pinned users", () => {
    // The current key holders, so the scan provably sees them.
    expect(modules.filter(readsServiceRoleKey).map((module) => module.path)).toEqual(SERVICE_ROLE_KEY_READERS);
    expect(
      modules
        .filter((module) => module.imports.some(({ resolved }) => resolved === ENV_SERVER_MODULE))
        .map((module) => module.path)
        .sort(),
    ).toEqual([...ENV_SERVER_IMPORTERS].sort());

    const handRolled = [
      'import "server-only";',
      'import { createClient } from "@supabase/supabase-js";',
      'import { getServiceRoleKey } from "@/lib/env.server";',
      "export const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL as string, getServiceRoleKey() as string);",
    ].join("\n");
    expect(
      offenders([
        parseSource("lib/db/zz-admin.ts", handRolled),
        parseSource("lib/credits/zz-admin.ts", handRolled),
        parseSource("lib/db/zz-key.ts", "export const key = process.env.SUPABASE_SERVICE_ROLE_KEY;"),
        parseSource("lib/billing/zz-key.ts", 'export const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];'),
        parseSource("lib/ai/zz-key.ts", 'const NAME = "SUPABASE_SERVICE_ROLE_KEY";\nexport const key = process.env[NAME];'),
        parseSource("lib/ops/config-status.ts", 'export { getServiceRoleKey } from "@/lib/env.server";'),
        parseSource("lib/supabase/admin.ts", 'import { getServiceRoleKey } from "@/lib/env.server";\nexport { getServiceRoleKey };'),
        parseSource("lib/ops/config-status.ts", 'import { getServiceRoleKey } from "@/lib/env.server";'),
        parseSource("lib/rate-limit/index.ts", "const salt = process.env.RATE_LIMIT_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY;"),
        parseSource("lib/db/zz-types.ts", 'import type { getServiceRoleKey } from "@/lib/env.server";'),
        parseSource("lib/db/zz-message.ts", 'export const message = "SUPABASE_SERVICE_ROLE_KEY is not configured.";'),
      ]),
    ).toEqual([
      "lib/db/zz-admin.ts imports lib/env.server.ts",
      "lib/credits/zz-admin.ts imports lib/env.server.ts",
      "lib/db/zz-key.ts reads SUPABASE_SERVICE_ROLE_KEY",
      "lib/billing/zz-key.ts reads SUPABASE_SERVICE_ROLE_KEY",
      "lib/ai/zz-key.ts reads SUPABASE_SERVICE_ROLE_KEY",
      "lib/ops/config-status.ts re-exports lib/env.server.ts",
      "lib/supabase/admin.ts re-exports lib/env.server.ts",
    ]);
  });

  it("is found however it's imported (alias, relative path, dynamic import, require)", () => {
    const importers = modules.filter(importsAdmin).map((module) => module.path);
    // The current importers, so the scan provably sees them.
    expect(importers).toEqual(
      expect.arrayContaining([
        "app/api/stripe/webhook/route.ts",
        "lib/credits/service.ts",
        "lib/billing/service.ts",
        "lib/analytics/index.ts",
        "lib/rate-limit/index.ts",
        "lib/ops/maintenance.ts",
        "lib/ai/quota.ts",
        "lib/media/repository.ts",
        "lib/media/service.ts",
        "lib/media/storage.ts",
        "lib/visual-bible/service.ts",
      ]),
    );

    expect(
      offenders([
        parseSource("lib/db/projects.ts", 'import { createAdminClient } from "@/lib/supabase/admin";'),
        parseSource("lib/supabase/server.ts", 'import { createAdminClient } from "./admin";'),
        parseSource("lib/auth/actions.ts", '"use server";\nconst admin = () => import("@/lib/supabase/admin");'),
        parseSource("app/dashboard/page.tsx", 'const { createAdminClient } = require("../../lib/supabase/admin.ts");'),
        parseSource("lib/credits/service.ts", 'export { createAdminClient } from "@/lib/supabase/admin";'),
        parseSource("lib/billing/service.ts", 'import { createAdminClient as admin } from "@/lib/supabase/admin";\nexport { admin };'),
        parseSource("lib/rate-limit/index.ts", 'import * as admin from "@/lib/supabase/admin";\nexport default admin;'),
        parseSource("lib/credits/queries.ts", 'import { createAdminClient } from "@/lib/supabase/admin";'),
        parseSource("lib/db/types.ts", 'import type { AdminClient } from "@/lib/supabase/admin";'),
        parseSource("lib/db/notes.ts", '// import { createAdminClient } from "@/lib/supabase/admin";'),
      ]),
    ).toEqual([
      "lib/db/projects.ts imports the admin client",
      "lib/supabase/server.ts imports the admin client",
      "lib/auth/actions.ts imports the admin client",
      "app/dashboard/page.tsx imports the admin client",
      "lib/credits/service.ts re-exports the admin client",
      "lib/billing/service.ts re-exports the admin client",
      "lib/rate-limit/index.ts re-exports the admin client",
    ]);
  });
});
