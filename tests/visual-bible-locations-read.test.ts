import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/db/visual-bible.ts getStoryLocations (review item R-15 phase 2): the
 * story page's RLS read of the story's locations and scene mappings. Only
 * columns granted to `authenticated` are selected, every query is scoped to
 * the session's user (and story), bounded and never memoized; each scene of
 * the outlined episodes' current generated scripts gets its status (S-2) —
 * an earlier script's mapping only ever shows as "based on an earlier
 * script", never as current — and the run in progress and the newest failed
 * extraction are reported honestly.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { getStoryLocations } from "@/lib/db/visual-bible";
import { sampleEpisodeScript } from "@/tests/support/fake-ai";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const NOW = new Date(Date.UTC(2026, 9, 18, 12, 0));

type Row = Record<string, unknown>;
type Query = {
  table: string;
  columns: string;
  eq: [string, unknown][];
  neq: [string, unknown][];
  in: [string, unknown[]][];
  order: [string, boolean][];
  limit: number | null;
  signal: boolean;
};

/** The columns each table grants to authenticated, read from the migrations themselves. */
function grantedColumns(table: string): Set<string> {
  const files = [
    "supabase/migrations/20261007120000_episodes.sql",
    "supabase/migrations/20261013183208_visual_bible_runs.sql",
    "supabase/migrations/20261018220708_media_locations.sql",
  ];
  for (const file of files) {
    const sql = readFileSync(file, "utf8");
    const match = new RegExp(`grant select \\(([^)]*)\\)\\s+on public\\.${table}\\s+to authenticated;`).exec(sql);
    if (match) return new Set(match[1].split(",").map((column) => column.trim()));
  }
  throw new Error(`no grant for ${table}`);
}

/** A tiny in-memory PostgREST over several tables: select/eq/neq/in/order/limit/abortSignal/maybeSingle, awaited. */
function signIn(tables: Record<string, Row[]>, fail: (query: Query) => boolean = () => false) {
  const queries: Query[] = [];
  const run = (query: Query) => {
    queries.push(query);
    if (fail(query)) return { data: null, error: { code: "42501", message: "permission denied" } };
    let found = (tables[query.table] ?? []).filter(
      (row) =>
        query.eq.every(([column, value]) => row[column] === value) &&
        query.neq.every(([column, value]) => row[column] !== value) &&
        query.in.every(([column, values]) => values.includes(row[column])),
    );
    for (const [column, ascending] of [...query.order].reverse()) {
      found = [...found].sort((a, b) => {
        const x = String(a[column]);
        const y = String(b[column]);
        return x === y ? 0 : (x < y ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    if (query.limit !== null) found = found.slice(0, query.limit);
    const columns = query.columns.split(",").map((column) => column.trim());
    return { data: found.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]]))), error: null };
  };
  const from = (table: string) => {
    const query: Query = { table, columns: "", eq: [], neq: [], in: [], order: [], limit: null, signal: false };
    const builder = {
      select(columns: string) {
        query.columns = columns;
        return builder;
      },
      eq(column: string, value: unknown) {
        query.eq.push([column, value]);
        return builder;
      },
      neq(column: string, value: unknown) {
        query.neq.push([column, value]);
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
        const result = run(query);
        return Promise.resolve(result.error ? result : { data: (result.data ?? [])[0] ?? null, error: null });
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

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
let sequence = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;

/** A script whose scenes have these places (scene n at index n − 1). */
function scriptWith(places: [string, string][]): EpisodeScript {
  const script = sampleEpisodeScript(places.length);
  places.forEach(([location, timeOfDay], index) => {
    script.scenes[index].location = location;
    script.scenes[index].timeOfDay = timeOfDay as EpisodeScript["scenes"][number]["timeOfDay"];
  });
  return script;
}

/** A small world: two outlined episodes, an episode outside the outline, locations and their mappings. */
function world() {
  const A = uuid();
  const B = uuid();
  const e1 = uuid();
  const e2 = uuid();
  const e9 = uuid();
  const e1v1 = uuid();
  const e1v2 = uuid();
  const e2g1 = uuid();
  const e2g2 = uuid();
  const e2edit = uuid();
  const e9v1 = uuid();
  const version = (id: string, episode: string, kind: string, minutesAgo: number, content: unknown, base: string | null = null): Row => ({
    id,
    episode_id: episode,
    user_id: USER,
    kind,
    base_version_id: base,
    status: "completed",
    content,
    script_text: "SCRIPT TEXT NEVER READ",
    created_at: ago(minutesAgo),
  });
  const scene = (versionId: string, episodeId: string, number: number, location: string, time: string, locationId: string | null, assignedBy: string): Row => ({
    user_id: USER,
    story_id: STORY,
    episode_id: episodeId,
    episode_version_id: versionId,
    scene_number: number,
    source_location: location,
    source_time_of_day: time,
    location_id: locationId,
    assigned_by: assignedBy,
    run_id: null,
  });
  const e1Script = scriptWith([
    ["Banquet hall", "night"],
    ["Study", "day"],
    ["Garden", "dusk"],
  ]);
  const e2Old = scriptWith([
    ["Old pier", "night"],
    ["Market", "day"],
  ]);
  const e2New = scriptWith([
    ["New pier", "night"],
    ["Market", "dawn"],
    ["Rooftop", "night"],
  ]);
  const tables: Record<string, Row[]> = {
    episodes: [
      { id: e1, user_id: USER, story_id: STORY, episode_number: 1, current_version_id: e1v2 },
      { id: e2, user_id: USER, story_id: STORY, episode_number: 2, current_version_id: e2edit },
      { id: e9, user_id: USER, story_id: STORY, episode_number: 9, current_version_id: e9v1 },
    ],
    episode_versions: [
      version(e1v1, e1, "episode", 50, e1Script),
      version(e1v2, e1, "episode", 40, e1Script),
      version(e2g1, e2, "episode", 30, e2Old),
      version(e2g2, e2, "scene", 20, e2New),
      version(e2edit, e2, "edit", 10, e2New, e2g2),
      version(e9v1, e9, "episode", 5, scriptWith([["Outside the outline", "day"]])),
    ],
    media_locations: [
      { id: A, user_id: USER, story_id: STORY, name: "Su family banquet hall", name_key: "su family banquet hall", description: "Gilded.", day_notes: "", night_notes: "Chandeliers.", origin: "extracted", extracted_by_run_id: null, revision: 2, created_at: ago(60), updated_at: ago(30) },
      { id: B, user_id: USER, story_id: STORY, name: "Pier", name_key: "pier", description: "", day_notes: "", night_notes: "", origin: "user", extracted_by_run_id: null, revision: 1, created_at: ago(59), updated_at: ago(59) },
    ],
    media_location_scenes: [
      // An older script of episode 1 (history: never shown, the current one is mapped).
      scene(e1v1, e1, 1, "Banquet hall", "night", B, "ai"),
      // Episode 1's current script: mapped, carried, "No location".
      scene(e1v2, e1, 1, "Banquet hall", "night", A, "ai"),
      scene(e1v2, e1, 2, "Study", "day", A, "carried"),
      scene(e1v2, e1, 3, "Garden", "dusk", null, "user"),
      // Episode 2's earlier generated script: scene 1 → B (outdated now), scene 2 → A (outdated now).
      scene(e2g1, e2, 1, "Old pier", "night", B, "user"),
      scene(e2g1, e2, 2, "Market", "day", A, "ai"),
      // Another user's row on the same story id never shows (RLS + the user filter).
      { ...scene(e2g2, e2, 3, "Rooftop", "night", A, "ai"), user_id: OTHER_USER },
    ],
    visual_bible_runs: [],
  };
  return { tables, A, B, e1, e2, e1v2, e2g1, e2g2 };
}

const locationRun = (status: string, minutesAgo: number, extra: Row = {}): Row => ({
  id: uuid(),
  user_id: USER,
  story_id: STORY,
  kind: "locations",
  target_name_key: null,
  story_version_id: "v",
  status,
  result: null,
  error_code: status === "failed" ? "TIMEOUT" : null,
  credits_charged: 10,
  credits_refunded: status === "failed",
  created_at: ago(minutesAgo + 1),
  updated_at: ago(minutesAgo),
  completed_at: status === "processing" ? null : ago(minutesAgo),
  request_id: "secret-request",
  episode_versions: [],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getStoryLocations", () => {
  it("lists every current scene once with its status; an earlier script's mapping only as based on an earlier script", async () => {
    const { tables, A, B, e2, e1v2, e2g1, e2g2 } = world();
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1, 2]);

    expect(locations).not.toBeNull();
    const [banquet, pier] = locations!.locations;
    expect(banquet).toMatchObject({ id: A, name: "Su family banquet hall", nightNotes: "Chandeliers.", origin: "extracted", revision: 2 });
    expect(banquet.scenes.map((scene) => [scene.episodeNumber, scene.sceneNumber, scene.status])).toEqual([
      [1, 1, "mapped"],
      [1, 2, "carried"],
    ]);
    expect(banquet.scenes[0]).toMatchObject({ episodeVersionId: e1v2, location: "Banquet hall", timeOfDay: "night", earlier: null });
    // Episode 2's current script is an edit: its scenes are its generated ancestor's (e2g2), unmapped; e2g1 mapped them.
    expect(banquet.earlierScenes).toEqual([
      {
        episodeId: e2,
        episodeNumber: 2,
        episodeVersionId: e2g2,
        sceneNumber: 2,
        location: "Market",
        timeOfDay: "dawn",
        status: "outdated",
        locationId: A,
        earlier: { episodeVersionId: e2g1, location: "Market", timeOfDay: "day" },
      },
    ]);
    expect(pier).toMatchObject({ id: B, scenes: [] });
    expect(pier.earlierScenes.map((scene) => [scene.sceneNumber, scene.location, scene.earlier?.location])).toEqual([[1, "New pier", "Old pier"]]);
    expect(locations!.noLocation.map((scene) => [scene.episodeNumber, scene.sceneNumber, scene.status])).toEqual([[1, 3, "no_location"]]);
    expect(locations!.notMapped.map((scene) => [scene.episodeNumber, scene.sceneNumber, scene.status])).toEqual([[2, 3, "not_mapped"]]);
    expect(locations!.summary).toEqual({ scenes: 6, mapped: 1, carried: 1, noLocation: 1, outdated: 2, notMapped: 1, unmapped: 3 });
    expect(locations!.processing).toBeNull();
    expect(locations!.lastFailure).toBeNull();
  });

  it("reads only the outlined episodes, granted columns only, scoped to the user, bounded and never memoized", async () => {
    const { tables } = world();
    const queries = signIn(tables);

    const locations = await getStoryLocations(STORY, [1, 2]);

    expect(JSON.stringify(locations)).not.toContain("Outside the outline");
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      const granted = grantedColumns(query.table);
      const columns = query.columns.split(",").map((column) => column.trim());
      expect(columns).not.toContain("*");
      for (const column of columns) expect(granted.has(column), `${query.table}.${column} is granted`).toBe(true);
      for (const [column] of [...query.eq, ...query.neq, ...query.in, ...query.order]) expect(granted.has(column), `filter ${column}`).toBe(true);
      expect(query.eq).toContainEqual(["user_id", USER]);
      expect(query.signal).toBe(true);
      expect(query.limit === null && query.columns !== "content").toBe(false);
      if (query.table === "episode_versions") expect(columns).not.toContain("script_text");
      if (query.table === "media_location_scenes") {
        const ids = query.in.find(([column]) => column === "episode_version_id")![1];
        expect(ids.length).toBeLessThanOrEqual(80);
        expect(query.limit).toBe(ids.length * 12);
      }
    }
    // The earlier mapped script is looked up only for an episode with an unmapped scene (episode 2).
    const sceneReads = queries.filter((query) => query.table === "media_location_scenes");
    expect(sceneReads).toHaveLength(2);
  });

  it("shows a scene whose location is missing from the read as not mapped (status included), counted as unmapped", async () => {
    const { tables, A } = world();
    tables.media_locations = tables.media_locations.filter((row) => row.id !== A);
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1, 2]);

    expect(locations!.locations.map((location) => location.name)).toEqual(["Pier"]);
    expect(locations!.notMapped.map((scene) => [scene.episodeNumber, scene.sceneNumber, scene.status, scene.locationId])).toEqual([
      [1, 1, "not_mapped", null],
      [1, 2, "not_mapped", null],
      [2, 2, "not_mapped", null],
      [2, 3, "not_mapped", null],
    ]);
    expect(locations!.summary.unmapped).toBe(5);
  });

  it("orders the locations oldest first, and those made in the same instant (one extraction) by name, then id", async () => {
    const { tables } = world();
    const at = ago(10);
    tables.media_locations = [
      ...tables.media_locations,
      { ...tables.media_locations[1], id: "ffffffff-0000-4000-8000-000000000001", name: "Zinc bar", name_key: "zinc bar", created_at: at },
      { ...tables.media_locations[1], id: "00000000-ffff-4000-8000-000000000002", name: "Attic", name_key: "attic", created_at: at },
    ];
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1]);

    expect(locations!.locations.map((location) => location.name)).toEqual(["Su family banquet hall", "Pier", "Attic", "Zinc bar"]);
  });

  it("reports the run in progress of any kind (not past the stale threshold) and the newest failed extraction only", async () => {
    const { tables } = world();
    tables.visual_bible_runs = [
      locationRun("failed", 30),
      { ...locationRun("processing", 1), kind: "cast_looks" },
      // A looks failure is the looks section's, never the Locations header's.
      { ...locationRun("failed", 5), kind: "cast_looks" },
    ];
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1]);

    expect(locations!.processing).toEqual({ runId: tables.visual_bible_runs[1].id, kind: "cast_looks", startedAt: tables.visual_bible_runs[1].created_at });
    expect(locations!.lastFailure).toEqual({
      runId: tables.visual_bible_runs[0].id,
      kind: "locations",
      targetNameKey: null,
      errorCode: "TIMEOUT",
      creditsCharged: 10,
      refunded: true,
      at: tables.visual_bible_runs[0].completed_at,
    });
    expect(JSON.stringify(locations)).not.toContain("secret-request");
  });

  it("clears the failure once a later extraction completed, and ignores a stale processing run", async () => {
    const { tables } = world();
    const staleMinutes = VISUAL_BIBLE_STALE_AFTER_MS / 60_000 + 1;
    tables.visual_bible_runs = [locationRun("failed", 30), locationRun("completed", 20), locationRun("processing", staleMinutes)];
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1]);

    expect(locations!.lastFailure).toBeNull();
    expect(locations!.processing).toBeNull();
  });

  it("leaves out an episode whose script doesn't validate (logged) and lists nothing without an outline", async () => {
    const { tables, e1v2 } = world();
    tables.episode_versions = tables.episode_versions.map((row) => (row.id === e1v2 ? { ...row, content: { broken: true } } : row));
    signIn(tables);

    const locations = await getStoryLocations(STORY, [1, 2]);
    expect(locations!.summary.scenes).toBe(3);
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.location_script_invalid", expect.objectContaining({ userId: USER }));

    const none = await getStoryLocations(STORY, []);
    expect(none).toMatchObject({ noLocation: [], notMapped: [], summary: { scenes: 0, unmapped: 0 } });
    expect(none!.locations).toHaveLength(2);
  });

  it("is null for an invalid story id (no query) and when a read fails (logged)", async () => {
    const queries = signIn(world().tables);
    await expect(getStoryLocations("not-a-story", [1])).resolves.toBeNull();
    expect(queries).toHaveLength(0);

    signIn(world().tables, (query) => query.table === "media_location_scenes");
    await expect(getStoryLocations(STORY, [1, 2])).resolves.toBeNull();
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.read_locations_failed", expect.objectContaining({ userId: USER, storyId: STORY }));
  });
});
