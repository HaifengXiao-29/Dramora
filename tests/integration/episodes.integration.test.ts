/**
 * Episode Generator integration tests: the REAL episode service, repositories,
 * credit service and database (local Supabase stack), with the AI provider
 * replaced by a scriptable fake (tests/support/fake-ai.ts). No network calls
 * to an AI vendor and no API key are needed.
 *
 * Stories are created, and episodes read and restored, through real
 * signed-in RLS clients (lib/db/*); only the session lookup is substituted,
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
import type { EpisodeScript, ScriptLine } from "@/lib/ai/schemas/episode";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { CREDIT_COSTS, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { EPISODE_GENERATION_STALE_AFTER_MS, EPISODE_LIMITS } from "@/lib/config/episodes";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { deductCredits, getBalance, grantCredits, initializeCredits, refundCredits } from "@/lib/credits/service";
import {
  listEpisodeVersions,
  listStoryEpisodes,
  readEpisode,
  readEpisodeVersion,
  setCurrentEpisodeVersion,
} from "@/lib/db/episodes";
import { createStory } from "@/lib/db/stories";
import { EpisodeError } from "@/lib/episodes/errors";
import { createEpisodeRepository, type EpisodeRepository } from "@/lib/episodes/repository";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import {
  createEpisodeService,
  type GenerateEpisodeRequest,
  type SaveEpisodeEditRequest,
} from "@/lib/episodes/service";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { createStoryService } from "@/lib/stories/service";
import type { CreateStoryInput } from "@/lib/validation/story";
import type { Database, Json } from "@/types/database";

import {
  FakeAIProvider,
  sampleEpisodeOutline,
  sampleEpisodeScript,
  sampleScene,
  sampleStoryBible,
} from "../support/fake-ai";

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

const EPISODE_COST = CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
const SCENE_COST = CREDIT_COSTS.REGENERATE_EPISODE_SCENE;
const STORY_COST = CREDIT_COSTS.GENERATE_STORY;
const OUTLINE_COST = 20;
const PREMISE = "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.";

type TestUser = { id: string; email: string; password: string };
type GenerationInput = Omit<GenerateEpisodeRequest, "baseVersionId"> & { baseVersionId?: string | null };
type EditInput = Omit<SaveEpisodeEditRequest, "baseVersionId"> & { baseVersionId?: string };

const withOutline = (count = 10): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });

describe.skipIf(!runnable)("episode generator integration (local Supabase + fake AI)", () => {
  let admin: SupabaseClient<Database>;
  let repo: EpisodeRepository;
  let storyRepo: StoryRepository;
  const users: TestUser[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    repo = createEpisodeRepository(admin);
    storyRepo = createStoryRepository(admin);
  });

  afterEach(() => {
    session.context = null;
  });

  afterAll(async () => {
    // Cascades to stories, episodes, versions and credits.
    for (const user of users) await admin.auth.admin.deleteUser(user.id);
  });

  // ------------------------------------------------------------------ helpers

  async function createUser(): Promise<TestUser> {
    const email = `episodes-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    const user = { id: data.user.id, email, password };
    users.push(user);
    await initializeCredits(user.id);
    return user;
  }

  async function signedInClient(user: TestUser): Promise<SupabaseClient<Database>> {
    const client = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    return client;
  }

  /** Makes `client` the session that lib/db/* reads with, claiming to be `userId`. */
  function actAs(client: SupabaseClient<Database>, userId: string) {
    session.context = { supabase: client as unknown as AuthContext["supabase"], user: { id: userId, email: null } };
  }

  async function signIn(user: TestUser) {
    const client = await signedInClient(user);
    actAs(client, user.id);
    return client;
  }

  async function episodeRow(storyId: string, episodeNumber = 3) {
    const { data, error } = await admin
      .from("episodes")
      .select("*")
      .eq("story_id", storyId)
      .eq("episode_number", episodeNumber)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  /**
   * The episode service, as a freshly loaded page calls it: a request that
   * doesn't say which version the user saw gets the episode's current one.
   */
  function makeService(provider: FakeAIProvider | null) {
    const service = createEpisodeService({
      provider: () => provider,
      repo,
      stories: storyRepo,
      deductCredits,
      refundCredits,
      // The production quota: running runs counted in the database, budgets in rate_limit_counters.
      quota: getAIQuota(),
      now: () => new Date(),
    });
    const current = async (storyId: string, episodeNumber: number) =>
      (await episodeRow(storyId, episodeNumber))?.current_version_id ?? null;
    return {
      ...service,
      generate: async (request: GenerationInput) =>
        service.generate({
          ...request,
          baseVersionId:
            request.baseVersionId === undefined ? await current(request.storyId, request.episodeNumber) : request.baseVersionId,
        }),
      saveEdit: async (request: EditInput) =>
        service.saveEdit({
          ...request,
          baseVersionId: request.baseVersionId ?? (await current(request.storyId, request.episodeNumber)) ?? randomUUID(),
        }),
    };
  }

  function brief(overrides: Partial<CreateStoryInput> = {}): CreateStoryInput {
    return {
      requestId: randomUUID(),
      intent: "generate",
      projectId: null,
      sourceAnalysisId: null,
      title: "The Lighthouse Ledger",
      premise: PREMISE,
      genre: "mystery",
      tone: "Tense, bittersweet",
      targetAudience: "Adults who like small-town mysteries",
      platform: "tiktok",
      episodeCount: 10,
      episodeLengthSeconds: 90,
      ...overrides,
    };
  }

  /** Creates the user's story (brief only) through their RLS session. */
  async function createUserStory(user: TestUser, overrides: Partial<CreateStoryInput> = {}): Promise<string> {
    await signIn(user);
    const { id } = await createStory(brief(overrides));
    session.context = null;
    return id;
  }

  /** A story whose current version has `content`, written as the Story Generator would (no charge). */
  async function storyWith(user: TestUser, content: StoryContent, overrides: Partial<CreateStoryInput> = {}) {
    const storyId = await createUserStory(user, overrides);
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
    const completed = await admin
      .from("story_versions")
      .update({ status: "completed", content: content as unknown as Json })
      .eq("id", data.id);
    if (completed.error) throw completed.error;
    return { storyId, storyVersionId: data.id };
  }

  function generation(user: TestUser, storyId: string, overrides: Partial<GenerationInput> = {}): GenerationInput {
    return {
      userId: user.id,
      storyId,
      episodeNumber: 3,
      requestId: randomUUID(),
      operation: "episode",
      target: null,
      direction: null,
      ...overrides,
    };
  }

  function edit(user: TestUser, storyId: string, overrides: Partial<EditInput> = {}): EditInput {
    return {
      userId: user.id,
      storyId,
      episodeNumber: 3,
      requestId: randomUUID(),
      scriptText: "EPISODE 3 — MY OWN CUT\n\nSCENE 1 — LIGHTHOUSE — NIGHT\nMARA QUINN:\nNot tonight.",
      ...overrides,
    };
  }

  /** A story with an outline whose episode 3 has a script (version 1, charged as usual). */
  async function scriptedEpisode(user: TestUser, script: EpisodeScript = sampleEpisodeScript(3)) {
    const { storyId } = await storyWith(user, withOutline(10));
    const outcome = await makeService(new FakeAIProvider().respondWith(script)).generate(generation(user, storyId));
    return { storyId, episodeId: outcome.episodeId, versionId: outcome.versionId };
  }

  async function versionsOf(episodeId: string) {
    const { data, error } = await admin
      .from("episode_versions")
      .select(
        "id, kind, target, status, version_number, base_version_id, story_version_id, credits_charged, credits_refunded, error_code, direction, content, script_text, provider, model, prompt_version, schema_version, input_tokens, output_tokens",
      )
      .eq("episode_id", episodeId)
      .order("created_at");
    if (error) throw error;
    return data;
  }

  /** The user's whole ledger, oldest first. */
  async function ledger(userId: string) {
    const { data, error } = await admin
      .from("credit_transactions")
      .select("type, amount, reference_id")
      .eq("user_id", userId)
      .order("seq");
    if (error) throw error;
    return data;
  }

  /** Ledger entries for one script change (reference "episode:{version id}"). */
  async function chargesFor(userId: string, versionId: string) {
    return (await ledger(userId))
      .filter((entry) => entry.reference_id === `episode:${versionId}`)
      .map(({ type, amount }) => ({ type, amount }));
  }

  async function balanceOf(userId: string) {
    return (await getBalance(userId))?.balance;
  }

  async function caught(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => null,
      (error: unknown) => error,
    );
  }

  /** A change of the episode in progress, as a running request leaves it. */
  async function claimRunning(user: TestUser, episodeId: string) {
    const claimed = await repo.claimVersion({
      userId: user.id,
      episodeId,
      requestId: randomUUID(),
      kind: "scene",
      target: 1,
      baseVersionId: null,
      storyVersionId: null,
      direction: null,
      creditsCharged: SCENE_COST,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.regenerateEpisodeScene.promptVersion,
      schemaVersion: AI_OPERATIONS.regenerateEpisodeScene.schemaVersion,
    });
    expect(claimed).toMatchObject({ status: "processing" });
    return claimed as { id: string };
  }

  // ------------------------------------------------------------ paid workflow

  describe("episode workflow", () => {
    it("writes an episode (10), regenerates a scene (3) and saves a free edit as numbered versions; restores; builds on the restored one", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);

      // Bible and outline through the real Story Generator.
      const storyAi = new FakeAIProvider().respondWith(sampleStoryBible()).respondWith(sampleEpisodeOutline(10));
      const storyService = createStoryService({
        provider: () => storyAi,
        repo: storyRepo,
        findAnalysis: async () => null,
        deductCredits,
        refundCredits,
        quota: getAIQuota(),
        now: () => new Date(),
      });
      const bible = await storyService.generate({
        userId: user.id,
        storyId,
        requestId: randomUUID(),
        operation: "story",
        target: null,
        direction: null,
        baseVersionId: null,
        shownEpisodeCount: null,
      });
      const outline = await storyService.generate({
        userId: user.id,
        storyId,
        requestId: randomUUID(),
        operation: "outline",
        target: null,
        direction: null,
        baseVersionId: bible.versionId,
        shownEpisodeCount: 10,
      });
      const afterStory = FREE_SIGNUP_CREDITS - STORY_COST - OUTLINE_COST;
      expect(await balanceOf(user.id)).toBe(afterStory);

      const rewrittenScene = { ...sampleScene(2), location: "Ferry deck", summary: "Elias corners Mara on the last ferry." };
      const ai = new FakeAIProvider().respondWith(sampleEpisodeScript(3)).respondWith({ scene: rewrittenScene });
      const service = makeService(ai);

      // Episode 3's script: charged 10 once, version 1, current, screenplay rendered.
      const v1 = await service.generate(generation(user, storyId));
      expect(v1).toMatchObject({ status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(afterStory - EPISODE_COST);
      expect(await chargesFor(user.id, v1.versionId)).toEqual([{ type: "generation", amount: -EPISODE_COST }]);
      const episode = await episodeRow(storyId, 3);
      expect(episode).toMatchObject({
        id: v1.episodeId,
        user_id: user.id,
        story_id: storyId,
        episode_number: 3,
        current_version_id: v1.versionId,
      });
      const [first] = await versionsOf(v1.episodeId);
      expect(first).toMatchObject({
        id: v1.versionId,
        kind: "episode",
        target: null,
        status: "completed",
        version_number: 1,
        base_version_id: null,
        story_version_id: outline.versionId,
        credits_charged: EPISODE_COST,
        credits_refunded: false,
        content: sampleEpisodeScript(3),
        script_text: renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 }),
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.generateEpisodeScript.promptVersion,
        schema_version: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
        input_tokens: 1200,
        output_tokens: 900,
      });
      expect(first.script_text?.startsWith("EPISODE 3 — THE LEDGER TURNS\n")).toBe(true);

      // Scene 2: charged 3.
      const v2 = await service.generate(
        generation(user, storyId, { operation: "scene", target: 2, direction: "Move it to the ferry." }),
      );
      expect(await chargesFor(user.id, v2.versionId)).toEqual([{ type: "generation", amount: -SCENE_COST }]);

      // An edit of the screenplay: free, no ledger entry.
      const v3 = await service.saveEdit(edit(user, storyId, { scriptText: "My own cut." }));
      expect(v3).toMatchObject({ episodeId: v1.episodeId, status: "completed", replayed: false });
      expect(await chargesFor(user.id, v3.versionId)).toEqual([]);
      expect(await balanceOf(user.id)).toBe(afterStory - EPISODE_COST - SCENE_COST);
      expect(ai.requests.map((sent) => sent.operation)).toEqual(["generateEpisodeScript", "regenerateEpisodeScene"]);
      expect(ai.requests[0].prompt).toContain("Task: write the script of episode 3,");

      const withScene = sampleEpisodeScript(3);
      withScene.scenes[1] = rewrittenScene;
      const rows = await versionsOf(v1.episodeId);
      expect(rows.map((row) => [row.kind, row.target, row.status, row.version_number, row.credits_charged, row.base_version_id])).toEqual([
        ["episode", null, "completed", 1, EPISODE_COST, null],
        ["scene", 2, "completed", 2, SCENE_COST, v1.versionId],
        ["edit", null, "completed", 3, 0, v2.versionId],
      ]);
      expect(rows.map((row) => row.content)).toEqual([sampleEpisodeScript(3), withScene, withScene]);
      expect(rows.map((row) => row.script_text)).toEqual([
        renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 }),
        renderScreenplay(withScene, { episodeNumber: 3 }),
        "My own cut.",
      ]);
      expect(rows[2]).toMatchObject({
        provider: null,
        model: null,
        prompt_version: null,
        schema_version: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
        credits_refunded: false,
      });
      expect((await episodeRow(storyId))?.current_version_id).toBe(v3.versionId);

      // The user reads the episode, its history and every snapshot through RLS.
      await signIn(user);
      expect(await listStoryEpisodes(storyId)).toEqual([
        {
          id: v1.episodeId,
          storyId,
          episodeNumber: 3,
          currentVersionId: v3.versionId,
          processing: false,
          updatedAt: expect.any(String),
        },
      ]);
      expect(await readEpisode(storyId, 3)).toMatchObject({ id: v1.episodeId, currentVersionId: v3.versionId });
      expect(await readEpisode(storyId, 4)).toBeNull();
      const history = await listEpisodeVersions(v1.episodeId);
      expect(history.map((version) => [version.versionNumber, version.kind, version.status, version.creditsCharged])).toEqual([
        [3, "edit", "completed", 0],
        [2, "scene", "completed", SCENE_COST],
        [1, "episode", "completed", EPISODE_COST],
      ]);
      expect(history[1]).toMatchObject({ target: 2, direction: "Move it to the ferry.", baseVersionId: v1.versionId });
      expect(await readEpisodeVersion(v1.episodeId, v1.versionId)).toMatchObject({
        script: sampleEpisodeScript(3),
        scriptText: renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 }),
      });
      expect(await readEpisodeVersion(v1.episodeId, v3.versionId)).toMatchObject({ script: withScene, scriptText: "My own cut." });

      // Restoring an earlier version makes it current again; nothing is deleted.
      expect(await setCurrentEpisodeVersion(v1.episodeId, v1.versionId)).toBe("restored");
      expect((await readEpisode(storyId, 3))?.currentVersionId).toBe(v1.versionId);
      expect(await setCurrentEpisodeVersion(v1.episodeId, randomUUID())).toBe("not_found");
      expect((await readEpisode(storyId, 3))?.currentVersionId).toBe(v1.versionId);
      expect(await listEpisodeVersions(v1.episodeId)).toHaveLength(3);
      session.context = null;

      // The next change builds on the restored version; earlier snapshots never change.
      const ai2 = new FakeAIProvider().respondWith({ scene: sampleScene(1) });
      const v4 = await makeService(ai2).generate(generation(user, storyId, { operation: "scene", target: 1 }));
      const after = await versionsOf(v1.episodeId);
      expect(after.slice(0, 3)).toEqual(rows);
      expect(after[3]).toMatchObject({ id: v4.versionId, base_version_id: v1.versionId, version_number: 4 });
      expect((after[3].content as unknown as EpisodeScript).scenes[1]).toEqual(sampleScene(2));
      expect(await balanceOf(user.id)).toBe(afterStory - EPISODE_COST - 2 * SCENE_COST);
      expect((await ledger(user.id)).map((entry) => entry.type)).toEqual([
        "initial_grant",
        "generation",
        "generation",
        "generation",
        "generation",
        "generation",
      ]);
    });

    it("rewrites only a scene's dialogue (3) as a 'dialogue' version of that scene; invalid answers are refunded; a scene without dialogue is refused uncharged", async () => {
      const user = await createUser();
      const script = sampleEpisodeScript(3);
      script.scenes[2].lines = [{ kind: "action", character: null, text: "Silence. The tide comes in.", direction: null }];
      const { storyId, episodeId, versionId: v1 } = await scriptedEpisode(user, script);
      const before = FREE_SIGNUP_CREDITS - EPISODE_COST;
      expect(await balanceOf(user.id)).toBe(before);

      const ai = new FakeAIProvider().respondWith({
        dialogue: [
          { index: 2, text: "Ink dries. People don't.", direction: null, character: "Intruder" },
          { index: 1, text: "She was buried when you signed.", direction: "low, shaking" },
        ],
      });
      const v2 = await makeService(ai).generate(generation(user, storyId, { operation: "dialogue", target: 2, direction: "Colder." }));

      const expected = structuredClone(script);
      expected.scenes[1].lines[1] = { ...expected.scenes[1].lines[1], text: "She was buried when you signed.", direction: "low, shaking" };
      expected.scenes[1].lines[2] = { ...expected.scenes[1].lines[2], text: "Ink dries. People don't.", direction: null };
      const rows = await versionsOf(episodeId);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        id: v2.versionId,
        kind: "dialogue",
        target: 2,
        status: "completed",
        version_number: 2,
        base_version_id: v1,
        direction: "Colder.",
        credits_charged: SCENE_COST,
        credits_refunded: false,
        content: expected,
        script_text: renderScreenplay(expected, { episodeNumber: 3 }),
        prompt_version: AI_OPERATIONS.regenerateEpisodeDialogue.promptVersion,
        schema_version: AI_OPERATIONS.regenerateEpisodeDialogue.schemaVersion,
      });
      expect(ai.requests.map((sent) => sent.operation)).toEqual(["regenerateEpisodeDialogue"]);
      expect(await chargesFor(user.id, v2.versionId)).toEqual([{ type: "generation", amount: -SCENE_COST }]);
      expect(await balanceOf(user.id)).toBe(before - SCENE_COST);
      expect((await episodeRow(storyId))?.current_version_id).toBe(v2.versionId);

      // The user reads it through RLS like any other version.
      await signIn(user);
      const [latest] = await listEpisodeVersions(episodeId);
      expect(latest).toMatchObject({ id: v2.versionId, kind: "dialogue", target: 2, versionNumber: 2, creditsCharged: SCENE_COST });
      expect(await readEpisodeVersion(episodeId, v2.versionId)).toMatchObject({ script: expected });
      session.context = null;

      // An action line instead of the dialogue, twice: failed, refunded, nothing else changes.
      const wrong = { dialogue: [{ index: 0, text: "Explosions.", direction: null }] };
      const ai2 = new FakeAIProvider().respondWith(wrong).respondWith(wrong);
      expect(await caught(makeService(ai2).generate(generation(user, storyId, { operation: "dialogue", target: 1 })))).toMatchObject({
        code: "GENERATION_FAILED",
      });
      const failed = (await versionsOf(episodeId))[2];
      expect(failed).toMatchObject({ kind: "dialogue", target: 1, status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null });
      expect(await chargesFor(user.id, failed.id)).toEqual([
        { type: "generation", amount: -SCENE_COST },
        { type: "refund", amount: SCENE_COST },
      ]);
      expect(await balanceOf(user.id)).toBe(before - SCENE_COST);

      // Scene 3 has no dialogue: refused before anything is written, charged or sent.
      const ai3 = new FakeAIProvider();
      expect(await caught(makeService(ai3).generate(generation(user, storyId, { operation: "dialogue", target: 3 })))).toMatchObject({
        code: "NO_DIALOGUE",
      });
      expect(ai3.requests).toHaveLength(0);
      expect(await versionsOf(episodeId)).toHaveLength(3);
      expect(await balanceOf(user.id)).toBe(before - SCENE_COST);
      expect((await episodeRow(storyId))?.current_version_id).toBe(v2.versionId);
    });

    it("refuses an episode the outline doesn't have, a story without an outline, and a scene of an unwritten episode — no row, no charge", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(5), { episodeCount: 5 });
      const { storyId: noOutline } = await storyWith(user, { bible: sampleStoryBible(), outline: null });
      const ai = new FakeAIProvider();
      const service = makeService(ai);

      expect(await caught(service.generate(generation(user, storyId, { episodeNumber: 6 })))).toMatchObject({
        code: "EPISODE_NOT_FOUND",
      });
      expect(await caught(service.generate(generation(user, noOutline)))).toMatchObject({ code: "OUTLINE_REQUIRED" });
      expect(await caught(service.generate(generation(user, storyId, { operation: "scene", target: 1 })))).toMatchObject({
        code: "NOT_READY",
      });
      expect(await caught(service.saveEdit(edit(user, storyId)))).toMatchObject({ code: "NOT_READY" });

      expect(ai.requests).toHaveLength(0);
      const { data: episodes } = await admin.from("episodes").select("id").eq("user_id", user.id);
      expect(episodes).toEqual([]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    });

    it("stores a script whose screenplay is as long as allowed (with the longest episode heading)", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(20), { episodeCount: 20 });
      // 12 scenes filled with 400-character action lines up to the validation limit.
      const script = sampleEpisodeScript(EPISODE_LIMITS.scenesMax);
      const line = (text: string): ScriptLine => ({ kind: "action", character: null, text, direction: null });
      const limit = EPISODE_LIMITS.scriptTextMax - 200;
      let filler: ScriptLine | null = null;
      for (let round = 0; round < 25 && renderScreenplay(script).length < limit; round++) {
        for (const scene of script.scenes) {
          if (renderScreenplay(script).length >= limit) break;
          filler = line("x".repeat(400));
          scene.lines.push(filler);
        }
      }
      filler!.text = "x".repeat(400 - (renderScreenplay(script).length - limit));
      expect(renderScreenplay(script)).toHaveLength(limit);

      const outcome = await makeService(new FakeAIProvider().respondWith(script)).generate(
        generation(user, storyId, { episodeNumber: 20 }),
      );

      expect(outcome.status).toBe("completed");
      const [row] = await versionsOf(outcome.episodeId);
      expect(row.script_text?.length).toBe(limit + "EPISODE 20 — ".length);
      expect(row.script_text!.length).toBeLessThanOrEqual(EPISODE_LIMITS.scriptTextMax);
      expect(row.content).toEqual(script);
    });
  });

  // ---------------------------------------------------------------- failures

  describe("failures and refunds", () => {
    it.each([
      { name: "a provider timeout", script: (ai: FakeAIProvider) => ai.failWith("TIMEOUT"), errorCode: "TIMEOUT", userError: "GENERATION_FAILED" },
      { name: "a rate limit", script: (ai: FakeAIProvider) => ai.failWith("RATE_LIMITED"), errorCode: "RATE_LIMITED", userError: "GENERATOR_BUSY" },
      {
        name: "a scene with the wrong number twice",
        script: (ai: FakeAIProvider) => ai.respondWith({ scene: sampleScene(3) }).respondWith({ scene: sampleScene(1) }),
        errorCode: "INVALID_OUTPUT",
        userError: "GENERATION_FAILED",
      },
      {
        name: "an unexpected crash",
        script: (ai: FakeAIProvider) => ai.crashWith(new Error("socket hang up")),
        errorCode: "INTERNAL",
        userError: "GENERATION_FAILED",
      },
    ])("refunds the charge and keeps the current version after $name", async ({ script, errorCode, userError }) => {
      const user = await createUser();
      const { storyId, episodeId, versionId: current } = await scriptedEpisode(user);
      const ai = new FakeAIProvider();
      script(ai);
      const service = makeService(ai);
      const request = generation(user, storyId, { operation: "scene", target: 2 });

      const error = await caught(service.generate(request));
      expect(error).toBeInstanceOf(EpisodeError);
      expect((error as EpisodeError).code).toBe(userError);

      const failed = (await versionsOf(episodeId)).find((row) => row.id !== current)!;
      expect(failed).toMatchObject({
        kind: "scene",
        target: 2,
        status: "failed",
        error_code: errorCode,
        credits_charged: SCENE_COST,
        credits_refunded: true,
        content: null,
        script_text: null,
        version_number: null,
      });
      expect(await chargesFor(user.id, failed.id)).toEqual([
        { type: "generation", amount: -SCENE_COST },
        { type: "refund", amount: SCENE_COST },
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST);
      expect((await episodeRow(storyId))?.current_version_id).toBe(current);

      // A failed version can't be made current; re-sending the request reports the failure without charging.
      await signIn(user);
      expect(await setCurrentEpisodeVersion(episodeId, failed.id)).toBe("not_found");
      session.context = null;
      expect(await service.generate(request)).toEqual({ versionId: failed.id, episodeId, status: "failed", replayed: true });
      expect(await chargesFor(user.id, failed.id)).toHaveLength(2);

      // The episode isn't blocked: the next change runs.
      const retry = await makeService(new FakeAIProvider().respondWith({ scene: sampleScene(2) })).generate(
        generation(user, storyId, { operation: "scene", target: 2 }),
      );
      expect(retry.status).toBe("completed");
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST - SCENE_COST);
    });

    it("refuses without a version or a charge when credits are insufficient; the same request works after a top-up", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(10));
      await deductCredits({ userId: user.id, amount: FREE_SIGNUP_CREDITS - EPISODE_COST + 1, referenceId: `drain-${user.id}` });
      const ledgerBefore = await ledger(user.id);
      const ai = new FakeAIProvider().respondWith(sampleEpisodeScript());
      const service = makeService(ai);
      const request = generation(user, storyId);

      const error = await caught(service.generate(request));
      expect(error).toBeInstanceOf(EpisodeError);
      expect(error).toMatchObject({ code: "INSUFFICIENT_CREDITS" });

      expect(ai.requests).toHaveLength(0);
      const episode = await episodeRow(storyId);
      // The episode row may exist (without a script); no version was kept.
      expect(episode?.current_version_id ?? null).toBeNull();
      if (episode) expect(await versionsOf(episode.id)).toEqual([]);
      expect(await ledger(user.id)).toEqual(ledgerBefore);
      expect(await balanceOf(user.id)).toBe(EPISODE_COST - 1);

      await grantCredits({ userId: user.id, amount: 1, type: "admin_grant", referenceId: `topup-${user.id}` });
      const outcome = await service.generate(request);
      expect(outcome).toMatchObject({ status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(0);
    });

    it("settles an interrupted change of the episode (refunded once) before the next one runs", async () => {
      const user = await createUser();
      const { storyId, episodeId } = await scriptedEpisode(user);
      const old = new Date(Date.now() - EPISODE_GENERATION_STALE_AFTER_MS - 60_000).toISOString();
      const { data: interrupted, error } = await admin
        .from("episode_versions")
        .insert({
          user_id: user.id,
          episode_id: episodeId,
          request_id: randomUUID(),
          kind: "scene",
          target: 1,
          credits_charged: SCENE_COST,
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.regenerateEpisodeScene.promptVersion,
          schema_version: AI_OPERATIONS.regenerateEpisodeScene.schemaVersion,
          created_at: old,
          updated_at: old,
        })
        .select("id")
        .single();
      if (error) throw error;
      await deductCredits({ userId: user.id, amount: SCENE_COST, referenceId: `episode:${interrupted.id}`, type: "generation" });
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST - SCENE_COST);

      const service = makeService(new FakeAIProvider().respondWith({ scene: sampleScene(2) }));
      const [outcome] = await Promise.all([
        service.generate(generation(user, storyId, { operation: "scene", target: 2 })),
        service.settleUnfinished(user.id),
      ]);
      await service.settleUnfinished(user.id);

      expect(outcome.status).toBe("completed");
      expect((await versionsOf(episodeId)).find((row) => row.id === interrupted.id)).toMatchObject({
        status: "failed",
        error_code: "INTERRUPTED",
        credits_refunded: true,
      });
      expect(await chargesFor(user.id, interrupted.id)).toEqual([
        { type: "generation", amount: -SCENE_COST },
        { type: "refund", amount: SCENE_COST },
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST - SCENE_COST);
    });
  });

  // --------------------------------------------------- idempotency / concurrency

  describe("duplicates and concurrency", () => {
    it("charges a repeated request id once and returns the same version", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(10));
      const ai = new FakeAIProvider().respondWith(sampleEpisodeScript());
      const service = makeService(ai);
      const request = generation(user, storyId);

      const first = await service.generate(request);
      const again = await service.generate(request);
      const changed = await service.generate({ ...request, operation: "scene", target: 1, direction: "Something else." });

      expect(again).toEqual({ versionId: first.versionId, episodeId: first.episodeId, status: "completed", replayed: true });
      expect(changed).toEqual(again);
      expect(ai.requests).toHaveLength(1);
      expect(await versionsOf(first.episodeId)).toHaveLength(1);
      expect(await chargesFor(user.id, first.versionId)).toEqual([{ type: "generation", amount: -EPISODE_COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST);
    });

    it("charges concurrent duplicates of one request once (one row, one AI call)", async () => {
      const user = await createUser();
      const { storyId, episodeId } = await scriptedEpisode(user);
      const ai = new FakeAIProvider().respondWith({ scene: sampleScene(2) });
      ai.latencyMs = 300;
      const service = makeService(ai);
      const request = generation(user, storyId, { operation: "scene", target: 2 });

      const outcomes = await Promise.all(Array.from({ length: 5 }, () => service.generate(request)));

      expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
      expect(new Set(outcomes.map((outcome) => outcome.versionId)).size).toBe(1);
      expect(ai.requests).toHaveLength(1);
      const rows = await versionsOf(episodeId);
      expect(rows).toHaveLength(2);
      expect(await chargesFor(user.id, rows[1].id)).toEqual([{ type: "generation", amount: -SCENE_COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST - SCENE_COST);
    });

    it("saves a repeated edit once, for free", async () => {
      const user = await createUser();
      const { storyId, episodeId } = await scriptedEpisode(user);
      const service = makeService(null);
      const request = edit(user, storyId, { scriptText: "First text." });
      const base = (await episodeRow(storyId))!.current_version_id!;

      const outcomes = await Promise.all([
        service.saveEdit({ ...request, baseVersionId: base }),
        service.saveEdit({ ...request, baseVersionId: base }),
      ]);
      const again = await service.saveEdit({ ...request, scriptText: "Second text." });

      expect(new Set([...outcomes, again].map((outcome) => outcome.versionId)).size).toBe(1);
      expect(again.replayed).toBe(true);
      const rows = await versionsOf(episodeId);
      expect(rows.map((row) => [row.kind, row.script_text])).toEqual([
        ["episode", renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 })],
        ["edit", "First text."],
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST);
    });

    it("runs one of several different concurrent changes of an episode; the others are refused uncharged", async () => {
      const user = await createUser();
      const { storyId, episodeId, versionId: v1 } = await scriptedEpisode(user);
      // One provider per request, so whichever wins gets the answer it asked for.
      const changes = [
        { input: { operation: "scene", target: 1 }, answer: { scene: sampleScene(1) } },
        { input: { operation: "scene", target: 2 }, answer: { scene: sampleScene(2) } },
        { input: { operation: "scene", target: 3 }, answer: { scene: sampleScene(3) } },
        { input: { operation: "episode", target: null }, answer: sampleEpisodeScript(4) },
      ] as const;
      const providers = changes.map(({ answer }) => Object.assign(new FakeAIProvider().respondWith(answer), { latencyMs: 500 }));

      const results = await Promise.allSettled(
        changes.map(({ input }, index) =>
          makeService(providers[index]).generate(generation(user, storyId, { ...input, baseVersionId: v1 })),
        ),
      );

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(3);
      for (const result of rejected) {
        expect(result.reason).toBeInstanceOf(EpisodeError);
        expect(result.reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
      }
      expect(providers.flatMap((provider) => provider.requests)).toHaveLength(1);
      const rows = await versionsOf(episodeId);
      expect(rows.map((row) => row.status)).toEqual(["completed", "completed"]);
      expect((await ledger(user.id)).filter((entry) => entry.type === "generation")).toHaveLength(2);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST - rows[1].credits_charged);
    });

    it("writes the first script of a new episode once when it is requested several times at once", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(10));
      const ai = new FakeAIProvider();
      for (let i = 0; i < 3; i++) ai.respondWith(sampleEpisodeScript());
      ai.latencyMs = 500;
      const service = makeService(ai);

      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () => service.generate(generation(user, storyId, { baseVersionId: null }))),
      );

      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      for (const result of results.filter((r): r is PromiseRejectedResult => r.status === "rejected")) {
        expect(result.reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
      }
      const { data: episodes } = await admin.from("episodes").select("id").eq("story_id", storyId);
      expect(episodes).toHaveLength(1);
      expect(await versionsOf(episodes![0].id)).toHaveLength(1);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST);
    });

    it("writes different episodes of a story at the same time", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(10));
      const ai = new FakeAIProvider();
      for (let i = 0; i < 3; i++) ai.respondWith(sampleEpisodeScript());
      ai.latencyMs = 300;
      const service = makeService(ai);

      const outcomes = await Promise.all(
        [1, 2, 3].map((episodeNumber) => service.generate(generation(user, storyId, { episodeNumber }))),
      );

      expect(outcomes.map((outcome) => outcome.status)).toEqual(["completed", "completed", "completed"]);
      expect(new Set(outcomes.map((outcome) => outcome.episodeId)).size).toBe(3);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - 3 * EPISODE_COST);
    });

    it("refuses, uncharged, a change or edit from a page showing an older version (e.g. another tab changed it)", async () => {
      const user = await createUser();
      const { storyId, episodeId, versionId: v1 } = await scriptedEpisode(user);
      await makeService(new FakeAIProvider().respondWith({ scene: sampleScene(1) })).generate(
        generation(user, storyId, { operation: "scene", target: 1 }),
      );
      const before = await balanceOf(user.id);
      const ai = new FakeAIProvider().respondWith({ scene: sampleScene(2) });

      // The stale page still shows version 1; version 2 is current now.
      const error = await caught(
        makeService(ai).generate(generation(user, storyId, { operation: "scene", target: 2, baseVersionId: v1 })),
      );
      expect(error).toMatchObject({ code: "EPISODE_CHANGED" });
      expect(await caught(makeService(ai).saveEdit(edit(user, storyId, { baseVersionId: v1 })))).toMatchObject({
        code: "EPISODE_CHANGED",
      });
      // A page that showed no script yet, while one exists now.
      expect(await caught(makeService(ai).generate(generation(user, storyId, { baseVersionId: null })))).toMatchObject({
        code: "EPISODE_CHANGED",
      });

      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(episodeId)).toHaveLength(2);
      expect(await balanceOf(user.id)).toBe(before);
    });

    it("refuses to restore, or edit, while a change of the episode runs (its completion would undo it)", async () => {
      const user = await createUser();
      const { storyId, episodeId, versionId: v1 } = await scriptedEpisode(user);
      const v2 = await makeService(null).saveEdit(edit(user, storyId));
      const running = await claimRunning(user, episodeId);

      await signIn(user);
      expect(await setCurrentEpisodeVersion(episodeId, v1)).toBe("generation_running");
      expect(await listStoryEpisodes(storyId)).toEqual([expect.objectContaining({ id: episodeId, processing: true })]);
      session.context = null;
      expect((await episodeRow(storyId))?.current_version_id).toBe(v2.versionId);
      expect(
        await caught(makeService(null).saveEdit(edit(user, storyId, { scriptText: "A different cut of the episode." }))),
      ).toMatchObject({ code: "GENERATION_IN_PROGRESS" });

      // Once it has settled, restoring works again.
      expect(await repo.markFailed(running.id, { errorCode: "INTERRUPTED", refunded: true })).toBe(true);
      await signIn(user);
      expect(await setCurrentEpisodeVersion(episodeId, v1)).toBe("restored");
      expect((await readEpisode(storyId, 3))?.currentVersionId).toBe(v1);
    });
  });

  // ---------------------------------------------------------------- security

  describe("per-user limits (real counters)", () => {
    it("counts running script changes (not edits) toward the running limit, refusing past it uncharged", async () => {
      const user = await createUser();
      const { storyId, episodeId } = await scriptedEpisode(user);
      // An edit of episode 3 in progress (as saveEdit claims it): free, not an AI run.
      const editing = await repo.claimVersion({
        userId: user.id,
        episodeId,
        requestId: randomUUID(),
        kind: "edit",
        target: null,
        baseVersionId: null,
        storyVersionId: null,
        direction: null,
        creditsCharged: 0,
        provider: null,
        model: null,
        promptVersion: null,
        schemaVersion: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
      });
      expect(editing).toMatchObject({ status: "processing", kind: "edit" });
      const other = await storyWith(user, withOutline(10));
      const ai = new FakeAIProvider();
      for (let i = 0; i < RATE_LIMITS.aiInFlight.limit; i++) ai.respondWith(sampleEpisodeScript());
      ai.latencyMs = 300;
      const service = makeService(ai);

      // The edit doesn't count: all three slots are free for script changes.
      const outcomes = await Promise.all(
        [1, 2, 4].map((episodeNumber) => service.generate(generation(user, other.storyId, { episodeNumber }))),
      );
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["completed", "completed", "completed"]);

      // With the slots taken by running changes, the next one is refused before anything is claimed.
      for (const episodeNumber of [5, 6, 7]) {
        const { data: episode } = await admin
          .from("episodes")
          .insert({ user_id: user.id, story_id: other.storyId, episode_number: episodeNumber })
          .select("id")
          .single();
        await claimRunning(user, episode!.id);
      }
      const before = await balanceOf(user.id);
      const refused = await caught(service.generate(generation(user, storyId, { episodeNumber: 8 })));
      expect(refused).toBeInstanceOf(EpisodeError);
      expect(refused).toMatchObject({ code: "RUNNING_LIMIT" });
      expect(await episodeRow(storyId, 8)).toBeNull();
      expect(await balanceOf(user.id)).toBe(before);
    });

    it("stores the tokens of a failed script change", async () => {
      const user = await createUser();
      const { storyId } = await storyWith(user, withOutline(10));
      const ai = new FakeAIProvider().respondWith({}).respondWith({});

      expect(await caught(makeService(ai).generate(generation(user, storyId)))).toMatchObject({ code: "GENERATION_FAILED" });

      const episode = await episodeRow(storyId);
      const [failed] = await versionsOf(episode!.id);
      expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", input_tokens: 2400, output_tokens: 1800 });
    });

    it("limits free edits per day: refused before saving once used up; a repeated edit still replays", async () => {
      const user = await createUser();
      const { storyId, episodeId } = await scriptedEpisode(user);
      const service = makeService(null);
      const input = edit(user, storyId, { scriptText: "My first cut." });
      const first = await service.saveEdit(input);
      expect(await consumeRateLimit("episodeEdits", userSubject(user.id), RATE_LIMITS.episodeEdits.limit - 1)).toBe(true);

      const refused = await caught(service.saveEdit(edit(user, storyId, { scriptText: "My second cut." })));
      expect(refused).toMatchObject({ code: "EDIT_LIMIT" });
      await expect(service.saveEdit(input)).resolves.toMatchObject({ versionId: first.versionId, replayed: true });
      expect((await versionsOf(episodeId)).map((row) => row.kind)).toEqual(["episode", "edit"]);
    });
  });

  describe("security (signed-in users via the Data API)", () => {
    it("another user can't read, restore, generate on or edit someone else's episode", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const { storyId, episodeId, versionId } = await scriptedEpisode(owner);
      const otherClient = await signedInClient(other);

      // Direct Data API reads return nothing.
      expect((await otherClient.from("episodes").select("id").eq("id", episodeId)).data).toEqual([]);
      expect((await otherClient.from("episode_versions").select("id, content, script_text").eq("episode_id", episodeId)).data).toEqual([]);
      const restore = await otherClient.from("episodes").update({ current_version_id: versionId }).eq("id", episodeId).select("id");
      expect(restore.data).toEqual([]);

      // The data layer, even when the session claims to be the owner (RLS is the final authority).
      for (const claimed of [other.id, owner.id]) {
        actAs(otherClient, claimed);
        expect(await listStoryEpisodes(storyId)).toEqual([]);
        expect(await readEpisode(storyId, 3)).toBeNull();
        expect(await listEpisodeVersions(episodeId)).toEqual([]);
        expect(await readEpisodeVersion(episodeId, versionId)).toBeNull();
        expect(await setCurrentEpisodeVersion(episodeId, versionId)).toBe("not_found");
      }
      session.context = null;

      // Generating or editing on it: not found, nothing charged, nothing written.
      const ai = new FakeAIProvider().respondWith(sampleEpisodeScript()).respondWith({ scene: sampleScene(1) });
      const service = makeService(ai);
      for (const [operation, target] of [
        ["episode", null],
        ["scene", 1],
      ] as const) {
        const error = await caught(service.generate(generation(other, storyId, { operation, target, baseVersionId: versionId })));
        expect(error).toBeInstanceOf(EpisodeError);
        expect(error).toMatchObject({ code: "STORY_NOT_FOUND" });
      }
      expect(await caught(service.generate(generation(other, storyId, { episodeNumber: 4, baseVersionId: null })))).toMatchObject({
        code: "STORY_NOT_FOUND",
      });
      expect(await caught(service.saveEdit(edit(other, storyId, { baseVersionId: versionId })))).toMatchObject({
        code: "STORY_NOT_FOUND",
      });

      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(episodeId)).toHaveLength(1);
      const { data: episodes } = await admin.from("episodes").select("id, user_id, current_version_id").eq("story_id", storyId);
      expect(episodes).toEqual([{ id: episodeId, user_id: owner.id, current_version_id: versionId }]);
      expect(await ledger(other.id)).toEqual([
        { type: "initial_grant", amount: FREE_SIGNUP_CREDITS, reference_id: expect.any(String) },
      ]);
      expect(await balanceOf(owner.id)).toBe(FREE_SIGNUP_CREDITS - EPISODE_COST);
    });

    it("users can't write episodes or versions, read internal columns, or change an episode's story, number or owner", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const { storyId, episodeId, versionId } = await scriptedEpisode(owner);
      const ownerClient = await signedInClient(owner);

      const newEpisode = await ownerClient.from("episodes").insert({ user_id: owner.id, story_id: storyId, episode_number: 4 });
      expect(newEpisode.error?.code).toBe("42501");
      const insert = await ownerClient.from("episode_versions").insert({
        episode_id: episodeId,
        user_id: owner.id,
        request_id: randomUUID(),
        kind: "edit",
        status: "completed",
        content: sampleEpisodeScript() as unknown as Json,
        script_text: "Free script",
        schema_version: "v",
      });
      expect(insert.error?.code).toBe("42501");
      const rewrite = await ownerClient.from("episode_versions").update({ script_text: "Rewritten" }).eq("id", versionId);
      expect(rewrite.error?.code).toBe("42501");
      const refund = await ownerClient.from("episode_versions").update({ credits_refunded: false }).eq("id", versionId);
      expect(refund.error?.code).toBe("42501");
      const removeVersion = await ownerClient.from("episode_versions").delete().eq("id", versionId);
      expect(removeVersion.error?.code).toBe("42501");
      const removeEpisode = await ownerClient.from("episodes").delete().eq("id", episodeId);
      expect(removeEpisode.error?.code).toBe("42501");
      for (const change of [{ user_id: other.id }, { episode_number: 9 }, { story_id: randomUUID() }]) {
        const result = await ownerClient.from("episodes").update(change as never).eq("id", episodeId);
        expect(result.error?.code, JSON.stringify(change)).toBe("42501");
      }

      for (const column of ["request_id", "provider", "model", "prompt_version", "schema_version", "input_tokens", "output_tokens", "latency_ms"] as const) {
        const internal = await ownerClient.from("episode_versions").select(column);
        expect(internal.error?.code, column).toBe("42501");
      }
      expect((await ownerClient.from("episode_versions").select("*")).error?.code).toBe("42501");

      const anon = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
      expect((await anon.from("episodes").select("id")).error?.code).toBe("42501");
      expect((await anon.from("episode_versions").select("id")).error?.code).toBe("42501");

      expect(await versionsOf(episodeId)).toHaveLength(1);
      expect(await episodeRow(storyId)).toMatchObject({ id: episodeId, user_id: owner.id, episode_number: 3, current_version_id: versionId });
      expect((await versionsOf(episodeId))[0].script_text).toBe(renderScreenplay(sampleEpisodeScript(3), { episodeNumber: 3 }));
    });
  });
});
