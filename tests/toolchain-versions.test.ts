import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * One Node.js major and one PostgreSQL major everywhere they're pinned:
 * Vercel builds with package.json `engines`, CI and contributors use
 * .nvmrc, npm records `engines` in the lockfile's root entry; production
 * runs the PostgreSQL major in supabase/config.toml and `npm run
 * test:db:docker` must test exactly that one (scripts/test-db.sh only warns
 * when a native server differs).
 */

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const pkg = JSON.parse(read("package.json")) as {
  engines?: { node?: string };
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};
const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { engines?: { node?: string } }> };
const nvmrc = read(".nvmrc").trim();

/** supabase/config.toml [db] major_version (the hosted project's major). */
function supabaseMajor(): string {
  const db = /^\[db\]\n([\s\S]*?)(?=^\[)/m.exec(read("supabase/config.toml"))?.[1] ?? "";
  const major = /^major_version\s*=\s*(\d+)\s*$/m.exec(db)?.[1];
  if (!major) throw new Error("supabase/config.toml [db] has no major_version");
  return major;
}

describe("Node.js version", () => {
  it(".nvmrc names a single major version", () => {
    expect(nvmrc).toMatch(/^\d+$/);
  });

  it("package.json engines allows exactly the .nvmrc major", () => {
    expect(pkg.engines?.node).toBe(`${nvmrc}.x`);
  });

  it("the lockfile's root entry records the same engines as package.json", () => {
    expect(lock.packages[""]?.engines).toEqual(pkg.engines);
  });

  it("@types/node matches the runtime major", () => {
    expect(pkg.devDependencies["@types/node"]).toMatch(new RegExp(`^\\^${nvmrc}\\.`));
  });
});

describe("PostgreSQL version", () => {
  it("production is pinned in supabase/config.toml", () => {
    expect(supabaseMajor()).toBe("17");
  });

  it("npm run test:db:docker runs the suites on the production major", () => {
    const major = supabaseMajor();
    const script = pkg.scripts["test:db:docker"];
    expect(script).toBeTruthy();
    expect(script.match(/\bpostgres:[^\s"']+/g)).toEqual([`postgres:${major}`]);
    expect(script.match(/PG_BIN=\S+/g)).toEqual([`PG_BIN=/usr/lib/postgresql/${major}/bin`]);
    expect(script).toContain("bash scripts/test-db.sh");
  });

  it("scripts/test-db.sh takes the expected major from supabase/config.toml", () => {
    expect(read("scripts/test-db.sh")).toContain('"$ROOT/supabase/config.toml"');
  });
});
