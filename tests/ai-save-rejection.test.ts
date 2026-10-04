import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { ContentRejectedError } from "@/lib/ai/paid-operation";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import { createEpisodeRepository } from "@/lib/episodes/repository";
import { createStoryRepository } from "@/lib/stories/repository";
import type { Database } from "@/types/database";

/**
 * How the paid operations' repositories report a save the database refused:
 * a ContentRejectedError when it refused the values themselves (e.g. U+0000
 * in jsonb: 22P05; a lone surrogate: 22P02 / PostgREST PGRST102; a size
 * check: 23514), which the services count toward the failure budget
 * (settleSaveFailure); a plain Error for anything else (an outage, a
 * timeout), which they don't.
 */

type DbError = { code?: string; message?: string };

/** A Supabase client whose every query resolves to `error` (any chain of builder calls). */
function failingClient(error: DbError): SupabaseClient<Database> {
  const chain: unknown = new Proxy(() => chain, {
    get: (_target, property) => (property === "then" ? (resolve: (value: unknown) => void) => resolve({ data: null, error }) : () => chain),
    apply: () => chain,
  });
  return { from: () => chain } as unknown as SupabaseClient<Database>;
}

const RESULT = { model: "fake-model-1", inputTokens: 1200, outputTokens: 900, latencyMs: 1000 };
const ID = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** [name, its errors' prefix, a save through it] */
const REPOSITORIES: [string, string, (db: SupabaseClient<Database>) => Promise<boolean>][] = [
  ["analyzer", "analyzer repository", (db) => createAnalyzerRepository(db).markCompleted(ID, { analysis: { a: 1 }, ...RESULT })],
  ["stories", "story repository", (db) => createStoryRepository(db).markCompleted(ID, { content: { bible: null }, ...RESULT })],
  [
    "episodes",
    "episode repository",
    (db) => createEpisodeRepository(db).markCompleted(ID, { content: { scenes: [] }, scriptText: "EPISODE 1", ...RESULT }),
  ],
];

async function saveError(save: (db: SupabaseClient<Database>) => Promise<boolean>, error: DbError): Promise<unknown> {
  return save(failingClient(error)).then(
    () => null,
    (caught: unknown) => caught,
  );
}

describe.each(REPOSITORIES)("%s repository markCompleted", (_name, prefix, save) => {
  it.each([
    ["22P05", "unsupported Unicode escape sequence"],
    ["22P02", "invalid input syntax for type json"],
    ["PGRST102", "Empty or invalid json"],
    ["23514", 'new row violates check constraint "content_size"'],
    ["22001", "value too long for type character varying(120)"],
    ["22021", "invalid byte sequence for encoding \"UTF8\""],
  ])("throws a ContentRejectedError when the database refuses the content (%s)", async (code, message) => {
    const error = await saveError(save, { code, message });

    expect(error).toBeInstanceOf(ContentRejectedError);
    expect(error).toMatchObject({ code });
    expect((error as Error).message).toContain(`${prefix} markCompleted failed: ${code}`);
  });

  it.each([
    ["a statement timeout", { code: "57014", message: "canceling statement due to statement timeout" }],
    ["a lost connection", { code: "08006", message: "connection failure" }],
    ["a network failure (no code)", { message: "TypeError: fetch failed" }],
    ["a PostgREST JWT error", { code: "PGRST301", message: "JWT expired" }],
  ])("throws a plain Error for %s", async (_name, dbError) => {
    const error = await saveError(save, dbError);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ContentRejectedError);
    expect((error as Error).message.startsWith(`${prefix} markCompleted failed`)).toBe(true);
  });
});
