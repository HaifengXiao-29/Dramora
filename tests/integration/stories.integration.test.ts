/**
 * Story Generator integration tests: the REAL story service, repository,
 * credit service and database (local Supabase stack), with the AI provider
 * replaced by a scriptable fake (tests/support/fake-ai.ts). No network calls
 * to an AI vendor and no API key are needed.
 *
 * Briefs are created, read and restored through real signed-in RLS clients
 * (lib/db/stories.ts); only the session lookup is substituted, so RLS stays
 * the final authority.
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
import { inspirationDigest } from "@/lib/ai/prompts/story";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import { listAnalyses } from "@/lib/db/analyses";
import { CREDIT_COSTS, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { STORY_GENERATION_STALE_AFTER_MS } from "@/lib/config/stories";
import { deductCredits, getBalance, grantCredits, initializeCredits, refundCredits } from "@/lib/credits/service";
import {
  createStory,
  findStoryIdByRequest,
  listStories,
  listStoryVersions,
  readStory,
  readStoryVersion,
  setCurrentVersion,
  updateStoryBrief,
} from "@/lib/db/stories";
import { AppError } from "@/lib/errors";
import { userSubject } from "@/lib/rate-limit";
import { StoryError } from "@/lib/stories/errors";
import { createStoryRepository, type StoryRepository } from "@/lib/stories/repository";
import { createStoryService, type GenerateStoryRequest } from "@/lib/stories/service";
import type { CreateStoryInput } from "@/lib/validation/story";
import type { Database, Json } from "@/types/database";

import { SAMPLE_SOURCE } from "../support/drama-source";
import {
  FakeAIProvider,
  sampleAnalysis,
  sampleCharacter,
  sampleEpisodeOutline,
  sampleOutlineEpisode,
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

const STORY_COST = CREDIT_COSTS.GENERATE_STORY;
const OUTLINE_COST = 20;
const CHARACTER_COST = CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
const EPISODE_COST = CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;
const PREMISE = "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.";

type TestUser = { id: string; email: string; password: string };
type VersionInsert = Database["public"]["Tables"]["story_versions"]["Insert"];

describe.skipIf(!runnable)("story generator integration (local Supabase + fake AI)", () => {
  let admin: SupabaseClient<Database>;
  let repo: StoryRepository;
  let analyses: ReturnType<typeof createAnalyzerRepository>;
  const users: TestUser[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    repo = createStoryRepository(admin);
    analyses = createAnalyzerRepository(admin);
  });

  afterEach(() => {
    session.context = null;
  });

  afterAll(async () => {
    // Cascades to stories, versions, analyses, projects and credits.
    for (const user of users) await admin.auth.admin.deleteUser(user.id);
  });

  // ------------------------------------------------------------------ helpers

  async function createUser(): Promise<TestUser> {
    const email = `stories-${randomUUID()}@integration.test`;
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

  /** Makes `client` the session that lib/db/stories.ts reads with, claiming to be `userId`. */
  function actAs(client: SupabaseClient<Database>, userId: string) {
    session.context = { supabase: client as unknown as AuthContext["supabase"], user: { id: userId, email: null } };
  }

  /** Signs the user in and makes them the session user. */
  async function signIn(user: TestUser) {
    const client = await signedInClient(user);
    actAs(client, user.id);
    return client;
  }

  /**
   * The story service, as a freshly loaded page calls it: a request that
   * doesn't say which version the user saw gets the story's current one.
   */
  function makeService(provider: FakeAIProvider | null) {
    const service = createStoryService({
      provider: () => provider,
      repo,
      findAnalysis: (userId, analysisId) => analyses.findCompletedAnalysis(userId, analysisId),
      deductCredits,
      refundCredits,
      // The production quota: running runs counted in the database, budgets in rate_limit_counters.
      quota: getAIQuota(),
      now: () => new Date(),
    });
    return {
      ...service,
      generate: async (request: GenerationInput) =>
        service.generate({
          ...request,
          baseVersionId:
            request.baseVersionId === undefined
              ? ((await storyRow(request.storyId))?.current_version_id ?? null)
              : request.baseVersionId,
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

  /** Creates the user's story through their RLS session. */
  async function createUserStory(user: TestUser, overrides: Partial<CreateStoryInput> = {}): Promise<string> {
    await signIn(user);
    const { id } = await createStory(brief(overrides));
    session.context = null;
    return id;
  }

  type GenerationInput = Omit<GenerateStoryRequest, "baseVersionId"> & { baseVersionId?: string | null };

  function generation(user: TestUser, storyId: string, overrides: Partial<GenerateStoryRequest> = {}): GenerationInput {
    return {
      userId: user.id,
      storyId,
      requestId: randomUUID(),
      operation: "story",
      target: null,
      direction: null,
      // What the story page shows for an outline: the brief's count (10 unless a test says otherwise).
      shownEpisodeCount: overrides.operation === "outline" ? 10 : null,
      ...overrides,
    };
  }

  /** A story with a generated bible (and optionally an outline), charged as usual. */
  async function generatedStory(user: TestUser, options: { outline?: boolean } = {}) {
    const storyId = await createUserStory(user);
    const ai = new FakeAIProvider().respondWith(sampleStoryBible());
    if (options.outline) ai.respondWith(sampleEpisodeOutline(10));
    const service = makeService(ai);
    const first = await service.generate(generation(user, storyId));
    const second = options.outline ? await service.generate(generation(user, storyId, { operation: "outline" })) : null;
    return { storyId, versionId: second?.versionId ?? first.versionId, firstVersionId: first.versionId };
  }

  async function versionsOf(storyId: string) {
    const { data, error } = await admin
      .from("story_versions")
      .select(
        "id, kind, target, status, version_number, base_version_id, credits_charged, credits_refunded, error_code, brief, content, provider, model, prompt_version, schema_version, input_tokens, output_tokens",
      )
      .eq("story_id", storyId)
      .order("created_at");
    if (error) throw error;
    return data;
  }

  async function storyRow(storyId: string) {
    const { data, error } = await admin.from("stories").select("*").eq("id", storyId).maybeSingle();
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

  /** Ledger entries for one generation (reference "story:{version id}"). */
  async function chargesFor(userId: string, versionId: string) {
    return (await ledger(userId))
      .filter((entry) => entry.reference_id === `story:${versionId}`)
      .map(({ type, amount }) => ({ type, amount }));
  }

  async function balanceOf(userId: string) {
    return (await getBalance(userId))?.balance;
  }

  async function insertAnalysis(user: TestUser, status: "completed" | "processing" = "completed"): Promise<string> {
    const { data, error } = await admin
      .from("drama_analyses")
      .insert({
        user_id: user.id,
        request_id: randomUUID(),
        title: "Signed in Rain",
        source_kind: "transcript",
        source_text: SAMPLE_SOURCE,
        status,
        analysis: status === "completed" ? (sampleAnalysis() as unknown as Json) : null,
        credits_charged: CREDIT_COSTS.ANALYZE_DRAMA,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.analyzeDrama.promptVersion,
        schema_version: AI_OPERATIONS.analyzeDrama.schemaVersion,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  /** Writes a version directly (service role), as an interrupted or older request would have left it. */
  async function insertVersion(user: TestUser, storyId: string, values: Partial<VersionInsert> = {}): Promise<string> {
    const { data, error } = await admin
      .from("story_versions")
      .insert({
        user_id: user.id,
        story_id: storyId,
        request_id: randomUUID(),
        kind: "story",
        brief: {},
        credits_charged: STORY_COST,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.generateStoryBible.promptVersion,
        schema_version: AI_OPERATIONS.generateStoryBible.schemaVersion,
        ...values,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  async function caught(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => null,
      (error: unknown) => error,
    );
  }

  // ------------------------------------------------------------ paid workflow

  describe("story workflow", () => {
    it("creates a brief, generates the bible, outline, a character and an episode, each charged once, as numbered versions", async () => {
      const user = await createUser();
      await signIn(user);
      const input = brief();

      const created = await createStory(input);
      expect(created.created).toBe(true);
      const storyId = created.id;
      expect(await readStory(storyId)).toMatchObject({
        id: storyId,
        title: "The Lighthouse Ledger",
        premise: PREMISE,
        genre: "mystery",
        platform: "tiktok",
        episodeCount: 10,
        episodeLengthSeconds: 90,
        hasVersion: false,
        currentVersionId: null,
      });
      session.context = null;

      const rewrittenCharacter = { ...sampleCharacter("Elias Venn"), role: "rival" as const, personality: "Bitter and brilliant." };
      const rewrittenEpisode = { ...sampleOutlineEpisode(3), title: "The Fog Lifts" };
      const ai = new FakeAIProvider()
        .respondWith(sampleStoryBible())
        .respondWith(sampleEpisodeOutline(10))
        .respondWith({ character: rewrittenCharacter })
        .respondWith({ episode: rewrittenEpisode });
      const service = makeService(ai);

      const v1 = await service.generate(generation(user, storyId));
      expect(v1).toMatchObject({ storyId, status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);

      const v2 = await service.generate(generation(user, storyId, { operation: "outline" }));
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST - OUTLINE_COST);

      const v3 = await service.generate(generation(user, storyId, { operation: "character", target: 1, direction: "Make him a rival." }));
      const v4 = await service.generate(generation(user, storyId, { operation: "episode", target: 3 }));
      const spent = STORY_COST + OUTLINE_COST + CHARACTER_COST + EPISODE_COST;
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - spent);

      expect(ai.requests.map((sent) => sent.operation)).toEqual([
        "generateStoryBible",
        "generateEpisodeOutline",
        "regenerateStoryCharacter",
        "regenerateOutlineEpisode",
      ]);
      expect(ai.requests[1].prompt).toContain("exactly 10 episodes, numbered 1 to 10");

      // Each generation is charged exactly once, under its own reference.
      const charges = [
        [v1, STORY_COST],
        [v2, OUTLINE_COST],
        [v3, CHARACTER_COST],
        [v4, EPISODE_COST],
      ] as const;
      for (const [outcome, cost] of charges) {
        expect(await chargesFor(user.id, outcome.versionId)).toEqual([{ type: "generation", amount: -cost }]);
      }
      expect((await ledger(user.id)).map((entry) => entry.type)).toEqual([
        "initial_grant",
        "generation",
        "generation",
        "generation",
        "generation",
      ]);

      const rows = await versionsOf(storyId);
      expect(rows.map((row) => [row.kind, row.target, row.status, row.version_number, row.credits_charged])).toEqual([
        ["story", null, "completed", 1, STORY_COST],
        ["outline", null, "completed", 2, OUTLINE_COST],
        ["character", 1, "completed", 3, CHARACTER_COST],
        ["episode", 3, "completed", 4, EPISODE_COST],
      ]);
      expect(rows.map((row) => row.base_version_id)).toEqual([null, v1.versionId, v2.versionId, v3.versionId]);
      expect(rows[0]).toMatchObject({
        provider: "fake",
        model: "fake-model-1",
        prompt_version: AI_OPERATIONS.generateStoryBible.promptVersion,
        schema_version: AI_OPERATIONS.generateStoryBible.schemaVersion,
        input_tokens: 1200,
        output_tokens: 900,
        credits_refunded: false,
      });
      expect(rows[0].brief).toMatchObject({ title: "The Lighthouse Ledger", episodeCount: 10, usedInspiration: false });
      expect((await storyRow(storyId))?.current_version_id).toBe(v4.versionId);

      // Earlier snapshots are unchanged; each later one changes only its part.
      const bibleOnly: StoryContent = { bible: sampleStoryBible(), outline: null };
      const withOutline: StoryContent = { bible: sampleStoryBible(), outline: sampleEpisodeOutline(10) };
      const withCharacter: StoryContent = structuredClone(withOutline);
      withCharacter.bible.characters[1] = rewrittenCharacter;
      const withEpisode: StoryContent = structuredClone(withCharacter);
      withEpisode.outline!.episodes[2] = rewrittenEpisode;
      expect(rows.map((row) => row.content)).toEqual([bibleOnly, withOutline, withCharacter, withEpisode]);

      // The user reads the history and every snapshot through RLS.
      await signIn(user);
      const history = await listStoryVersions(storyId);
      expect(history.map((version) => [version.versionNumber, version.kind, version.status])).toEqual([
        [4, "episode", "completed"],
        [3, "character", "completed"],
        [2, "outline", "completed"],
        [1, "story", "completed"],
      ]);
      expect(history[1]).toMatchObject({ target: 1, direction: "Make him a rival.", creditsCharged: CHARACTER_COST });
      expect((await readStoryVersion(storyId, v1.versionId))?.content).toEqual(bibleOnly);
      expect((await readStoryVersion(storyId, v4.versionId))?.content).toEqual(withEpisode);
      expect(await readStory(storyId)).toMatchObject({ currentVersionId: v4.versionId, hasVersion: true });

      // Restoring an earlier version makes it current again; nothing is deleted.
      expect(await setCurrentVersion(storyId, v2.versionId)).toBe("restored");
      expect((await readStory(storyId))?.currentVersionId).toBe(v2.versionId);
      expect(await setCurrentVersion(storyId, randomUUID())).toBe("not_found");
      expect((await readStory(storyId))?.currentVersionId).toBe(v2.versionId);
      expect(await listStoryVersions(storyId)).toHaveLength(4);
      session.context = null;

      // The next generation builds on the restored version.
      const ai2 = new FakeAIProvider().respondWith({ episode: sampleOutlineEpisode(5) });
      const v5 = await makeService(ai2).generate(generation(user, storyId, { operation: "episode", target: 5 }));
      const [latest] = (await versionsOf(storyId)).slice(-1);
      expect(latest).toMatchObject({ id: v5.versionId, base_version_id: v2.versionId, version_number: 5 });
      expect((latest.content as unknown as StoryContent).bible.characters[1]).toEqual(sampleStoryBible().characters[1]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - spent - EPISODE_COST);
    });

    it("returns the same story for a resubmitted create form (same request id)", async () => {
      const user = await createUser();
      await signIn(user);
      const input = brief();

      const created = await createStory(input);
      // A double submit or retry of the same form must find the story it created, not fail.
      const again = await createStory({ ...input, title: "Edited title" });

      expect(again).toEqual({ id: created.id, created: false });
      const { data: stories } = await admin.from("stories").select("id, title").eq("user_id", user.id);
      expect(stories).toEqual([{ id: created.id, title: "The Lighthouse Ledger" }]);
    });

    it("finds the story a create submission made by its request id — only the user's own", async () => {
      const user = await createUser();
      const other = await createUser();
      await signIn(user);
      const input = brief();

      expect(await findStoryIdByRequest(input)).toBeNull();
      const created = await createStory(input);
      expect(await findStoryIdByRequest(input)).toBe(created.id);
      expect(await findStoryIdByRequest({ requestId: randomUUID() })).toBeNull();

      // Another user with the same request id sees nothing of it (RLS and the user filter).
      await signIn(other);
      expect(await findStoryIdByRequest(input)).toBeNull();
    });

    it("charges 40 credits for an outline of more than 10 episodes", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user, { episodeCount: 12 });
      const ai = new FakeAIProvider().respondWith(sampleStoryBible()).respondWith(sampleEpisodeOutline(12));
      const service = makeService(ai);

      await service.generate(generation(user, storyId));
      const outline = await service.generate(generation(user, storyId, { operation: "outline", shownEpisodeCount: 12 }));

      expect(await chargesFor(user.id, outline.versionId)).toEqual([{ type: "generation", amount: -40 }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST - 40);
    });

    it("refuses an outline priced on a page from before the brief's episode count changed; uncharged, then charges the shown cost", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user, { episodeCount: 10 });
      const ai = new FakeAIProvider().respondWith(sampleStoryBible()).respondWith(sampleEpisodeOutline(12));
      const service = makeService(ai);
      await service.generate(generation(user, storyId));
      const before = await balanceOf(user.id);

      // Another tab saves the brief with 12 episodes (through the user's RLS client) while this page still shows 10.
      await signIn(user);
      expect(await updateStoryBrief(storyId, { ...brief(), episodeCount: 12 })).toBe(true);
      session.context = null;

      const stale = await caught(service.generate(generation(user, storyId, { operation: "outline", shownEpisodeCount: 10 })));
      expect(stale).toBeInstanceOf(StoryError);
      expect(stale).toMatchObject({ code: "BRIEF_CHANGED" });
      expect(ai.requests).toHaveLength(1);
      expect((await versionsOf(storyId)).filter((row) => row.kind === "outline")).toEqual([]);
      expect(await balanceOf(user.id)).toBe(before);

      // Reloaded: the page shows 12 episodes and 40 credits — and that's what is charged and generated.
      const outline = await service.generate(generation(user, storyId, { operation: "outline", shownEpisodeCount: 12 }));
      expect(outline.status).toBe("completed");
      expect(await chargesFor(user.id, outline.versionId)).toEqual([{ type: "generation", amount: -40 }]);
      const saved = (await versionsOf(storyId)).find((row) => row.id === outline.versionId);
      expect((saved?.content as unknown as StoryContent).outline?.episodes).toHaveLength(12);
      expect(await balanceOf(user.id)).toBe(before! - 40);
    });

    it("refuses an outline before the story exists, without a row or a charge", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      const ai = new FakeAIProvider();

      const error = await caught(makeService(ai).generate(generation(user, storyId, { operation: "outline" })));

      expect(error).toBeInstanceOf(StoryError);
      expect(error).toMatchObject({ code: "NOT_READY" });
      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(storyId)).toEqual([]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    });
  });

  // ---------------------------------------------------------------- failures

  describe("failures and refunds", () => {
    it.each([
      { name: "a provider timeout", script: (ai: FakeAIProvider) => ai.failWith("TIMEOUT"), errorCode: "TIMEOUT", userError: "GENERATION_FAILED" },
      { name: "a rate limit", script: (ai: FakeAIProvider) => ai.failWith("RATE_LIMITED"), errorCode: "RATE_LIMITED", userError: "GENERATOR_BUSY" },
      {
        name: "an outline with the wrong number of episodes twice",
        script: (ai: FakeAIProvider) => ai.respondWith(sampleEpisodeOutline(9)).respondWith(sampleEpisodeOutline(11)),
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
      const { storyId, versionId: current } = await generatedStory(user);
      const ai = new FakeAIProvider();
      script(ai);
      const service = makeService(ai);
      const request = generation(user, storyId, { operation: "outline" });

      const error = await caught(service.generate(request));
      expect(error).toBeInstanceOf(StoryError);
      expect((error as StoryError).code).toBe(userError);

      const failed = (await versionsOf(storyId)).find((row) => row.id !== current)!;
      expect(failed).toMatchObject({
        status: "failed",
        error_code: errorCode,
        credits_charged: OUTLINE_COST,
        credits_refunded: true,
        content: null,
        version_number: null,
      });
      expect(await chargesFor(user.id, failed.id)).toEqual([
        { type: "generation", amount: -OUTLINE_COST },
        { type: "refund", amount: OUTLINE_COST },
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);
      expect((await storyRow(storyId))?.current_version_id).toBe(current);

      // A failed version can't be made current; re-sending the request reports the failure without charging.
      await signIn(user);
      expect(await setCurrentVersion(storyId, failed.id)).toBe("not_found");
      session.context = null;
      expect(await service.generate(request)).toEqual({ versionId: failed.id, storyId, status: "failed", replayed: true });
      expect(await chargesFor(user.id, failed.id)).toHaveLength(2);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);

      // The story isn't blocked: the next generation runs.
      const retry = await makeService(new FakeAIProvider().respondWith(sampleEpisodeOutline(10))).generate(
        generation(user, storyId, { operation: "outline" }),
      );
      expect(retry.status).toBe("completed");
    });

    it("refuses without a row or a charge when credits are insufficient; the same request works after a top-up", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      await deductCredits({ userId: user.id, amount: FREE_SIGNUP_CREDITS - STORY_COST + 1, referenceId: `drain-${user.id}` });
      const ledgerBefore = await ledger(user.id);
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());
      const service = makeService(ai);
      const request = generation(user, storyId);

      const error = await caught(service.generate(request));
      expect(error).toMatchObject({ code: "INSUFFICIENT_CREDITS" });

      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(storyId)).toEqual([]);
      expect(await ledger(user.id)).toEqual(ledgerBefore);
      expect(await balanceOf(user.id)).toBe(STORY_COST - 1);

      await grantCredits({ userId: user.id, amount: 1, type: "admin_grant", referenceId: `topup-${user.id}` });
      const outcome = await service.generate(request);
      expect(outcome).toMatchObject({ status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(0);
    });

    it("settles an interrupted generation of the story (refunded once) before the next one runs", async () => {
      const user = await createUser();
      const { storyId } = await generatedStory(user);
      const interrupted = await insertVersion(user, storyId, {
        kind: "outline",
        credits_charged: OUTLINE_COST,
        updated_at: new Date(Date.now() - STORY_GENERATION_STALE_AFTER_MS - 60_000).toISOString(),
      });
      await deductCredits({ userId: user.id, amount: OUTLINE_COST, referenceId: `story:${interrupted}`, type: "generation" });
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST - OUTLINE_COST);

      const service = makeService(new FakeAIProvider().respondWith(sampleEpisodeOutline(10)));
      const [outcome] = await Promise.all([
        service.generate(generation(user, storyId, { operation: "outline" })),
        service.settleUnfinished(user.id),
      ]);
      await service.settleUnfinished(user.id);

      expect(outcome.status).toBe("completed");
      expect((await versionsOf(storyId)).find((row) => row.id === interrupted)).toMatchObject({
        status: "failed",
        error_code: "INTERRUPTED",
        credits_refunded: true,
      });
      expect(await chargesFor(user.id, interrupted)).toEqual([
        { type: "generation", amount: -OUTLINE_COST },
        { type: "refund", amount: OUTLINE_COST },
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST - OUTLINE_COST);
    });
  });

  // --------------------------------------------------- idempotency / concurrency

  describe("duplicates and concurrency", () => {
    it("charges a repeated request id once and returns the same version", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());
      const service = makeService(ai);
      const request = generation(user, storyId);

      const first = await service.generate(request);
      const again = await service.generate(request);
      const edited = await service.generate({ ...request, operation: "outline", direction: "Something else." });

      expect(again).toEqual({ versionId: first.versionId, storyId, status: "completed", replayed: true });
      expect(edited).toEqual(again);
      expect(ai.requests).toHaveLength(1);
      expect(await versionsOf(storyId)).toHaveLength(1);
      expect(await chargesFor(user.id, first.versionId)).toEqual([{ type: "generation", amount: -STORY_COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);
    });

    it("charges concurrent duplicates of one request once (one row, one AI call)", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());
      ai.latencyMs = 300;
      const service = makeService(ai);
      const request = generation(user, storyId);

      const outcomes = await Promise.all(Array.from({ length: 5 }, () => service.generate(request)));

      expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
      expect(new Set(outcomes.map((outcome) => outcome.versionId)).size).toBe(1);
      expect(ai.requests).toHaveLength(1);
      const rows = await versionsOf(storyId);
      expect(rows).toHaveLength(1);
      expect(await chargesFor(user.id, rows[0].id)).toEqual([{ type: "generation", amount: -STORY_COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);
    });

    it("runs one of several different concurrent generations of a story; the others are refused uncharged", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      const ai = new FakeAIProvider();
      for (let i = 0; i < 4; i++) ai.respondWith(sampleStoryBible());
      ai.latencyMs = 500;
      const service = makeService(ai);

      const results = await Promise.allSettled(Array.from({ length: 4 }, () => service.generate(generation(user, storyId))));

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(3);
      for (const result of rejected) {
        expect(result.reason).toBeInstanceOf(StoryError);
        expect(result.reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
      }
      expect(ai.requests).toHaveLength(1);
      const rows = await versionsOf(storyId);
      expect(rows.map((row) => row.status)).toEqual(["completed"]);
      expect((await ledger(user.id)).filter((entry) => entry.type === "generation")).toHaveLength(1);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST);
    });

    it("lets different stories of the same user generate at the same time", async () => {
      const user = await createUser();
      const [a, b] = [await createUserStory(user), await createUserStory(user)];
      const ai = new FakeAIProvider().respondWith(sampleStoryBible()).respondWith(sampleStoryBible());
      ai.latencyMs = 300;
      const service = makeService(ai);

      const outcomes = await Promise.all([service.generate(generation(user, a)), service.generate(generation(user, b))]);

      expect(outcomes.map((outcome) => outcome.status)).toEqual(["completed", "completed"]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - 2 * STORY_COST);
    });

    it("refuses, uncharged, a regeneration from a page showing an older version (e.g. another tab generated)", async () => {
      const user = await createUser();
      const { storyId, firstVersionId } = await generatedStory(user, { outline: true });
      const before = await balanceOf(user.id);
      const ai = new FakeAIProvider().respondWith({ character: sampleCharacter() });

      // The stale page still shows version 1; version 2 (the outline) is current now.
      const error = await caught(
        makeService(ai).generate(generation(user, storyId, { operation: "character", target: 2, baseVersionId: firstVersionId })),
      );

      expect(error).toMatchObject({ code: "STORY_CHANGED" });
      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(storyId)).toHaveLength(2);
      expect(await balanceOf(user.id)).toBe(before);
    });

    it("refuses to change the current version while a generation runs (its completion would undo it)", async () => {
      const user = await createUser();
      const { storyId, firstVersionId } = await generatedStory(user, { outline: true });
      // A generation in progress on this story.
      const claimed = await repo.claimVersion({
        userId: user.id,
        storyId,
        requestId: randomUUID(),
        kind: "story",
        target: null,
        baseVersionId: null,
        brief: {},
        direction: null,
        creditsCharged: 0,
        provider: "fake",
        model: "fake-model-1",
        promptVersion: "v",
        schemaVersion: "v",
      });
      expect(claimed).toMatchObject({ status: "processing" });

      await signIn(user);
      expect(await setCurrentVersion(storyId, firstVersionId)).toBe("generation_running");
      session.context = null;
      expect((await storyRow(storyId))?.current_version_id).not.toBe(firstVersionId);
    });
  });

  // ---------------------------------------------------------------- security

  describe("per-user limits (real counters)", () => {
    it("counts the user's running analyses and other stories' generations together, refusing past the limit uncharged", async () => {
      const user = await createUser();
      const other = await createUserStory(user);
      await insertVersion(user, other, { status: "processing" });
      for (let i = 0; i < RATE_LIMITS.aiInFlight.limit - 1; i++) await insertAnalysis(user, "processing");
      const storyId = await createUserStory(user);
      const before = await balanceOf(user.id);
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());

      const error = await caught(makeService(ai).generate(generation(user, storyId)));

      expect(error).toBeInstanceOf(StoryError);
      expect(error).toMatchObject({ code: "RUNNING_LIMIT" });
      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(storyId)).toEqual([]);
      expect(await balanceOf(user.id)).toBe(before);
    });

    it("stores the tokens of a failed generation and counts it toward the failure budget", async () => {
      const user = await createUser();
      const storyId = await createUserStory(user);
      const ai = new FakeAIProvider().failWith("REFUSED", { inputTokens: 2500, outputTokens: 30 });

      expect(await caught(makeService(ai).generate(generation(user, storyId)))).toMatchObject({ code: "GENERATION_FAILED" });

      const [failed] = await versionsOf(storyId);
      expect(failed).toMatchObject({ status: "failed", error_code: "REFUSED", credits_refunded: true, input_tokens: 2500, output_tokens: 30 });
      const { data } = await admin.from("rate_limit_counters").select("bucket, count").eq("subject", userSubject(user.id));
      expect(Object.fromEntries((data ?? []).map((row) => [row.bucket, row.count]))).toMatchObject({ ai_attempts: 1, ai_failures: 1 });
    });
  });

  describe("security (signed-in users via the Data API)", () => {
    it("another user can't read, change, restore or generate on someone else's story", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const { storyId, versionId } = await generatedStory(owner, { outline: true });
      const otherClient = await signedInClient(other);

      // Direct Data API reads return nothing.
      expect((await otherClient.from("stories").select("id, title, premise").eq("id", storyId)).data).toEqual([]);
      expect((await otherClient.from("story_versions").select("id, content").eq("story_id", storyId)).data).toEqual([]);

      // The data layer, even when the session claims to be the owner (RLS is the final authority).
      for (const claimed of [other.id, owner.id]) {
        actAs(otherClient, claimed);
        expect(await readStory(storyId)).toBeNull();
        expect(await listStoryVersions(storyId)).toEqual([]);
        expect(await readStoryVersion(storyId, versionId)).toBeNull();
        expect(await setCurrentVersion(storyId, versionId)).toBe("not_found");
        expect(
          await updateStoryBrief(storyId, { ...brief(), title: "Hijacked" }),
        ).toBe(false);
        expect((await listStories()).items.map((item) => item.id)).not.toContain(storyId);
      }
      session.context = null;
      expect((await storyRow(storyId))?.title).toBe("The Lighthouse Ledger");
      expect((await storyRow(storyId))?.current_version_id).toBe(versionId);

      // Generating on it: not found, nothing charged, nothing written.
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());
      for (const operation of ["story", "outline"] as const) {
        const error = await caught(makeService(ai).generate(generation(other, storyId, { operation })));
        expect(error).toMatchObject({ code: "STORY_NOT_FOUND" });
      }
      const error = await caught(makeService(ai).generate(generation(other, storyId, { operation: "episode", target: 1 })));
      expect(error).toMatchObject({ code: "STORY_NOT_FOUND" });
      expect(ai.requests).toHaveLength(0);
      expect(await versionsOf(storyId)).toHaveLength(2);
      expect(await ledger(other.id)).toEqual([
        { type: "initial_grant", amount: FREE_SIGNUP_CREDITS, reference_id: expect.any(String) },
      ]);
      expect(await balanceOf(owner.id)).toBe(FREE_SIGNUP_CREDITS - STORY_COST - OUTLINE_COST);
    });

    it("users can't write generations, read internal columns, delete stories or change ownership", async () => {
      const owner = await createUser();
      const other = await createUser();
      const { storyId, versionId } = await generatedStory(owner);
      const ownerClient = await signedInClient(owner);

      const insert = await ownerClient.from("story_versions").insert({
        story_id: storyId,
        user_id: owner.id,
        request_id: randomUUID(),
        kind: "story",
        brief: {},
        status: "completed",
        content: { bible: sampleStoryBible(), outline: null } as unknown as Json,
        prompt_version: "v",
        schema_version: "v",
      });
      expect(insert.error?.code).toBe("42501");
      const update = await ownerClient
        .from("story_versions")
        .update({ content: { bible: sampleStoryBible(), outline: null } as unknown as Json })
        .eq("id", versionId);
      expect(update.error?.code).toBe("42501");
      const refund = await ownerClient.from("story_versions").update({ credits_refunded: false }).eq("id", versionId);
      expect(refund.error?.code).toBe("42501");
      const removeVersion = await ownerClient.from("story_versions").delete().eq("id", versionId);
      expect(removeVersion.error?.code).toBe("42501");
      const removeStory = await ownerClient.from("stories").delete().eq("id", storyId);
      expect(removeStory.error?.code).toBe("42501");
      const giveAway = await ownerClient.from("stories").update({ user_id: other.id } as never).eq("id", storyId);
      expect(giveAway.error?.code).toBe("42501");

      for (const column of ["request_id", "provider", "model", "input_tokens", "output_tokens", "latency_ms"] as const) {
        const internal = await ownerClient.from("story_versions").select(column);
        expect(internal.error?.code, column).toBe("42501");
      }
      expect((await ownerClient.from("story_versions").select("*")).error?.code).toBe("42501");

      const anon = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
      expect((await anon.from("stories").select("id")).error?.code).toBe("42501");
      expect((await anon.from("story_versions").select("id")).error?.code).toBe("42501");

      expect(await versionsOf(storyId)).toHaveLength(1);
      expect((await storyRow(storyId))?.user_id).toBe(owner.id);
    });

    it("lists only the signed-in user's stories, page by page", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const mine = [await createUserStory(owner), await createUserStory(owner), await createUserStory(owner)].reverse();
      const theirs = await createUserStory(other);

      await signIn(owner);
      const first = await listStories({ limit: 2 });
      expect(first.items.map((item) => item.id)).toEqual(mine.slice(0, 2));
      expect(first.nextCursor).not.toBeNull();
      const second = await listStories({ limit: 2, cursor: first.nextCursor! });
      expect(second.items.map((item) => item.id)).toEqual(mine.slice(2));
      expect(second.nextCursor).toBeNull();
      expect((await listStories()).items.map((item) => item.id)).not.toContain(theirs);
      expect(first.items[0]).toMatchObject({ premisePreview: PREMISE, hasVersion: false, episodeCount: 10 });
    });
  });

  // ---------------------------------------------------------------- analyzer → story

  describe("analysis inspiration", () => {
    it("uses the digest of the user's own completed analysis for the story and its outline, not for regenerations", async () => {
      const user = await createUser();
      const analysisId = await insertAnalysis(user);
      const storyId = await createUserStory(user, { sourceAnalysisId: analysisId });
      const ai = new FakeAIProvider()
        .respondWith(sampleStoryBible())
        .respondWith(sampleEpisodeOutline(10))
        .respondWith({ character: sampleCharacter("Mara Quinn") });
      const service = makeService(ai);

      const story = await service.generate(generation(user, storyId));
      await service.generate(generation(user, storyId, { operation: "outline" }));
      await service.generate(generation(user, storyId, { operation: "character", target: 0 }));

      const digest = JSON.stringify(inspirationDigest(sampleAnalysis()), null, 1);
      expect(ai.requests[0].prompt).toContain(`<inspiration>\n${digest}\n</inspiration>`);
      expect(ai.requests[1].prompt).toContain(`<inspiration>\n${digest}\n</inspiration>`);
      expect(ai.requests[2].prompt).not.toContain("<inspiration>\n");
      for (const sent of ai.requests) {
        expect(sent.prompt).not.toContain(SAMPLE_SOURCE.slice(0, 80));
        expect(sent.prompt).not.toContain(sampleAnalysis().structure.openingHook);
      }
      const rows = await versionsOf(storyId);
      expect(rows.find((row) => row.id === story.versionId)?.brief).toMatchObject({
        sourceAnalysisId: analysisId,
        usedInspiration: true,
      });
      expect(rows.map((row) => (row.brief as { usedInspiration: boolean }).usedInspiration)).toEqual([true, true, false]);
    });

    it("offers only the user's own completed analyses as inspiration (listAnalyses status filter)", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const completed = await insertAnalysis(owner);
      const processing = await insertAnalysis(owner, "processing");
      const othersCompleted = await insertAnalysis(other);

      await signIn(owner);
      const all = (await listAnalyses()).items.map((item) => item.id);
      expect(all.sort()).toEqual([completed, processing].sort());
      const usable = await listAnalyses({ status: "completed" });
      expect(usable.items.map((item) => item.id)).toEqual([completed]);
      expect(usable.items[0]).toMatchObject({ status: "completed" });
      expect((await listAnalyses({ status: "processing" })).items.map((item) => item.id)).toEqual([processing]);
      expect(usable.items.map((item) => item.id)).not.toContain(othersCompleted);
    });

    it("generates without inspiration from an analysis that hasn't completed", async () => {
      const user = await createUser();
      const analysisId = await insertAnalysis(user, "processing");
      const storyId = await createUserStory(user, { sourceAnalysisId: analysisId });
      const ai = new FakeAIProvider().respondWith(sampleStoryBible());

      const outcome = await makeService(ai).generate(generation(user, storyId));

      expect(outcome.status).toBe("completed");
      expect(ai.requests[0].prompt).not.toContain("<inspiration>\n");
      expect((await versionsOf(storyId))[0].brief).toMatchObject({ sourceAnalysisId: analysisId, usedInspiration: false });
    });

    it("another user's analysis can't be attached to a story (the database enforces it)", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const othersAnalysis = await insertAnalysis(other);

      await signIn(owner);
      const error = await caught(createStory(brief({ sourceAnalysisId: othersAnalysis })));
      expect(error).toBeInstanceOf(AppError);
      session.context = null;

      const ownerClient = await signedInClient(owner);
      const insert = await ownerClient.from("stories").insert({
        user_id: owner.id,
        request_id: randomUUID(),
        title: "Borrowed inspiration",
        premise: PREMISE,
        episode_count: 5,
        episode_length_seconds: 60,
        source_analysis_id: othersAnalysis,
      });
      expect(insert.error?.code).toBe("23503");
      const { data: stories } = await admin.from("stories").select("id").eq("user_id", owner.id);
      expect(stories).toEqual([]);

      // Nor moved onto an existing story.
      const storyId = await createUserStory(owner);
      await signIn(owner);
      expect(await caught(updateStoryBrief(storyId, { ...brief(), sourceAnalysisId: othersAnalysis }))).toBeInstanceOf(AppError);
      expect((await storyRow(storyId))?.source_analysis_id).toBeNull();
    });

    it("another user's project can't be attached to a story either", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const { data: project, error } = await admin
        .from("projects")
        .insert({ user_id: other.id, name: "Not yours" })
        .select("id")
        .single();
      if (error) throw error;

      await signIn(owner);
      expect(await caught(createStory(brief({ projectId: project.id })))).toBeInstanceOf(AppError);
      const { data: stories } = await admin.from("stories").select("id").eq("user_id", owner.id);
      expect(stories).toEqual([]);
    });
  });
});
