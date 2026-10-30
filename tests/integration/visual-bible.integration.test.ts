/**
 * Visual bible integration tests (review item R-15, phase 1: character
 * looks; phase 2: locations): the REAL visual-bible service, its
 * repositories (runs, locations and the look rule's queries), the story,
 * episode and media repositories, the credit service, the production AI
 * quota and the database (local Supabase stack) — its guards and the
 * location functions (media_apply_location_extraction, media_merge_locations)
 * included — with the AI provider replaced by a scriptable fake
 * (tests/support/fake-ai.ts) and the media gate injected (the media
 * configuration isn't part of this suite). No network calls to an AI vendor
 * and no API key are needed.
 *
 * Drafts, locations and mappings are read back through real signed-in RLS
 * clients (lib/db/visual-bible.ts); only the session lookup is substituted,
 * so RLS stays the final authority.
 *
 * Run with: npm run test:integration   (reads .env.local)
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "@/lib/auth/session";

// The data layer asks the session for the user and their RLS client; tests
// sign real users in and hand over their clients.
const session = vi.hoisted(() => ({ context: null as AuthContext | null }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => {
    if (!session.context) throw new Error("test: no signed-in user");
    return session.context;
  },
}));

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { getAIQuota } from "@/lib/ai/quota";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import type { StoryContent } from "@/lib/ai/schemas/story";
import type { CastLooksAnswer } from "@/lib/ai/schemas/visual-bible";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { VISUAL_BIBLE_CREDIT_COSTS } from "@/lib/config/credits";
import { VISUAL_BIBLE_LOCATION_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { deductCredits, getBalance, initializeCredits, refundCredits } from "@/lib/credits/service";
import { createStory } from "@/lib/db/stories";
import { getStoryLocations, getStoryLookDrafts } from "@/lib/db/visual-bible";
import { createEpisodeRepository } from "@/lib/episodes/repository";
import { createEpisodeService } from "@/lib/episodes/service";
import { createMediaRepository } from "@/lib/media/repository";
import { SWEEP_STALE_AFTER_MS, createMaintenanceDeps, runMaintenance } from "@/lib/ops/maintenance";
import { createStoryRepository } from "@/lib/stories/repository";
import type { CreateStoryInput } from "@/lib/validation/story";
import { VisualBibleError } from "@/lib/visual-bible/errors";
import {
  createLocationRepository,
  createLookRunQueries,
  createVisualBibleRepository,
  type VisualBibleRepository,
} from "@/lib/visual-bible/repository";
import {
  createVisualBibleService,
  type DraftLooksRequest,
  type ExtractLocationsRequest,
  type VisualBibleGateRefusal,
} from "@/lib/visual-bible/service";
import type { Database, Json } from "@/types/database";

import { FakeAIProvider, sampleEpisodeOutline, sampleEpisodeScript, sampleStoryBible } from "../support/fake-ai";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const isLocal = (() => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
})();
const runnable = Boolean(url && anonKey && serviceKey) && (isLocal || process.env.ALLOW_REMOTE_INTEGRATION === "1");

const CAST_COST = VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS;
const LOOK_COST = VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK;

type TestUser = { id: string; email: string; password: string };

/** A valid answer for a cast of `size`: a look for each number, except the skipped ones. */
function answer(size: number, skipped: number[] = []): CastLooksAnswer {
  return {
    characters: Array.from({ length: size }, (_, index) => index + 1)
      .filter((number) => !skipped.includes(number))
      .map((number) => ({
        number,
        appearance: `Look ${number}: early thirties, cropped dark hair, wiry build.`,
        wardrobe: `Look ${number}: a weathered navy pea coat over a grey knit.`,
        consistentTraits: `Look ${number}: a brass key on a leather cord.`,
      })),
    skipped,
  };
}

const withOutline = (count: number): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });

describe.skipIf(!runnable)("visual bible integration (local Supabase + fake AI)", () => {
  let admin: SupabaseClient<Database>;
  let repo: VisualBibleRepository;
  const users: TestUser[] = [];
  const gate: { refusal: VisualBibleGateRefusal | null } = { refusal: null };

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    repo = createVisualBibleRepository(admin);
  });

  afterEach(() => {
    session.context = null;
    gate.refusal = null;
  });

  afterAll(async () => {
    // Cascades to stories, versions, episodes, visual-bible runs and credits.
    for (const user of users) await admin.auth.admin.deleteUser(user.id);
  });

  // ------------------------------------------------------------------ helpers

  async function createUser(): Promise<TestUser> {
    const email = `visual-bible-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    const user = { id: data.user.id, email, password };
    users.push(user);
    await initializeCredits(user.id);
    return user;
  }

  async function signIn(user: TestUser) {
    const client = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    session.context = { supabase: client as unknown as AuthContext["supabase"], user: { id: user.id, email: null } };
    return client;
  }

  function brief(): CreateStoryInput {
    return {
      requestId: randomUUID(),
      intent: "save",
      projectId: null,
      sourceAnalysisId: null,
      title: "The Lighthouse Ledger",
      premise: "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.",
      genre: "mystery",
      tone: "Tense, bittersweet",
      targetAudience: null,
      platform: "tiktok",
      episodeCount: 10,
      episodeLengthSeconds: 90,
    };
  }

  /** A story whose current version has `content`, written as the Story Generator would (no charge). */
  async function storyWith(user: TestUser, content: StoryContent = withOutline(10)) {
    await signIn(user);
    const { id: storyId } = await createStory(brief());
    session.context = null;
    const { data, error } = await admin
      .from("story_versions")
      .insert({
        user_id: user.id,
        story_id: storyId,
        request_id: randomUUID(),
        kind: "story",
        brief: {},
        credits_charged: 0,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.generateStoryBible.promptVersion,
        schema_version: AI_OPERATIONS.generateStoryBible.schemaVersion,
      })
      .select("id")
      .single();
    if (error) throw error;
    const completed = await admin.from("story_versions").update({ status: "completed", content: content as unknown as Json }).eq("id", data.id);
    if (completed.error) throw completed.error;
    return { storyId, storyVersionId: data.id };
  }

  function makeService(provider: FakeAIProvider | null, now: () => Date = () => new Date()) {
    const media = createMediaRepository(admin);
    return createVisualBibleService({
      provider: () => provider,
      repo,
      stories: createStoryRepository(admin),
      episodes: createEpisodeRepository(admin),
      listSavedLooks: async (userId, storyId) =>
        (await media.listCharacters(userId, storyId)).map((row) => ({
          nameKey: row.name_key,
          displayName: row.display_name,
          appearance: row.appearance,
          wardrobe: row.wardrobe,
          consistentTraits: row.consistent_traits,
        })),
      mediaGate: async () => gate.refusal,
      deductCredits,
      refundCredits,
      // The production quota: running runs counted in the database, budgets in rate_limit_counters.
      quota: getAIQuota(),
      now,
      locations: createLocationRepository(admin),
      lookRuns: (userId, storyId) => createLookRunQueries(admin, userId, storyId),
    });
  }

  function draft(user: TestUser, storyId: string, storyVersionId: string, overrides: Partial<DraftLooksRequest> = {}): DraftLooksRequest {
    return {
      userId: user.id,
      storyId,
      requestId: randomUUID(),
      kind: "cast_looks",
      characterName: null,
      direction: null,
      baseStoryVersionId: storyVersionId,
      ...overrides,
    };
  }

  async function runRow(id: string) {
    const { data, error } = await admin.from("visual_bible_runs").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function runsOf(storyId: string) {
    const { data, error } = await admin.from("visual_bible_runs").select("*").eq("story_id", storyId).order("created_at");
    if (error) throw error;
    return data;
  }

  /** Ledger entries for one run (reference "visual_bible:{run id}"). */
  async function chargesFor(userId: string, runId: string) {
    const { data, error } = await admin
      .from("credit_transactions")
      .select("type, amount, reference_id, description")
      .eq("user_id", userId)
      .eq("reference_id", `visual_bible:${runId}`)
      .order("seq");
    if (error) throw error;
    return data.map(({ type, amount, description }) => ({ type, amount, description }));
  }

  const balanceOf = async (userId: string) => (await getBalance(userId))?.balance;

  async function caught(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => null,
      (error: unknown) => error,
    );
  }

  /** A processing run written directly (service role), as an interrupted request would have left it. */
  async function insertRun(user: TestUser, storyId: string, storyVersionId: string, values: Record<string, unknown> = {}) {
    const { data, error } = await admin
      .from("visual_bible_runs")
      .insert({
        user_id: user.id,
        story_id: storyId,
        request_id: randomUUID(),
        kind: "cast_looks",
        story_version_id: storyVersionId,
        credits_charged: CAST_COST,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.draftCastLooks.promptVersion,
        schema_version: AI_OPERATIONS.draftCastLooks.schemaVersion,
        ...values,
      })
      .select("id, created_at")
      .single();
    if (error) throw error;
    return data;
  }

  // ------------------------------------------------------------------ tests

  it("drafts every character's look once charged, pins the generated script version an edit derives from, and the owner reads it through RLS", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    // Episode 3 has a generated script and a free edit on top (the current version).
    const episodes = createEpisodeService({
      provider: () => new FakeAIProvider().respondWith(sampleEpisodeScript(3) satisfies EpisodeScript),
      repo: createEpisodeRepository(admin),
      stories: createStoryRepository(admin),
      deductCredits,
      refundCredits,
      quota: getAIQuota(),
      now: () => new Date(),
    });
    const generated = await episodes.generate({
      userId: user.id,
      storyId,
      episodeNumber: 3,
      requestId: randomUUID(),
      operation: "episode",
      target: null,
      direction: null,
      baseVersionId: null,
    });
    const edited = await episodes.saveEdit({
      userId: user.id,
      storyId,
      episodeNumber: 3,
      requestId: randomUUID(),
      scriptText: "EPISODE 3 — MY OWN CUT\n\nSCENE 1 — LIGHTHOUSE — NIGHT\nMARA QUINN:\nNot tonight.",
      baseVersionId: generated.versionId,
    });
    expect(edited.versionId).not.toBe(generated.versionId);
    const before = await balanceOf(user.id);
    const ai = new FakeAIProvider().respondWith(answer(3, [3]));

    const outcome = await makeService(ai).generate(draft(user, storyId, storyVersionId));

    expect(outcome).toMatchObject({ status: "completed", replayed: false, skippedCount: 1 });
    expect(await runRow(outcome.runId)).toMatchObject({
      status: "completed",
      kind: "cast_looks",
      story_version_id: storyVersionId,
      episode_versions: [{ episodeNumber: 3, episodeId: generated.episodeId, episodeVersionId: generated.versionId }],
      credits_charged: CAST_COST,
      credits_refunded: false,
      error_code: null,
      provider: "fake",
      model: "fake-model-1",
      prompt_version: AI_OPERATIONS.draftCastLooks.promptVersion,
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(await chargesFor(user.id, outcome.runId)).toEqual([{ type: "generation", amount: -CAST_COST, description: "Cast looks draft" }]);
    expect(await balanceOf(user.id)).toBe(before! - CAST_COST);
    expect(ai.requests[0].prompt).toContain("<scripts>");

    // The owner's page: drafts by name key, the minor skipped.
    await signIn(user);
    const drafts = await getStoryLookDrafts(storyId, storyVersionId);
    expect(Object.keys(drafts!.drafts).sort()).toEqual(["elias venn", "mara quinn"]);
    expect(drafts!.drafts["mara quinn"]).toMatchObject({ runId: outcome.runId, fromCurrentStoryVersion: true, name: "Mara Quinn" });
    expect(Object.keys(drafts!.skipped)).toEqual(["juno park"]);
    expect(drafts!.processing).toBeNull();
    expect(drafts!.lastFailure).toBeNull();

    // Another user reads nothing; the hidden columns stay hidden even from the owner.
    const other = await createUser();
    await signIn(other);
    await expect(getStoryLookDrafts(storyId, storyVersionId)).resolves.toEqual({ drafts: {}, skipped: {}, processing: null, lastFailure: null });
    const owner = await signIn(user);
    const hidden = await owner.from("visual_bible_runs").select("id, request_id").eq("id", outcome.runId);
    expect(hidden.error?.code).toBe("42501");
    const write = await owner.from("visual_bible_runs").update({ credits_refunded: true }).eq("id", outcome.runId).select("id");
    expect(write.error ?? write.data?.length === 0).toBeTruthy();
  });

  it("redrafts one character with its direction, charged the redraft cost; a completed run is frozen", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);

    const outcome = await makeService(new FakeAIProvider().respondWith(answer(1))).generate(
      draft(user, storyId, storyVersionId, { kind: "character_look", characterName: "elias venn", direction: "Older, more weathered." }),
    );

    expect(await runRow(outcome.runId)).toMatchObject({
      status: "completed",
      kind: "character_look",
      target_name_key: "elias venn",
      direction: "Older, more weathered.",
      credits_charged: LOOK_COST,
      result: { characters: [expect.objectContaining({ nameKey: "elias venn", name: "Elias Venn" })], skipped: [] },
    });
    expect(await chargesFor(user.id, outcome.runId)).toEqual([{ type: "generation", amount: -LOOK_COST, description: "Character look redraft" }]);

    // The database keeps a settled run as it is (guard hint), whatever the service role writes.
    const frozen = await admin.from("visual_bible_runs").update({ result: { characters: [], skipped: [] } }).eq("id", outcome.runId);
    expect(frozen.error).toMatchObject({ code: "P0001", hint: "visual_bible_run_settled" });
    expect(await repo.markRefunded(outcome.runId)).toBeUndefined(); // filtered to failed runs: a no-op
    expect((await runRow(outcome.runId))?.credits_refunded).toBe(false);
  });

  it("refuses before anything is claimed or charged: the media gate, a stale page, another run in progress", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const before = await balanceOf(user.id);
    const ai = new FakeAIProvider().respondWith(answer(3));
    const service = makeService(ai);

    gate.refusal = "NO_MEDIA_ACCESS";
    expect(await caught(service.generate(draft(user, storyId, storyVersionId)))).toMatchObject({ code: "NO_MEDIA_ACCESS" });
    gate.refusal = null;

    expect(await caught(service.generate(draft(user, storyId, randomUUID())))).toMatchObject({ code: "STORY_CHANGED" });

    const running = await insertRun(user, storyId, storyVersionId);
    const busy = await caught(service.generate(draft(user, storyId, storyVersionId, { kind: "character_look", characterName: "Mara Quinn" })));
    expect(busy).toBeInstanceOf(VisualBibleError);
    expect(busy).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
    // The page sees the run in progress; the production quota counts it.
    await signIn(user);
    expect((await getStoryLookDrafts(storyId, storyVersionId))!.processing).toMatchObject({ runId: running.id, kind: "cast_looks" });
    expect(await repo.countProcessing(user.id, new Date(Date.now() - VISUAL_BIBLE_STALE_AFTER_MS), 5)).toBe(1);

    expect(ai.requests).toHaveLength(0);
    expect(await balanceOf(user.id)).toBe(before);
    expect((await runsOf(storyId)).map((row) => row.id)).toEqual([running.id]);
  });

  it("refunds a failed run once (provider unavailable twice, a draft that skips everyone), and the page says so", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const before = await balanceOf(user.id);

    const busy = await caught(
      makeService(new FakeAIProvider().failWith("UNAVAILABLE").failWith("UNAVAILABLE")).generate(draft(user, storyId, storyVersionId)),
    );
    expect(busy).toMatchObject({ code: "GENERATOR_BUSY" });
    const refused = await caught(makeService(new FakeAIProvider().respondWith(answer(3, [1, 2, 3]))).generate(draft(user, storyId, storyVersionId)));
    expect(refused).toMatchObject({ code: "REFUSED" });

    const [first, second] = await runsOf(storyId);
    expect(first).toMatchObject({ status: "failed", error_code: "UNAVAILABLE", credits_refunded: true, result: null });
    expect(second).toMatchObject({ status: "failed", error_code: "REFUSED", credits_refunded: true, result: null });
    for (const run of [first, second]) {
      expect(await chargesFor(user.id, run.id)).toEqual([
        { type: "generation", amount: -CAST_COST, description: "Cast looks draft" },
        { type: "refund", amount: CAST_COST, description: "Refund: visual bible draft did not complete" },
      ]);
    }
    expect(await balanceOf(user.id)).toBe(before);

    await signIn(user);
    expect((await getStoryLookDrafts(storyId, storyVersionId))!.lastFailure).toMatchObject({
      runId: second.id,
      errorCode: "REFUSED",
      refunded: true,
      creditsCharged: CAST_COST,
    });
  });

  it("settles an interrupted run as INTERRUPTED (nothing charged: marked refunded once the charge can't still land)", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const interrupted = await insertRun(user, storyId, storyVersionId);
    const later = () => new Date(Date.parse(interrupted.created_at) + VISUAL_BIBLE_STALE_AFTER_MS + 60_000);

    await makeService(null).settleUnfinished(user.id);
    expect((await runRow(interrupted.id))?.status).toBe("processing");

    await makeService(null, later).settleUnfinished(user.id);
    expect(await runRow(interrupted.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(await chargesFor(user.id, interrupted.id)).toEqual([]);
  });

  it("is settled by the maintenance sweep's production wiring when the user never comes back (refunded exactly once)", async () => {
    vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "");
    vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "");
    try {
      const user = await createUser();
      const { storyId, storyVersionId } = await storyWith(user);
      const before = await balanceOf(user.id);
      const stale = new Date(Date.now() - SWEEP_STALE_AFTER_MS - 60_000).toISOString();
      // Charged, then the function died before the answer came back.
      const interrupted = await insertRun(user, storyId, storyVersionId, { created_at: stale, updated_at: stale });
      await deductCredits({
        userId: user.id,
        amount: CAST_COST,
        referenceId: `visual_bible:${interrupted.id}`,
        type: "generation",
        description: "Cast looks draft",
        metadata: { story_id: storyId, visual_bible_run_id: interrupted.id, operation: "cast_looks" },
      });

      const production = createMaintenanceDeps();
      const deps = {
        ...production,
        // Only this test's user: the sweep never settles other rows of the local database.
        findUnsettledUsers: async (...args: Parameters<typeof production.findUnsettledUsers>) =>
          (await production.findUnsettledUsers(...args)).filter((found) => found.userId === user.id),
        drainMediaTombstones: async () => ({ removed: 0, failed: false }),
      };
      const limits = { batchSize: 500, maxUsers: 500, concurrency: 4, timeBudgetMs: 40_000 };

      const first = await runMaintenance(deps, limits);
      expect(first.settlement).toMatchObject({ users: 1, runsFound: { visualBible: 1 }, remainingUsers: 0, progressedUsers: 1 });
      expect(await runRow(interrupted.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
      expect(await chargesFor(user.id, interrupted.id)).toEqual([
        { type: "generation", amount: -CAST_COST, description: "Cast looks draft" },
        { type: "refund", amount: CAST_COST, description: "Refund: visual bible draft did not complete" },
      ]);
      expect(await balanceOf(user.id)).toBe(before);

      const second = await runMaintenance(deps, limits);
      expect(second.settlement).toMatchObject({ users: 0, usersFound: 0 });
      expect(await chargesFor(user.id, interrupted.id)).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("replays a request id without charging again, even once the gate would refuse", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const ai = new FakeAIProvider().respondWith(answer(3));
    const service = makeService(ai);
    const input = draft(user, storyId, storyVersionId);
    const first = await service.generate(input);

    gate.refusal = "MEDIA_UNAVAILABLE";
    await expect(service.generate(input)).resolves.toMatchObject({ runId: first.runId, status: "completed", replayed: true });
    expect(ai.requests).toHaveLength(1);
    expect(await chargesFor(user.id, first.runId)).toHaveLength(1);
  });
  // ------------------------------------------------------------------ locations (phase 2)

  const LOCATIONS_COST = VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS;

  /** FakeAIProvider with a hook that runs before each answer (to race other writes). */
  class HookedProvider extends FakeAIProvider {
    beforeAnswer: (() => Promise<void>) | null = null;

    override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
      await this.beforeAnswer?.();
      return super.generateStructured(request);
    }
  }

  /** A script whose scenes have these places (scene n at index n − 1). */
  function scriptWith(places: [string, EpisodeScript["scenes"][number]["timeOfDay"]][]): EpisodeScript {
    const script = sampleEpisodeScript(places.length);
    places.forEach(([location, timeOfDay], index) => {
      script.scenes[index].location = location;
      script.scenes[index].timeOfDay = timeOfDay;
    });
    return script;
  }

  const THREE_SCENES = scriptWith([
    ["Lighthouse stairwell", "night"],
    ["Town archive", "day"],
    ["Lighthouse stairwell", "night"],
  ]);

  /** Generates (or regenerates) an episode's script through the real Episode Generator (charged like any script). */
  async function generateEpisode(user: TestUser, storyId: string, episodeNumber: number, script: EpisodeScript, baseVersionId: string | null = null) {
    const episodes = createEpisodeService({
      provider: () => new FakeAIProvider().respondWith(script),
      repo: createEpisodeRepository(admin),
      stories: createStoryRepository(admin),
      deductCredits,
      refundCredits,
      quota: getAIQuota(),
      now: () => new Date(),
    });
    return episodes.generate({
      userId: user.id,
      storyId,
      episodeNumber,
      requestId: randomUUID(),
      operation: "episode",
      target: null,
      direction: null,
      baseVersionId,
    });
  }

  const extract = (user: TestUser, storyId: string, storyVersionId: string, overrides: Partial<ExtractLocationsRequest> = {}): ExtractLocationsRequest => ({
    userId: user.id,
    storyId,
    requestId: randomUUID(),
    baseStoryVersionId: storyVersionId,
    ...overrides,
  });

  /** An extraction answer: new locations (existing 0) unless an entry names a saved location's number. */
  function extraction(locations: { existing?: number; name?: string; groups: number[] }[], unplaced: number[] = []) {
    return {
      locations: locations.map((entry) => ({
        existing: entry.existing ?? 0,
        name: entry.existing ? "" : (entry.name ?? `Place ${entry.groups.join("-")}`),
        description: entry.existing ? "" : "A narrow stone stairwell with salt-stained walls and an iron rail.",
        dayNotes: "",
        nightNotes: entry.existing ? "" : "Only the lamp at the top.",
        groups: entry.groups,
      })),
      unplaced,
    };
  }

  /** The story's locations by name (one apply creates its locations in the same instant, so created_at doesn't order them). */
  async function locationsOf(storyId: string) {
    const { data, error } = await admin.from("media_locations").select("*").eq("story_id", storyId).order("name");
    if (error) throw error;
    return data;
  }

  async function mappingsOf(storyId: string) {
    const { data, error } = await admin
      .from("media_location_scenes")
      .select("*")
      .eq("story_id", storyId)
      .order("episode_version_id")
      .order("scene_number");
    if (error) throw error;
    return data;
  }

  const OUTLINE = Array.from({ length: 10 }, (_, index) => index + 1);

  it("extracts locations once charged: new locations and the scenes' mappings in one apply, read back through RLS", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const one = await generateEpisode(user, storyId, 1, THREE_SCENES);
    const two = await generateEpisode(user, storyId, 2, THREE_SCENES);
    const before = await balanceOf(user.id);
    const ai = new FakeAIProvider().respondWith(extraction([{ name: "Lighthouse stairwell", groups: [1] }, { name: "Town archive", groups: [2] }]));

    const outcome = await makeService(ai).extractLocations(extract(user, storyId, storyVersionId));

    expect(outcome).toMatchObject({ status: "completed", replayed: false, summary: { newLocations: 2, mappedScenes: 6, unplacedScenes: 0, keptScenes: 0 } });
    expect(await runRow(outcome.runId)).toMatchObject({
      kind: "locations",
      status: "completed",
      target_name_key: null,
      credits_charged: LOCATIONS_COST,
      episode_versions: [
        { episodeNumber: 1, episodeId: one.episodeId, episodeVersionId: one.versionId },
        { episodeNumber: 2, episodeId: two.episodeId, episodeVersionId: two.versionId },
      ],
      result: { newLocations: [expect.objectContaining({ name: "Lighthouse stairwell" }), expect.objectContaining({ name: "Town archive" })], mappedScenes: 6, unplacedScenes: 0, keptScenes: 0 },
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(await chargesFor(user.id, outcome.runId)).toEqual([{ type: "generation", amount: -LOCATIONS_COST, description: "Location extraction" }]);
    expect(await balanceOf(user.id)).toBe(before! - LOCATIONS_COST);
    const saved = await locationsOf(storyId);
    expect(saved.map((row) => [row.name, row.origin, row.extracted_by_run_id, row.revision])).toEqual([
      ["Lighthouse stairwell", "extracted", outcome.runId, 1],
      ["Town archive", "extracted", outcome.runId, 1],
    ]);
    const mappings = await mappingsOf(storyId);
    expect(mappings).toHaveLength(6);
    expect(mappings.every((row) => row.assigned_by === "ai" && row.run_id === outcome.runId)).toBe(true);
    expect(mappings.find((row) => row.episode_version_id === one.versionId && row.scene_number === 2)).toMatchObject({
      location_id: saved[1].id,
      source_location: "Town archive",
      source_time_of_day: "day",
    });

    // The owner's page: every scene mapped, nothing left to extract.
    await signIn(user);
    const page = await getStoryLocations(storyId, OUTLINE);
    expect(page!.locations.map((location) => [location.name, location.scenes.length])).toEqual([
      ["Lighthouse stairwell", 4],
      ["Town archive", 2],
    ]);
    expect(page!.summary).toEqual({ scenes: 6, mapped: 6, carried: 0, noLocation: 0, outdated: 0, notMapped: 0, unmapped: 0 });
    expect(page!.lastFailure).toBeNull();
    await expect(makeService(new FakeAIProvider()).extractLocations(extract(user, storyId, storyVersionId))).rejects.toMatchObject({
      code: "NOTHING_TO_EXTRACT",
    });

    // Another user reads nothing; the owner can't write either table.
    const other = await createUser();
    await signIn(other);
    expect(await getStoryLocations(storyId, OUTLINE)).toMatchObject({ locations: [], noLocation: [], notMapped: [], summary: { scenes: 0 } });
    const owner = await signIn(user);
    const rename = await owner.from("media_locations").update({ name: "Mine now" }).eq("id", saved[0].id).select("id");
    expect(rename.error ?? rename.data?.length === 0).toBeTruthy();
    const remap = await owner.from("media_location_scenes").delete().eq("story_id", storyId).select("scene_number");
    expect(remap.error ?? remap.data?.length === 0).toBeTruthy();
    const merge = await owner.rpc("media_merge_locations", { p_user_id: user.id, p_source_id: saved[0].id, p_target_id: saved[1].id, p_source_revision: 1 });
    expect(merge.error).not.toBeNull();
    expect(await locationsOf(storyId)).toHaveLength(2);
  });

  it("free edits against the real guards: add and save (compare-and-swap), move a scene, merge (every version, who assigned kept), remove", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const one = await generateEpisode(user, storyId, 1, THREE_SCENES);
    const service = makeService(new FakeAIProvider().respondWith(extraction([{ name: "Stairwell", groups: [1] }, { name: "Archive", groups: [2] }])));
    await service.extractLocations(extract(user, storyId, storyVersionId));
    const before = await balanceOf(user.id);
    const [archive, stairwell] = await locationsOf(storyId);
    const base = { userId: user.id, storyId };

    await expect(service.createLocation({ ...base, name: "Harbor", description: "Wet granite.", dayNotes: "", nightNotes: "" })).resolves.toEqual({ changed: true });
    await expect(service.createLocation({ ...base, name: "harbor", description: "", dayNotes: "", nightNotes: "" })).rejects.toMatchObject({
      code: "LOCATION_NAME_TAKEN",
    });
    const harbor = (await locationsOf(storyId)).find((row) => row.name === "Harbor")!;
    expect(harbor).toMatchObject({ origin: "user", revision: 1, extracted_by_run_id: null });

    const save = { ...base, locationId: harbor.id, name: "Harbor wall", description: "Wet granite, gulls.", dayNotes: "", nightNotes: "Sodium lamps." };
    await expect(service.updateLocation({ ...save, shownRevision: 1 })).resolves.toEqual({ changed: true });
    await expect(service.updateLocation({ ...save, shownRevision: 1, description: "A stale tab." })).rejects.toMatchObject({ code: "LOCATION_CHANGED" });
    await expect(service.updateLocation({ ...save, shownRevision: 2, name: "ARCHIVE" })).rejects.toMatchObject({ code: "LOCATION_NAME_TAKEN" });
    expect((await locationsOf(storyId)).find((row) => row.id === harbor.id)).toMatchObject({ name: "Harbor wall", revision: 2 });

    // Move scene 2 (the archive's, by the AI) to the harbor, and scene 3 to "No location".
    const move = { ...base, episodeId: one.episodeId, episodeVersionId: one.versionId };
    await expect(service.moveScene({ ...move, sceneNumber: 2, locationId: harbor.id })).resolves.toEqual({ changed: true });
    await expect(service.moveScene({ ...move, sceneNumber: 3, locationId: null })).resolves.toEqual({ changed: true });
    await expect(service.moveScene({ ...move, sceneNumber: 3, locationId: null })).resolves.toEqual({ changed: false });
    await expect(service.moveScene({ ...move, episodeVersionId: randomUUID(), sceneNumber: 1, locationId: null })).rejects.toMatchObject({
      code: "SCRIPT_CHANGED",
    });
    const moved = await mappingsOf(storyId);
    expect(moved.map((row) => [row.scene_number, row.location_id, row.assigned_by, row.run_id === null])).toEqual([
      [1, stairwell.id, "ai", false],
      [2, harbor.id, "user", true],
      [3, null, "user", true],
    ]);

    // Merge the stairwell into the harbor: its scene follows (still the AI's), the stairwell goes, the harbor's text stays.
    await expect(service.mergeLocations({ ...base, sourceId: stairwell.id, sourceRevision: 2, targetId: harbor.id })).rejects.toMatchObject({
      code: "LOCATION_CHANGED",
    });
    await expect(service.mergeLocations({ ...base, sourceId: stairwell.id, sourceRevision: 1, targetId: harbor.id })).resolves.toEqual({ changed: true });
    expect((await locationsOf(storyId)).map((row) => row.name).sort()).toEqual(["Archive", "Harbor wall"]);
    expect((await mappingsOf(storyId)).map((row) => [row.scene_number, row.location_id, row.assigned_by])).toEqual([
      [1, harbor.id, "ai"],
      [2, harbor.id, "user"],
      [3, null, "user"],
    ]);
    expect((await locationsOf(storyId)).find((row) => row.id === harbor.id)).toMatchObject({ description: "Wet granite, gulls.", revision: 2 });

    // Remove the harbor: its mappings go, its scenes are unmapped again; the archive (no scenes now) stays.
    await expect(service.removeLocation({ ...base, locationId: harbor.id, shownRevision: 2 })).resolves.toEqual({ changed: true });
    expect((await mappingsOf(storyId)).map((row) => row.scene_number)).toEqual([3]);
    await signIn(user);
    const page = await getStoryLocations(storyId, OUTLINE);
    expect(page!.locations.map((location) => [location.id, location.scenes.length])).toEqual([[archive.id, 0]]);
    expect(page!.notMapped.map((scene) => scene.sceneNumber)).toEqual([1, 2]);
    expect(page!.noLocation.map((scene) => scene.sceneNumber)).toEqual([3]);
    // Free: nothing charged by the edits.
    expect(await balanceOf(user.id)).toBe(before);
  });

  it("carries mappings to a newer generated script (the guard checks every snapshot); an extraction then maps only what's left", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const first = await generateEpisode(user, storyId, 1, THREE_SCENES);
    await makeService(new FakeAIProvider().respondWith(extraction([{ name: "Stairwell", groups: [1] }, { name: "Archive", groups: [2] }]))).extractLocations(
      extract(user, storyId, storyVersionId),
    );
    const [archive, stairwell] = await locationsOf(storyId);
    // A regenerated script: scene 1 the same place (another spelling), scene 2 moved, scene 3 the same.
    const next = scriptWith([
      ["LIGHTHOUSE  stairwell", "night"],
      ["Harbor wall", "day"],
      ["Lighthouse stairwell", "night"],
    ]);
    const second = await generateEpisode(user, storyId, 1, next, first.versionId);
    const service = makeService(new FakeAIProvider().respondWith(extraction([{ name: "Harbor wall", groups: [1] }])));

    await expect(service.carryLocationScenes(user.id, storyId)).resolves.toBe(2);
    await expect(service.carryLocationScenes(user.id, storyId)).resolves.toBe(0);
    const carried = (await mappingsOf(storyId)).filter((row) => row.episode_version_id === second.versionId);
    expect(carried.map((row) => [row.scene_number, row.assigned_by, row.location_id, row.source_location])).toEqual([
      [1, "carried", stairwell.id, "LIGHTHOUSE  stairwell"],
      [3, "carried", stairwell.id, "Lighthouse stairwell"],
    ]);

    await signIn(user);
    const page = await getStoryLocations(storyId, OUTLINE);
    expect(page!.summary).toMatchObject({ scenes: 3, carried: 2, outdated: 1, unmapped: 1 });
    const archiveCard = page!.locations.find((location) => location.id === archive.id)!;
    expect(archiveCard.scenes).toEqual([]);
    expect(archiveCard.earlierScenes).toEqual([
      expect.objectContaining({ sceneNumber: 2, status: "outdated", location: "Harbor wall", earlier: expect.objectContaining({ location: "Town archive" }) }),
    ]);

    const outcome = await service.extractLocations(extract(user, storyId, storyVersionId));
    expect(outcome.summary).toEqual({ newLocations: 1, mappedScenes: 1, unplacedScenes: 0, keptScenes: 0 });
    // The earlier script's mappings are history, kept as they were.
    expect((await mappingsOf(storyId)).filter((row) => row.episode_version_id === first.versionId)).toHaveLength(3);
  });

  it("refunds an extraction whose answer no longer fits once the story filled up with locations meanwhile (nothing applied)", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    await generateEpisode(user, storyId, 1, THREE_SCENES);
    const before = await balanceOf(user.id);
    const ai = new HookedProvider().respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    ai.beforeAnswer = async () => {
      const rows = Array.from({ length: VISUAL_BIBLE_LOCATION_LIMITS.perStory }, (_, index) => ({ user_id: user.id, story_id: storyId, name: `By hand ${index + 1}` }));
      const { error } = await admin.from("media_locations").insert(rows);
      if (error) throw error;
    };

    expect(await caught(makeService(ai).extractLocations(extract(user, storyId, storyVersionId)))).toMatchObject({ code: "SAVE_FAILED" });

    const [run] = (await runsOf(storyId)).filter((row) => row.kind === "locations");
    expect(run).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(await chargesFor(user.id, run.id)).toEqual([
      { type: "generation", amount: -LOCATIONS_COST, description: "Location extraction" },
      { type: "refund", amount: LOCATIONS_COST, description: "Refund: visual bible draft did not complete" },
    ]);
    expect(await balanceOf(user.id)).toBe(before);
    expect(await mappingsOf(storyId)).toEqual([]);
    expect(await locationsOf(storyId)).toHaveLength(VISUAL_BIBLE_LOCATION_LIMITS.perStory);
    await signIn(user);
    expect((await getStoryLocations(storyId, OUTLINE))!.lastFailure).toMatchObject({ runId: run.id, kind: "locations", errorCode: "SAVE_FAILED", refunded: true });
  });

  it("counts an extraction in progress like any run: one per story, the production quota and the sweep's settle see it", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    const running = await insertRun(user, storyId, storyVersionId, {
      kind: "locations",
      credits_charged: LOCATIONS_COST,
      prompt_version: AI_OPERATIONS.extractLocations.promptVersion,
      schema_version: AI_OPERATIONS.extractLocations.schemaVersion,
    });

    expect(await caught(makeService(new FakeAIProvider()).generate(draft(user, storyId, storyVersionId)))).toMatchObject({
      code: "GENERATION_IN_PROGRESS",
    });
    expect(await repo.countProcessing(user.id, new Date(Date.now() - VISUAL_BIBLE_STALE_AFTER_MS), 5)).toBe(1);
    await signIn(user);
    expect((await getStoryLocations(storyId, OUTLINE))!.processing).toMatchObject({ runId: running.id, kind: "locations" });
    // The looks' section never mistakes it for a looks run.
    expect((await getStoryLookDrafts(storyId, storyVersionId))!.processing).toBeNull();

    const later = () => new Date(Date.parse(running.created_at) + VISUAL_BIBLE_STALE_AFTER_MS + 60_000);
    await makeService(null, later).settleUnfinished(user.id);
    expect(await runRow(running.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
  });

  it("refuses a redraft of a character the current cast draft skipped as a minor, before claiming (the page's rule)", async () => {
    const user = await createUser();
    const { storyId, storyVersionId } = await storyWith(user);
    await makeService(new FakeAIProvider().respondWith(answer(3, [3]))).generate(draft(user, storyId, storyVersionId));
    const before = await balanceOf(user.id);
    const ai = new FakeAIProvider().respondWith(answer(1));

    expect(
      await caught(makeService(ai).generate(draft(user, storyId, storyVersionId, { kind: "character_look", characterName: "Juno Park" }))),
    ).toMatchObject({ code: "CHARACTER_SKIPPED_MINOR" });

    expect(ai.requests).toHaveLength(0);
    expect(await balanceOf(user.id)).toBe(before);
    expect(await runsOf(storyId)).toHaveLength(1);
    await signIn(user);
    expect(Object.keys((await getStoryLookDrafts(storyId, storyVersionId))!.skipped)).toEqual(["juno park"]);
  });
});
