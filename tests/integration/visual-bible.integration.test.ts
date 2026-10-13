/**
 * Visual bible integration tests (review item R-15, phase 1: character
 * looks): the REAL visual-bible service, its repository, the story, episode
 * and media repositories, the credit service, the production AI quota and
 * the database (local Supabase stack), with the AI provider replaced by a
 * scriptable fake (tests/support/fake-ai.ts) and the media gate injected (the
 * media configuration isn't part of this suite). No network calls to an AI
 * vendor and no API key are needed.
 *
 * Drafts are read back through real signed-in RLS clients
 * (lib/db/visual-bible.ts); only the session lookup is substituted, so RLS
 * stays the final authority.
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
import { VISUAL_BIBLE_CREDIT_COSTS } from "@/lib/config/credits";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { deductCredits, getBalance, initializeCredits, refundCredits } from "@/lib/credits/service";
import { createStory } from "@/lib/db/stories";
import { getStoryLookDrafts } from "@/lib/db/visual-bible";
import { createEpisodeRepository } from "@/lib/episodes/repository";
import { createEpisodeService } from "@/lib/episodes/service";
import { createMediaRepository } from "@/lib/media/repository";
import { SWEEP_STALE_AFTER_MS, createMaintenanceDeps, runMaintenance } from "@/lib/ops/maintenance";
import { createStoryRepository } from "@/lib/stories/repository";
import type { CreateStoryInput } from "@/lib/validation/story";
import { VisualBibleError } from "@/lib/visual-bible/errors";
import { createVisualBibleRepository, type VisualBibleRepository } from "@/lib/visual-bible/repository";
import { createVisualBibleService, type DraftLooksRequest, type VisualBibleGateRefusal } from "@/lib/visual-bible/service";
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
});
