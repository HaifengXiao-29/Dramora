import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { formatRowLimit, USER_ROW_LIMIT_HINTS, USER_ROW_LIMITS } from "@/lib/config/limits";
import { ERROR_MESSAGES } from "@/lib/errors";

const MIGRATIONS = fileURLToPath(new URL("../supabase/migrations/", import.meta.url));

/** The body of the latest migration's definition of `name` (later migrations replace earlier ones). */
function latestFunctionBody(name: string): string {
  const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort();
  let body: string | null = null;
  const pattern = new RegExp(
    String.raw`create (?:or replace )?function public\.${name}\(\)[\s\S]*?as \$\$([\s\S]*?)\$\$;`,
    "gi",
  );
  for (const file of files) {
    for (const match of readFileSync(`${MIGRATIONS}${file}`, "utf8").matchAll(pattern)) body = match[1];
  }
  if (body === null) throw new Error(`no migration defines public.${name}()`);
  return body;
}

/** Every number the trigger compares the count with (`limit N`, `>= N`, `(N per user)`). */
function capNumbers(body: string): number[] {
  return [...body.matchAll(/(?:limit|>=|\()\s*(\d+)(?:\s*per user)?/gi)].map((match) => Number(match[1]));
}

describe("per-user row caps", () => {
  const cases = [
    { table: "projects", fn: "projects_enforce_user_limit", limit: USER_ROW_LIMITS.projects, hint: USER_ROW_LIMIT_HINTS.projects },
    { table: "stories", fn: "stories_enforce_user_limit", limit: USER_ROW_LIMITS.stories, hint: USER_ROW_LIMIT_HINTS.stories },
  ] as const;

  it.each(cases)("lib/config/limits.ts matches the database's $table cap and hint", ({ fn, limit, hint }) => {
    const body = latestFunctionBody(fn);
    const numbers = capNumbers(body);
    // limit N, >= N and the "(N per user)" message all use the same cap.
    expect(numbers.length).toBeGreaterThanOrEqual(3);
    expect(new Set(numbers)).toEqual(new Set([limit]));
    expect(body).toContain(`hint = '${hint}'`);
  });

  it("states the caps in the user-facing messages, formatted for copy", () => {
    expect(formatRowLimit(USER_ROW_LIMITS.projects)).toBe("500");
    expect(formatRowLimit(USER_ROW_LIMITS.stories)).toBe("1,000");
    expect(ERROR_MESSAGES.PROJECT_LIMIT).toBe(
      "You've reached the limit of 500 projects. Delete a project you no longer need to create a new one.",
    );
    expect(ERROR_MESSAGES.STORY_LIMIT).toBe("You've reached the limit of 1,000 stories for your account.");
  });
});
