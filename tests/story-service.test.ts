import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { AIError, type AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { repositoryError } from "@/lib/ai/paid-operation";
import {
  STORY_SYSTEM_PROMPT,
  buildCharacterPrompt,
  buildEpisodeOutlinePrompt,
  buildOutlineEpisodePrompt,
  buildStoryBiblePrompt,
  inspirationDigest,
} from "@/lib/ai/prompts/story";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import {
  type EpisodeOutline,
  type OutlineEpisode,
  type StoryCharacter,
  type StoryContent,
} from "@/lib/ai/schemas/story";
import { STORABLE_TEXT_MESSAGE } from "@/lib/ai/schemas/text";
import { CREDIT_COSTS, episodeOutlineCost } from "@/lib/config/credits";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import {
  STORY_CONTENT_MAX_BYTES,
  STORY_GENERATION_STALE_AFTER_MS,
  storyOperationCost,
  type StoryOperation,
} from "@/lib/config/stories";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import { logger } from "@/lib/logger";
import { STORY_ERROR_MESSAGES, StoryError, type StoryErrorCode } from "@/lib/stories/errors";
import {
  STORY_BUSY,
  type NewStoryVersion,
  type StoryRecord,
  type StoryRepository,
  type StoryVersionRow,
} from "@/lib/stories/repository";
import { createStoryService, toStoryBrief, type GenerateStoryRequest } from "@/lib/stories/service";
import type { Json } from "@/types/database";
import {
  FakeAIProvider,
  cjkCharacter,
  cjkEpisodeOutline,
  cjkOutlineEpisode,
  cjkStoryBible,
  createFakeQuota,
  sampleAnalysis,
  sampleCharacter,
  sampleEpisodeOutline,
  sampleOutlineEpisode,
  sampleStoryBible,
} from "@/tests/support/fake-ai";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const ANALYSIS_ID = "0e1d2c3b-4a59-4687-9a6b-5c4d3e2f1a0b";
const START = new Date("2026-10-03T12:00:00.000Z").getTime();
const MINUTE = 60_000;
const BALANCE = 100;
const PREMISE = "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.";

const STORY_COST = CREDIT_COSTS.GENERATE_STORY;
const CHARACTER_COST = CREDIT_COSTS.REGENERATE_STORY_CHARACTER;
const EPISODE_COST = CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE;

// ------------------------------------------------------------------ fakes

/** FakeAIProvider with a hook that runs before each answer (to move the clock or race other work). */
class HookedProvider extends FakeAIProvider {
  beforeAnswer: (() => Promise<void> | void) | null = null;

  override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    await this.beforeAnswer?.();
    return super.generateStructured(request);
  }
}

type StoredVersion = StoryVersionRow & {
  request_id: string;
  base_version_id: string | null;
  version_number: number | null;
  brief: NewStoryVersion["brief"] | null;
  direction: string | null;
  content: Json | null;
  provider: string | null;
  model: string | null;
  prompt_version: string | null;
  schema_version: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
};

const clone = <T>(value: T): T => structuredClone(value);

/**
 * In-memory stories + story_versions with the same guarded transitions as
 * lib/stories/repository.ts and the database triggers (a completed version
 * is numbered and becomes current; one processing generation per story).
 */
function createFakeRepo(now: () => Date) {
  const stories = new Map<string, StoryRecord>();
  const versions = new Map<string, StoredVersion>();
  const stamp = () => now().toISOString();
  const view = (row: StoredVersion): StoryVersionRow => ({
    id: row.id,
    story_id: row.story_id,
    user_id: row.user_id,
    kind: row.kind,
    target: row.target,
    status: row.status,
    error_code: row.error_code,
    credits_charged: row.credits_charged,
    credits_refunded: row.credits_refunded,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
  const nextNumber = (storyId: string) =>
    Math.max(0, ...[...versions.values()].filter((v) => v.story_id === storyId).map((v) => v.version_number ?? 0)) + 1;

  const repo = {
    findStory: vi.fn<StoryRepository["findStory"]>(async (userId, storyId) => {
      const story = stories.get(storyId);
      return story && story.user_id === userId ? { ...story } : null;
    }),
    findVersionContent: vi.fn<StoryRepository["findVersionContent"]>(async (userId, storyId, versionId) => {
      const row = versions.get(versionId);
      return row && row.user_id === userId && row.story_id === storyId && row.status === "completed"
        ? clone(row.content)
        : null;
    }),
    claimVersion: vi.fn<StoryRepository["claimVersion"]>(async (request) => {
      for (const row of versions.values()) {
        if (row.user_id === request.userId && row.request_id === request.requestId) return null;
      }
      for (const row of versions.values()) {
        if (row.story_id === request.storyId && row.status === "processing") return STORY_BUSY;
      }
      const row: StoredVersion = {
        id: randomUUID(),
        story_id: request.storyId,
        user_id: request.userId,
        request_id: request.requestId,
        kind: request.kind,
        target: request.target,
        base_version_id: request.baseVersionId,
        version_number: null,
        status: "processing",
        brief: clone(request.brief),
        direction: request.direction,
        content: null,
        error_code: null,
        credits_charged: request.creditsCharged,
        credits_refunded: false,
        provider: request.provider,
        model: request.model,
        prompt_version: request.promptVersion,
        schema_version: request.schemaVersion,
        input_tokens: null,
        output_tokens: null,
        latency_ms: null,
        created_at: stamp(),
        updated_at: stamp(),
      };
      versions.set(row.id, row);
      return view(row);
    }),
    findByRequest: vi.fn<StoryRepository["findByRequest"]>(async (userId, requestId) => {
      for (const row of versions.values()) {
        if (row.user_id === userId && row.request_id === requestId) return view(row);
      }
      return null;
    }),
    findById: vi.fn<StoryRepository["findById"]>(async (userId, id) => {
      const row = versions.get(id);
      return row && row.user_id === userId ? view(row) : null;
    }),
    deleteUnstarted: vi.fn<StoryRepository["deleteUnstarted"]>(async (id) => {
      if (versions.get(id)?.status === "processing") versions.delete(id);
    }),
    markCompleted: vi.fn<StoryRepository["markCompleted"]>(async (id, result) => {
      const row = versions.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "completed",
        content: clone(result.content),
        version_number: nextNumber(row.story_id),
        model: result.model,
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        latency_ms: result.latencyMs,
        updated_at: stamp(),
      });
      const story = stories.get(row.story_id);
      if (story) story.current_version_id = id;
      return true;
    }),
    markFailed: vi.fn<StoryRepository["markFailed"]>(async (id, failure) => {
      const row = versions.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "failed",
        content: null,
        version_number: null,
        error_code: failure.errorCode,
        credits_refunded: failure.refunded,
        latency_ms: failure.latencyMs ?? null,
        input_tokens: failure.inputTokens ?? null,
        output_tokens: failure.outputTokens ?? null,
        updated_at: stamp(),
      });
      return true;
    }),
    markRefunded: vi.fn<StoryRepository["markRefunded"]>(async (id) => {
      const row = versions.get(id);
      if (row?.status === "failed") Object.assign(row, { credits_refunded: true, updated_at: stamp() });
    }),
    findUnsettled: vi.fn<StoryRepository["findUnsettled"]>(async (userId, staleBefore) =>
      [...versions.values()]
        .filter(
          (row) =>
            row.user_id === userId &&
            ((row.status === "processing" && new Date(row.updated_at).getTime() < staleBefore.getTime()) ||
              (row.status === "failed" && !row.credits_refunded)),
        )
        .map(view),
    ),
    countProcessing: vi.fn<StoryRepository["countProcessing"]>(async (userId, since, cap) =>
      Math.min(
        cap,
        [...versions.values()].filter(
          (row) => row.user_id === userId && row.status === "processing" && new Date(row.updated_at).getTime() >= since.getTime(),
        ).length,
      ),
    ),
  } satisfies StoryRepository;

  function seedStory(fields: Partial<StoryRecord> = {}): StoryRecord {
    const story: StoryRecord = {
      id: randomUUID(),
      user_id: USER,
      title: "The Lighthouse Ledger",
      premise: PREMISE,
      genre: "mystery",
      tone: "Tense, bittersweet",
      target_audience: "Adults who like small-town mysteries",
      platform: "tiktok",
      episode_count: 10,
      episode_length_seconds: 90,
      source_analysis_id: null,
      current_version_id: null,
      ...fields,
    };
    stories.set(story.id, story);
    return story;
  }

  /** An existing version (completed and current by default), as an earlier request left it. */
  function seedVersion(
    story: StoryRecord,
    fields: Partial<Omit<StoredVersion, "content">> & { content?: StoryContent | Json | null } = {},
  ): StoredVersion {
    const status = fields.status ?? "completed";
    const row: StoredVersion = {
      id: randomUUID(),
      story_id: story.id,
      user_id: story.user_id,
      request_id: randomUUID(),
      kind: "story",
      target: null,
      base_version_id: null,
      version_number: status === "completed" ? nextNumber(story.id) : null,
      status,
      brief: null,
      direction: null,
      content: status === "completed" ? ({ bible: sampleStoryBible(), outline: null } as unknown as Json) : null,
      error_code: null,
      credits_charged: STORY_COST,
      credits_refunded: false,
      provider: "fake",
      model: "fake-model-1",
      prompt_version: "v",
      schema_version: "v",
      input_tokens: null,
      output_tokens: null,
      latency_ms: null,
      created_at: stamp(),
      updated_at: stamp(),
      ...(fields as Partial<StoredVersion>),
    };
    versions.set(row.id, row);
    if (status === "completed") stories.get(story.id)!.current_version_id = row.id;
    return row;
  }

  /** A story whose current version has this content. */
  function seedGenerated(content: StoryContent, storyFields: Partial<StoryRecord> = {}) {
    const story = seedStory(storyFields);
    const version = seedVersion(story, { content: clone(content) as unknown as Json });
    return { story, version };
  }

  return { repo, stories, versions, seedStory, seedVersion, seedGenerated };
}

/** A tiny ledger: per-user balances, charges by reference, idempotent refunds. */
function createFakeCredits(initialBalance: number) {
  const balances = new Map<string, number>();
  const charges = new Map<string, { userId: string; amount: number; refunded: boolean }>();
  const balance = (userId: string) => balances.get(userId) ?? initialBalance;
  const result = (userId: string, amount: number, applied: boolean): CreditOperationResult => ({
    transactionId: randomUUID(),
    amount,
    balance: balance(userId),
    applied,
  });

  const deduct = vi.fn<typeof deductCredits>(async (input) => {
    const existing = charges.get(input.referenceId);
    if (existing) return result(input.userId, -existing.amount, false);
    if (balance(input.userId) < input.amount) throw new CreditError("INSUFFICIENT_CREDITS");
    balances.set(input.userId, balance(input.userId) - input.amount);
    charges.set(input.referenceId, { userId: input.userId, amount: input.amount, refunded: false });
    return result(input.userId, -input.amount, true);
  });

  const refund = vi.fn<typeof refundCredits>(async (input) => {
    const charge = charges.get(input.referenceId);
    if (!charge || charge.userId !== input.userId) throw new CreditError("REFUND_NOT_ALLOWED");
    if (charge.refunded) return result(input.userId, charge.amount, false);
    charge.refunded = true;
    balances.set(input.userId, balance(input.userId) + charge.amount);
    return result(input.userId, charge.amount, true);
  });

  /** Records a charge made by an earlier request. */
  function seedCharge(versionId: string, userId = USER, amount = STORY_COST) {
    balances.set(userId, balance(userId) - amount);
    charges.set(`story:${versionId}`, { userId, amount, refunded: false });
  }

  return {
    deduct,
    refund,
    balance,
    seedCharge,
    setBalance: (userId: string, value: number) => balances.set(userId, value),
    refundedReferences: () => [...charges].filter(([, charge]) => charge.refunded).map(([reference]) => reference),
  };
}

function setup(options: { balance?: number; provider?: HookedProvider | null } = {}) {
  const clock = { time: START };
  const now = () => new Date(clock.time);
  const provider = options.provider === undefined ? new HookedProvider() : options.provider;
  const store = createFakeRepo(now);
  const credits = createFakeCredits(options.balance ?? BALANCE);
  const analyses = new Map<string, unknown>();
  const findAnalysis = vi.fn(async (userId: string, analysisId: string) => analyses.get(`${userId}/${analysisId}`) ?? null);
  // Running runs: this user's processing generations (not stale) plus runs of the other tools.
  const running = { other: 0 };
  const { quota, limiter } = createFakeQuota({
    countRunning: async (userId, cap) =>
      Math.min(
        cap,
        running.other + (await store.repo.countProcessing(userId, new Date(clock.time - STORY_GENERATION_STALE_AFTER_MS), cap)),
      ),
  });
  const service = createStoryService({
    provider: () => provider,
    repo: store.repo,
    findAnalysis,
    deductCredits: credits.deduct,
    refundCredits: credits.refund,
    quota,
    now,
  });
  return { service, provider: provider as HookedProvider, store, credits, clock, analyses, findAnalysis, limiter, running };
}

const request = (story: StoryRecord, overrides: Partial<GenerateStoryRequest> = {}): GenerateStoryRequest => ({
  userId: story.user_id,
  storyId: story.id,
  requestId: randomUUID(),
  operation: "story",
  target: null,
  direction: null,
  // The version the page showed: the story's current one (the same object the fake repo updates).
  baseVersionId: story.current_version_id,
  // The brief's episode count the page showed (an outline's size and cost).
  shownEpisodeCount: story.episode_count,
  ...overrides,
});

async function expectStoryError(promise: Promise<unknown>, code: StoryErrorCode) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(StoryError);
  expect(error).toMatchObject({ code });
  return error as StoryError;
}

const loggedEvents = (level: "info" | "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

const bibleOnly = (): StoryContent => ({ bible: sampleStoryBible(), outline: null });
const withOutline = (count = 10): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

// ------------------------------------------------------------------ tests

describe("generate — story bible", () => {
  it("charges once, generates, validates and saves version 1 as the current version", async () => {
    const { service, store, credits, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(outcome).toEqual({ versionId: expect.any(String), storyId: story.id, status: "completed", replayed: false });
    const id = outcome.versionId;
    expect(store.versions.get(id)).toMatchObject({
      status: "completed",
      kind: "story",
      target: null,
      base_version_id: null,
      version_number: 1,
      error_code: null,
      credits_charged: STORY_COST,
      credits_refunded: false,
      content: { bible: sampleStoryBible(), outline: null },
      model: "fake-model-1",
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(store.stories.get(story.id)?.current_version_id).toBe(id);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: STORY_COST,
      referenceId: `story:${id}`,
      type: "generation",
      description: "Story generation",
      metadata: { story_id: story.id, story_version_id: id, operation: "story" },
    });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
    expect(loggedEvents("info")).toContain("stories.completed");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("records the request with the server's cost, provider, model, versions and the brief it used", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    const input = request(story, { direction: "Make it darker." });

    await service.generate(input);

    expect(store.repo.claimVersion).toHaveBeenCalledWith({
      userId: USER,
      storyId: story.id,
      requestId: input.requestId,
      kind: "story",
      target: null,
      baseVersionId: null,
      brief: { ...toStoryBrief(story), sourceAnalysisId: null, usedInspiration: false },
      direction: "Make it darker.",
      creditsCharged: STORY_COST,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.generateStoryBible.promptVersion,
      schemaVersion: AI_OPERATIONS.generateStoryBible.schemaVersion,
    });
  });

  it("sends the fenced bible prompt with the operation's schema and limits", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());

    await service.generate(request(story));

    expect(provider.requests).toHaveLength(1);
    const [sent] = provider.requests;
    const config = AI_OPERATIONS.generateStoryBible;
    expect(sent).toMatchObject({
      operation: "generateStoryBible",
      system: STORY_SYSTEM_PROMPT,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      effort: config.effort,
      timeoutMs: config.timeoutMs,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.generateStoryBible);
    expect(sent.prompt).toBe(
      buildStoryBiblePrompt({ brief: toStoryBrief(story), inspiration: null, previous: null, direction: null }),
    );
    expect(sent.prompt).toContain('Working title: "The Lighthouse Ledger"');
    expect(sent.prompt).toContain("Genre: Mystery");
    expect(sent.prompt).toContain("Platform: TikTok");
  });

  it("maps stored genre and platform values to labels for the prompt", () => {
    const base = setup().store.seedStory();
    expect(toStoryBrief(base)).toEqual({
      title: base.title,
      premise: PREMISE,
      genre: "Mystery",
      tone: "Tense, bittersweet",
      targetAudience: "Adults who like small-town mysteries",
      platform: "TikTok",
      episodeCount: 10,
      episodeLengthSeconds: 90,
    });
    const sparse = { ...base, genre: null, tone: null, target_audience: null, platform: "unknown-platform" };
    expect(toStoryBrief(sparse)).toMatchObject({ genre: null, tone: null, targetAudience: null, platform: null });
  });

  it("regenerates the story as a new version that starts without an outline; the old version is unchanged", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: previous } = store.seedGenerated(withOutline(10));
    const newBible = sampleStoryBible();
    newBible.overview.title = "The Lighthouse Ledger, Retold";
    provider.respondWith(newBible);

    const outcome = await service.generate(request(story, { direction: "Retell it from Juno's side." }));

    const created = store.versions.get(outcome.versionId)!;
    expect(created).toMatchObject({
      kind: "story",
      status: "completed",
      base_version_id: previous.id,
      version_number: 2,
      direction: "Retell it from Juno's side.",
      content: { bible: newBible, outline: null },
    });
    expect(store.versions.get(previous.id)).toMatchObject({ version_number: 1, content: withOutline(10) });
    expect(store.stories.get(story.id)?.current_version_id).toBe(outcome.versionId);
    expect(provider.requests[0].prompt).toBe(
      buildStoryBiblePrompt({
        brief: toStoryBrief(story),
        inspiration: null,
        previous: sampleStoryBible(),
        direction: "Retell it from Juno's side.",
      }),
    );
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });

  it("ignores any cost, model or provider smuggled into the request", async () => {
    const { service, store, credits, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    const smuggled = {
      ...request(story),
      amount: 1,
      creditsCharged: 0,
      cost: 0,
      model: "cheap-model",
      provider: "free",
    } as GenerateStoryRequest;

    await service.generate(smuggled);

    expect(credits.deduct).toHaveBeenCalledWith(expect.objectContaining({ amount: STORY_COST }));
    expect(store.repo.claimVersion).toHaveBeenCalledWith(
      expect.objectContaining({ creditsCharged: STORY_COST, model: "fake-model-1", provider: "fake" }),
    );
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });

  it("retries once when the bible fails validation (e.g. duplicate names), and sums the usage", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const duplicate = sampleStoryBible();
    duplicate.characters[1].name = "mara quinn";
    provider.respondWith(duplicate).respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    // The retry is the same prompt plus a note naming what was wrong — never the rejected names themselves.
    const note = provider.requests[1].prompt.slice(provider.requests[0].prompt.length);
    expect(provider.requests[1].prompt.startsWith(`${provider.requests[0].prompt}\n\n`)).toBe(true);
    expect(note).toContain("characters[1].name: Duplicate character name.");
    expect(note.toLowerCase()).not.toContain("mara quinn");
    expect(store.versions.get(outcome.versionId)).toMatchObject({ input_tokens: 2400, output_tokens: 1800 });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("stories.invalid_output", {
      versionId: outcome.versionId,
      userId: USER,
      operation: "generateStoryBible",
      attempt: 1,
      issues: ["characters[1].name"],
      inputTokens: 1200,
      outputTokens: 900,
    });
  });
});

describe("generate — episode outline", () => {
  it("adds an outline of exactly the brief's episode count to the current bible", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedGenerated(bibleOnly());
    provider.respondWith(sampleEpisodeOutline(10));

    const outcome = await service.generate(request(story, { operation: "outline" }));

    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "outline",
      status: "completed",
      base_version_id: base.id,
      version_number: 2,
      credits_charged: 20,
      content: { bible: sampleStoryBible(), outline: sampleEpisodeOutline(10) },
    });
    expect(store.versions.get(base.id)?.content).toEqual(bibleOnly());
    expect(store.stories.get(story.id)?.current_version_id).toBe(outcome.versionId);
    expect(credits.deduct).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 20, description: "Episode outline", referenceId: `story:${outcome.versionId}` }),
    );

    const [sent] = provider.requests;
    expect(sent).toMatchObject({
      operation: "generateEpisodeOutline",
      system: STORY_SYSTEM_PROMPT,
      maxOutputTokens: AI_OPERATIONS.generateEpisodeOutline.maxOutputTokens,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.generateEpisodeOutline);
    expect(sent.prompt).toBe(
      buildEpisodeOutlinePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        inspiration: null,
        previous: null,
        direction: null,
      }),
    );
    expect(sent.prompt).toContain("exactly 10 episodes, numbered 1 to 10");
  });

  it.each([
    [3, 20],
    [10, 20],
    [11, 40],
    [20, 40],
  ])("charges the server cost for %i episodes (%i credits)", async (episodeCount, cost) => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly(), { episode_count: episodeCount });
    provider.respondWith(sampleEpisodeOutline(episodeCount));

    const outcome = await service.generate(request(story, { operation: "outline" }));

    expect(cost).toBe(storyOperationCost("outline", episodeCount));
    expect(cost).toBe(episodeOutlineCost(episodeCount));
    expect(store.versions.get(outcome.versionId)?.credits_charged).toBe(cost);
    expect(credits.deduct).toHaveBeenCalledWith(expect.objectContaining({ amount: cost }));
    expect(credits.balance(USER)).toBe(BALANCE - cost);
  });

  it("regenerates an outline with the current one in the prompt and replaces only the outline", async () => {
    const { service, store, provider } = setup();
    const { story, version: base } = store.seedGenerated(withOutline(5), { episode_count: 5 });
    const fresh = sampleEpisodeOutline(5);
    fresh.episodes[0].title = "A different opening";
    provider.respondWith(fresh);

    const outcome = await service.generate(request(story, { operation: "outline", direction: "Faster start." }));

    expect(store.versions.get(outcome.versionId)?.content).toEqual({ bible: sampleStoryBible(), outline: fresh });
    expect(store.versions.get(base.id)?.content).toEqual(withOutline(5));
    expect(provider.requests[0].prompt).toBe(
      buildEpisodeOutlinePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        inspiration: null,
        previous: sampleEpisodeOutline(5),
        direction: "Faster start.",
      }),
    );
  });

  it("refuses an outline before the story exists, without claiming, charging or generating", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();

    await expectStoryError(service.generate(request(story, { operation: "outline" })), "NOT_READY");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("retries an outline with the wrong episode count, then saves the valid one (charged once)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.respondWith(sampleEpisodeOutline(9)).respondWith(sampleEpisodeOutline(10));

    const outcome = await service.generate(request(story, { operation: "outline" }));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - 20);
  });

  it("refunds an outline that is invalid twice (wrong count, then wrong numbering)", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedGenerated(bibleOnly());
    const misnumbered = sampleEpisodeOutline(10);
    misnumbered.episodes[4].number = 7;
    provider.respondWith(sampleEpisodeOutline(12)).respondWith(misnumbered);

    await expectStoryError(service.generate(request(story, { operation: "outline" })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.generateEpisodeOutline.maxAttempts);
    const failed = [...store.versions.values()].find((row) => row.kind === "outline")!;
    expect(failed).toMatchObject({
      status: "failed",
      error_code: "INVALID_OUTPUT",
      credits_refunded: true,
      content: null,
      version_number: null,
    });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refund).toHaveBeenCalledWith({
      userId: USER,
      referenceId: `story:${failed.id}`,
      description: "Refund: story generation did not complete",
      metadata: { story_version_id: failed.id, reason: "INVALID_OUTPUT" },
    });
    expect(store.stories.get(story.id)?.current_version_id).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(logger.warn).toHaveBeenCalledWith("stories.invalid_output", expect.objectContaining({ attempt: 1, issues: ["episodes"] }));
    expect(logger.warn).toHaveBeenCalledWith(
      "stories.invalid_output",
      expect.objectContaining({ attempt: 2, issues: ["episodes[4].number"] }),
    );
    // The retry named the problem of the first answer: the episode count the brief asks for.
    expect(provider.requests[1].prompt).toContain("episodes: Expected 10 episodes.");
    expect(failed).toMatchObject({ input_tokens: 2400, output_tokens: 1800 });
  });

  it("validates against the story's episode count at the time of the request, never more than 20", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly(), { episode_count: 20 });
    provider.respondWith(sampleEpisodeOutline(21)).respondWith(sampleEpisodeOutline(21));

    await expectStoryError(service.generate(request(story, { operation: "outline" })), "GENERATION_FAILED");

    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("generate — the outline's brief changed since the page loaded", () => {
  it("refuses an outline the page priced for another episode count, before claiming, charging or using an attempt", async () => {
    const { service, store, provider, credits, limiter } = setup();
    // The page showed 10 episodes (20 credits); another tab then set the brief to 12 (40 credits).
    const { story, version: base } = store.seedGenerated(bibleOnly(), { episode_count: 12 });

    const error = await expectStoryError(
      service.generate(request(story, { operation: "outline", shownEpisodeCount: 10 })),
      "BRIEF_CHANGED",
    );

    expect(error.message).toBe(STORY_ERROR_MESSAGES.BRIEF_CHANGED);
    expect(error.message).toContain("You haven't been charged");
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(1);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiAttempts", USER)).toBe(0);
    expect(store.stories.get(story.id)?.current_version_id).toBe(base.id);
  });

  it("refuses an outline from a page that didn't say which count it showed (null)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());

    await expectStoryError(service.generate(request(story, { operation: "outline", shownEpisodeCount: null })), "BRIEF_CHANGED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("charges the shown (and stored) count's cost and returns that many episodes once the page is current", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly(), { episode_count: 12 });
    provider.respondWith(sampleEpisodeOutline(12));

    const outcome = await service.generate(request(story, { operation: "outline", shownEpisodeCount: 12 }));

    const cost = storyOperationCost("outline", 12);
    expect(cost).toBe(40);
    expect(store.versions.get(outcome.versionId)).toMatchObject({ status: "completed", credits_charged: cost });
    expect((store.versions.get(outcome.versionId)?.content as unknown as StoryContent).outline?.episodes).toHaveLength(12);
    expect(credits.deduct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: cost }));
  });

  it("re-checks the brief after claiming: an episode count changed in between undoes the claim, uncharged", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    const claim = store.repo.claimVersion.getMockImplementation()!;
    store.repo.claimVersion.mockImplementationOnce(async (claimRequest) => {
      // Another tab saves the brief with 12 episodes after the pre-claim check, before this claim.
      store.stories.get(story.id)!.episode_count = 12;
      return claim(claimRequest);
    });

    await expectStoryError(service.generate(request(story, { operation: "outline", shownEpisodeCount: 10 })), "BRIEF_CHANGED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect([...store.versions.values()].filter((v) => v.kind === "outline")).toHaveLength(0);
  });

  it("only compares the count for an outline: other operations don't depend on it", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(withOutline(10), { episode_count: 12 });
    provider.respondWith({ character: sampleCharacter() }).respondWith({ episode: sampleOutlineEpisode(2) });

    const character = await service.generate(request(story, { operation: "character", target: 0, shownEpisodeCount: 10 }));
    const episode = await service.generate(
      request(story, { operation: "episode", target: 2, shownEpisodeCount: null, baseVersionId: character.versionId }),
    );

    expect([character.status, episode.status]).toEqual(["completed", "completed"]);
    expect(credits.balance(USER)).toBe(BALANCE - CHARACTER_COST - EPISODE_COST);
  });

  it("is checked only for the outline: other operations ignore the count", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.respondWith(sampleStoryBible());

    // A regenerated story doesn't depend on the episode count, so a missing one isn't a stale brief.
    expect((await service.generate(request(story, { operation: "story", shownEpisodeCount: null }))).status).toBe(
      "completed",
    );
  });

  it("replays an earlier submission of the request even after the brief changed (nothing is charged again)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.respondWith(sampleEpisodeOutline(10));
    const input = request(story, { operation: "outline", shownEpisodeCount: 10 });
    const first = await service.generate(input);
    store.stories.get(story.id)!.episode_count = 12;

    expect(await service.generate(input)).toEqual({ ...first, replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });
});

describe("generate — character regeneration", () => {
  it("replaces only the chosen character and keeps the rest of the bible and the outline", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedGenerated(withOutline(10));
    const rewritten = { ...sampleCharacter("Elias Venn"), role: "rival" as const, personality: "Bitter and brilliant." };
    provider.respondWith({ character: rewritten });

    const outcome = await service.generate(request(story, { operation: "character", target: 1, direction: "Make him a rival." }));

    const expected = withOutline(10);
    expected.bible.characters[1] = rewritten;
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "character",
      target: 1,
      base_version_id: base.id,
      version_number: 2,
      credits_charged: CHARACTER_COST,
      content: expected,
    });
    expect(store.versions.get(base.id)?.content).toEqual(withOutline(10));
    expect(credits.deduct).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: CHARACTER_COST,
        description: "Character regeneration",
        metadata: { story_id: story.id, story_version_id: outcome.versionId, operation: "character" },
      }),
    );

    const [sent] = provider.requests;
    expect(sent).toMatchObject({
      operation: "regenerateStoryCharacter",
      maxOutputTokens: AI_OPERATIONS.regenerateStoryCharacter.maxOutputTokens,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.regenerateStoryCharacter);
    expect(sent.prompt).toBe(
      buildCharacterPrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        index: 1,
        direction: "Make him a rival.",
      }),
    );
  });

  it("allows a new name that no other character uses", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.respondWith({ character: sampleCharacter("Mara Holt") });

    const outcome = await service.generate(request(story, { operation: "character", target: 0 }));

    const content = store.versions.get(outcome.versionId)?.content as unknown as StoryContent;
    expect(content.bible.characters.map((character) => character.name)).toEqual(["Mara Holt", "Elias Venn", "Juno Park"]);
    expect(content.outline).toBeNull();
  });

  it("refunds a character that takes another character's name (both attempts)", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedGenerated(bibleOnly());
    provider.respondWith({ character: sampleCharacter("Juno Park") }).respondWith({ character: sampleCharacter("ELIAS VENN") });

    await expectStoryError(service.generate(request(story, { operation: "character", target: 0 })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    expect(store.stories.get(story.id)?.current_version_id).toBe(base.id);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it.each([[-1], [3], [8], [null]])("refuses character %s without charging (TARGET_NOT_FOUND)", async (target) => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());

    await expectStoryError(service.generate(request(story, { operation: "character", target })), "TARGET_NOT_FOUND");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses a character regeneration before the story exists (NOT_READY)", async () => {
    const { service, store, credits } = setup();
    const story = store.seedStory();

    await expectStoryError(service.generate(request(story, { operation: "character", target: 0 })), "NOT_READY");
    expect(credits.deduct).not.toHaveBeenCalled();
  });
});

describe("generate — episode regeneration", () => {
  it("replaces only the chosen episode and keeps the bible and the other episodes", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedGenerated(withOutline(10));
    const rewritten = { ...sampleOutlineEpisode(4), title: "The Fog Lifts", cliffhanger: "Elias is at the door." };
    provider.respondWith({ episode: rewritten });

    const outcome = await service.generate(request(story, { operation: "episode", target: 4 }));

    const expected = withOutline(10);
    expected.outline!.episodes[3] = rewritten;
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "episode",
      target: 4,
      base_version_id: base.id,
      version_number: 2,
      credits_charged: EPISODE_COST,
      content: expected,
    });
    expect(store.versions.get(base.id)?.content).toEqual(withOutline(10));
    expect(credits.deduct).toHaveBeenCalledWith(
      // An outline entry, not the episode's script (the Episode Generator charges "Episode script").
      expect.objectContaining({ amount: EPISODE_COST, description: "Outline entry regeneration" }),
    );
    const [sent] = provider.requests;
    expect(sent.operation).toBe("regenerateOutlineEpisode");
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.regenerateOutlineEpisode);
    expect(sent.prompt).toBe(
      buildOutlineEpisodePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        number: 4,
        direction: null,
      }),
    );
  });

  it("refunds an episode that comes back with a different number (both attempts)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(withOutline(10));
    provider.respondWith({ episode: sampleOutlineEpisode(5) }).respondWith({ episode: sampleOutlineEpisode(3) });

    await expectStoryError(service.generate(request(story, { operation: "episode", target: 4 })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it.each([[0], [11], [null]])("refuses episode %s without charging (TARGET_NOT_FOUND)", async (target) => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(withOutline(10));

    await expectStoryError(service.generate(request(story, { operation: "episode", target })), "TARGET_NOT_FOUND");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses an episode regeneration without an outline (NOT_READY)", async () => {
    const { service, store, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    const empty = store.seedStory();

    await expectStoryError(service.generate(request(story, { operation: "episode", target: 1 })), "NOT_READY");
    await expectStoryError(service.generate(request(empty, { operation: "episode", target: 1 })), "NOT_READY");
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(credits.deduct).not.toHaveBeenCalled();
  });
});

describe("generate — refused before charging", () => {
  it("is unavailable without a configured provider, and records or charges nothing", async () => {
    const { service, store, credits } = setup({ provider: null });
    const story = store.seedStory();

    await expectStoryError(service.generate(request(story)), "GENERATOR_UNAVAILABLE");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses another user's story (and a missing one) as STORY_NOT_FOUND, charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story: theirs } = store.seedGenerated(withOutline(10), { user_id: OTHER_USER });

    for (const operation of ["story", "outline"] as const) {
      await expectStoryError(service.generate(request(theirs, { userId: USER, operation })), "STORY_NOT_FOUND");
    }
    await expectStoryError(
      service.generate(request(theirs, { userId: USER, storyId: randomUUID() })),
      "STORY_NOT_FOUND",
    );

    expect(store.repo.findStory).toHaveBeenCalledWith(USER, theirs.id);
    expect(store.repo.findVersionContent).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE);
  });

  it("refuses with GENERATION_IN_PROGRESS while the story is generating (STORY_BUSY), charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    const running = store.seedVersion(story, { status: "processing", kind: "outline", credits_charged: 20 });
    store.stories.get(story.id)!.current_version_id = [...store.versions.values()][0].id;

    const error = await expectStoryError(service.generate(request(story, { operation: "character", target: 0 })), "GENERATION_IN_PROGRESS");

    expect(error.message).toMatch(/already being generated/);
    expect(store.repo.claimVersion).toHaveBeenCalledTimes(1);
    expect(store.versions.size).toBe(2);
    expect(store.versions.get(running.id)?.status).toBe("processing");
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("is busy only per story: another story of the same user can generate meanwhile", async () => {
    const { service, store, provider } = setup();
    const busy = store.seedStory();
    store.seedVersion(busy, { status: "processing" });
    const free = store.seedStory();
    provider.respondWith(sampleStoryBible());

    await expect(service.generate(request(free))).resolves.toMatchObject({ status: "completed" });
  });

  it("rejects insufficient credits: deletes the unstarted version, never calls the AI, refunds nothing", async () => {
    const { service, store, provider, credits } = setup({ balance: STORY_COST - 1 });
    const story = store.seedStory();

    await expectStoryError(service.generate(request(story)), "INSUFFICIENT_CREDITS");

    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect(store.versions.size).toBe(0);
    expect(store.stories.get(story.id)?.current_version_id).toBeNull();
    expect(provider.requests).toHaveLength(0);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(STORY_COST - 1);
  });

  it("frees the story and the request id after insufficient credits (works after a top-up)", async () => {
    const { service, store, provider, credits } = setup({ balance: 19 });
    const { story } = store.seedGenerated(bibleOnly());
    const input = request(story, { operation: "outline" });

    await expectStoryError(service.generate(input), "INSUFFICIENT_CREDITS");
    credits.setBalance(USER, 50);
    provider.respondWith(sampleEpisodeOutline(10));
    const outcome = await service.generate(input);

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(credits.balance(USER)).toBe(30);
  });

  it("still reports insufficient credits when the unstarted version can't be deleted", async () => {
    const { service, store, provider } = setup({ balance: 0 });
    const story = store.seedStory();
    store.repo.deleteUnstarted.mockRejectedValueOnce(new Error("connection reset"));

    await expectStoryError(service.generate(request(story)), "INSUFFICIENT_CREDITS");

    expect(provider.requests).toHaveLength(0);
    expect(loggedEvents("error")).toContain("stories.delete_unstarted_failed");
  });

  it("fails without calling the AI when the charge itself fails; 'nothing to refund' is final only once the charge can't still land", async () => {
    const { service, store, provider, credits, clock } = setup();
    const story = store.seedStory();
    credits.deduct.mockRejectedValueOnce(new CreditError("CREDIT_OPERATION_FAILED"));

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    await expect(credits.refund.mock.results[0].value).rejects.toMatchObject({ code: "REFUND_NOT_ALLOWED" });
    const [row] = store.versions.values();
    // An ambiguous charge failure may still commit: the refund stays pending for now.
    expect(row).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
    expect(loggedEvents("error")).toContain("stories.charge_failed");
    expect(loggedEvents("error")).not.toContain("stories.refund_failed");
    expect(credits.balance(USER)).toBe(BALANCE);

    // Still nothing to refund long after the claim: settled as never charged.
    clock.time += STORY_GENERATION_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("re-checks the base after claiming: a generation that landed in between is refused and the claim undone, uncharged", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    store.seedVersion(story);
    const input = request(story, { operation: "outline" });
    const claim = store.repo.claimVersion.getMockImplementation()!;
    store.repo.claimVersion.mockImplementationOnce(async (claimRequest) => {
      // Another tab's generation completes after the pre-claim check, before this claim.
      store.seedVersion(story);
      return claim(claimRequest);
    });

    await expectStoryError(service.generate(input), "STORY_CHANGED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect([...store.versions.values()].filter((v) => v.status === "processing")).toHaveLength(0);
  });

  it("fails without claiming or charging when the current version's stored content is unreadable", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    store.seedVersion(story, { content: { bible: { overview: {} }, outline: null } });

    await expectStoryError(service.generate(request(story, { operation: "outline" })), "GENERATION_FAILED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(loggedEvents("error")).toContain("stories.base_version_invalid");
  });
});

describe("generate — per-user limits", () => {
  it("refuses a new generation while the user has the maximum running (any tool), before claiming or charging", async () => {
    const { service, store, provider, credits, running } = setup();
    const story = store.seedStory();
    running.other = RATE_LIMITS.aiInFlight.limit;

    const error = await expectStoryError(service.generate(request(story)), "RUNNING_LIMIT");

    expect(error.message).toBe(STORY_ERROR_MESSAGES.RUNNING_LIMIT);
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("counts generations of the user's other stories as running", async () => {
    const { service, store, running } = setup();
    running.other = RATE_LIMITS.aiInFlight.limit - 1;
    const busy = store.seedStory();
    store.seedVersion(busy, { status: "processing" });

    await expectStoryError(service.generate(request(store.seedStory())), "RUNNING_LIMIT");
  });

  it("holds the running limit under a burst: claims past it are undone uncharged", async () => {
    const { service, store, provider, credits, running } = setup();
    running.other = RATE_LIMITS.aiInFlight.limit - 1;
    provider.latencyMs = 20;
    const stories = [store.seedStory(), store.seedStory()];

    const results = await Promise.allSettled(stories.map((story) => service.generate(request(story))));

    expect(results.map((result) => (result.status === "rejected" ? result.reason.code : "ok"))).toEqual(["RUNNING_LIMIT", "RUNNING_LIMIT"]);
    expect(store.versions.size).toBe(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
  });

  it("refuses when today's failure budget or the hourly attempt limit is used up; nothing is claimed", async () => {
    for (const [limit, code] of [
      ["aiFailures", "FAILURE_LIMIT"],
      ["aiAttempts", "ATTEMPT_LIMIT"],
    ] as const) {
      const { service, store, provider, credits, limiter } = setup();
      limiter.setUsed(limit, USER, RATE_LIMITS[limit].limit);

      await expectStoryError(service.generate(request(store.seedStory())), code);

      expect(store.versions.size).toBe(0);
      expect(provider.requests).toHaveLength(0);
      expect(credits.deduct).not.toHaveBeenCalled();
    }
  });

  it("checks the limits only after the request is known to fit (a refused operation uses no attempt)", async () => {
    const { service, store, limiter } = setup();

    await expectStoryError(service.generate(request(store.seedStory(), { operation: "outline" })), "NOT_READY");

    expect(limiter.used("aiAttempts", USER)).toBe(0);
  });

  it("still replays a submitted request when the limits are used up", async () => {
    const { service, store, provider, credits, limiter, running } = setup();
    const story = store.seedStory();
    const input = request(story);
    provider.respondWith(sampleStoryBible());
    const first = await service.generate(input);
    limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit).setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);
    running.other = RATE_LIMITS.aiInFlight.limit;

    await expect(service.generate({ ...input })).resolves.toMatchObject({ versionId: first.versionId, replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
  });

  it.each(["RUNNING_LIMIT", "ATTEMPT_LIMIT", "FAILURE_LIMIT"] as const)(
    "replays a twin submission claimed after this one's replay check instead of refusing it (%s)",
    async (code) => {
      const { service, store, provider, credits, limiter, running } = setup();
      const story = store.seedStory();
      const input = request(story);
      // The twin (same requestId: another tab, a network retry) is claimed right
      // after this request's replay check, and takes the last slot or attempt.
      store.repo.findByRequest.mockResolvedValueOnce(null);
      const twin = store.seedVersion(story, { status: "processing", request_id: input.requestId });
      if (code === "RUNNING_LIMIT") running.other = RATE_LIMITS.aiInFlight.limit - 1;
      if (code === "ATTEMPT_LIMIT") limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit);
      if (code === "FAILURE_LIMIT") limiter.setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);

      await expect(service.generate(input)).resolves.toEqual({
        versionId: twin.id,
        storyId: story.id,
        status: "processing",
        replayed: true,
      });

      expect(logger.warn).toHaveBeenCalledWith("ai_quota.refused", { userId: USER, reason: code });
      expect(store.repo.claimVersion).not.toHaveBeenCalled();
      expect(store.versions.size).toBe(1);
      expect(credits.deduct).not.toHaveBeenCalled();
      expect(provider.requests).toHaveLength(0);
    },
  );

  it("uses the failure budget for a refunded refusal, and stores the failed run's tokens", async () => {
    const { service, store, provider, limiter } = setup();
    provider.failWith("REFUSED", { inputTokens: 3000, outputTokens: 40 });

    await expectStoryError(service.generate(request(store.seedStory())), "GENERATION_FAILED");

    expect(limiter.used("aiFailures", USER)).toBe(1);
    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "REFUSED", input_tokens: 3000, output_tokens: 40 });
  });

  it("doesn't use the failure budget when the provider is unavailable", async () => {
    const { service, store, provider, limiter } = setup();
    provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");

    await expectStoryError(service.generate(request(store.seedStory())), "GENERATOR_BUSY");

    expect(limiter.used("aiFailures", USER)).toBe(0);
  });

  it("uses the failure budget for a run that timed out, settled once: failed, refunded, no tokens known", async () => {
    const { service, store, provider, limiter, credits } = setup();
    provider.failWith("TIMEOUT");

    await expectStoryError(service.generate(request(store.seedStory())), "GENERATION_FAILED");

    // Not retried: a second attempt would only wait as long again.
    expect(provider.requests).toHaveLength(1);
    expect(limiter.used("aiFailures", USER)).toBe(1);
    expect([...store.versions.values()]).toEqual([
      expect.objectContaining({ status: "failed", error_code: "TIMEOUT", credits_refunded: true, input_tokens: null, output_tokens: null }),
    ]);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("generate — failure logs", () => {
  it("ties a provider failure's log lines to the run and the user, and logs its diagnostics on the failed line", async () => {
    const { service, store, provider } = setup();
    const failure = (requestId: string) =>
      new AIError("UNAVAILABLE", "fake UNAVAILABLE", { details: { status: 529, type: "overloaded_error", requestId } });
    vi.spyOn(provider, "generateStructured").mockRejectedValueOnce(failure("req_first")).mockRejectedValueOnce(failure("req_retry"));

    await expectStoryError(service.generate(request(store.seedStory())), "GENERATOR_BUSY");

    const [version] = store.versions.values();
    const ids = { versionId: version.id, userId: USER };
    const diagnostics = { providerStatus: 529, providerErrorType: "overloaded_error" };
    expect(logger.warn).toHaveBeenCalledWith(
      "stories.attempt_failed",
      expect.objectContaining({ ...ids, attempt: 1, code: "UNAVAILABLE", ...diagnostics, providerRequestId: "req_first" }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "stories.generation_failed",
      expect.objectContaining({ ...ids, attempts: 2, code: "UNAVAILABLE", ...diagnostics, providerRequestId: "req_retry" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "stories.failed",
      expect.objectContaining({ ...ids, errorCode: "UNAVAILABLE", refunded: true, ...diagnostics, providerRequestId: "req_retry" }),
    );
  });
});

describe("generate — failures after charging are refunded", () => {
  it.each<[AIErrorCode, StoryErrorCode]>([
    ["TIMEOUT", "GENERATION_FAILED"],
    ["RATE_LIMITED", "GENERATOR_BUSY"],
    ["REFUSED", "GENERATION_FAILED"],
    ["OUTPUT_TOO_LONG", "GENERATION_FAILED"],
    ["NOT_CONFIGURED", "GENERATION_FAILED"],
    ["REQUEST_REJECTED", "GENERATION_FAILED"],
  ])("refunds a provider %s (not retried) and reports %s", async (aiCode, storyCode) => {
    const { service, provider, store, credits, clock } = setup();
    const { story, version: base } = store.seedGenerated(bibleOnly());
    provider.failWith(aiCode);
    provider.beforeAnswer = () => {
      clock.time += 2000;
    };

    const error = await expectStoryError(service.generate(request(story, { operation: "outline" })), storyCode);

    expect(error.message).toMatch(/not charged/);
    expect(provider.requests).toHaveLength(1);
    const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: aiCode, credits_refunded: true, latency_ms: 2000 });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`story:${failed.id}`]);
    expect(store.stories.get(story.id)?.current_version_id).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("retries once after a transient provider failure (UNAVAILABLE)", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("UNAVAILABLE").respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });

  it("refunds and reports busy when the provider is unavailable on both attempts", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");

    await expectStoryError(service.generate(request(story)), "GENERATOR_BUSY");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.generateStoryBible.maxAttempts);
    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "UNAVAILABLE", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds and records INTERNAL when the provider crashes unexpectedly", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.crashWith(new TypeError("Cannot read properties of undefined (reading 'content')"));

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "INTERNAL", credits_refunded: true });
    expect(loggedEvents("error")).toContain("stories.generate_crashed");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds when the result can't be saved (no row updated)", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    store.repo.markCompleted.mockResolvedValueOnce(false);

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(store.stories.get(story.id)?.current_version_id).toBeNull();
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds when saving the result throws", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(loggedEvents("error")).toContain("stories.save_failed");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("never refunds a run that completed: the save went through but its response was lost", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    const realMarkCompleted = store.repo.markCompleted.getMockImplementation()!;
    store.repo.markCompleted.mockImplementationOnce(async (id, result) => {
      await realMarkCompleted(id, result);
      throw new Error("connection reset after commit");
    });

    const outcome = await service.generate(request(story));

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({ status: "completed", credits_refunded: false });
    expect(store.stories.get(story.id)?.current_version_id).toBe(outcome.versionId);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });

  it("refunds exactly once when a slow run was already settled as interrupted elsewhere", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    provider.beforeAnswer = async () => {
      clock.time += STORY_GENERATION_STALE_AFTER_MS + MINUTE;
      await service.settleUnfinished(USER);
    };

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    const [row] = store.versions.values();
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true, content: null });
    expect(store.stories.get(story.id)?.current_version_id).toBeNull();
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`story:${row.id}`]);
    expect(loggedEvents("warn")).toContain("stories.already_settled");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("does not throw when recording the failure fails; the stale sweep fails and refunds it later", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    store.repo.markFailed.mockRejectedValueOnce(new Error("connection reset"));

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");
    const [row] = store.versions.values();
    expect(row.status).toBe("processing");
    expect(loggedEvents("error")).toContain("stories.mark_failed_failed");
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);

    clock.time += STORY_GENERATION_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("generate — output the database can't store", () => {
  /** The sample bible with `bad` in its title (as JSON's \u escapes can carry it). */
  const unstorableBible = (bad: string) => {
    const bible = sampleStoryBible();
    bible.overview.title = `The Lighthouse${bad} Ledger`;
    return bible;
  };

  it.each([
    ["U+0000", "\u0000"],
    ["a lone surrogate", "\ud800"],
  ])("fails output containing %s as INVALID_OUTPUT after the retry: refunded, counted, nothing saved", async (_name, bad) => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(unstorableBible(bad)).respondWith(unstorableBible(bad));

    const error = await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect(error.message).toBe(STORY_ERROR_MESSAGES.GENERATION_FAILED);
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].prompt).toContain(`- overview.title: ${STORABLE_TEXT_MESSAGE}`);
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    expect([...store.versions.values()]).toEqual([
      expect.objectContaining({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null }),
    ]);
    expect(store.stories.get(story.id)?.current_version_id).toBeNull();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it.each(["22P05", "22P02", "PGRST102", "23514"])(
    "refunds a result the database refused (%s) as SAVE_FAILED, and counts it toward the failure budget",
    async (code) => {
      const { service, store, provider, credits, limiter } = setup();
      const { story, version: base } = store.seedGenerated(bibleOnly());
      provider.respondWith({ character: sampleCharacter("Ines Vale") });
      store.repo.markCompleted.mockRejectedValueOnce(repositoryError(`story repository markCompleted failed: ${code} refused`, code));

      const error = await expectStoryError(service.generate(request(story, { operation: "character", target: 0 })), "GENERATION_FAILED");

      expect(error.message).toBe(STORY_ERROR_MESSAGES.GENERATION_FAILED);
      const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
      expect(failed).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
      expect(store.stories.get(story.id)?.current_version_id).toBe(base.id);
      expect(credits.balance(USER)).toBe(BALANCE);
      expect(limiter.used("aiFailures", USER)).toBe(1);
    },
  );

  it.each([
    ["an outage", () => repositoryError("story repository markCompleted failed: 57014 canceling statement due to statement timeout", "57014")],
    ["a network failure", () => new TypeError("fetch failed")],
  ])("refunds a save that failed because of %s, without counting it", async (_name, saveError) => {
    const { service, store, provider, credits, limiter } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.respondWith({ character: sampleCharacter("Ines Vale") });
    store.repo.markCompleted.mockRejectedValueOnce(saveError());

    await expectStoryError(service.generate(request(story, { operation: "character", target: 0 })), "GENERATION_FAILED");

    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(0);
  });
});

describe("generate — the stored size of the story", () => {
  /** A snapshot's size as the service measures it: the UTF-8 bytes of its JSON. */
  const bytes = (content: StoryContent) => Buffer.byteLength(JSON.stringify(content), "utf8");
  /** Every CJK field at this share of its limit, every list full: just under the stored size. */
  const FILL = 0.875;
  const nearLimit = (): StoryContent => ({ bible: cjkStoryBible(FILL), outline: cjkEpisodeOutline(20, FILL) });

  type Case = {
    operation: StoryOperation;
    target: number | null;
    base: () => StoryContent;
    maximal: () => unknown;
    normal: () => unknown;
    path: string;
    apply: (base: StoryContent, output: unknown) => StoryContent;
  };

  const CASES: Case[] = [
    {
      operation: "character",
      target: 0,
      base: nearLimit,
      maximal: () => ({ character: cjkCharacter(0) }),
      normal: () => ({ character: sampleCharacter("Ines Vale") }),
      path: "character",
      apply: (base, output) => {
        const characters = base.bible.characters.map((c, i) => (i === 0 ? (output as { character: StoryCharacter }).character : c));
        return { bible: { ...base.bible, characters }, outline: base.outline };
      },
    },
    {
      operation: "episode",
      target: 5,
      base: nearLimit,
      maximal: () => ({ episode: cjkOutlineEpisode(5) }),
      normal: () => ({ episode: sampleOutlineEpisode(5) }),
      path: "episode",
      apply: (base, output) => ({
        bible: base.bible,
        outline: { episodes: base.outline!.episodes.map((e) => (e.number === 5 ? (output as { episode: OutlineEpisode }).episode : e)) },
      }),
    },
    {
      operation: "outline",
      target: null,
      base: () => ({ bible: cjkStoryBible(FILL), outline: null }),
      maximal: () => cjkEpisodeOutline(20),
      normal: () => sampleEpisodeOutline(20),
      path: "episodes",
      apply: (base, output) => ({ bible: base.bible, outline: output as EpisodeOutline }),
    },
  ];

  it.each(CASES)(
    "fails a $operation answer that would make the story too large to store as INVALID_OUTPUT: retried, refunded, counted, never saved",
    async ({ operation, target, base, maximal, path, apply }) => {
      // Preconditions: the base fits, and the (schema-valid) answer would push it over.
      expect(bytes(base())).toBeLessThanOrEqual(STORY_CONTENT_MAX_BYTES);
      const tooBig = bytes(apply(base(), maximal()));
      expect(tooBig).toBeGreaterThan(STORY_CONTENT_MAX_BYTES);

      const { service, store, provider, credits, limiter } = setup();
      const { story, version: current } = store.seedGenerated(base(), { episode_count: 20 });
      provider.respondWith(maximal()).respondWith(maximal());

      const error = await expectStoryError(service.generate(request(story, { operation, target })), "GENERATION_FAILED");

      expect(error.message).toBe(STORY_ERROR_MESSAGES.GENERATION_FAILED);
      expect(provider.requests).toHaveLength(2);
      // The retry is told how much to cut (sizes only, never the text).
      expect(provider.requests[1].prompt).toContain(
        `- ${path}: Too long to store: with this answer the story would take ${tooBig} bytes, at most ${STORY_CONTENT_MAX_BYTES}. Shorten it by at least ${tooBig - STORY_CONTENT_MAX_BYTES} bytes (a CJK character takes 3 bytes, a Latin letter 1).`,
      );
      expect(store.repo.markCompleted).not.toHaveBeenCalled();
      const failed = [...store.versions.values()].find((row) => row.id !== current.id)!;
      expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null });
      expect(store.stories.get(story.id)?.current_version_id).toBe(current.id);
      expect(credits.balance(USER)).toBe(BALANCE);
      expect(limiter.used("aiFailures", USER)).toBe(1);
    },
  );

  it.each(CASES)("still saves a normal-size $operation answer on the same large story", async ({ operation, target, base, normal, apply }) => {
    const { service, store, provider, limiter } = setup();
    const { story } = store.seedGenerated(base(), { episode_count: 20 });
    provider.respondWith(normal());

    const outcome = await service.generate(request(story, { operation, target }));

    expect(outcome.status).toBe("completed");
    const saved = store.versions.get(outcome.versionId)?.content as unknown as StoryContent;
    expect(saved).toEqual(apply(base(), normal()));
    expect(bytes(saved)).toBeLessThanOrEqual(STORY_CONTENT_MAX_BYTES);
    expect(provider.requests).toHaveLength(1);
    expect(limiter.used("aiFailures", USER)).toBe(0);
  });

  it("saves the retry when only the first answer was too large (charged once)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedGenerated(nearLimit(), { episode_count: 20 });
    provider.respondWith({ character: cjkCharacter(0) }).respondWith({ character: sampleCharacter("Ines Vale") });

    const outcome = await service.generate(request(story, { operation: "character", target: 0 }));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.balance(USER)).toBe(BALANCE - CHARACTER_COST);
  });
});

describe("generate — idempotency and concurrency", () => {
  it("returns the existing version for a replayed request id without charging or generating again", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());
    const input = request(story);

    const first = await service.generate(input);
    // Even if the replay claims a different operation, the original submission is returned.
    const second = await service.generate({ ...input, operation: "outline", direction: "Something else." });

    expect(second).toEqual({ versionId: first.versionId, storyId: story.id, status: "completed", replayed: true });
    expect(store.versions.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
    expect(loggedEvents("info")).toContain("stories.replayed");
  });

  it("returns a failed generation on replay instead of charging again", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("REFUSED");
    const input = request(story);

    await expectStoryError(service.generate(input), "GENERATION_FAILED");
    const replay = await service.generate(input);

    expect(replay).toMatchObject({ status: "failed", replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("charges once for a double submit that arrives while the first is still running", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.latencyMs = 20;
    provider.respondWith(sampleStoryBible());
    const input = request(story);

    const outcomes = await Promise.all([service.generate(input), service.generate({ ...input })]);

    expect(outcomes).toEqual(
      expect.arrayContaining([
        { versionId: outcomes[0].versionId, storyId: story.id, status: "completed", replayed: false },
        { versionId: outcomes[0].versionId, storyId: story.id, status: "processing", replayed: true },
      ]),
    );
    expect(store.versions.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
  });

  it("runs one of two different concurrent generations of the same story; the other is refused uncharged", async () => {
    const { service, provider, store, credits } = setup();
    const { story } = store.seedGenerated(bibleOnly());
    provider.latencyMs = 20;
    provider.respondWith({ character: sampleCharacter("Mara Quinn") });

    const [first, second] = await Promise.allSettled([
      service.generate(request(story, { operation: "character", target: 0 })),
      service.generate(request(story, { operation: "outline" })),
    ]);

    expect(first).toMatchObject({ status: "fulfilled", value: { status: "completed", replayed: false } });
    expect(second.status).toBe("rejected");
    expect((second as PromiseRejectedResult).reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE - CHARACTER_COST);
    expect(provider.requests).toHaveLength(1);
    expect([...store.versions.values()].filter((row) => row.kind === "outline")).toEqual([]);
  });

  it("treats the same request id from another user as a separate request", async () => {
    const { service, provider, store, credits } = setup();
    const mine = store.seedStory();
    const theirs = store.seedStory({ user_id: OTHER_USER });
    provider.respondWith(sampleStoryBible()).respondWith(sampleStoryBible());
    const requestId = randomUUID();

    const a = await service.generate(request(mine, { requestId }));
    const b = await service.generate(request(theirs, { requestId }));

    expect(b.replayed).toBe(false);
    expect(b.versionId).not.toBe(a.versionId);
    expect(store.versions.get(b.versionId)?.user_id).toBe(OTHER_USER);
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE - STORY_COST);
  });

  it("replays a request claimed concurrently by the same submission, and fails safely if it can't be found", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    const existing = store.seedVersion(story, { status: "processing" });
    store.repo.findByRequest.mockResolvedValueOnce(null);
    store.repo.claimVersion.mockResolvedValueOnce(null);
    const input = request(story, { requestId: existing.request_id });

    await expect(service.generate(input)).resolves.toEqual({
      versionId: existing.id,
      storyId: story.id,
      status: "processing",
      replayed: true,
    });

    store.repo.claimVersion.mockResolvedValueOnce(null);
    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    expect(credits.deduct).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
  });
});

describe("generate — analysis inspiration", () => {
  it.each(["story", "outline"] as const)("loads the user's analysis for a %s generation and fences its digest", async (operation) => {
    const { service, provider, store, analyses, findAnalysis } = setup();
    const content = operation === "story" ? null : bibleOnly();
    const story = store.seedStory({ source_analysis_id: ANALYSIS_ID });
    if (content) store.seedVersion(story, { content });
    analyses.set(`${USER}/${ANALYSIS_ID}`, sampleAnalysis());
    provider.respondWith(operation === "story" ? sampleStoryBible() : sampleEpisodeOutline(10));

    const outcome = await service.generate(request(story, { operation }));

    expect(findAnalysis).toHaveBeenCalledTimes(1);
    expect(findAnalysis).toHaveBeenCalledWith(USER, ANALYSIS_ID);
    const prompt = provider.requests[0].prompt;
    const digest = /<inspiration>\n([\s\S]*?)\n<\/inspiration>/.exec(prompt)?.[1];
    expect(JSON.parse(digest ?? "null")).toEqual(inspirationDigest(sampleAnalysis()));
    expect(prompt).not.toContain(sampleAnalysis().overview.title);
    expect(prompt).not.toContain(sampleAnalysis().characters[0].goal);
    expect(store.versions.get(outcome.versionId)?.brief).toMatchObject({
      sourceAnalysisId: ANALYSIS_ID,
      usedInspiration: true,
    });
  });

  it.each([
    ["character", 0],
    ["episode", 1],
  ] as const)("doesn't load the analysis for a %s regeneration", async (operation, target) => {
    const { service, provider, store, analyses, findAnalysis } = setup();
    const { story } = store.seedGenerated(withOutline(10), { source_analysis_id: ANALYSIS_ID });
    analyses.set(`${USER}/${ANALYSIS_ID}`, sampleAnalysis());
    provider.respondWith(operation === "character" ? { character: sampleCharacter() } : { episode: sampleOutlineEpisode(1) });

    const outcome = await service.generate(request(story, { operation, target }));

    expect(findAnalysis).not.toHaveBeenCalled();
    expect(provider.requests[0].prompt).not.toContain("<inspiration>\n");
    expect(store.versions.get(outcome.versionId)?.brief).toMatchObject({ usedInspiration: false });
  });

  it("doesn't look anything up for a story without a source analysis", async () => {
    const { service, provider, store, findAnalysis } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleStoryBible());

    await service.generate(request(story));

    expect(findAnalysis).not.toHaveBeenCalled();
  });

  it("only reads the analysis as the story's owner", async () => {
    const { service, provider, store, analyses, findAnalysis } = setup();
    const story = store.seedStory({ source_analysis_id: ANALYSIS_ID });
    // The same id exists for another user only: the lookup is scoped to the requesting user.
    analyses.set(`${OTHER_USER}/${ANALYSIS_ID}`, sampleAnalysis());
    provider.respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(findAnalysis).toHaveBeenCalledWith(USER, ANALYSIS_ID);
    expect(provider.requests[0].prompt).not.toContain("<inspiration>\n");
    expect(store.versions.get(outcome.versionId)?.brief).toMatchObject({ usedInspiration: false });
  });

  it.each([
    ["the lookup fails", "stories.inspiration_failed"],
    ["the stored analysis is invalid", "stories.inspiration_invalid"],
  ] as const)("generates without inspiration when %s", async (_case, event) => {
    const { service, provider, store, analyses, findAnalysis, credits } = setup();
    const story = store.seedStory({ source_analysis_id: ANALYSIS_ID });
    if (event === "stories.inspiration_failed") findAnalysis.mockRejectedValueOnce(new Error("db down"));
    else analyses.set(`${USER}/${ANALYSIS_ID}`, { overview: "not an analysis" });
    provider.respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests[0].prompt).not.toContain("<inspiration>\n");
    expect(store.versions.get(outcome.versionId)?.brief).toMatchObject({
      sourceAnalysisId: ANALYSIS_ID,
      usedInspiration: false,
    });
    expect(loggedEvents("error")).toContain(event);
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });
});

describe("costs", () => {
  it.each<[StoryOperation, number, number]>([
    ["story", 10, 15],
    ["story", 20, 15],
    ["outline", 3, 20],
    ["outline", 10, 20],
    ["outline", 11, 40],
    ["outline", 20, 40],
    ["character", 20, 5],
    ["episode", 20, 5],
  ])("%s for %i episodes costs %i credits", (operation, episodeCount, cost) => {
    expect(storyOperationCost(operation, episodeCount)).toBe(cost);
  });
});

describe("version numbering", () => {
  it("numbers completed versions 1, 2, 3… and skips failed ones", async () => {
    const { service, provider, store } = setup();
    const story = store.seedStory();
    provider
      .respondWith(sampleStoryBible())
      .failWith("REFUSED")
      .respondWith(sampleEpisodeOutline(10))
      .respondWith({ character: sampleCharacter("Mara Quinn") });

    const v1 = await service.generate(request(story));
    await expectStoryError(service.generate(request(story, { operation: "outline" })), "GENERATION_FAILED");
    const v2 = await service.generate(request(story, { operation: "outline" }));
    const v3 = await service.generate(request(story, { operation: "character", target: 0 }));

    expect([v1, v2, v3].map(({ versionId }) => store.versions.get(versionId)?.version_number)).toEqual([1, 2, 3]);
    expect(store.versions.get(v2.versionId)?.base_version_id).toBe(v1.versionId);
    expect(store.versions.get(v3.versionId)?.base_version_id).toBe(v2.versionId);
    expect(store.stories.get(story.id)?.current_version_id).toBe(v3.versionId);
    expect(store.versions.get(v1.versionId)?.content).toEqual(bibleOnly());
    expect(store.versions.get(v2.versionId)?.content).toEqual(withOutline(10));
  });

  it("builds on the restored version when the user made an earlier version current", async () => {
    const { service, provider, store } = setup();
    const story = store.seedStory();
    const original = store.seedVersion(story, { content: withOutline(10) });
    const altered = withOutline(10);
    altered.bible.overview.title = "Altered";
    store.seedVersion(story, { content: altered });
    store.stories.get(story.id)!.current_version_id = original.id;
    provider.respondWith({ episode: sampleOutlineEpisode(2) });

    const outcome = await service.generate(request(story, { operation: "episode", target: 2 }));

    expect(store.versions.get(outcome.versionId)).toMatchObject({ base_version_id: original.id, version_number: 3 });
    expect((store.versions.get(outcome.versionId)?.content as unknown as StoryContent).bible.overview.title).toBe(
      "The Lighthouse Ledger",
    );
  });
});

describe("refund failures and settleUnfinished", () => {
  it("records an unrefunded failure when the refund fails, and retries the refund later", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await expectStoryError(service.generate(request(story)), "GENERATION_FAILED");

    const [row] = store.versions.values();
    expect(row).toMatchObject({ status: "failed", error_code: "TIMEOUT", credits_refunded: false });
    expect(loggedEvents("error")).toContain("stories.refund_failed");
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);

    await service.settleUnfinished(USER);

    expect(row.credits_refunded).toBe(true);
    expect(store.repo.markRefunded).toHaveBeenCalledWith(row.id);
    expect(credits.refund).toHaveBeenLastCalledWith({
      userId: USER,
      referenceId: `story:${row.id}`,
      description: "Refund: story generation did not complete",
      metadata: { story_version_id: row.id, reason: "TIMEOUT" },
    });
    expect(credits.balance(USER)).toBe(BALANCE);

    credits.refund.mockClear();
    await service.settleUnfinished(USER);
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("fails and refunds only this user's stale processing generations; completed runs are never refunded", async () => {
    const { service, store, credits, clock } = setup();
    const story = store.seedStory();
    const other = store.seedStory();
    const foreignStory = store.seedStory({ user_id: OTHER_USER });
    const old = new Date(START - STORY_GENERATION_STALE_AFTER_MS - MINUTE).toISOString();
    const completed = store.seedVersion(story, { updated_at: new Date(START - 60 * MINUTE).toISOString() });
    const stale = store.seedVersion(story, { status: "processing", updated_at: old });
    const fresh = store.seedVersion(other, { status: "processing", updated_at: new Date(START - MINUTE).toISOString() });
    const foreign = store.seedVersion(foreignStory, { status: "processing", updated_at: old });
    for (const row of [completed, stale, fresh]) credits.seedCharge(row.id);
    credits.seedCharge(foreign.id, OTHER_USER);

    await service.settleUnfinished(USER);

    expect(store.repo.findUnsettled).toHaveBeenCalledWith(USER, new Date(clock.time - STORY_GENERATION_STALE_AFTER_MS));
    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(fresh).toMatchObject({ status: "processing", credits_refunded: false });
    expect(completed).toMatchObject({ status: "completed", credits_refunded: false });
    expect(foreign).toMatchObject({ status: "processing", credits_refunded: false });
    expect(credits.refundedReferences()).toEqual([`story:${stale.id}`]);
    expect(credits.balance(USER)).toBe(BALANCE - 2 * STORY_COST);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE - STORY_COST);
    expect(store.stories.get(story.id)?.current_version_id).toBe(completed.id);
  });

  it("marks a failed generation refunded when there was no charge to refund", async () => {
    const { service, store, credits } = setup();
    const story = store.seedStory();
    const claimedLongAgo = new Date(START - STORY_GENERATION_STALE_AFTER_MS - MINUTE).toISOString();
    const row = store.seedVersion(story, { status: "failed", error_code: "CREDITS_FAILED", created_at: claimedLongAgo });

    await service.settleUnfinished(USER);

    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(row.credits_refunded).toBe(true);
    expect(loggedEvents("error")).not.toContain("stories.settle_refund_failed");
  });

  it("keeps a failed generation unrefunded (and retryable) when the refund fails again", async () => {
    const { service, store, credits } = setup();
    const story = store.seedStory();
    const row = store.seedVersion(story, { status: "failed", error_code: "TIMEOUT" });
    credits.seedCharge(row.id);
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(false);
    expect(loggedEvents("error")).toContain("stories.settle_refund_failed");

    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("settles an interrupted generation of the story first, so it doesn't block the next one", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    const stale = store.seedVersion(story, {
      status: "processing",
      updated_at: new Date(START - STORY_GENERATION_STALE_AFTER_MS - 1).toISOString(),
    });
    credits.seedCharge(stale.id);
    provider.respondWith(sampleStoryBible());

    const outcome = await service.generate(request(story));

    expect(outcome.status).toBe("completed");
    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.refund.mock.invocationCallOrder[0]).toBeLessThan(credits.deduct.mock.invocationCallOrder[0]);
    expect(credits.balance(USER)).toBe(BALANCE - STORY_COST);
  });

  it("swallows a failed lookup (and generation still proceeds)", async () => {
    const { service, provider, store } = setup();
    const story = store.seedStory();
    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    await expect(service.settleUnfinished(USER)).resolves.toBeUndefined();
    expect(loggedEvents("error")).toContain("stories.settle_lookup_failed");

    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    provider.respondWith(sampleStoryBible());
    await expect(service.generate(request(story))).resolves.toMatchObject({ status: "completed" });
  });
});

describe("logging", () => {
  const PREMISE_MARKER = "UNIQUE-PREMISE-MARKER-4417";
  const TITLE_MARKER = "UNIQUE-TITLE-MARKER-9921";
  const DIRECTION_MARKER = "UNIQUE-DIRECTION-MARKER-1180";
  const OUTPUT_MARKER = "UNIQUE-OUTPUT-MARKER-5308";

  function serializeLogs(): string {
    const calls = [logger.info, logger.warn, logger.error].flatMap((fn) => vi.mocked(fn).mock.calls);
    return JSON.stringify(calls, (_key, value: unknown) =>
      value instanceof Error ? { name: value.name, message: value.message, cause: value.cause } : value,
    );
  }

  it("never logs the brief, the direction or the model's output", async () => {
    const secretStory = (store: ReturnType<typeof setup>["store"]) =>
      store.seedStory({ title: `Title ${TITLE_MARKER}`, premise: `${PREMISE} ${PREMISE_MARKER}` });
    const invalid = { ...sampleStoryBible(), characters: [{ name: OUTPUT_MARKER }] };
    const direction = `Darker ${DIRECTION_MARKER}`;

    {
      const { service, store, provider } = setup();
      provider.respondWith(sampleStoryBible());
      await service.generate(request(secretStory(store), { direction }));
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(invalid).respondWith(sampleStoryBible());
      await service.generate(request(secretStory(store), { direction }));
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(invalid).respondWith(invalid);
      await expectStoryError(service.generate(request(secretStory(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store, provider } = setup();
      provider.crashWith(new Error("socket hang up"));
      await expectStoryError(service.generate(request(secretStory(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(sampleStoryBible());
      store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));
      await expectStoryError(service.generate(request(secretStory(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store } = setup({ balance: 0 });
      await expectStoryError(service.generate(request(secretStory(store), { direction })), "INSUFFICIENT_CREDITS");
    }

    const logs = serializeLogs();
    expect(vi.mocked(logger.info).mock.calls.length + vi.mocked(logger.warn).mock.calls.length).toBeGreaterThan(4);
    for (const marker of [PREMISE_MARKER, TITLE_MARKER, DIRECTION_MARKER, OUTPUT_MARKER]) {
      expect(logs).not.toContain(marker);
    }
  });

  it("logs the completed operation's cost, model and usage", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedGenerated(bibleOnly(), { episode_count: 12 });
    provider.respondWith(sampleEpisodeOutline(12));

    const { versionId } = await service.generate(request(story, { operation: "outline" }));

    expect(logger.info).toHaveBeenCalledWith("stories.completed", {
      versionId,
      storyId: story.id,
      userId: USER,
      operation: "outline",
      provider: "fake",
      model: "fake-model-1",
      credits: 40,
      inputTokens: 1200,
      outputTokens: 900,
      latencyMs: 0,
    });
  });
});

describe("time budget", () => {
  it.each(["app/(app)/dashboard/stories/new/page.tsx", "app/(app)/dashboard/stories/[id]/page.tsx"])(
    "%s (which runs generations) allows a whole run, and ends before runs count as stale",
    (path) => {
      const page = readFileSync(path, "utf8");
      const maxDurationMs = Number(/export const maxDuration = (\d+);/.exec(page)?.[1]) * 1000;
      expect(maxDurationMs).toBeGreaterThan(0);
      for (const name of ["generateStoryBible", "generateEpisodeOutline", "regenerateStoryCharacter", "regenerateOutlineEpisode"] as const) {
        // Each attempt's timeout is capped at what's left of the deadline; 30 s covers saving and settling.
        expect(AI_OPERATIONS[name].deadlineMs + 30_000).toBeLessThanOrEqual(maxDurationMs);
      }
      expect(maxDurationMs).toBeLessThan(STORY_GENERATION_STALE_AFTER_MS);
    },
  );

  it.each(["generateStoryBible", "generateEpisodeOutline", "regenerateStoryCharacter", "regenerateOutlineEpisode"] as const)(
    "%s ends well before runs count as stale",
    (name) => {
      const { deadlineMs, timeoutMs, maxAttempts } = AI_OPERATIONS[name];
      expect(timeoutMs).toBeLessThanOrEqual(deadlineMs);
      expect(maxAttempts).toBeLessThanOrEqual(2);
      // 300 s route budget (maxDuration) with 30 s for saving and settling, below the stale threshold.
      expect(deadlineMs + 30_000).toBeLessThanOrEqual(300_000);
      expect(300_000).toBeLessThan(STORY_GENERATION_STALE_AFTER_MS);
    },
  );
});
