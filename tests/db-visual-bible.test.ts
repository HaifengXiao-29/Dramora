import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lib/db/visual-bible.ts: the story page's RLS read of the story's
 * visual-bible runs (review item R-15). Only columns granted to
 * `authenticated` are selected (a hidden column would fail the query), every
 * query is scoped to the session's user and the story, bounded and never
 * memoized; stored results are validated again on read (a bad row is
 * skipped, never shown); each name key's latest word wins; the run in
 * progress and the newest failed run are reported honestly.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { VISUAL_BIBLE_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { getStoryLookDrafts } from "@/lib/db/visual-bible";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const STORY = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const OTHER_STORY = "6c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";
const V1 = "00000000-0000-4000-8000-0000000000a1";
const V2 = "00000000-0000-4000-8000-0000000000a2";
const NOW = new Date(Date.UTC(2026, 9, 13, 12, 0));

type Row = Record<string, unknown>;
type Query = {
  table: string;
  columns: string;
  eq: [string, unknown][];
  gt: [string, string][];
  order: [string, boolean][];
  limit: number | null;
  signal: boolean;
};

/** Columns never granted to authenticated (supabase/migrations/20261013183208_visual_bible_runs.sql). */
const HIDDEN = [
  "request_id",
  "episode_versions",
  "direction",
  "provider",
  "model",
  "prompt_version",
  "schema_version",
  "input_tokens",
  "output_tokens",
  "latency_ms",
];

/** The columns granted to authenticated, read from the migration itself. */
function grantedColumns(): Set<string> {
  const sql = readFileSync("supabase/migrations/20261013183208_visual_bible_runs.sql", "utf8");
  const match = /grant select \(([^)]*)\)\s+on public\.visual_bible_runs\s+to authenticated;/.exec(sql);
  expect(match, "the migration grants columns to authenticated").not.toBeNull();
  return new Set(match![1].split(",").map((column) => column.trim()));
}

function expectGrantedOnly(queries: Query[]) {
  const granted = grantedColumns();
  expect(queries.length).toBeGreaterThan(0);
  for (const query of queries) {
    expect(query.table).toBe("visual_bible_runs");
    const columns = query.columns.split(",").map((column) => column.trim());
    expect(columns).not.toContain("*");
    for (const column of columns) {
      expect(granted.has(column), `${column} is granted`).toBe(true);
      expect(HIDDEN).not.toContain(column);
    }
    for (const [column] of [...query.eq, ...query.order]) expect(granted.has(column), `filter ${column}`).toBe(true);
  }
}

/** A tiny in-memory PostgREST over visual_bible_runs: select/eq/gt (timestamps)/order/limit/abortSignal, awaited. */
function signIn(rows: Row[], fail: (query: Query) => boolean = () => false) {
  const queries: Query[] = [];
  const run = (query: Query) => {
    queries.push(query);
    if (fail(query)) return { data: null, error: { code: "42501", message: "permission denied for column request_id" } };
    let found = rows.filter(
      (row) =>
        query.eq.every(([column, value]) => row[column] === value) &&
        query.gt.every(([column, value]) => typeof row[column] === "string" && Date.parse(row[column] as string) > Date.parse(value)),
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
    const query: Query = { table, columns: "", eq: [], gt: [], order: [], limit: null, signal: false };
    const builder = {
      select(columns: string) {
        query.columns = columns;
        return builder;
      },
      eq(column: string, value: unknown) {
        query.eq.push([column, value]);
        return builder;
      },
      gt(column: string, value: string) {
        query.gt.push([column, value]);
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
      then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
        return Promise.resolve(run(query)).then(resolve, reject);
      },
    };
    return builder;
  };
  mocks.requireUser.mockResolvedValue({ user: { id: USER, email: null }, supabase: { from } });
  return queries;
}

/** Minutes before NOW, as an ISO time. */
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const look = (name: string, tag = "") => ({
  nameKey: name.toLowerCase(),
  name,
  appearance: `${name}${tag}: late twenties, cropped hair.`,
  wardrobe: `${name}${tag}: a navy pea coat.`,
  consistentTraits: `${name}${tag}: a brass key.`,
});

let sequence = 0;
function run(kind: string, status: string, minutesAgo: number, extra: Row = {}): Row {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    user_id: USER,
    story_id: STORY,
    kind,
    target_name_key: null,
    story_version_id: V2,
    status,
    result: null,
    error_code: status === "failed" ? "TIMEOUT" : null,
    credits_charged: kind === "cast_looks" ? 10 : 3,
    credits_refunded: false,
    created_at: ago(minutesAgo + 1),
    updated_at: ago(minutesAgo),
    completed_at: status === "processing" ? null : ago(minutesAgo),
    // Hidden columns the read must never select.
    request_id: "11111111-1111-4111-8111-111111111111",
    direction: "a secret direction",
    episode_versions: [],
    provider: "anthropic",
    model: "claude-x",
    ...extra,
  };
}

const castRun = (minutesAgo: number, characters: Row[], skipped: Row[] = [], extra: Row = {}) =>
  run("cast_looks", "completed", minutesAgo, { result: { characters, skipped }, ...extra });
const lookRun = (minutesAgo: number, name: string, tag: string, extra: Row = {}) =>
  run("character_look", "completed", minutesAgo, {
    target_name_key: name.toLowerCase(),
    result: { characters: [look(name, tag)], skipped: [] },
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

describe("getStoryLookDrafts", () => {
  it("reads only granted columns of the user's runs of the story, newest first, bounded and never memoized", async () => {
    const mine = castRun(30, [look("Mara Quinn")]);
    const queries = signIn([mine, { ...castRun(5, [look("Mara Quinn", " theirs")]), user_id: OTHER_USER }]);

    const drafts = await getStoryLookDrafts(STORY, V2);

    expect(drafts).not.toBeNull();
    expectGrantedOnly(queries);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({
      eq: [
        ["user_id", USER],
        ["story_id", STORY],
      ],
      order: [
        ["created_at", false],
        ["id", false],
      ],
      limit: VISUAL_BIBLE_LIMITS.pageRunsRead,
      signal: true,
    });
    // Another user's run is never read (RLS and the user filter).
    expect(drafts!.drafts["mara quinn"].runId).toBe(mine.id);
    expect(JSON.stringify(drafts)).not.toContain("secret direction");
  });

  it("gives each character the look of the run that covered them last (a redraft after a cast draft wins, and the reverse)", async () => {
    const cast = castRun(60, [look("Mara Quinn", " v1"), look("Elias Venn", " v1"), look("Juno Park", " v1")]);
    const mara = lookRun(40, "Mara Quinn", " redraft");
    const elias = lookRun(90, "Elias Venn", " older redraft");
    signIn([cast, mara, elias]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(Object.keys(drafts.drafts).sort()).toEqual(["elias venn", "juno park", "mara quinn"]);
    expect(drafts.drafts["mara quinn"]).toEqual({
      nameKey: "mara quinn",
      name: "Mara Quinn",
      look: {
        appearance: "Mara Quinn redraft: late twenties, cropped hair.",
        wardrobe: "Mara Quinn redraft: a navy pea coat.",
        consistentTraits: "Mara Quinn redraft: a brass key.",
      },
      runId: mara.id,
      kind: "character_look",
      storyVersionId: V2,
      completedAt: mara.completed_at,
      fromCurrentStoryVersion: true,
    });
    // The redraft older than the cast draft lost to it.
    expect(drafts.drafts["elias venn"]).toMatchObject({ runId: cast.id, kind: "cast_looks", look: { wardrobe: "Elias Venn v1: a navy pea coat." } });
    expect(drafts.drafts["juno park"].runId).toBe(cast.id);
    expect(drafts.skipped).toEqual({});
    expect(drafts.processing).toBeNull();
    expect(drafts.lastFailure).toBeNull();
  });

  it("flags drafts read from another story version than the current one", async () => {
    const older = castRun(60, [look("Mara Quinn"), look("Elias Venn")], [], { story_version_id: V1 });
    const newer = lookRun(10, "Elias Venn", " new");
    signIn([older, newer]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.drafts["mara quinn"]).toMatchObject({ storyVersionId: V1, fromCurrentStoryVersion: false });
    expect(drafts.drafts["elias venn"]).toMatchObject({ storyVersionId: V2, fromCurrentStoryVersion: true });
    expect((await getStoryLookDrafts(STORY, null))!.drafts["elias venn"].fromCurrentStoryVersion).toBe(false);
  });

  it("lists characters the latest draft skipped (minors), and never shows an older look of them", async () => {
    const older = castRun(90, [look("Mara Quinn", " old"), look("Lily Quinn", " old")]);
    const latest = castRun(30, [look("Mara Quinn", " new")], [{ nameKey: "lily quinn", name: "Lily Quinn" }]);
    signIn([older, latest]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.skipped).toEqual({
      "lily quinn": { nameKey: "lily quinn", name: "Lily Quinn", runId: latest.id, storyVersionId: V2, fromCurrentStoryVersion: true },
    });
    // A skip read on another story version says so (the page then offers a draft again).
    expect((await getStoryLookDrafts(STORY, V1))!.skipped["lily quinn"]).toMatchObject({ storyVersionId: V2, fromCurrentStoryVersion: false });
    expect(Object.hasOwn(drafts.drafts, "lily quinn")).toBe(false);
    expect(drafts.drafts["mara quinn"].runId).toBe(latest.id);
  });

  it("lets a later redraft replace a skip (the bible changed since)", async () => {
    const cast = castRun(60, [look("Mara Quinn")], [{ nameKey: "lily quinn", name: "Lily Quinn" }]);
    const redraft = lookRun(10, "Lily Quinn", " adult now");
    signIn([cast, redraft]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.drafts["lily quinn"].runId).toBe(redraft.id);
    expect(drafts.skipped).toEqual({});
  });

  it("validates every stored result again and skips a row that doesn't validate (logged), never trusting it", async () => {
    const good = castRun(90, [look("Mara Quinn", " good"), look("Elias Venn", " good")]);
    const wrongKey = castRun(30, [{ ...look("Mara Quinn", " bad"), nameKey: "elias venn" }]);
    const twoInARedraft = run("character_look", "completed", 20, {
      target_name_key: "elias venn",
      result: { characters: [look("Elias Venn", " bad"), look("Mara Quinn", " bad")], skipped: [] },
    });
    const empty = castRun(10, [], [{ nameKey: "mara quinn", name: "Mara Quinn" }]);
    const tooLong = castRun(5, [{ ...look("Elias Venn"), appearance: "x".repeat(601) }]);
    const notAnObject = run("cast_looks", "completed", 4, { result: "a string" });
    signIn([good, wrongKey, twoInARedraft, empty, tooLong, notAnObject]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.drafts["mara quinn"]).toMatchObject({ runId: good.id, look: { appearance: "Mara Quinn good: late twenties, cropped hair." } });
    expect(drafts.drafts["elias venn"].runId).toBe(good.id);
    expect(drafts.skipped).toEqual({});
    expect(mocks.logger.error).toHaveBeenCalledTimes(5);
    for (const bad of [wrongKey, twoInARedraft, empty, tooLong, notAnObject]) {
      expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.stored_result_invalid", { userId: USER, storyId: STORY, runId: bad.id });
    }
  });

  it("reports the run in progress, but not one past the stale threshold (the next run or the sweep settles it)", async () => {
    const processing = run("character_look", "processing", 1, { target_name_key: "mara quinn" });
    signIn([castRun(30, [look("Mara Quinn")]), processing]);

    expect((await getStoryLookDrafts(STORY, V2))!.processing).toEqual({
      runId: processing.id,
      kind: "character_look",
      targetNameKey: "mara quinn",
      startedAt: processing.created_at,
    });

    const stale = run("cast_looks", "processing", VISUAL_BIBLE_STALE_AFTER_MS / 60_000 + 1);
    signIn([stale]);
    expect((await getStoryLookDrafts(STORY, V2))!.processing).toBeNull();
  });

  it("reports the newest settled run when it failed — with whether its charge came back — until a later run completes", async () => {
    const failed = run("character_look", "failed", 10, {
      target_name_key: "elias venn",
      error_code: "REFUSED",
      credits_charged: 3,
      credits_refunded: true,
    });
    const processing = run("cast_looks", "processing", 1);
    signIn([castRun(60, [look("Mara Quinn")]), failed, processing]);

    expect((await getStoryLookDrafts(STORY, V2))!.lastFailure).toEqual({
      runId: failed.id,
      kind: "character_look",
      targetNameKey: "elias venn",
      errorCode: "REFUSED",
      creditsCharged: 3,
      refunded: true,
      at: failed.completed_at,
    });

    const pending = run("cast_looks", "failed", 5, { error_code: "INTERRUPTED", credits_refunded: false });
    signIn([failed, pending]);
    expect((await getStoryLookDrafts(STORY, V2))!.lastFailure).toMatchObject({ runId: pending.id, refunded: false, targetNameKey: null });

    signIn([failed, castRun(2, [look("Mara Quinn")])]);
    expect((await getStoryLookDrafts(STORY, V2))!.lastFailure).toBeNull();
  });

  it("ignores run kinds it doesn't know (a later phase's)", async () => {
    signIn([
      castRun(60, [look("Mara Quinn")]),
      run("locations", "completed", 10, { result: { characters: [look("Mara Quinn", " other kind")], skipped: [] } }),
      run("locations", "failed", 5),
      run("locations", "processing", 1),
    ]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.drafts["mara quinn"].kind).toBe("cast_looks");
    expect(drafts.lastFailure).toBeNull();
    expect(drafts.processing).toBeNull();
  });

  it("also reads the latest whole-cast draft when newer runs fill the page", async () => {
    const cast = castRun(500, [look("Mara Quinn"), look("Elias Venn")]);
    const redrafts = Array.from({ length: VISUAL_BIBLE_LIMITS.pageRunsRead }, (_, index) => lookRun(100 - index, "Mara Quinn", ` #${index}`));
    const queries = signIn([cast, ...redrafts]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    // The window, the latest whole-cast draft, then a redraft check for its one character the window doesn't cover.
    expect(queries).toHaveLength(3);
    expectGrantedOnly(queries);
    expect(queries[1]).toMatchObject({
      eq: [
        ["user_id", USER],
        ["story_id", STORY],
        ["kind", "cast_looks"],
        ["status", "completed"],
      ],
      order: [
        ["completed_at", false],
        ["id", false],
      ],
      limit: 1,
      signal: true,
    });
    expect(queries[2]).toMatchObject({
      eq: [
        ["user_id", USER],
        ["story_id", STORY],
        ["kind", "character_look"],
        ["status", "completed"],
        ["target_name_key", "elias venn"],
      ],
      gt: [["completed_at", cast.completed_at]],
      limit: 1,
      signal: true,
    });
    expect(drafts.drafts["elias venn"].runId).toBe(cast.id);
    expect(drafts.drafts["mara quinn"].runId).toBe(redrafts[VISUAL_BIBLE_LIMITS.pageRunsRead - 1].id);
  });

  it("keeps a character's redraft that newer runs pushed out of the page, over the older whole-cast draft", async () => {
    const cast = castRun(500, [look("Mara Quinn"), look("Elias Venn", " A")]);
    const elias = lookRun(400, "Elias Venn", " B");
    const redrafts = Array.from({ length: VISUAL_BIBLE_LIMITS.pageRunsRead }, (_, index) => lookRun(100 - index, "Mara Quinn", ` #${index}`));
    signIn([cast, elias, ...redrafts]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(drafts.drafts["elias venn"]).toMatchObject({ runId: elias.id, kind: "character_look" });
    expect(drafts.drafts["elias venn"].look.appearance).toContain(" B");
  });

  it("returns empty drafts for a story without runs, and null (logged) when the runs can't be read", async () => {
    signIn([{ ...castRun(5, [look("Mara Quinn")]), story_id: OTHER_STORY }]);
    await expect(getStoryLookDrafts(STORY, V2)).resolves.toEqual({ drafts: {}, skipped: {}, processing: null, lastFailure: null });

    signIn([castRun(5, [look("Mara Quinn")])], () => true);
    await expect(getStoryLookDrafts(STORY, V2)).resolves.toBeNull();
    expect(mocks.logger.error).toHaveBeenCalledWith("visual_bible.read_drafts_failed", expect.objectContaining({ userId: USER, storyId: STORY }));
  });

  it("reads nothing for an invalid story id", async () => {
    const queries = signIn([]);
    await expect(getStoryLookDrafts("not-a-uuid", V2)).resolves.toBeNull();
    expect(queries).toHaveLength(0);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("keys drafts as own properties only: a bible name like 'constructor' never reads Object's prototype", async () => {
    signIn([castRun(5, [look("constructor"), look("__proto__")])]);

    const drafts = (await getStoryLookDrafts(STORY, V2))!;

    expect(Object.hasOwn(drafts.drafts, "constructor")).toBe(true);
    expect(Object.hasOwn(drafts.drafts, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(drafts.drafts)).toBe(Object.prototype);
    expect(Object.hasOwn(drafts.drafts, "toString")).toBe(false);
  });
});
