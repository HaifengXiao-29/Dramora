import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/db/media.ts: the story page's RLS reads of character profiles,
 * reference images and reference jobs, and the episode page's reads of a
 * version's shots with their characters, keyframes, clips and jobs. Only
 * columns granted to `authenticated` are selected (a hidden column would
 * fail the query and must never reach the page), every query is scoped to
 * the session's user, bounded and never memoized, and the newest job /
 * generation count per character (and per shot and kind) are computed the
 * way the service counts them.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import {
  ENDED_JOBS_SCAN,
  MAX_STORY_PROFILES,
  PROJECT_MEDIA_CHARACTERS,
  PROJECT_MEDIA_LOCATIONS,
  PROJECT_MEDIA_JOB_SCAN,
  PROJECT_MEDIA_SHOTS,
  PROJECT_MEDIA_STORIES,
  PROJECT_MEDIA_STORY_SCAN,
  SHOT_ENDED_JOBS_SCAN,
  hasActiveMediaJob,
  listProjectMedia,
  listStoryCharacterMedia,
  listShotLocations,
  listStoryLocationMedia,
  listVersionShots,
} from "@/lib/db/media";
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
  /** select(columns, { count: "exact", head: true }): a count, no rows. */
  head: boolean;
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
  media_shots: [],
  media_shot_characters: [],
  media_locations: [],
  media_location_scenes: [],
};

/**
 * The migrations that grant columns to authenticated: media (the shots' revision came with video, P1.3), and the
 * stories and episodes the project overview reads (P1.4).
 */
const GRANTING_MIGRATIONS = [
  "supabase/migrations/20261010134700_media.sql",
  "supabase/migrations/20261011120806_media_video.sql",
  // The locations (R-15 phase 2) and their reference images' columns (phase 3).
  "supabase/migrations/20261018220708_media_locations.sql",
  "supabase/migrations/20261102020757_media_location_references.sql",
  // A shot's location (phase 4).
  "supabase/migrations/20261102023722_media_shot_locations.sql",
  "supabase/migrations/20261006120000_stories.sql",
  "supabase/migrations/20261007120000_episodes.sql",
];

/** The columns granted to authenticated per table, read from the migrations themselves. */
function grantedColumns(): Record<string, Set<string>> {
  const grants: Record<string, Set<string>> = {};
  for (const file of GRANTING_MIGRATIONS) {
    const sql = readFileSync(file, "utf8");
    for (const match of sql.matchAll(/grant select \(([^)]*)\)\s+on public\.(\w+)\s+to authenticated;/g)) {
      const columns = grants[match[2]] ?? new Set<string>();
      for (const column of match[1].split(",")) columns.add(column.trim());
      grants[match[2]] = columns;
    }
  }
  return grants;
}

/** Every query only selects (and filters on) columns granted to authenticated, never "*" or a hidden one. */
function expectGrantedOnly(queries: Query[]) {
  const grants = grantedColumns();
  for (const query of queries) {
    expect(grants[query.table], `${query.table} has column grants`).toBeDefined();
    const columns = query.columns.split(",").map((column) => column.trim());
    expect(columns, query.table).not.toContain("*");
    for (const column of columns) {
      expect(grants[query.table].has(column), `${query.table}.${column} is granted`).toBe(true);
      expect(HIDDEN[query.table] ?? [], `${query.table}.${column}`).not.toContain(column);
    }
    for (const [column] of [...query.eq, ...query.in, ...query.order]) {
      expect(grants[query.table].has(column), `${query.table} filter ${column}`).toBe(true);
    }
  }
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
    if (fail(query)) return { data: null, count: null, error: { code: "42501", message: "permission denied for column secret_path" } };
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
    if (query.head) return { data: null, count: rows.length, error: null };
    if (query.limit !== null) rows = rows.slice(0, query.limit);
    const columns = query.columns.split(",").map((column) => column.trim());
    const picked = rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
    return query.terminal === "maybeSingle" ? { data: picked[0] ?? null, error: null } : { data: picked, error: null };
  };

  const from = (table: string) => {
    const query: Query = { table, columns: "", eq: [], in: [], order: [], limit: null, signal: false, terminal: "await", head: false };
    const builder = {
      select(columns: string, options?: { count?: string; head?: boolean }) {
        query.columns = columns;
        query.head = options?.head === true && options.count === "exact";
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

describe("listStoryLocationMedia (R-15 phase 3)", () => {
  const HALL = "00000000-0000-4000-8000-0000000002a1";
  const OFFICE = "00000000-0000-4000-8000-0000000002a2";
  const location = (id: string, extra: Row = {}): Row => ({ id, user_id: USER, story_id: STORY, approved_asset_id: null, ...extra });
  const locationJob = (locationId: string, status: string, minute: number, extra: Row = {}) =>
    job("", status, minute, { kind: "location_reference", character_id: null, location_id: locationId, ...extra });
  const locationAsset = (locationId: string, minute: number, extra: Row = {}) =>
    asset("", minute, { kind: "location_reference", character_id: null, location_id: locationId, ...extra });

  it("returns nothing for an invalid story id without a query, and stops after the locations when there are none", async () => {
    expect((await listStoryLocationMedia("not-a-uuid")).size).toBe(0);
    expect(mocks.requireUser).not.toHaveBeenCalled();
    const queries = signIn({ media_locations: [location(HALL, { story_id: OTHER_STORY })] });
    expect((await listStoryLocationMedia(STORY)).size).toBe(0);
    expect(queries.map((query) => query.table)).toEqual(["media_locations"]);
  });

  it("reads granted columns only, scoped to the user and the story, and counts like the server", async () => {
    const approved = locationAsset(HALL, 3);
    const queries = signIn({
      media_locations: [location(HALL, { approved_asset_id: approved.id }), location(OFFICE), location("00000000-0000-4000-8000-0000000002a3", { user_id: OTHER_USER })],
      media_assets: [approved, locationAsset(HALL, 4, { status: "deleted" }), locationAsset(OFFICE, 2, { user_id: OTHER_USER })],
      media_jobs: [locationJob(HALL, "completed", 2, { id: approved.job_id ?? undefined }), locationJob(HALL, "queued", 5), locationJob(OFFICE, "failed", 1)],
    });
    const media = await listStoryLocationMedia(STORY);
    expectGrantedOnly(queries);
    for (const query of queries) {
      expect(query.eq, query.table).toContainEqual(["user_id", USER]);
      expect(query.signal, query.table).toBe(true);
      expect(query.limit, query.table).not.toBeNull();
    }
    expect([...media.keys()].sort()).toEqual([HALL, OFFICE]);
    const hall = media.get(HALL)!;
    expect(hall.approvedAssetId).toBe(approved.id);
    expect(hall.references.map((image) => image.id)).toEqual([approved.id]);
    expect(hall.latestJob?.status).toBe("queued");
    // The queued job counts; the completed one only through its ready file (none here: the seeded asset has no job).
    expect(hall.generationsUsed).toBe(1);
    const office = media.get(OFFICE)!;
    expect(office).toMatchObject({ approvedAssetId: null, references: [], generationsUsed: 0 });
    expect(office.latestJob?.status).toBe("failed");
  });
});

describe("listShotLocations (R-15 phase 4)", () => {
  const HALL = "00000000-0000-4000-8000-0000000002b1";
  it("reads the story's locations and the version's scene mappings, granted columns only, scoped to the user", async () => {
    expect(await listShotLocations("nope", VERSION)).toEqual({ locations: [], sceneLocations: {} });
    expect(mocks.requireUser).not.toHaveBeenCalled();
    const queries = signIn({
      media_locations: [
        { id: HALL, user_id: USER, story_id: STORY, name: "Hall", approved_asset_id: "00000000-0000-4000-8000-a00000000001", created_at: at(0) },
        { id: "00000000-0000-4000-8000-0000000002b2", user_id: OTHER_USER, story_id: STORY, name: "Theirs", approved_asset_id: null, created_at: at(0) },
      ],
      media_location_scenes: [
        { user_id: USER, story_id: STORY, episode_version_id: VERSION, scene_number: 1, location_id: HALL },
        { user_id: USER, story_id: STORY, episode_version_id: VERSION, scene_number: 2, location_id: null },
        { user_id: USER, story_id: STORY, episode_version_id: OTHER_VERSION, scene_number: 3, location_id: HALL },
      ],
    });
    expect(await listShotLocations(STORY, VERSION)).toEqual({
      locations: [{ id: HALL, name: "Hall", hasReference: true }],
      sceneLocations: { 1: HALL, 2: null },
    });
    expectGrantedOnly(queries);
    for (const query of queries) {
      expect(query.eq, query.table).toContainEqual(["user_id", USER]);
      expect(query.limit, query.table).not.toBeNull();
      expect(query.signal, query.table).toBe(true);
    }
  });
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
      media_jobs: [job(MARA, "completed", 1), job(JONAH, "queued", 2, { user_id: OTHER_USER })],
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
    const first = job(MARA, "completed", 1);
    const third = job(MARA, "completed", 3);
    const cancelled = job(MARA, "cancelled", 4);
    // Completed, but retention deleted its file: no longer counted (P1.4 review).
    const expired = job(MARA, "completed", 0);
    signIn({
      media_characters: [
        profile(JONAH, "Jonah", { created_at: at(5), profile_revision: 1, appearance: "" }),
        profile(MARA, "Mara", { approved_asset_id: "00000000-0000-4000-8000-a00000000099", profile_revision: 7 }),
      ],
      media_jobs: [
        first,
        job(MARA, "failed", 2),
        third,
        cancelled,
        job(MARA, "running", 6),
        job(JONAH, "failed", 7),
        job(MARA, "queued", 8, { kind: "keyframe", character_id: null, shot_id: "s" }),
        expired,
      ],
      media_assets: [
        asset(MARA, 1, { id: "00000000-0000-4000-8000-a00000000001", job_id: first.id }),
        asset(MARA, 3, { id: "00000000-0000-4000-8000-a00000000003", mime: "image/png", job_id: third.id }),
        asset(MARA, 4, { id: "00000000-0000-4000-8000-a00000000004", status: "deleted", job_id: cancelled.id }),
        asset(MARA, 5, { id: "00000000-0000-4000-8000-a00000000005", story_id: OTHER_STORY }),
        asset(MARA, 0, { id: "00000000-0000-4000-8000-a00000000000", status: "deleted", job_id: expired.id }),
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
      jobId: third.id,
      mime: "image/png",
      width: 768,
      height: 1376,
      createdAt: at(3),
    });
    // The running job is the newest; running and completed with a ready file count — failed, cancelled and a
    // completed job whose file was deleted don't.
    expect(mara.latestJob).toMatchObject({ characterId: MARA, status: "running", createdAt: at(6) });
    expect(mara.generationsUsed).toBe(3);
    expect(JSON.stringify(mara.latestJob)).not.toMatch(/secret prompt|gemini|request/);

    expect(jonah.references).toEqual([]);
    expect(jonah.latestJob).toMatchObject({ status: "failed", errorCode: "TIMEOUT", errorRetryable: true, creditsRefunded: true });
    expect(jonah.generationsUsed).toBe(0);
  });

  it("finds a character's newest failed job even when other characters' failures fill the scan", async () => {
    const floods = Array.from({ length: ENDED_JOBS_SCAN }, (_, index) => job(MARA, "failed", 30 + (index % 20)));
    const completed = job(JONAH, "completed", 1);
    const queries = signIn({
      media_characters: [profile(MARA, "Mara"), profile(JONAH, "Jonah")],
      media_jobs: [...floods, completed, job(JONAH, "failed", 2)],
      media_assets: [asset(JONAH, 1, { job_id: completed.id })],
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

// ---------------------------------------------------------------- shots (P1.3)

const VERSION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_VERSION = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOT_A = "00000000-0000-4000-8000-0000000005a1";
const SHOT_B = "00000000-0000-4000-8000-0000000005b2";
const SHOT_C = "00000000-0000-4000-8000-0000000005c3";

function shot(id: string, scene: number, position: number, extra: Row = {}): Row {
  return {
    id,
    user_id: USER,
    story_id: STORY,
    episode_id: "00000000-0000-4000-8000-0000000000e1",
    episode_version_id: VERSION,
    scene_number: scene,
    position,
    prompt: `Shot ${id} prompt`,
    duration_seconds: 5,
    audio_mode: "native",
    aspect: "9:16",
    resolution: "720p",
    keyframe_asset_id: null,
    selected_take_asset_id: null,
    revision: 1,
    created_at: at(0),
    updated_at: at(0),
    ...extra,
  };
}

function shotJob(shotId: string, kind: "keyframe" | "video_clip", status: string, minute: number, extra: Row = {}): Row {
  return job("", status, minute, { kind, character_id: null, shot_id: shotId, provider: kind === "keyframe" ? "gemini" : "kling", ...extra });
}

function shotAsset(shotId: string, kind: "keyframe" | "video_clip", minute: number, extra: Row = {}): Row {
  const clip = kind === "video_clip";
  return asset("", minute, {
    kind,
    character_id: null,
    shot_id: shotId,
    mime: clip ? "video/mp4" : "image/jpeg",
    width: clip ? 720 : 768,
    height: clip ? 1280 : 1376,
    duration_ms: clip ? 5_000 : null,
    has_audio: clip ? true : null,
    video_codec: clip ? "avc1" : null,
    byte_size: clip ? 4_000_000 : 300_000,
    ...extra,
  });
}

describe("listVersionShots", () => {
  it("returns nothing for an invalid version id, without a query", async () => {
    expect(await listVersionShots("not-a-uuid")).toEqual([]);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("stops after the shots when the version has none", async () => {
    const queries = signIn({ media_shots: [shot(SHOT_A, 1, 0, { episode_version_id: OTHER_VERSION })] });
    expect(await listVersionShots(VERSION)).toEqual([]);
    expect(queries.map((query) => query.table)).toEqual(["media_shots"]);
  });

  it("selects only columns granted to authenticated — never storage paths, checksums, providers, costs, inputs or task ids", async () => {
    const queries = signIn({
      media_shots: [shot(SHOT_A, 1, 0)],
      media_shot_characters: [{ shot_id: SHOT_A, character_id: MARA, user_id: USER }],
      media_jobs: [shotJob(SHOT_A, "keyframe", "failed", 1), shotJob(SHOT_A, "video_clip", "completed", 2)],
      media_assets: [shotAsset(SHOT_A, "keyframe", 1), shotAsset(SHOT_A, "video_clip", 2)],
    });
    const media = await listVersionShots(VERSION);

    expect(new Set(queries.map((query) => query.table))).toEqual(
      new Set(["media_shots", "media_shot_characters", "media_jobs", "media_assets"]),
    );
    expectGrantedOnly(queries);
    // The shot's revision (granted with P1.3's migration) is read: the page sends it back.
    expect(queries.find((query) => query.table === "media_shots")?.columns).toContain("revision");
    expect(JSON.stringify(media)).not.toMatch(/secret|u\/s\/|kling|gemini|11111111-1111/);
  });

  it("scopes and bounds every query to the session's user and the version's shots, and never serves a memoized read", async () => {
    const queries = signIn({
      media_shots: [shot(SHOT_A, 1, 0), shot(SHOT_B, 1, 1, { user_id: OTHER_USER })],
      media_shot_characters: [],
      media_jobs: [shotJob(SHOT_A, "keyframe", "queued", 1)],
      media_assets: [],
    });
    const media = await listVersionShots(VERSION);

    for (const query of queries) {
      expect(query.eq, query.table).toContainEqual(["user_id", USER]);
      expect(query.signal, query.table).toBe(true);
      expect(query.limit, query.table).not.toBeNull();
      expect(query.limit, query.table).toBeLessThanOrEqual(1000);
    }
    const shots = queries.find((query) => query.table === "media_shots");
    expect(shots?.eq).toContainEqual(["episode_version_id", VERSION]);
    expect(shots?.limit).toBe(60);
    const assets = queries.find((query) => query.table === "media_assets");
    expect(assets?.eq).toContainEqual(["status", "ready"]);
    expect(assets?.in).toEqual(expect.arrayContaining([["kind", ["keyframe", "video_clip"]], ["shot_id", [SHOT_A]]]));
    for (const query of queries.filter((q) => q.table === "media_jobs")) {
      expect(query.in).toEqual(expect.arrayContaining([["kind", ["keyframe", "video_clip"]], ["shot_id", [SHOT_A]]]));
    }
    expect(queries.find((query) => query.table === "media_shot_characters")?.in).toContainEqual(["shot_id", [SHOT_A]]);
    expect(media.map((entry) => entry.shot.id)).toEqual([SHOT_A]);
  });

  it("maps each shot with its characters, keyframes, takes, newest job per kind and counted generations", async () => {
    const keyframe1 = shotJob(SHOT_B, "keyframe", "completed", 1);
    const keyframe3 = shotJob(SHOT_B, "keyframe", "completed", 3);
    const clip4 = shotJob(SHOT_B, "video_clip", "completed", 4);
    // Completed, but retention deleted its file: no longer counted (P1.4 review).
    const expiredClip = shotJob(SHOT_B, "video_clip", "completed", 0);
    signIn({
      media_shots: [
        shot(SHOT_C, 2, 0),
        shot(SHOT_B, 1, 1, { revision: 3, audio_mode: "off", duration_seconds: 8, keyframe_asset_id: "00000000-0000-4000-8000-a00000000k01" }),
        shot(SHOT_A, 1, 0),
      ],
      media_shot_characters: [
        { shot_id: SHOT_B, character_id: JONAH, user_id: USER },
        { shot_id: SHOT_B, character_id: MARA, user_id: USER },
      ],
      media_jobs: [
        keyframe1,
        shotJob(SHOT_B, "keyframe", "failed", 2),
        keyframe3,
        clip4,
        shotJob(SHOT_B, "video_clip", "provider_processing", 6, { submitted_at: at(6) }),
        shotJob(SHOT_C, "keyframe", "cancelled", 5),
        job(MARA, "running", 7),
        expiredClip,
      ],
      media_assets: [
        shotAsset(SHOT_B, "keyframe", 1, { id: "00000000-0000-4000-8000-a00000000k01", job_id: keyframe1.id }),
        shotAsset(SHOT_B, "keyframe", 3, { id: "00000000-0000-4000-8000-a00000000k03", mime: "image/png", job_id: keyframe3.id }),
        shotAsset(SHOT_B, "keyframe", 4, { id: "00000000-0000-4000-8000-a00000000k04", status: "deleted" }),
        shotAsset(SHOT_B, "video_clip", 4, { id: "00000000-0000-4000-8000-a00000000v04", has_audio: false, job_id: clip4.id }),
        shotAsset(SHOT_B, "video_clip", 0, { id: "00000000-0000-4000-8000-a00000000v00", status: "deleted", job_id: expiredClip.id }),
        shotAsset(SHOT_B, "video_clip", 5, { id: "00000000-0000-4000-8000-a00000000v05", mime: "image/png" }),
        shotAsset(SHOT_B, "keyframe", 6, { id: "00000000-0000-4000-8000-a00000000k06", mime: "video/mp4" }),
        asset(MARA, 2),
      ],
    });
    const media = await listVersionShots(VERSION);

    // By scene, then position.
    expect(media.map((entry) => entry.shot.id)).toEqual([SHOT_A, SHOT_B, SHOT_C]);
    const [a, b, c] = media;
    expect(b.shot).toEqual({
      id: SHOT_B,
      storyId: STORY,
      episodeId: "00000000-0000-4000-8000-0000000000e1",
      episodeVersionId: VERSION,
      sceneNumber: 1,
      position: 1,
      prompt: `Shot ${SHOT_B} prompt`,
      durationSeconds: 8,
      audioMode: "off",
      keyframeAssetId: "00000000-0000-4000-8000-a00000000k01",
      selectedTakeAssetId: null,
      revision: 3,
      createdAt: at(0),
      updatedAt: at(0),
    });
    expect(b.characterIds).toEqual([MARA, JONAH].sort());
    // Ready files only, of the right type for their kind, newest first.
    expect(b.keyframes.map((image) => image.id)).toEqual([
      "00000000-0000-4000-8000-a00000000k03",
      "00000000-0000-4000-8000-a00000000k01",
    ]);
    expect(b.keyframes[0]).toEqual({
      id: "00000000-0000-4000-8000-a00000000k03",
      shotId: SHOT_B,
      jobId: keyframe3.id,
      mime: "image/png",
      width: 768,
      height: 1376,
      createdAt: at(3),
    });
    expect(b.takes).toEqual([
      {
        id: "00000000-0000-4000-8000-a00000000v04",
        shotId: SHOT_B,
        jobId: clip4.id,
        mime: "video/mp4",
        width: 720,
        height: 1280,
        durationMs: 5_000,
        hasAudio: false,
        byteSize: 4_000_000,
        createdAt: at(4),
      },
    ]);
    expect(b.keyframeJob).toMatchObject({ kind: "keyframe", status: "completed", createdAt: at(3), shotId: SHOT_B });
    expect(b.clipJob).toMatchObject({ kind: "video_clip", status: "provider_processing", submittedAt: at(6) });
    // Active jobs and completed ones with a ready file count; failed, cancelled and a completed job whose file was
    // deleted don't.
    expect(b.keyframesUsed).toBe(2);
    expect(b.clipsUsed).toBe(2);
    expect(b.hasJobs).toBe(true);
    expect(JSON.stringify(b.clipJob)).not.toMatch(/secret prompt|kling|request/);

    expect(a).toMatchObject({ characterIds: [], keyframes: [], takes: [], keyframeJob: null, clipJob: null, keyframesUsed: 0, clipsUsed: 0, hasJobs: false });
    // A shot whose only job was cancelled has jobs (it can't be removed) but counts none.
    expect(c).toMatchObject({ keyframeJob: { status: "cancelled" }, clipJob: null, keyframesUsed: 0, hasJobs: true });
  });

  it("finds a shot's newest failed job even when other shots' failures fill the scan, looking up only what it missed", async () => {
    const floods = Array.from({ length: SHOT_ENDED_JOBS_SCAN }, (_, index) => shotJob(SHOT_A, "keyframe", "failed", 30 + (index % 20)));
    const keyframe = shotJob(SHOT_B, "keyframe", "completed", 1);
    const clip = shotJob(SHOT_B, "video_clip", "completed", 1);
    const queries = signIn({
      media_shots: [shot(SHOT_A, 1, 0), shot(SHOT_B, 1, 1), shot(SHOT_C, 2, 0)],
      media_shot_characters: [],
      media_jobs: [...floods, keyframe, clip, shotJob(SHOT_B, "video_clip", "failed", 2), shotJob(SHOT_C, "keyframe", "queued", 3)],
      media_assets: [shotAsset(SHOT_B, "keyframe", 1, { job_id: keyframe.id }), shotAsset(SHOT_B, "video_clip", 1, { job_id: clip.id })],
    });
    const media = await listVersionShots(VERSION);

    const b = media.find((entry) => entry.shot.id === SHOT_B);
    expect(b?.clipJob).toMatchObject({ status: "failed", createdAt: at(2) });
    expect(b?.clipsUsed).toBe(1);
    const lookups = queries.filter((query) => query.terminal === "maybeSingle");
    const pairs = lookups.map((query) => `${query.eq.find(([column]) => column === "shot_id")?.[1]}|${query.eq.find(([column]) => column === "kind")?.[1]}`);
    // Not A's keyframes (in the scan) nor C's keyframe (active: always the newest of its kind).
    expect(pairs.sort()).toEqual([`${SHOT_A}|video_clip`, `${SHOT_B}|keyframe`, `${SHOT_B}|video_clip`, `${SHOT_C}|video_clip`].sort());
    for (const lookup of lookups) {
      expect(lookup.eq).toContainEqual(["user_id", USER]);
      expect(lookup.in).toContainEqual(["status", ["failed", "cancelled"]]);
      expect(lookup.limit).toBe(1);
      expect(lookup.signal).toBe(true);
    }
    expectGrantedOnly(queries);
  });

  it("makes no extra lookups when the scan of failed jobs wasn't cut short", async () => {
    const queries = signIn({
      media_shots: [shot(SHOT_A, 1, 0), shot(SHOT_B, 1, 1)],
      media_shot_characters: [],
      media_jobs: [shotJob(SHOT_A, "keyframe", "failed", 1)],
      media_assets: [],
    });
    await listVersionShots(VERSION);
    expect(queries.filter((query) => query.terminal === "maybeSingle")).toHaveLength(0);
    expect(queries).toHaveLength(5);
  });

  it.each(["media_shots", "media_shot_characters", "media_assets", "media_jobs"])(
    "throws the generic database error when the %s read fails (logged, no details shown)",
    async (table) => {
      signIn(
        { media_shots: [shot(SHOT_A, 1, 0)], media_shot_characters: [], media_jobs: [], media_assets: [] },
        (query) => query.table === table,
      );
      const error = await listVersionShots(VERSION).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).message).toBe(ERROR_MESSAGES.DATABASE);
      expect(mocks.logger.error).toHaveBeenCalledWith(
        expect.stringMatching(/^media\.list_shot(s|_characters|_assets|_jobs)_failed$/),
        expect.objectContaining({ userId: USER, episodeVersionId: VERSION }),
      );
    },
  );

  it("throws when a fallback lookup fails", async () => {
    const floods = Array.from({ length: SHOT_ENDED_JOBS_SCAN }, (_, index) => shotJob(SHOT_A, "keyframe", "failed", 30 + (index % 20)));
    signIn(
      { media_shots: [shot(SHOT_A, 1, 0)], media_shot_characters: [], media_jobs: floods, media_assets: [] },
      (query) => query.terminal === "maybeSingle",
    );
    await expect(listVersionShots(VERSION)).rejects.toBeInstanceOf(AppError);
  });
});

describe("hasActiveMediaJob", () => {
  it("is true only for a job of the user's that the worker still works on (never a claim, a finished job or another user's)", async () => {
    const queries = signIn({ media_jobs: [job(MARA, "claimed", 1), job(MARA, "completed", 2), job(MARA, "queued", 3, { user_id: OTHER_USER })] });
    expect(await hasActiveMediaJob()).toBe(false);
    const [query] = queries;
    expect(query.table).toBe("media_jobs");
    expect(query.eq).toContainEqual(["user_id", USER]);
    expect(query.in).toContainEqual(["status", ["queued", "running", "provider_processing", "reconciling"]]);
    expect(query.limit).toBe(1);
    expect(query.signal).toBe(true);
    expectGrantedOnly(queries);

    for (const status of ["queued", "running", "provider_processing", "reconciling"]) {
      signIn({ media_jobs: [shotJob(SHOT_A, "video_clip", status, 1)] });
      expect(await hasActiveMediaJob(), status).toBe(true);
    }
  });

  it("throws the generic database error when the read fails", async () => {
    signIn({ media_jobs: [] }, () => true);
    await expect(hasActiveMediaJob()).rejects.toBeInstanceOf(AppError);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.active_jobs_failed", expect.objectContaining({ userId: USER }));
  });
});

// ---------------------------------------------------------------- project overview (P1.4)

const PROJECT = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER_PROJECT = "2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const STORY_2 = "7c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
/** A story of another project of the user's, with media of its own. */
const ELSEWHERE_STORY = "8c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const ELSEWHERE_CHARACTER = "00000000-0000-4000-8000-0000000000cf";
const EPISODE_1 = "00000000-0000-4000-8000-0000000000e1";
const EPISODE_2 = "00000000-0000-4000-8000-0000000000e2";

function storyRow(id: string, minute: number, extra: Row = {}): Row {
  return {
    id,
    user_id: USER,
    project_id: PROJECT,
    title: `Story ${id.slice(0, 4)}`,
    premise: "secret premise",
    request_id: "11111111-1111-4111-8111-111111111111",
    created_at: at(minute),
    ...extra,
  };
}

function episodeRow(id: string, storyId: string, number: number, currentVersionId: string | null): Row {
  return { id, user_id: USER, story_id: storyId, episode_number: number, current_version_id: currentVersionId };
}

function versionRow(id: string, episodeId: string, number: number): Row {
  return { id, user_id: USER, episode_id: episodeId, version_number: number, kind: "episode", content: { secret: true }, script_text: "secret script" };
}

/** Tables of a project with two stories with media (newest first: STORY_2, STORY) and one without. */
function projectTables(): Record<string, Row[]> {
  const approved = asset(MARA, 3, { id: "00000000-0000-4000-8000-a000000000a1" });
  const keyframe = shotAsset(SHOT_A, "keyframe", 4, { id: "00000000-0000-4000-8000-a000000000b1" });
  const take = shotAsset(SHOT_A, "video_clip", 6, { id: "00000000-0000-4000-8000-a000000000c1", duration_ms: 5_040 });
  return {
    stories: [
      storyRow(STORY, 0),
      storyRow(STORY_2, 5, { title: "The Second Story" }),
      storyRow(OTHER_STORY, 9, { title: "No media here" }),
      storyRow(ELSEWHERE_STORY, 9, { project_id: OTHER_PROJECT }),
    ],
    media_characters: [
      profile(MARA, "Mara", { approved_asset_id: approved.id }),
      profile(JONAH, "Jonah", { created_at: at(1) }),
      profile("00000000-0000-4000-8000-0000000000c9", "Wynn", { story_id: STORY_2 }),
      profile(ELSEWHERE_CHARACTER, "Elsewhere", { story_id: ELSEWHERE_STORY }),
    ],
    media_shots: [
      shot(SHOT_B, 2, 0, { created_at: at(1), episode_id: EPISODE_1, keyframe_asset_id: null }),
      shot(SHOT_A, 1, 0, { episode_id: EPISODE_1, keyframe_asset_id: keyframe.id, selected_take_asset_id: take.id }),
      shot(SHOT_C, 1, 0, { episode_id: EPISODE_2, episode_version_id: OTHER_VERSION }),
    ],
    episodes: [episodeRow(EPISODE_1, STORY, 1, VERSION), episodeRow(EPISODE_2, STORY, 2, "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d")],
    episode_versions: [versionRow(VERSION, EPISODE_1, 3), versionRow(OTHER_VERSION, EPISODE_2, 1)],
    media_assets: [
      approved,
      asset(MARA, 2),
      asset(JONAH, 2, { status: "deleted" }),
      keyframe,
      take,
      shotAsset(SHOT_A, "video_clip", 5),
      shotAsset(SHOT_B, "keyframe", 5),
    ],
    media_jobs: [
      job(MARA, "completed", 2),
      job(MARA, "failed", 1),
      job(JONAH, "queued", 7),
      job(JONAH, "failed", 3, { credits_refunded: false }),
      shotJob(SHOT_A, "keyframe", "completed", 4),
      shotJob(SHOT_A, "video_clip", "failed", 8, { error_code: "PROVIDER_FAILED", error_retryable: false }),
      shotJob(SHOT_A, "video_clip", "completed", 6),
      shotJob(SHOT_B, "keyframe", "running", 9),
      shotJob(SHOT_C, "video_clip", "cancelled", 2),
      // Another project's: never counted here.
      job(ELSEWHERE_CHARACTER, "failed", 1),
      job(ELSEWHERE_CHARACTER, "queued", 2),
    ],
  };
}

describe("listProjectMedia", () => {
  it("returns an empty overview for an invalid project id, without a query", async () => {
    const overview = await listProjectMedia("not-a-uuid");
    expect(overview.stories).toEqual([]);
    expect(overview.limited).toEqual({ stories: false, characters: false, locations: false, shots: false, details: false });
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("stops after the stories when the project has none", async () => {
    const queries = signIn({ stories: [storyRow(STORY, 0, { project_id: OTHER_PROJECT })] });
    expect((await listProjectMedia(PROJECT)).stories).toEqual([]);
    expect(queries.map((query) => query.table)).toEqual(["stories"]);
  });

  it("stops after the profiles, shots and location images when none of the project's stories has media", async () => {
    const queries = signIn({ stories: [storyRow(STORY, 0)], media_characters: [profile(MARA, "Mara", { story_id: OTHER_STORY })], media_shots: [] });
    const overview = await listProjectMedia(PROJECT);
    expect(overview.stories).toEqual([]);
    expect(overview.totals.characters).toBe(0);
    // The location reads (R-15 phase 3): their images in these stories and the user's location jobs; no location found → no read of them.
    expect(queries.map((query) => query.table)).toEqual(["stories", "media_characters", "media_shots", "media_assets", "media_jobs", "media_jobs"]);
  });

  it("selects only columns granted to authenticated — never storage paths, checksums, providers, costs, inputs, task ids or scripts", async () => {
    const queries = signIn(projectTables());
    const overview = await listProjectMedia(PROJECT);

    expect(new Set(queries.map((query) => query.table))).toEqual(
      new Set(["stories", "media_characters", "media_shots", "media_assets", "media_jobs", "episodes", "episode_versions"]),
    );
    expectGrantedOnly(queries);
    for (const query of queries) {
      expect(query.columns, query.table).not.toMatch(/\b(content|script_text|premise|brief|request_id|input)\b/);
    }
    expect(JSON.stringify(overview)).not.toMatch(/secret|u\/s\/|kling|gemini|11111111-1111/);
  });

  it("scopes every query to the session's user and the project's stories, bounds it and never serves a memoized read", async () => {
    const queries = signIn(projectTables());
    await listProjectMedia(PROJECT);

    for (const query of queries) {
      expect(query.eq, query.table).toContainEqual(["user_id", USER]);
      expect(query.signal, query.table).toBe(true);
      // A count reads no rows; every row read is bounded.
      if (!query.head) expect(query.limit, query.table).not.toBeNull();
      expect(query.limit ?? 0, query.table).toBeLessThanOrEqual(1000);
      // In-lists stay short (request URLs).
      for (const [, values] of query.in) expect(values.length, query.table).toBeLessThanOrEqual(100);
    }
    const stories = queries.find((query) => query.table === "stories");
    expect(stories?.eq).toContainEqual(["project_id", PROJECT]);
    expect(stories?.limit).toBe(PROJECT_MEDIA_STORY_SCAN + 1);
    expect(stories?.order[0]).toEqual(["created_at", false]);
    const scanned = [OTHER_STORY, STORY_2, STORY];
    for (const table of ["media_characters", "media_shots"]) {
      const query = queries.find((candidate) => candidate.table === table);
      expect(query?.in, table).toContainEqual(["story_id", scanned]);
    }
    expect(queries.find((query) => query.table === "media_characters")?.limit).toBe(PROJECT_MEDIA_CHARACTERS + 1);
    expect(queries.find((query) => query.table === "media_shots")?.limit).toBe(PROJECT_MEDIA_SHOTS + 1);
    const characterIds = [MARA, JONAH, "00000000-0000-4000-8000-0000000000c9"];
    const shotIds = [SHOT_A, SHOT_B, SHOT_C];
    // The location reads (R-15 phase 3; no location here): images by the scanned stories, jobs by the user and kind, bounded.
    const ofLocations = (query: Query) => query.eq.some(([column, value]) => column === "kind" && value === "location_reference");
    for (const query of queries.filter(ofLocations)) {
      if (query.table === "media_assets") expect(query.in, "location images").toContainEqual(["story_id", scanned]);
      expect(query.limit, query.table).not.toBeNull();
    }
    for (const query of queries.filter((candidate) => (candidate.table === "media_jobs" || candidate.table === "media_assets") && !ofLocations(candidate))) {
      const subject = query.in.find(([column]) => column === "character_id" || column === "shot_id");
      expect(subject, query.table).toBeDefined();
      expect([...(subject?.[1] ?? [])].sort(), query.table).toEqual([...(subject?.[0] === "character_id" ? characterIds : shotIds)].sort());
    }
    for (const query of queries.filter((candidate) => candidate.table === "media_assets")) {
      expect(query.eq, "assets").toContainEqual(["status", "ready"]);
    }
    expect(queries.find((query) => query.table === "episodes")?.in).toContainEqual(["id", [EPISODE_1, EPISODE_2]]);
    expect(queries.find((query) => query.table === "episode_versions")?.in).toContainEqual(["id", [VERSION, OTHER_VERSION]]);
    // Only the overview's own characters' and shots' jobs are counted.
    const counts = queries.filter((query) => query.head);
    expect(counts).toHaveLength(4);
    for (const query of counts) expect(query.table).toBe("media_jobs");
  });

  it("lists the stories with media newest first, with characters and shots grouped by episode and pinned version", async () => {
    signIn(projectTables());
    const overview = await listProjectMedia(PROJECT);

    // The story without media isn't listed; another project's never is (not even its media).
    expect(overview.stories.map((story) => [story.id, story.title])).toEqual([
      [STORY_2, "The Second Story"],
      [STORY, `Story ${STORY.slice(0, 4)}`],
    ]);
    const [second, first] = overview.stories;
    expect(second.characters.map((character) => character.displayName)).toEqual(["Wynn"]);
    expect(second.shotGroups).toEqual([]);

    // Characters oldest first: the approved reference (a ready image of its own), candidates, newest job.
    const [mara, jonah] = first.characters;
    expect(mara).toMatchObject({ id: MARA, displayName: "Mara", referenceCount: 2 });
    expect(mara.approvedReference?.id).toBe("00000000-0000-4000-8000-a000000000a1");
    expect(mara.latestJob?.status).toBe("completed");
    // A deleted image is no candidate; the active job is the newest.
    expect(jonah).toMatchObject({ id: JONAH, approvedReference: null, referenceCount: 0 });
    expect(jonah.latestJob?.status).toBe("queued");

    // Shots by episode then version, each group's shots by scene then position.
    expect(first.shotGroups.map((group) => [group.episodeNumber, group.versionNumber, group.current])).toEqual([
      [1, 3, true],
      [2, 1, false],
    ]);
    const [episodeOne, episodeTwo] = first.shotGroups;
    expect(episodeOne.episodeVersionId).toBe(VERSION);
    expect(episodeOne.shots.map((entry) => entry.shot.id)).toEqual([SHOT_A, SHOT_B]);
    const [a, b] = episodeOne.shots;
    expect(a.approvedKeyframe?.id).toBe("00000000-0000-4000-8000-a000000000b1");
    expect(a.selectedTake).toMatchObject({ id: "00000000-0000-4000-8000-a000000000c1", durationMs: 5_040, mime: "video/mp4" });
    expect(a.takeCount).toBe(2);
    expect(a.keyframeJob?.status).toBe("completed");
    // The newest clip job (failed after a success), with its refund state.
    expect(a.clipJob).toMatchObject({ status: "failed", errorCode: "PROVIDER_FAILED", creditsRefunded: true });
    expect(b).toMatchObject({ approvedKeyframe: null, selectedTake: null, takeCount: 0, clipJob: null });
    expect(b.keyframeJob?.status).toBe("running");
    expect(episodeTwo.shots[0].clipJob?.status).toBe("cancelled");
  });

  it("counts what it shows: approved references, shots, ready clips, running jobs, and every failed and refunded job", async () => {
    signIn(projectTables());
    const { totals, limited } = await listProjectMedia(PROJECT);
    expect(totals).toEqual({
      characters: 3,
      locations: 0,
      referencesApproved: 1,
      shots: 3,
      clipsReady: 2,
      // Jonah's queued reference, shot B's running keyframe.
      jobsRunning: 2,
      // Mara's and Jonah's failed references and shot A's failed clip — not only the newest per subject.
      jobsFailed: 3,
      // Mara's failed reference, shot A's failed clip, shot C's cancelled clip (Jonah's failure isn't refunded yet).
      jobsRefunded: 3,
    });
    expect(limited).toEqual({ stories: false, characters: false, locations: false, shots: false, details: false });
  });

  it("lists a story whose only media is a location's reference images, with its approval, newest job and counts (R-15 phase 3)", async () => {
    const LOCATION = "00000000-0000-4000-8000-0000000001a1";
    const ELSEWHERE_LOCATION = "00000000-0000-4000-8000-0000000001a2";
    const locationRow = (id: string, storyId: string, name: string, extra: Row = {}): Row => ({
      id,
      user_id: USER,
      story_id: storyId,
      name,
      approved_asset_id: null,
      created_at: at(0),
      description: "secret description",
      ...extra,
    });
    const locationJob = (locationId: string, status: string, minute: number, extra: Row = {}) =>
      job("", status, minute, { kind: "location_reference", character_id: null, location_id: locationId, ...extra });
    const image = asset("", 3, { kind: "location_reference", character_id: null, location_id: LOCATION, id: "00000000-0000-4000-8000-a0000000e1a1" });
    const queries = signIn({
      stories: [storyRow(STORY, 0), storyRow(ELSEWHERE_STORY, 9, { project_id: OTHER_PROJECT })],
      media_characters: [],
      media_shots: [],
      media_locations: [
        locationRow(LOCATION, STORY, "Harbor office", { approved_asset_id: image.id }),
        locationRow(ELSEWHERE_LOCATION, ELSEWHERE_STORY, "Elsewhere"),
      ],
      media_assets: [image, asset("", 4, { kind: "location_reference", character_id: null, location_id: LOCATION })],
      media_jobs: [
        locationJob(LOCATION, "completed", 2),
        locationJob(LOCATION, "queued", 7),
        locationJob(LOCATION, "failed", 1),
        // Another project's location: its jobs are read (a job has no story) but never shown or counted here.
        locationJob(ELSEWHERE_LOCATION, "queued", 8),
      ],
    });
    const overview = await listProjectMedia(PROJECT);
    expect(overview.stories.map((story) => story.id)).toEqual([STORY]);
    const [story] = overview.stories;
    expect(story.characters).toEqual([]);
    expect(story.locations).toHaveLength(1);
    expect(story.locations[0]).toMatchObject({ id: LOCATION, name: "Harbor office", referenceCount: 2 });
    expect(story.locations[0].approvedReference?.id).toBe(image.id);
    expect(story.locations[0].latestJob?.status).toBe("queued");
    expect(overview.totals).toMatchObject({ characters: 0, locations: 1, referencesApproved: 1, jobsRunning: 1, jobsFailed: 1, jobsRefunded: 1 });
    expectGrantedOnly(queries);
    expect(JSON.stringify(overview)).not.toMatch(/secret/);
    // The locations read is scoped to the user, the candidates and the scanned stories.
    const locations = queries.find((query) => query.table === "media_locations");
    expect(locations?.in).toContainEqual(["story_id", [STORY]]);
    expect(locations?.eq).toContainEqual(["user_id", USER]);
  });

  it("never shows a pointer as approved unless it is a ready image of that character or shot", async () => {
    const tables = projectTables();
    const elsewhere = asset(JONAH, 4, { id: "00000000-0000-4000-8000-a000000000d1" });
    tables.media_assets.push(elsewhere, shotAsset(SHOT_C, "keyframe", 5, { id: "00000000-0000-4000-8000-a000000000d2", status: "deleted" }));
    // Mara → Jonah's image; shot B → shot A's keyframe and take; shot C → its own deleted keyframe.
    tables.media_characters[0].approved_asset_id = elsewhere.id;
    tables.media_shots[0].keyframe_asset_id = "00000000-0000-4000-8000-a000000000b1";
    tables.media_shots[0].selected_take_asset_id = "00000000-0000-4000-8000-a000000000c1";
    tables.media_shots[2].keyframe_asset_id = "00000000-0000-4000-8000-a000000000d2";
    signIn(tables);
    const [, first] = (await listProjectMedia(PROJECT)).stories;
    expect(first.characters[0].approvedReference).toBeNull();
    const shotB = first.shotGroups[0].shots.find((entry) => entry.shot.id === SHOT_B);
    expect(shotB?.approvedKeyframe).toBeNull();
    expect(shotB?.selectedTake).toBeNull();
    expect(first.shotGroups[1].shots[0].approvedKeyframe).toBeNull();
    // Shot A keeps its own.
    expect(first.shotGroups[0].shots[0].approvedKeyframe?.id).toBe("00000000-0000-4000-8000-a000000000b1");
  });

  it("shows at most PROJECT_MEDIA_STORIES stories with media and says so; more stories than it checks are said too", async () => {
    const many = Array.from({ length: PROJECT_MEDIA_STORIES + 2 }, (_, index) =>
      storyRow(`5c3a1b2d-7e8f-4a9b-8c1d-${String(index).padStart(12, "0")}`, index),
    );
    const profiles = many.map((story, index) =>
      profile(`00000000-0000-4000-8000-1${String(index).padStart(11, "0")}`, `Name ${index}`, { story_id: story.id }),
    );
    signIn({ stories: many, media_characters: profiles, media_shots: [] });
    const overview = await listProjectMedia(PROJECT);
    expect(overview.stories).toHaveLength(PROJECT_MEDIA_STORIES);
    // Newest first.
    expect(overview.stories[0].id).toBe(many[many.length - 1].id);
    expect(overview.limited.stories).toBe(true);
    expect(overview.totals.characters).toBe(PROJECT_MEDIA_STORIES);
    expect(overview.bounds).toEqual({
      storyScan: PROJECT_MEDIA_STORY_SCAN,
      stories: PROJECT_MEDIA_STORIES,
      characters: PROJECT_MEDIA_CHARACTERS,
      locations: PROJECT_MEDIA_LOCATIONS,
      shots: PROJECT_MEDIA_SHOTS,
    });

    const scan = Array.from({ length: PROJECT_MEDIA_STORY_SCAN + 1 }, (_, index) =>
      storyRow(`6c3a1b2d-7e8f-4a9b-8c1d-${String(index).padStart(12, "0")}`, index),
    );
    const queries = signIn({ stories: scan, media_characters: [profile(MARA, "Mara", { story_id: scan[PROJECT_MEDIA_STORY_SCAN].id })], media_shots: [] });
    const scanned = await listProjectMedia(PROJECT);
    expect(scanned.limited.stories).toBe(true);
    expect(scanned.stories).toHaveLength(1);
    expect(queries.find((query) => query.table === "media_characters")?.in[0][1]).toHaveLength(PROJECT_MEDIA_STORY_SCAN);
  });

  it("reads the newest PROJECT_MEDIA_CHARACTERS characters and PROJECT_MEDIA_SHOTS shots and says so", async () => {
    const characterId = (index: number) => `00000000-0000-4000-8000-1${String(index).padStart(11, "0")}`;
    const shotId = (index: number) => `00000000-0000-4000-8000-2${String(index).padStart(11, "0")}`;
    const profiles = Array.from({ length: PROJECT_MEDIA_CHARACTERS + 1 }, (_, index) =>
      profile(characterId(index), `Name ${index}`, { created_at: at(index) }),
    );
    const shots = Array.from({ length: PROJECT_MEDIA_SHOTS + 1 }, (_, index) =>
      shot(shotId(index), 1, index, { episode_id: EPISODE_1, created_at: at(index) }),
    );
    const queries = signIn({
      stories: [storyRow(STORY, 0)],
      media_characters: profiles,
      media_shots: shots,
      episodes: [episodeRow(EPISODE_1, STORY, 1, VERSION)],
      episode_versions: [versionRow(VERSION, EPISODE_1, 1)],
    });
    const overview = await listProjectMedia(PROJECT);
    expect(overview.limited).toMatchObject({ characters: true, shots: true });
    expect(overview.totals.characters).toBe(PROJECT_MEDIA_CHARACTERS);
    expect(overview.totals.shots).toBe(PROJECT_MEDIA_SHOTS);
    // The oldest is left out; the rest are listed oldest first (characters) and by scene and position (shots).
    const [story] = overview.stories;
    expect(story.characters.map((character) => character.id)).toEqual(Array.from({ length: PROJECT_MEDIA_CHARACTERS }, (_, index) => characterId(index + 1)));
    expect(story.shotGroups[0].shots.map((entry) => entry.shot.id)).toEqual(Array.from({ length: PROJECT_MEDIA_SHOTS }, (_, index) => shotId(index + 1)));
    for (const table of ["media_characters", "media_shots"]) {
      expect(queries.find((query) => query.table === table)?.order[0], table).toEqual(["created_at", false]);
    }
    for (const query of queries.filter((candidate) => candidate.table === "media_jobs" || candidate.table === "media_assets")) {
      for (const [, values] of query.in) expect(values.length).toBeLessThanOrEqual(100);
    }
  });

  it("flags a subject whose newest job the full scan of finished jobs may have missed — but an active job is always the newest", async () => {
    const tables = projectTables();
    const floods = Array.from({ length: PROJECT_MEDIA_JOB_SCAN }, (_, index) => job(MARA, "failed", 30 + (index % 29)));
    tables.media_jobs = [...floods, job(JONAH, "queued", 1)];
    signIn(tables);
    const overview = await listProjectMedia(PROJECT);
    const [second, first] = overview.stories;
    expect(first.characters[1].latestJob?.status).toBe("queued");
    // Wynn has no job in the full scan: maybe an older one.
    expect(second.characters[0].latestJob).toBeNull();
    expect(overview.limited.details).toBe(true);

    // The same scan not full: nothing missed.
    tables.media_jobs = [job(MARA, "failed", 3), job(JONAH, "queued", 1)];
    signIn(tables);
    expect((await listProjectMedia(PROJECT)).limited.details).toBe(false);
  });

  it("throws the generic database error when a read fails, and logs the operation", async () => {
    signIn(projectTables(), (query) => query.table === "stories");
    await expect(listProjectMedia(PROJECT)).rejects.toBeInstanceOf(AppError);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.project_stories_failed", expect.objectContaining({ userId: USER, projectId: PROJECT }));

    for (const failing of ["media_shots", "episode_versions"]) {
      signIn(projectTables(), (query) => query.table === failing);
      await expect(listProjectMedia(PROJECT), failing).rejects.toBeInstanceOf(AppError);
    }
    signIn(projectTables(), (query) => query.head);
    await expect(listProjectMedia(PROJECT)).rejects.toBeInstanceOf(AppError);
    expect(mocks.logger.error).toHaveBeenCalledWith("media.project_job_counts_failed", expect.objectContaining({ projectId: PROJECT }));
  });
});
