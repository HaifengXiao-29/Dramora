import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/db/media.ts: the story page's RLS reads of character profiles,
 * reference images and reference jobs. Only columns granted to
 * `authenticated` are selected (a hidden column would fail the query and
 * must never reach the page), every query is scoped to the session's user
 * and never memoized, and the newest job / generation count per character
 * are computed the way the service counts them.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { ENDED_JOBS_SCAN, MAX_STORY_PROFILES, listStoryCharacterMedia } from "@/lib/db/media";
import { AppError, ERROR_MESSAGES } from "@/lib/errors";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const OTHER_STORY = "6c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const MARA = "00000000-0000-4000-8000-0000000000c1";
const JONAH = "00000000-0000-4000-8000-0000000000c2";

type Row = Record<string, unknown>;
type Query = {
  table: string;
  columns: string;
  eq: [string, unknown][];
  in: [string, unknown[]][];
  order: [string, boolean][];
  limit: number | null;
  signal: boolean;
  terminal: "await" | "maybeSingle";
};

/** Hidden columns of each table (never granted to authenticated). */
const HIDDEN: Record<string, string[]> = {
  media_jobs: [
    "request_id",
    "provider",
    "model",
    "price_version",
    "input",
    "provider_task_id",
    "attempts",
    "next_run_at",
    "lease_owner",
    "lease_expires_at",
    "deadline_at",
    "reconcile_until",
    "estimate_usd_micros",
    "actual_usd_micros",
  ],
  media_assets: ["bucket", "path", "sha256", "provider", "model"],
  media_characters: [],
};

/** The columns granted to authenticated per table, read from the migration itself. */
function grantedColumns(): Record<string, Set<string>> {
  const sql = readFileSync("supabase/migrations/20261010134700_media.sql", "utf8");
  const grants: Record<string, Set<string>> = {};
  for (const match of sql.matchAll(/grant select \(([^)]*)\) on public\.(\w+) to authenticated;/g)) {
    grants[match[2]] = new Set(match[1].split(",").map((column) => column.trim()));
  }
  return grants;
}

/**
 * A tiny in-memory PostgREST: from(table).select(cols).eq/in/order/limit/
 * abortSignal, awaited or maybeSingle(). Applies the filters to `tables`,
 * records every query, and fails the queries `fail` names.
 */
function signIn(tables: Record<string, Row[]>, fail: (query: Query) => boolean = () => false) {
  const queries: Query[] = [];
  const run = (query: Query) => {
    queries.push(query);
    if (fail(query)) return { data: null, error: { code: "42501", message: "permission denied for column secret_path" } };
    let rows = (tables[query.table] ?? []).filter(
      (row) =>
        query.eq.every(([column, value]) => row[column] === value) &&
        query.in.every(([column, values]) => values.includes(row[column])),
    );
    for (const [column, ascending] of [...query.order].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = String(a[column]);
        const y = String(b[column]);
        return x === y ? 0 : (x < y ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    if (query.limit !== null) rows = rows.slice(0, query.limit);
    const columns = query.columns.split(",").map((column) => column.trim());
    const picked = rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
    return query.terminal === "maybeSingle" ? { data: picked[0] ?? null, error: null } : { data: picked, error: null };
  };

  const from = (table: string) => {
    const query: Query = { table, columns: "", eq: [], in: [], order: [], limit: null, signal: false, terminal: "await" };
    const builder = {
      select(columns: string) {
        query.columns = columns;
        return builder;
      },
      eq(column: string, value: unknown) {
        query.eq.push([column, value]);
        return builder;
      },
      in(column: string, values: unknown[]) {
        query.in.push([column, values]);
        return builder;
      },
      order(column: string, options: { ascending: boolean }) {
        query.order.push([column, options.ascending]);
        return builder;
      },
      limit(count: number) {
        query.limit = count;
        return builder;
      },
      abortSignal(signal: AbortSignal) {
        query.signal = signal instanceof AbortSignal;
        return builder;
      },
      maybeSingle() {
        query.terminal = "maybeSingle";
        return Promise.resolve(run(query));
      },
      then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
        return Promise.resolve(run(query)).then(resolve, reject);
      },
    };
    return builder;
  };

  mocks.requireUser.mockResolvedValue({ user: { id: USER, email: null }, supabase: { from } });
  return queries;
}

const at = (minute: number) => new Date(Date.UTC(2026, 9, 10, 10, minute)).toISOString();

function profile(id: string, name: string, extra: Row = {}): Row {
  return {
    id,
    user_id: USER,
    story_id: STORY,
    name_key: name.toLowerCase(),
    display_name: name,
    linked_story_version_id: null,
    appearance: `${name} looks like this`,
    wardrobe: "",
    consistent_traits: "",
    approved_asset_id: null,
    profile_revision: 2,
    created_at: at(0),
    updated_at: at(0),
    ...extra,
  };
}

let sequence = 0;
function job(characterId: string, status: string, minute: number, extra: Row = {}): Row {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    user_id: USER,
    kind: "character_reference",
    character_id: characterId,
    shot_id: null,
    status,
    credits_charged: 10,
    credits_refunded: status === "failed" || status === "cancelled",
    submitted_at: null,
    completed_at: null,
    error_code: status === "failed" ? "TIMEOUT" : status === "cancelled" ? "CANCELLED" : null,
    error_retryable: status === "failed" ? true : null,
    output_asset_id: null,
    created_at: at(minute),
    updated_at: at(minute),
    request_id: "11111111-1111-4111-8111-111111111111",
    provider: "gemini",
    input: { prompt: "secret prompt" },
    ...extra,
  };
}

function asset(characterId: string, minute: number, extra: Row = {}): Row {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-a${String(sequence).padStart(11, "0")}`,
    user_id: USER,
    story_id: STORY,
    kind: "character_reference",
    character_id: characterId,
    shot_id: null,
    job_id: null,
    mime: "image/jpeg",
    byte_size: 1000,
    width: 768,
    height: 1376,
    status: "ready",
    created_at: at(minute),
    bucket: "media",
    path: "u/s/secret.jpg",
    sha256: "f".repeat(64),
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sequence = 0;
});

describe("listStoryCharacterMedia", () => {
  it("returns nothing for an invalid story id, without a query", async () => {
    expect(await listStoryCharacterMedia("not-a-uuid")).toEqual([]);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("stops after the profiles when the story has none", async () => {
    const queries = signIn({ media_characters: [profile(MARA, "Mara", { story_id: OTHER_STORY })] });
    expect(await listStoryCharacterMedia(STORY)).toEqual([]);
    expect(queries.map((query) => query.table)).toEqual(["media_characters"]);
  });

  it("selects only columns granted to authenticated — never storage paths, checksums, providers, costs or inputs", async () => {
    const queries = signIn({
      media_characters: [profile(MARA, "Mara")],
      media_jobs: [job(MARA, "failed", 1)],
      media_assets: [asset(MARA, 2)],
    });
    await listStoryCharacterMedia(STORY);

    const grants = grantedColumns();
    expect(Object.keys(grants).sort()).toEqual(expect.arrayContaining(["media_assets", "media_characters", "media_jobs"]));
    expect(new Set(queries.map((query) => query.table))).toEqual(new Set(["media_characters", "media_jobs", "media_assets"]));
    for (const query of queries) {
      const columns = query.columns.split(",").map((column) => column.trim());
      expect(columns, query.table).not.toContain("*");
      for (const column of columns) {
        expect(grants[query.table].has(column), `${query.table}.${column} is granted`).toBe(true);
        expect(HIDDEN[query.table], `${query.table}.${column}`).not.toContain(column);
      }
      // Filters need the column's select grant too.
      for (const [column] of [...query.eq, ...query.in, ...query.order]) {
        expect(grants[query.table].has(column), `${query.table} filter ${column}`).toBe(true);
      }
    }
  });

  it("scopes every query to the session's user and the story, and never serves a memoized read", async () => {
    const queries = signIn({
      media_characters: [profile(MARA, "Mara"), profile(JONAH, "Jonah", { user_id: OTHER_USER })],
      media_jobs: [job(MARA, "succeeded", 1), job(JONAH, "queued", 2, { user_id: OTHER_USER })],
      media_assets: [asset(MARA, 2), asset(MARA, 3, { user_id: OTHER_USER })],
    });
    const media = await listStoryCharacterMedia(STORY);

    for (const query of queries) {
      expect(query.eq, query.table).toContainEqual(["user_id", USER]);
      expect(query.signal, query.table).toBe(true);
      expect(query.limit, query.table).not.toBeNull();
    }
    const characters = queries.find((query) => query.table === "media_characters");
    expect(characters?.eq).toContainEqual(["story_id", STORY]);
    expect(characters?.limit).toBe(MAX_STORY_PROFILES);
    const assets = queries.find((query) => query.table === "media_assets");
    expect(assets?.eq).toEqual(
      expect.arrayContaining([
        ["story_id", STORY],
        ["kind", "character_reference"],
        ["status", "ready"],
      ]),
    );
    for (const query of queries.filter((q) => q.table === "media_jobs")) {
      expect(query.eq).toContainEqual(["kind", "character_reference"]);
      expect(query.in).toContainEqual(["character_id", [MARA]]);
    }
    expect(media.map((entry) => entry.profile.id)).toEqual([MARA]);
    expect(media[0].references).toHaveLength(1);
  });

  it("maps each profile with its ready images (newest first), newest job and counted generations", async () => {
    signIn({
      media_characters: [
        profile(JONAH, "Jonah", { created_at: at(5), profile_revision: 1, appearance: "" }),
        profile(MARA, "Mara", { approved_asset_id: "00000000-0000-4000-8000-a00000000099", profile_revision: 7 }),
      ],
      media_jobs: [
        job(MARA, "succeeded", 1),
        job(MARA, "failed", 2),
        job(MARA, "succeeded", 3),
        job(MARA, "cancelled", 4),
        job(MARA, "running", 6),
        job(JONAH, "failed", 7),
        job(MARA, "queued", 8, { kind: "keyframe", character_id: null, shot_id: "s" }),
      ],
      media_assets: [
        asset(MARA, 1, { id: "00000000-0000-4000-8000-a00000000001" }),
        asset(MARA, 3, { id: "00000000-0000-4000-8000-a00000000003", mime: "image/png" }),
        asset(MARA, 4, { id: "00000000-0000-4000-8000-a00000000004", status: "deleted" }),
        asset(MARA, 5, { id: "00000000-0000-4000-8000-a00000000005", story_id: OTHER_STORY }),
      ],
    });
    const media = await listStoryCharacterMedia(STORY);

    // Oldest profile first.
    expect(media.map((entry) => entry.profile.displayName)).toEqual(["Mara", "Jonah"]);
    const [mara, jonah] = media;
    expect(mara.profile).toEqual({
      id: MARA,
      storyId: STORY,
      nameKey: "mara",
      displayName: "Mara",
      linkedStoryVersionId: null,
      appearance: "Mara looks like this",
      wardrobe: "",
      consistentTraits: "",
      approvedAssetId: "00000000-0000-4000-8000-a00000000099",
      profileRevision: 7,
      createdAt: at(0),
      updatedAt: at(0),
    });
    expect(mara.references.map((image) => image.id)).toEqual([
      "00000000-0000-4000-8000-a00000000003",
      "00000000-0000-4000-8000-a00000000001",
    ]);
    expect(mara.references[0]).toEqual({
      id: "00000000-0000-4000-8000-a00000000003",
      characterId: MARA,
      jobId: null,
      mime: "image/png",
      width: 768,
      height: 1376,
      createdAt: at(3),
    });
    // The running job is the newest; succeeded + running count, failed and cancelled don't.
    expect(mara.latestJob).toMatchObject({ characterId: MARA, status: "running", createdAt: at(6) });
    expect(mara.generationsUsed).toBe(3);
    expect(JSON.stringify(mara.latestJob)).not.toMatch(/secret prompt|gemini|request/);

    expect(jonah.references).toEqual([]);
    expect(jonah.latestJob).toMatchObject({ status: "failed", errorCode: "TIMEOUT", errorRetryable: true, creditsRefunded: true });
    expect(jonah.generationsUsed).toBe(0);
  });

  it("finds a character's newest failed job even when other characters' failures fill the scan", async () => {
    const floods = Array.from({ length: ENDED_JOBS_SCAN }, (_, index) => job(MARA, "failed", 30 + (index % 20)));
    const queries = signIn({
      media_characters: [profile(MARA, "Mara"), profile(JONAH, "Jonah")],
      media_jobs: [...floods, job(JONAH, "succeeded", 1), job(JONAH, "failed", 2)],
    });
    const media = await listStoryCharacterMedia(STORY);

    const jonah = media.find((entry) => entry.profile.id === JONAH);
    expect(jonah?.latestJob).toMatchObject({ status: "failed", createdAt: at(2) });
    expect(jonah?.generationsUsed).toBe(1);
    // One extra lookup, for the character the scan missed only.
    const lookups = queries.filter((query) => query.terminal === "maybeSingle");
    expect(lookups).toHaveLength(1);
    expect(lookups[0].eq).toEqual(expect.arrayContaining([["character_id", JONAH], ["user_id", USER]]));
    expect(lookups[0].signal).toBe(true);
  });

  it("makes no extra lookups when the scan of failed jobs wasn't cut short", async () => {
    const queries = signIn({
      media_characters: [profile(MARA, "Mara"), profile(JONAH, "Jonah")],
      media_jobs: [job(MARA, "failed", 1)],
    });
    await listStoryCharacterMedia(STORY);
    expect(queries.filter((query) => query.terminal === "maybeSingle")).toHaveLength(0);
    expect(queries).toHaveLength(4);
  });

  it.each(["media_characters", "media_assets", "media_jobs"])(
    "throws the generic database error when the %s read fails (logged, no details shown)",
    async (table) => {
      signIn(
        { media_characters: [profile(MARA, "Mara")], media_jobs: [], media_assets: [] },
        (query) => query.table === table,
      );
      const error = await listStoryCharacterMedia(STORY).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).message).toBe(ERROR_MESSAGES.DATABASE);
      expect(mocks.logger.error).toHaveBeenCalledWith(
        expect.stringMatching(/^media\.list_(characters|references|jobs)_failed$/),
        expect.objectContaining({ userId: USER, storyId: STORY }),
      );
    },
  );

  it("throws when a fallback lookup fails", async () => {
    const floods = Array.from({ length: ENDED_JOBS_SCAN }, (_, index) => job(MARA, "failed", 30 + (index % 20)));
    signIn(
      { media_characters: [profile(MARA, "Mara"), profile(JONAH, "Jonah")], media_jobs: floods },
      (query) => query.terminal === "maybeSingle",
    );
    await expect(listStoryCharacterMedia(STORY)).rejects.toBeInstanceOf(AppError);
  });
});
