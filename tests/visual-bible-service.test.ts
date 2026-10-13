import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import type { AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { repositoryError } from "@/lib/ai/paid-operation";
import { VISUAL_BIBLE_SYSTEM_PROMPT, buildCastLooksPrompt, buildCharacterLookPrompt } from "@/lib/ai/prompts/visual-bible";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { lookNameKey, toVisualBibleResult, type CastLooksAnswer } from "@/lib/ai/schemas/visual-bible";
import { CREDIT_COSTS, MEDIA_CREDIT_COSTS, VISUAL_BIBLE_CREDIT_COSTS } from "@/lib/config/credits";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import type { EpisodeVersionLink } from "@/lib/episodes/ancestor";
import type { EpisodeRecord } from "@/lib/episodes/repository";
import { logger } from "@/lib/logger";
import type { StoryRecord } from "@/lib/stories/repository";
import type { SavedLook } from "@/lib/visual-bible/digest";
import { VISUAL_BIBLE_ERROR_MESSAGES, VisualBibleError, type VisualBibleErrorCode } from "@/lib/visual-bible/errors";
import {
  VISUAL_BIBLE_BUSY,
  type NewVisualBibleRun,
  type VisualBibleRepository,
  type VisualBibleRunRow,
} from "@/lib/visual-bible/repository";
import {
  createVisualBibleService,
  type DraftLooksRequest,
  type VisualBibleGateRefusal,
  type VisualBibleServiceDeps,
} from "@/lib/visual-bible/service";
import type { Json } from "@/types/database";
import {
  FakeAIProvider,
  createFakeQuota,
  sampleEpisodeOutline,
  sampleEpisodeScript,
  sampleStoryBible,
} from "@/tests/support/fake-ai";

/*
 * The visual bible service (review item R-15, phase 1): drafting every
 * character's look and redrafting one, as paid text runs that follow the
 * Story Generator step by step — refusals before the claim charge nothing,
 * a replay is never refused or charged again, the story version is checked
 * before and after the claim, every failure after the charge is settled and
 * refunded once, and a run that drafts nothing (minors only) is REFUSED.
 */

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const START = new Date("2026-10-13T12:00:00.000Z").getTime();
const MINUTE = 60_000;
const BALANCE = 100;
const CAST_COST = VISUAL_BIBLE_CREDIT_COSTS.DRAFT_CAST_LOOKS;
const LOOK_COST = VISUAL_BIBLE_CREDIT_COSTS.REDRAFT_CHARACTER_LOOK;

// ------------------------------------------------------------------ fakes

/** FakeAIProvider with a hook that runs before each answer (to move the clock or race other work). */
class HookedProvider extends FakeAIProvider {
  beforeAnswer: (() => Promise<void> | void) | null = null;

  override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    await this.beforeAnswer?.();
    return super.generateStructured(request);
  }
}

type StoredRun = VisualBibleRunRow & {
  request_id: string;
  story_version_id: string;
  episode_versions: NewVisualBibleRun["episodeVersions"];
  direction: string | null;
  result: Json | null;
  provider: string | null;
  model: string | null;
  prompt_version: string;
  schema_version: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  completed_at: string | null;
};

type StoredEpisodeVersion = EpisodeVersionLink & { content: unknown };

const clone = <T>(value: T): T => structuredClone(value);

/**
 * In-memory stories, story versions, episodes and visual_bible_runs with the
 * same guarded transitions as lib/visual-bible/repository.ts and the
 * database (one processing run per story, a unique request per user, settled
 * runs frozen).
 */
function createFakeStore(now: () => Date) {
  const stories = new Map<string, StoryRecord>();
  const contents = new Map<string, { storyId: string; userId: string; content: unknown }>();
  const episodes = new Map<string, EpisodeRecord>();
  const episodeVersions = new Map<string, StoredEpisodeVersion & { episodeId: string; userId: string }>();
  const runs = new Map<string, StoredRun>();
  const stamp = () => now().toISOString();
  const view = (row: StoredRun): VisualBibleRunRow => ({
    id: row.id,
    story_id: row.story_id,
    user_id: row.user_id,
    kind: row.kind,
    target_name_key: row.target_name_key,
    status: row.status,
    error_code: row.error_code,
    credits_charged: row.credits_charged,
    credits_refunded: row.credits_refunded,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });

  const repo = {
    claimRun: vi.fn<VisualBibleRepository["claimRun"]>(async (request) => {
      for (const row of runs.values()) {
        if (row.user_id === request.userId && row.request_id === request.requestId) return null;
      }
      for (const row of runs.values()) {
        if (row.story_id === request.storyId && row.status === "processing") return VISUAL_BIBLE_BUSY;
      }
      const row: StoredRun = {
        id: randomUUID(),
        story_id: request.storyId,
        user_id: request.userId,
        request_id: request.requestId,
        kind: request.kind,
        target_name_key: request.targetNameKey,
        story_version_id: request.storyVersionId,
        episode_versions: clone([...request.episodeVersions]),
        direction: request.direction,
        status: "processing",
        result: null,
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
        completed_at: null,
      };
      runs.set(row.id, row);
      return view(row);
    }),
    findByRequest: vi.fn<VisualBibleRepository["findByRequest"]>(async (userId, requestId) => {
      for (const row of runs.values()) {
        if (row.user_id === userId && row.request_id === requestId) return view(row);
      }
      return null;
    }),
    findById: vi.fn<VisualBibleRepository["findById"]>(async (userId, id) => {
      const row = runs.get(id);
      return row && row.user_id === userId ? view(row) : null;
    }),
    deleteUnstarted: vi.fn<VisualBibleRepository["deleteUnstarted"]>(async (id) => {
      if (runs.get(id)?.status === "processing") runs.delete(id);
    }),
    markCompleted: vi.fn<VisualBibleRepository["markCompleted"]>(async (id, result) => {
      const row = runs.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "completed",
        result: clone(result.result),
        error_code: null,
        model: result.model,
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        latency_ms: result.latencyMs,
        updated_at: stamp(),
        completed_at: stamp(),
      });
      return true;
    }),
    markFailed: vi.fn<VisualBibleRepository["markFailed"]>(async (id, failure) => {
      const row = runs.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "failed",
        result: null,
        error_code: failure.errorCode,
        credits_refunded: failure.refunded,
        latency_ms: failure.latencyMs ?? null,
        input_tokens: failure.inputTokens ?? null,
        output_tokens: failure.outputTokens ?? null,
        updated_at: stamp(),
        completed_at: stamp(),
      });
      return true;
    }),
    markRefunded: vi.fn<VisualBibleRepository["markRefunded"]>(async (id) => {
      const row = runs.get(id);
      if (row?.status === "failed") Object.assign(row, { credits_refunded: true, updated_at: stamp() });
    }),
    findUnsettled: vi.fn<VisualBibleRepository["findUnsettled"]>(async (userId, staleBefore) =>
      [...runs.values()]
        .filter(
          (row) =>
            row.user_id === userId &&
            ((row.status === "processing" && new Date(row.updated_at).getTime() < staleBefore.getTime()) ||
              (row.status === "failed" && !row.credits_refunded)),
        )
        .map(view),
    ),
    countProcessing: vi.fn<VisualBibleRepository["countProcessing"]>(async (userId, since, cap) =>
      Math.min(
        cap,
        [...runs.values()].filter(
          (row) => row.user_id === userId && row.status === "processing" && new Date(row.updated_at).getTime() >= since.getTime(),
        ).length,
      ),
    ),
  } satisfies VisualBibleRepository;

  const storyReads = {
    findStory: vi.fn<VisualBibleServiceDeps["stories"]["findStory"]>(async (userId, storyId) => {
      const story = stories.get(storyId);
      return story && story.user_id === userId ? { ...story } : null;
    }),
    findVersionContent: vi.fn<VisualBibleServiceDeps["stories"]["findVersionContent"]>(async (userId, storyId, versionId) => {
      const stored = contents.get(versionId);
      return stored && stored.userId === userId && stored.storyId === storyId ? clone(stored.content) : null;
    }),
  };

  const episodeReads = {
    listStoryEpisodes: vi.fn<VisualBibleServiceDeps["episodes"]["listStoryEpisodes"]>(async (userId, storyId) =>
      [...episodes.values()]
        .filter((episode) => episode.user_id === userId && episode.story_id === storyId)
        .sort((a, b) => a.episode_number - b.episode_number)
        .map((episode) => ({ ...episode })),
    ),
    listVersionLinks: vi.fn<VisualBibleServiceDeps["episodes"]["listVersionLinks"]>(async (userId, episodeId) =>
      [...episodeVersions.values()]
        .filter((version) => version.userId === userId && version.episodeId === episodeId && version.status === "completed")
        .reverse()
        .map(({ id, kind, baseVersionId, status }) => ({ id, kind, baseVersionId, status })),
    ),
    findVersionContent: vi.fn<VisualBibleServiceDeps["episodes"]["findVersionContent"]>(async (userId, episodeId, versionId) => {
      const version = episodeVersions.get(versionId);
      return version && version.userId === userId && version.episodeId === episodeId && version.status === "completed"
        ? { content: clone(version.content), scriptText: "SCRIPT" }
        : null;
    }),
  };

  /** A story whose current version has this content (completed). */
  function seedStory(content: StoryContent | unknown = withOutline(3), fields: Partial<StoryRecord> = {}): StoryRecord {
    const id = randomUUID();
    const versionId = randomUUID();
    const story: StoryRecord = {
      id,
      user_id: USER,
      title: "The Lighthouse Ledger",
      premise: "Mara returns home.",
      genre: "mystery",
      tone: "Tense",
      target_audience: null,
      platform: "tiktok",
      episode_count: 3,
      episode_length_seconds: 90,
      source_analysis_id: null,
      current_version_id: versionId,
      ...fields,
    };
    stories.set(id, story);
    contents.set(versionId, { storyId: id, userId: story.user_id, content: clone(content) });
    return story;
  }

  /** A newer completed version of the story becomes current (another tab generated or restored). */
  function advanceStory(story: StoryRecord, content: StoryContent = withOutline(3)): string {
    const versionId = randomUUID();
    contents.set(versionId, { storyId: story.id, userId: story.user_id, content: clone(content) });
    stories.get(story.id)!.current_version_id = versionId;
    return versionId;
  }

  /**
   * An episode with a chain of completed versions, oldest first; the last one
   * is current. `kind` "edit" versions derive from the version before them.
   */
  function seedEpisode(
    story: StoryRecord,
    number: number,
    chain: { kind: EpisodeVersionLink["kind"]; script?: unknown; status?: EpisodeVersionLink["status"] }[],
  ) {
    const episode: EpisodeRecord = { id: randomUUID(), user_id: story.user_id, story_id: story.id, episode_number: number, current_version_id: null };
    episodes.set(episode.id, episode);
    let previous: string | null = null;
    const ids: string[] = [];
    for (const link of chain) {
      const id = randomUUID();
      episodeVersions.set(id, {
        id,
        kind: link.kind,
        baseVersionId: link.kind === "edit" ? previous : null,
        status: link.status ?? "completed",
        content: link.script ?? scriptFor(number),
        episodeId: episode.id,
        userId: story.user_id,
      });
      if ((link.status ?? "completed") === "completed") {
        episode.current_version_id = id;
        previous = id;
      }
      ids.push(id);
    }
    return { episode, ids };
  }

  /** A run an earlier request left (processing by default, as if its worker died). */
  function seedRun(story: StoryRecord, fields: Partial<StoredRun> = {}): StoredRun {
    const row: StoredRun = {
      id: randomUUID(),
      story_id: story.id,
      user_id: story.user_id,
      request_id: randomUUID(),
      kind: "cast_looks",
      target_name_key: null,
      story_version_id: story.current_version_id!,
      episode_versions: [],
      direction: null,
      status: "processing",
      result: null,
      error_code: null,
      credits_charged: CAST_COST,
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
      completed_at: null,
      ...fields,
    };
    runs.set(row.id, row);
    return row;
  }

  return { repo, storyReads, episodeReads, stories, runs, seedStory, advanceStory, seedEpisode, seedRun };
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
  function seedCharge(runId: string, userId = USER, amount: number = CAST_COST) {
    balances.set(userId, balance(userId) - amount);
    charges.set(`visual_bible:${runId}`, { userId, amount, refunded: false });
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

function withOutline(count: number): StoryContent {
  return { bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) };
}

/** An episode's script whose scenes name the sample bible's characters. */
function scriptFor(number: number): EpisodeScript {
  const script = sampleEpisodeScript(3);
  script.title = `Episode ${number}`;
  script.scenes[0].lines[0].text = `Mara Quinn climbs the stairs in episode ${number}.`;
  return script;
}

/** A valid answer for a cast of `size`: a look for each number, except the skipped ones. */
function answer(size: number, skipped: number[] = []): CastLooksAnswer {
  return {
    characters: Array.from({ length: size }, (_, index) => index + 1)
      .filter((number) => !skipped.includes(number))
      .map((number) => ({
        number,
        appearance: `Look ${number}: early thirties, angular face, cropped dark hair, wiry build.`,
        wardrobe: `Look ${number}: a weathered navy pea coat over a grey knit, dark jeans, work boots.`,
        consistentTraits: `Look ${number}: a brass lighthouse key on a leather cord.`,
      })),
    skipped,
  };
}

const SAVED_MARA: SavedLook = {
  nameKey: "mara quinn",
  displayName: "Mara Quinn",
  appearance: "Freckles, a scar through the left eyebrow.",
  wardrobe: "",
  consistentTraits: "Always the yellow raincoat.",
};

function setup(options: { balance?: number; provider?: HookedProvider | null; gate?: VisualBibleGateRefusal | null } = {}) {
  const clock = { time: START };
  const now = () => new Date(clock.time);
  const provider = options.provider === undefined ? new HookedProvider() : options.provider;
  const store = createFakeStore(now);
  const credits = createFakeCredits(options.balance ?? BALANCE);
  const saved: SavedLook[] = [];
  const listSavedLooks = vi.fn(async (userId: string, storyId: string) => {
    void userId;
    void storyId;
    return clone(saved);
  });
  const gate = { refusal: options.gate ?? null };
  const mediaGate = vi.fn(async (userId: string) => {
    void userId;
    return gate.refusal;
  });
  // Running runs: this user's processing visual-bible runs (not stale) plus runs of the other tools.
  const running = { other: 0 };
  const { quota, limiter } = createFakeQuota({
    countRunning: async (userId, cap) =>
      Math.min(cap, running.other + (await store.repo.countProcessing(userId, new Date(clock.time - VISUAL_BIBLE_STALE_AFTER_MS), cap))),
  });
  const service = createVisualBibleService({
    provider: () => provider,
    repo: store.repo,
    stories: store.storyReads,
    episodes: store.episodeReads,
    listSavedLooks,
    mediaGate,
    deductCredits: credits.deduct,
    refundCredits: credits.refund,
    quota,
    now,
  });
  return { service, provider: provider as HookedProvider, store, credits, clock, saved, listSavedLooks, gate, mediaGate, limiter, running };
}

const castRequest = (story: StoryRecord, overrides: Partial<DraftLooksRequest> = {}): DraftLooksRequest => ({
  userId: story.user_id,
  storyId: story.id,
  requestId: randomUUID(),
  kind: "cast_looks",
  characterName: null,
  direction: null,
  baseStoryVersionId: story.current_version_id!,
  ...overrides,
});

const lookRequest = (story: StoryRecord, characterName = "Elias Venn", overrides: Partial<DraftLooksRequest> = {}) =>
  castRequest(story, { kind: "character_look", characterName, ...overrides });

async function expectVisualBibleError(promise: Promise<unknown>, code: VisualBibleErrorCode) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(VisualBibleError);
  expect(error).toMatchObject({ code });
  return error as VisualBibleError;
}

const loggedEvents = (level: "info" | "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

/** The cast of the sample bible, as the server numbers it (1…n in bible order). */
const SAMPLE_CAST = sampleStoryBible().characters.map((character, index) => ({
  number: index + 1,
  name: character.name,
  nameKey: lookNameKey(character.name),
}));

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

// ------------------------------------------------------------------ tests

describe("draft cast looks", () => {
  it("charges once, generates, validates and stores every character's look under its bible name", async () => {
    const { service, store, credits, provider, listSavedLooks } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(outcome).toEqual({
      runId: expect.any(String),
      storyId: story.id,
      kind: "cast_looks",
      status: "completed",
      replayed: false,
      skippedCount: 0,
    });
    const run = store.runs.get(outcome.runId)!;
    expect(run).toMatchObject({
      status: "completed",
      kind: "cast_looks",
      target_name_key: null,
      story_version_id: story.current_version_id,
      direction: null,
      error_code: null,
      credits_charged: CAST_COST,
      credits_refunded: false,
      model: "fake-model-1",
      input_tokens: 1200,
      output_tokens: 900,
    });
    // Numbers mapped back to the bible's names (the model never writes one).
    expect(run.result).toEqual(toVisualBibleResult(answer(3), SAMPLE_CAST));
    expect((run.result as { characters: { name: string }[] }).characters.map((c) => c.name)).toEqual([
      "Mara Quinn",
      "Elias Venn",
      "Juno Park",
    ]);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: CAST_COST,
      referenceId: `visual_bible:${outcome.runId}`,
      type: "generation",
      description: "Cast looks draft",
      metadata: { story_id: story.id, visual_bible_run_id: outcome.runId, operation: "cast_looks" },
    });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - CAST_COST);
    expect(listSavedLooks).toHaveBeenCalledWith(USER, story.id);
    expect(loggedEvents("info")).toContain("visual_bible.completed");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("records the claim with the server's cost, provider, model, versions and the versions it read", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    const { ids: one } = store.seedEpisode(story, 1, [{ kind: "episode" }]);
    provider.respondWith(answer(3));
    const input = castRequest(story);

    await service.generate(input);

    expect(store.repo.claimRun).toHaveBeenCalledWith({
      userId: USER,
      storyId: story.id,
      requestId: input.requestId,
      kind: "cast_looks",
      targetNameKey: null,
      storyVersionId: story.current_version_id,
      episodeVersions: [{ episodeNumber: 1, episodeId: expect.any(String), episodeVersionId: one[0] }],
      direction: null,
      creditsCharged: CAST_COST,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.draftCastLooks.promptVersion,
      schemaVersion: AI_OPERATIONS.draftCastLooks.schemaVersion,
    });
  });

  it("sends the fenced cast prompt with the operation's provider schema and limits, the saved looks included", async () => {
    const { service, store, provider, saved } = setup();
    const story = store.seedStory();
    saved.push(SAVED_MARA);
    provider.respondWith(answer(3));

    await service.generate(castRequest(story));

    expect(provider.requests).toHaveLength(1);
    const [sent] = provider.requests;
    const config = AI_OPERATIONS.draftCastLooks;
    expect(sent).toMatchObject({
      operation: "draftCastLooks",
      system: VISUAL_BIBLE_SYSTEM_PROMPT,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      effort: config.effort,
      timeoutMs: config.timeoutMs,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.draftCastLooks);
    expect(sent.prompt).toBe(buildCastLooksPrompt({ bible: sampleStoryBible(), scripts: [], savedLooks: [SAVED_MARA] }));
    expect(sent.prompt).toContain("Always the yellow raincoat.");
  });

  it("charges a partial skip (a minor in the cast) normally and stores who was skipped", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3, [3]));

    const outcome = await service.generate(castRequest(story));

    expect(outcome).toMatchObject({ status: "completed", skippedCount: 1 });
    expect(store.runs.get(outcome.runId)?.result).toEqual({
      characters: toVisualBibleResult(answer(3, [3]), SAMPLE_CAST).characters,
      skipped: [{ nameKey: "juno park", name: "Juno Park" }],
    });
    expect(credits.balance(USER)).toBe(BALANCE - CAST_COST);
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("settles a draft that skips everyone as REFUSED: failed, refunded once and counted toward the failure budget", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3, [1, 2, 3]));

    const error = await expectVisualBibleError(service.generate(castRequest(story)), "REFUSED");

    expect(error.message).toBe(VISUAL_BIBLE_ERROR_MESSAGES.REFUSED);
    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "REFUSED", credits_refunded: true, result: null, input_tokens: 1200 });
    expect(provider.requests).toHaveLength(1); // one answer, not retried
    expect(credits.refundedReferences()).toEqual([`visual_bible:${run.id}`]);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
    expect(loggedEvents("warn")).toContain("visual_bible.nothing_drafted");
  });

  it("retries once when the answer leaves out or repeats a number, with a note made of numbers only", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const broken = answer(3);
    broken.characters[2].number = 1;
    provider.respondWith(broken).respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    const note = provider.requests[1].prompt.slice(provider.requests[0].prompt.length);
    expect(note).toContain("Character 1 is listed more than once.");
    expect(note).toContain("Missing characters: 3.");
    expect(note).not.toContain("Look 1");
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(store.runs.get(outcome.runId)).toMatchObject({ input_tokens: 2400, output_tokens: 1800 });
  });

  it("ignores any cost, model or provider smuggled into the request", async () => {
    const { service, store, credits, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    const smuggled = { ...castRequest(story), amount: 1, creditsCharged: 0, model: "cheap", provider: "free" } as DraftLooksRequest;

    await service.generate(smuggled);

    expect(credits.deduct).toHaveBeenCalledWith(expect.objectContaining({ amount: CAST_COST }));
    expect(store.repo.claimRun).toHaveBeenCalledWith(
      expect.objectContaining({ creditsCharged: CAST_COST, model: "fake-model-1", provider: "fake" }),
    );
  });

  it("prices the run only from VISUAL_BIBLE_CREDIT_COSTS (provisional), never the text tools' or media costs", () => {
    expect(VISUAL_BIBLE_CREDIT_COSTS).toEqual({ DRAFT_CAST_LOOKS: 10, REDRAFT_CHARACTER_LOOK: 3, EXTRACT_LOCATIONS: 10 });
    expect(Object.keys(CREDIT_COSTS)).not.toContain("DRAFT_CAST_LOOKS");
    expect(Object.keys(MEDIA_CREDIT_COSTS)).not.toContain("DRAFT_CAST_LOOKS");
  });
});

describe("redraft one character's look", () => {
  it("drafts only that character (number 1), charged the redraft cost, with the direction stored and fenced", async () => {
    const { service, store, credits, provider, saved } = setup();
    const story = store.seedStory();
    saved.push(SAVED_MARA);
    provider.respondWith(answer(1));

    const outcome = await service.generate(lookRequest(story, "  elias VENN ", { direction: "Older, more weathered." }));

    expect(outcome).toMatchObject({ kind: "character_look", status: "completed", skippedCount: 0 });
    const run = store.runs.get(outcome.runId)!;
    expect(run).toMatchObject({
      kind: "character_look",
      target_name_key: "elias venn",
      direction: "Older, more weathered.",
      credits_charged: LOOK_COST,
    });
    expect(run.result).toEqual({
      characters: [{ nameKey: "elias venn", name: "Elias Venn", ...lookFields(answer(1).characters[0]) }],
      skipped: [],
    });
    expect(credits.deduct).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: LOOK_COST,
        description: "Character look redraft",
        metadata: { story_id: story.id, visual_bible_run_id: outcome.runId, operation: "character_look" },
      }),
    );
    const [sent] = provider.requests;
    expect(sent).toMatchObject({ operation: "redraftCharacterLook", maxOutputTokens: AI_OPERATIONS.redraftCharacterLook.maxOutputTokens });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.redraftCharacterLook);
    // The bible's own spelling goes into the prompt, never the request's.
    expect(sent.prompt).toBe(
      buildCharacterLookPrompt({
        bible: sampleStoryBible(),
        scripts: [],
        savedLooks: [SAVED_MARA],
        target: "Elias Venn",
        direction: "Older, more weathered.",
      }),
    );
    expect(store.repo.claimRun).toHaveBeenCalledWith(
      expect.objectContaining({ promptVersion: AI_OPERATIONS.redraftCharacterLook.promptVersion }),
    );
  });

  it("refuses a character the current bible doesn't have, before claiming or charging", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();

    await expectVisualBibleError(service.generate(lookRequest(story, "Nobody Here")), "CHARACTER_NOT_IN_STORY");

    expect(store.repo.claimRun).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(limiter.used("aiAttempts", USER)).toBe(0);
  });

  it("settles a redraft whose character the story makes a minor as REFUSED (refunded)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.respondWith({ characters: [], skipped: [1] });

    await expectVisualBibleError(service.generate(lookRequest(story)), "REFUSED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "REFUSED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("what a draft reads", () => {
  it("reads the current outline's episodes at their generated versions (an edit reads its generated ancestor) and pins them", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory(withOutline(3));
    const edited = scriptFor(1);
    edited.scenes[0].lines[0].text = "SENTINEL-EDIT-TEXT: edits keep their base's package.";
    const one = store.seedEpisode(story, 1, [{ kind: "episode" }, { kind: "edit", script: edited }]);
    const two = store.seedEpisode(story, 2, [{ kind: "episode" }, { kind: "scene" }]);
    // Not in the current outline (a longer earlier outline): never read.
    store.seedEpisode(story, 5, [{ kind: "episode" }]);
    provider.respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    const run = store.runs.get(outcome.runId)!;
    expect(run.episode_versions).toEqual([
      { episodeNumber: 1, episodeId: one.episode.id, episodeVersionId: one.ids[0] },
      { episodeNumber: 2, episodeId: two.episode.id, episodeVersionId: two.ids[1] },
    ]);
    expect(provider.requests[0].prompt).toBe(
      buildCastLooksPrompt({
        bible: sampleStoryBible(),
        scripts: [
          { episodeNumber: 1, script: scriptFor(1) },
          { episodeNumber: 2, script: scriptFor(2) },
        ],
        savedLooks: [],
      }),
    );
    expect(provider.requests[0].prompt).not.toContain("SENTINEL-EDIT-TEXT");
  });

  it("finds the generated version behind an edit chain longer than the episode page loads (30)", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory(withOutline(3));
    const { ids } = store.seedEpisode(story, 1, [{ kind: "episode" }, ...Array.from({ length: 40 }, () => ({ kind: "edit" as const }))]);
    provider.respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(store.runs.get(outcome.runId)?.episode_versions).toEqual([
      { episodeNumber: 1, episodeId: expect.any(String), episodeVersionId: ids[0] },
    ]);
  });

  it("leaves out an episode whose script can't be read (logged), and drafts from the rest", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory(withOutline(3));
    store.seedEpisode(story, 1, [{ kind: "episode", script: { scenes: "broken" } }]);
    const two = store.seedEpisode(story, 2, [{ kind: "episode" }]);
    provider.respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(store.runs.get(outcome.runId)?.episode_versions).toEqual([
      { episodeNumber: 2, episodeId: two.episode.id, episodeVersionId: two.ids[0] },
    ]);
    expect(loggedEvents("error")).toContain("visual_bible.script_invalid");
  });

  it("drafts from the bible alone when the story has no outline yet", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory({ bible: sampleStoryBible(), outline: null });
    provider.respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(store.runs.get(outcome.runId)?.episode_versions).toEqual([]);
    expect(store.episodeReads.listStoryEpisodes).not.toHaveBeenCalled();
    expect(provider.requests[0].prompt).toContain("No episode script exists yet");
  });

  it("never writes a character profile: the only media dependency is the read of the saved looks", async () => {
    const { service, store, provider, listSavedLooks } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));

    await service.generate(castRequest(story));

    expect(listSavedLooks).toHaveBeenCalledTimes(1);
    const deps = Object.keys(createVisualBibleServiceDepsShape());
    expect(deps).not.toContain("saveCharacterProfile");
  });
});

/** The deps the service takes (names only): nothing that writes media_characters. */
function createVisualBibleServiceDepsShape(): Record<keyof VisualBibleServiceDeps, true> {
  return {
    provider: true,
    repo: true,
    stories: true,
    episodes: true,
    listSavedLooks: true,
    mediaGate: true,
    deductCredits: true,
    refundCredits: true,
    quota: true,
    now: true,
  };
}

function lookFields(look: CastLooksAnswer["characters"][number]) {
  return { appearance: look.appearance, wardrobe: look.wardrobe, consistentTraits: look.consistentTraits };
}

describe("refused before anything is claimed or charged", () => {
  async function expectNothingStarted(context: ReturnType<typeof setup>) {
    expect(context.store.runs.size).toBe(0);
    expect(context.provider?.requests ?? []).toHaveLength(0);
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.credits.refund).not.toHaveBeenCalled();
  }

  it("is unavailable without a configured provider", async () => {
    const context = setup({ provider: null });
    const story = context.store.seedStory();
    await expectVisualBibleError(context.service.generate(castRequest(story)), "GENERATOR_UNAVAILABLE");
    expect(context.store.runs.size).toBe(0);
    expect(context.credits.deduct).not.toHaveBeenCalled();
  });

  it.each(["MEDIA_UNAVAILABLE", "NO_MEDIA_ACCESS"] as const)("refuses with %s exactly when the media section is hidden", async (refusal) => {
    const context = setup({ gate: refusal });
    const story = context.store.seedStory();

    await expectVisualBibleError(context.service.generate(castRequest(story)), refusal);
    await expectVisualBibleError(context.service.generate(lookRequest(story)), refusal);

    expect(context.mediaGate).toHaveBeenCalledWith(USER);
    expect(context.store.storyReads.findStory).not.toHaveBeenCalled();
    expect(context.limiter.used("aiAttempts", USER)).toBe(0);
    await expectNothingStarted(context);
  });

  it("refuses another user's story (and a missing one) as STORY_NOT_FOUND", async () => {
    const context = setup();
    const theirs = context.store.seedStory(withOutline(3), { user_id: OTHER_USER });

    await expectVisualBibleError(context.service.generate(castRequest(theirs, { userId: USER })), "STORY_NOT_FOUND");
    await expectVisualBibleError(
      context.service.generate(castRequest(theirs, { userId: USER, storyId: randomUUID() })),
      "STORY_NOT_FOUND",
    );
    await expectNothingStarted(context);
  });

  it("refuses a stale page (another current version) as STORY_CHANGED", async () => {
    const context = setup();
    const story = context.store.seedStory();
    const shown = story.current_version_id!;
    context.store.advanceStory(story);

    await expectVisualBibleError(context.service.generate(castRequest(story, { baseStoryVersionId: shown })), "STORY_CHANGED");
    await expectNothingStarted(context);
  });

  it("refuses a story without a readable bible as NOT_READY (logged when the stored content is invalid)", async () => {
    const context = setup();
    const broken = context.store.seedStory({ bible: { overview: {} }, outline: null });

    await expectVisualBibleError(context.service.generate(castRequest(broken)), "NOT_READY");
    expect(loggedEvents("error")).toContain("visual_bible.story_content_invalid");

    const empty = context.store.seedStory();
    context.store.stories.get(empty.id)!.current_version_id = randomUUID(); // no completed content behind it
    await expectVisualBibleError(
      context.service.generate(castRequest(empty, { baseStoryVersionId: context.store.stories.get(empty.id)!.current_version_id! })),
      "NOT_READY",
    );
    await expectNothingStarted(context);
  });

  it("refuses with GENERATION_IN_PROGRESS while another run of the story is processing (any kind)", async () => {
    const context = setup();
    const story = context.store.seedStory();
    context.provider.respondWith(answer(3));
    context.provider.beforeAnswer = async () => {
      context.provider.beforeAnswer = null;
      await expectVisualBibleError(context.service.generate(lookRequest(story)), "GENERATION_IN_PROGRESS");
    };

    const outcome = await context.service.generate(castRequest(story));

    expect(outcome.status).toBe("completed");
    expect(context.store.runs.size).toBe(1);
    expect(context.credits.deduct).toHaveBeenCalledTimes(1);
  });

  it("is busy only per story: another story of the same user can draft meanwhile", async () => {
    const context = setup();
    const busy = context.store.seedStory();
    const other = context.store.seedStory();
    context.provider.respondWith(answer(3)).respondWith(answer(3));
    context.provider.beforeAnswer = async () => {
      context.provider.beforeAnswer = null;
      await expect(context.service.generate(castRequest(other))).resolves.toMatchObject({ status: "completed" });
    };

    await expect(context.service.generate(castRequest(busy))).resolves.toMatchObject({ status: "completed" });
    expect(context.credits.balance(USER)).toBe(BALANCE - 2 * CAST_COST);
  });

  it("refuses at the per-user limits (running runs of any tool, failures, attempts), with the shared quota's messages", async () => {
    for (const [prepare, code] of [
      [(c: ReturnType<typeof setup>) => (c.running.other = RATE_LIMITS.aiInFlight.limit), "RUNNING_LIMIT"],
      [(c: ReturnType<typeof setup>) => c.limiter.setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit), "FAILURE_LIMIT"],
      [(c: ReturnType<typeof setup>) => c.limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit), "ATTEMPT_LIMIT"],
    ] as const) {
      const context = setup();
      const story = context.store.seedStory();
      prepare(context);

      const error = await expectVisualBibleError(context.service.generate(castRequest(story)), code);

      expect(error.message).toBe(VISUAL_BIBLE_ERROR_MESSAGES[code]);
      expect(context.store.repo.claimRun).not.toHaveBeenCalled();
      await expectNothingStarted(context);
    }
  });

  it("counts the user's visual-bible runs on other stories as running", async () => {
    const context = setup();
    context.running.other = RATE_LIMITS.aiInFlight.limit - 1;
    const first = context.store.seedStory();
    context.provider.respondWith(answer(3));
    context.provider.beforeAnswer = async () => {
      context.provider.beforeAnswer = null;
      await expectVisualBibleError(context.service.generate(castRequest(context.store.seedStory())), "RUNNING_LIMIT");
    };

    await expect(context.service.generate(castRequest(first))).resolves.toMatchObject({ status: "completed" });
    expect(context.store.runs.size).toBe(1);
  });

  it("rejects insufficient credits: deletes the unstarted run, never calls the AI, refunds nothing", async () => {
    const context = setup({ balance: CAST_COST - 1 });
    const story = context.store.seedStory();

    await expectVisualBibleError(context.service.generate(castRequest(story)), "INSUFFICIENT_CREDITS");

    expect(context.store.repo.claimRun).toHaveBeenCalledTimes(1);
    expect(context.store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect(context.store.runs.size).toBe(0);
    expect(context.provider.requests).toHaveLength(0);
    expect(context.credits.refund).not.toHaveBeenCalled();
    expect(context.credits.balance(USER)).toBe(CAST_COST - 1);
  });
});

describe("checked again right after the claim", () => {
  it("undoes the claim, uncharged, when the story changed between the check and the claim (STORY_CHANGED)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const input = castRequest(story);
    const claim = store.repo.claimRun.getMockImplementation()!;
    store.repo.claimRun.mockImplementationOnce(async (request) => {
      // Another tab's generation (or a restore) lands after the pre-claim check, before this claim.
      store.advanceStory(story);
      return claim(request);
    });

    await expectVisualBibleError(service.generate(input), "STORY_CHANGED");

    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect(store.runs.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("holds the running limit under a burst: a claim past it is undone uncharged (RUNNING_LIMIT)", async () => {
    const { service, store, provider, credits, running } = setup();
    running.other = RATE_LIMITS.aiInFlight.limit - 1;
    const story = store.seedStory();
    const claim = store.repo.claimRun.getMockImplementation()!;
    store.repo.claimRun.mockImplementationOnce(async (request) => {
      running.other += 1; // another tool's run was claimed concurrently, past admit() too
      return claim(request);
    });

    await expectVisualBibleError(service.generate(castRequest(story)), "RUNNING_LIMIT");

    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect(store.runs.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });
});

describe("replays", () => {
  it("returns the earlier run for a replayed request id without charging or generating again", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    const input = castRequest(story);
    const first = await service.generate(input);

    const again = await service.generate(input);

    expect(again).toEqual({ ...first, replayed: true, skippedCount: null });
    expect(provider.requests).toHaveLength(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(store.runs.size).toBe(1);
  });

  it("answers a replay before the media gate, the story checks and the limits: never refused", async () => {
    const context = setup();
    const story = context.store.seedStory();
    context.provider.respondWith(answer(3));
    const input = castRequest(story);
    const first = await context.service.generate(input);

    context.gate.refusal = "NO_MEDIA_ACCESS";
    context.store.advanceStory(story);
    context.limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit);
    context.mediaGate.mockClear();

    await expect(context.service.generate(input)).resolves.toMatchObject({ runId: first.runId, status: "completed", replayed: true });
    expect(context.mediaGate).not.toHaveBeenCalled();
    expect(context.credits.deduct).toHaveBeenCalledTimes(1);
  });

  it("replays a failed run instead of charging again", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    const input = castRequest(story);
    await expectVisualBibleError(service.generate(input), "GENERATION_FAILED");

    await expect(service.generate(input)).resolves.toMatchObject({ status: "failed", replayed: true });
    expect(provider.requests).toHaveLength(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });

  it("charges once for a double submit that arrives while the first is still running", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    const input = castRequest(story);
    provider.beforeAnswer = async () => {
      provider.beforeAnswer = null;
      await expect(service.generate(input)).resolves.toMatchObject({ status: "processing", replayed: true });
    };

    await expect(service.generate(input)).resolves.toMatchObject({ status: "completed", replayed: false });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });

  it("replays a twin claimed between the limits check and the claim, and fails safely if it can't be found", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const input = castRequest(story);
    let twinId = "";
    store.repo.claimRun.mockImplementationOnce(async () => {
      // The twin's claim won the request key: this upsert inserted nothing.
      twinId = store.seedRun(story, { request_id: input.requestId }).id;
      return null;
    });

    await expect(service.generate(input)).resolves.toMatchObject({ replayed: true, status: "processing" });
    expect(store.runs.get(twinId)).toMatchObject({ request_id: input.requestId, status: "processing" });
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();

    // Nothing to replay (the twin vanished): a safe failure, nothing charged.
    store.repo.claimRun.mockResolvedValueOnce(null);
    await expectVisualBibleError(service.generate(castRequest(store.seedStory())), "GENERATION_FAILED");
    store.repo.claimRun.mockResolvedValueOnce(VISUAL_BIBLE_BUSY);
    await expectVisualBibleError(service.generate(castRequest(store.seedStory())), "GENERATION_IN_PROGRESS");
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("still replays a submitted request when the limits are used up", async () => {
    const { service, store, provider, limiter, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    const input = castRequest(story);
    const first = await service.generate(input);
    limiter.setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);

    await expect(service.generate(input)).resolves.toMatchObject({ runId: first.runId, replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });
});

describe("failures after the charge are settled and refunded once", () => {
  it.each([
    ["UNAVAILABLE", "GENERATOR_BUSY", 2],
    ["RATE_LIMITED", "GENERATOR_BUSY", 1],
    ["TIMEOUT", "GENERATION_FAILED", 1],
    ["OUTPUT_TOO_LONG", "GENERATION_FAILED", 1],
    ["REFUSED", "REFUSED", 1],
    ["REQUEST_REJECTED", "GENERATION_FAILED", 1],
  ] as const)("%s → %s: failed, refunded, the run's tokens kept", async (failure, code, attempts) => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    for (let i = 0; i < attempts; i += 1) provider.failWith(failure as AIErrorCode, { inputTokens: 100, outputTokens: 5 });

    await expectVisualBibleError(service.generate(castRequest(story)), code);

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: failure, credits_refunded: true, result: null });
    expect(provider.requests).toHaveLength(attempts);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`visual_bible:${run.id}`]);
    expect(credits.refund).toHaveBeenCalledWith({
      userId: USER,
      referenceId: `visual_bible:${run.id}`,
      description: "Refund: visual bible draft did not complete",
      metadata: { visual_bible_run_id: run.id, reason: failure },
    });
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("uses the failure budget for a refusal, never for an outage", async () => {
    const refused = setup();
    refused.provider.failWith("REFUSED");
    await expectVisualBibleError(refused.service.generate(castRequest(refused.store.seedStory())), "REFUSED");
    expect(refused.limiter.used("aiFailures", USER)).toBe(1);

    const outage = setup();
    outage.provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");
    await expectVisualBibleError(outage.service.generate(castRequest(outage.store.seedStory())), "GENERATOR_BUSY");
    expect(outage.limiter.used("aiFailures", USER)).toBe(0);
  });

  it("refunds an answer that is invalid twice (wrong numbers), counted", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith({ characters: [], skipped: [9] }).respondWith(answer(2));

    await expectVisualBibleError(service.generate(castRequest(story)), "GENERATION_FAILED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it("ties a provider failure's log lines to the run and the user", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    provider.failWith("UNAVAILABLE").respondWith(answer(3));

    const outcome = await service.generate(castRequest(story));

    expect(logger.warn).toHaveBeenCalledWith(
      "visual_bible.attempt_failed",
      expect.objectContaining({ runId: outcome.runId, userId: USER, operation: "draftCastLooks", attempt: 1, code: "UNAVAILABLE" }),
    );
  });

  it("refunds and records INTERNAL when the provider crashes unexpectedly", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.crashWith(new TypeError("boom"));

    await expectVisualBibleError(service.generate(castRequest(story)), "GENERATION_FAILED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "INTERNAL", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(loggedEvents("error")).toContain("visual_bible.generate_crashed");
  });

  it("fails without calling the AI when the charge itself fails; 'nothing to refund' is final only once the charge can't still land", async () => {
    const { service, store, provider, credits, clock } = setup();
    const story = store.seedStory();
    credits.deduct.mockRejectedValueOnce(new CreditError("CREDIT_OPERATION_FAILED"));

    await expectVisualBibleError(service.generate(castRequest(story)), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(0);
    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
    expect(loggedEvents("error")).toContain("visual_bible.charge_failed");

    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(run.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds a result the database refused to store (SAVE_FAILED), counted toward the failure budget", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    store.repo.markCompleted.mockRejectedValueOnce(repositoryError("visual bible repository markCompleted failed: 23514", "23514"));

    await expectVisualBibleError(service.generate(castRequest(story)), "SAVE_FAILED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true, input_tokens: 1200 });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it("refunds a result that couldn't be saved because of an outage, without counting it", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    store.repo.markCompleted.mockRejectedValueOnce(new Error("connection reset"));

    await expectVisualBibleError(service.generate(castRequest(story)), "SAVE_FAILED");

    expect([...store.runs.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(0);
  });

  it("never refunds a run that completed: the save went through but its response was lost", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    const realMarkCompleted = store.repo.markCompleted.getMockImplementation()!;
    store.repo.markCompleted.mockImplementationOnce(async (id, result) => {
      await realMarkCompleted(id, result);
      throw new Error("connection reset after commit");
    });

    const outcome = await service.generate(castRequest(story));

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(store.runs.get(outcome.runId)).toMatchObject({ status: "completed", credits_refunded: false });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - CAST_COST);
  });

  it("refunds exactly once when a slow run was already settled as interrupted elsewhere", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.respondWith(answer(3));
    provider.beforeAnswer = async () => {
      clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
      await service.settleUnfinished(USER);
    };

    await expectVisualBibleError(service.generate(castRequest(story)), "SAVE_FAILED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true, result: null });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(loggedEvents("warn")).toContain("visual_bible.already_settled");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("does not throw when recording the failure fails; the stale sweep fails and refunds it later", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    store.repo.markFailed.mockRejectedValueOnce(new Error("connection reset"));

    await expectVisualBibleError(service.generate(castRequest(story)), "GENERATION_FAILED");
    const [run] = store.runs.values();
    expect(run.status).toBe("processing");
    expect(credits.balance(USER)).toBe(BALANCE - CAST_COST);

    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(run).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("settleUnfinished", () => {
  it("fails and refunds only this user's stale processing runs, and retries pending refunds; completed runs are never refunded", async () => {
    const { service, store, provider, credits, clock } = setup();
    const story = store.seedStory();
    const done = store.seedStory();
    provider.respondWith(answer(3));
    const completed = await service.generate(castRequest(done));
    // Interrupted after its charge (the function died), and a failed run whose refund didn't go through.
    const interrupted = store.seedRun(story);
    credits.seedCharge(interrupted.id);
    const pending = store.seedRun(store.seedStory(), { status: "failed", error_code: "TIMEOUT", credits_charged: LOOK_COST, kind: "character_look", target_name_key: "mara quinn" });
    credits.seedCharge(pending.id, USER, LOOK_COST);
    const theirs = store.seedRun(store.seedStory(withOutline(3), { user_id: OTHER_USER }));

    // Not stale yet: the processing run is untouched; the pending refund is retried.
    await service.settleUnfinished(USER);
    expect(interrupted.status).toBe("processing");
    expect(pending).toMatchObject({ status: "failed", credits_refunded: true });

    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);

    expect(interrupted).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(theirs.status).toBe("processing");
    expect(store.runs.get(completed.runId)).toMatchObject({ status: "completed", credits_refunded: false });
    expect(credits.refundedReferences().sort()).toEqual([`visual_bible:${interrupted.id}`, `visual_bible:${pending.id}`].sort());
    expect(credits.balance(USER)).toBe(BALANCE - CAST_COST);
  });

  it("marks an interrupted run refunded when there was no charge to refund (once the charge can't still land)", async () => {
    const { service, store, credits, clock } = setup();
    const run = store.seedRun(store.seedStory());

    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);

    expect(run).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("runs first on every new draft, so an interrupted run doesn't block the story", async () => {
    const { service, store, provider, clock } = setup();
    const story = store.seedStory();
    const interrupted = store.seedRun(story);
    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
    provider.respondWith(answer(1));

    await expect(service.generate(lookRequest(story))).resolves.toMatchObject({ status: "completed" });
    expect(interrupted).toMatchObject({ status: "failed", error_code: "INTERRUPTED" });
  });

  it("swallows a failed lookup (and the draft still proceeds)", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    store.repo.findUnsettled.mockRejectedValueOnce(new Error("timeout"));
    provider.respondWith(answer(3));

    await expect(service.generate(castRequest(story))).resolves.toMatchObject({ status: "completed" });
    expect(loggedEvents("error")).toContain("visual_bible.settle_lookup_failed");
  });
});

describe("logging", () => {
  it("never logs the bible, the saved looks, the direction or the model's answer", async () => {
    const { service, store, provider, saved } = setup();
    const story = store.seedStory();
    saved.push(SAVED_MARA);
    provider.failWith("UNAVAILABLE").respondWith(answer(1));

    await service.generate(lookRequest(story, "Elias Venn", { direction: "A SECRET DIRECTION" }));

    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    for (const text of ["A SECRET DIRECTION", "yellow raincoat", "Look 1", "Elias Venn", "lighthouse"]) {
      expect(logged).not.toContain(text);
    }
  });
});
