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
  DEFAULT_DIALOGUE_AIM,
  EPISODE_SYSTEM_PROMPT,
  buildDialoguePrompt,
  buildEpisodeScriptPrompt,
  buildScenePrompt,
} from "@/lib/ai/prompts/episode";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import {
  SCREENPLAY_MAX,
  episodeScriptSchema,
  mergeDialogue,
  parseEpisodeScript,
  parseSceneRegeneration,
  type EpisodeScript,
  type Scene,
  type ScriptLine,
} from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { STORABLE_TEXT_MESSAGE } from "@/lib/ai/schemas/text";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { EPISODE_GENERATION_STALE_AFTER_MS, EPISODE_LIMITS, episodeOperationCost } from "@/lib/config/episodes";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import { EPISODE_ERROR_MESSAGES, EpisodeError, type EpisodeErrorCode } from "@/lib/episodes/errors";
import {
  EPISODE_BUSY,
  EPISODE_FULL,
  type EpisodeRecord,
  type EpisodeRepository,
  type EpisodeVersionRow,
} from "@/lib/episodes/repository";
import { previousEpisodeEnding } from "@/lib/episodes/continuity";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import {
  createEpisodeService,
  type GenerateEpisodeRequest,
  type SaveEpisodeEditRequest,
} from "@/lib/episodes/service";
import { logger } from "@/lib/logger";
import type { StoryRecord, StoryRepository } from "@/lib/stories/repository";
import { toStoryBrief } from "@/lib/stories/service";
import type { Json } from "@/types/database";
import {
  FakeAIProvider,
  createFakeQuota,
  sampleEpisodeOutline,
  sampleEpisodeScript,
  sampleScene,
  sampleStoryBible,
} from "@/tests/support/fake-ai";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const OTHER_USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const START = new Date("2026-10-03T12:00:00.000Z").getTime();
const MINUTE = 60_000;
const BALANCE = 100;

const EPISODE_COST = CREDIT_COSTS.GENERATE_EPISODE_SCRIPT;
const SCENE_COST = CREDIT_COSTS.REGENERATE_EPISODE_SCENE;
const PACKAGE_SCHEMA_VERSION = AI_OPERATIONS.generateEpisodeScript.schemaVersion;

// ------------------------------------------------------------------ fakes

/** FakeAIProvider with a hook that runs before each answer (to move the clock or race other work). */
class HookedProvider extends FakeAIProvider {
  beforeAnswer: (() => Promise<void> | void) | null = null;

  override async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    await this.beforeAnswer?.();
    return super.generateStructured(request);
  }
}

type StoredVersion = EpisodeVersionRow & {
  request_id: string;
  base_version_id: string | null;
  story_version_id: string | null;
  version_number: number | null;
  direction: string | null;
  content: Json | null;
  script_text: string | null;
  provider: string | null;
  model: string | null;
  prompt_version: string | null;
  schema_version: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
};

const clone = <T>(value: T): T => structuredClone(value);

const bibleOnly = (): StoryContent => ({ bible: sampleStoryBible(), outline: null });
const withOutline = (count = 10): StoryContent => ({ bible: sampleStoryBible(), outline: sampleEpisodeOutline(count) });

/**
 * In-memory stories, episodes and episode_versions with the same guarded
 * transitions as lib/episodes/repository.ts and the database (a completed
 * version is numbered and becomes current; one processing change per
 * episode; failed versions keep no content; edits are free; an episode
 * belongs to a story of the same user).
 */
function createFakeStore(now: () => Date) {
  const stories = new Map<string, StoryRecord>();
  const storyVersions = new Map<string, { storyId: string; userId: string; content: unknown }>();
  const episodes = new Map<string, EpisodeRecord>();
  const versions = new Map<string, StoredVersion>();
  const stamp = () => now().toISOString();
  const view = (row: StoredVersion): EpisodeVersionRow => ({
    id: row.id,
    episode_id: row.episode_id,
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
  const nextNumber = (episodeId: string) =>
    Math.max(0, ...[...versions.values()].filter((v) => v.episode_id === episodeId).map((v) => v.version_number ?? 0)) + 1;
  const findEpisodeRecord = (storyId: string, episodeNumber: number) =>
    [...episodes.values()].find((e) => e.story_id === storyId && e.episode_number === episodeNumber) ?? null;

  const storyRepo = {
    findStory: vi.fn<StoryRepository["findStory"]>(async (userId, storyId) => {
      const story = stories.get(storyId);
      return story && story.user_id === userId ? { ...story } : null;
    }),
    findVersionContent: vi.fn<StoryRepository["findVersionContent"]>(async (userId, storyId, versionId) => {
      const version = storyVersions.get(versionId);
      return version && version.userId === userId && version.storyId === storyId ? clone(version.content) : null;
    }),
  } satisfies Pick<StoryRepository, "findStory" | "findVersionContent">;

  const repo = {
    findEpisode: vi.fn<EpisodeRepository["findEpisode"]>(async (userId, storyId, episodeNumber) => {
      const episode = findEpisodeRecord(storyId, episodeNumber);
      return episode && episode.user_id === userId ? { ...episode } : null;
    }),
    ensureEpisode: vi.fn<EpisodeRepository["ensureEpisode"]>(async (userId, storyId, episodeNumber) => {
      const story = stories.get(storyId);
      // The same-owner foreign key: an episode belongs to a story of the same user.
      if (!story || story.user_id !== userId) throw new Error("episode repository ensureEpisode failed: 23503");
      const existing = findEpisodeRecord(storyId, episodeNumber);
      if (existing) return { ...existing };
      const episode: EpisodeRecord = {
        id: randomUUID(),
        user_id: userId,
        story_id: storyId,
        episode_number: episodeNumber,
        current_version_id: null,
      };
      episodes.set(episode.id, episode);
      return { ...episode };
    }),
    findVersionContent: vi.fn<EpisodeRepository["findVersionContent"]>(async (userId, episodeId, versionId) => {
      const row = versions.get(versionId);
      return row && row.user_id === userId && row.episode_id === episodeId && row.status === "completed"
        ? { content: clone(row.content), scriptText: row.script_text }
        : null;
    }),
    claimVersion: vi.fn<EpisodeRepository["claimVersion"]>(async (request) => {
      for (const row of versions.values()) {
        if (row.user_id === request.userId && row.request_id === request.requestId) return null;
      }
      for (const row of versions.values()) {
        if (row.episode_id === request.episodeId && row.status === "processing") return EPISODE_BUSY;
      }
      const episode = episodes.get(request.episodeId);
      if (!episode || episode.user_id !== request.userId) throw new Error("episode repository claimVersion failed: 23503");
      if (request.kind === "edit" && (request.creditsCharged !== 0 || request.provider !== null || request.model !== null)) {
        throw new Error("episode repository claimVersion failed: 23514 episode_versions_edit_is_free");
      }
      // episode_versions_target_matches_kind: scene and dialogue changes name their scene, nothing else does.
      if ((request.kind === "scene" || request.kind === "dialogue") !== (request.target !== null)) {
        throw new Error("episode repository claimVersion failed: 23514 episode_versions_target_matches_kind");
      }
      const row: StoredVersion = {
        id: randomUUID(),
        episode_id: request.episodeId,
        user_id: request.userId,
        request_id: request.requestId,
        kind: request.kind,
        target: request.target,
        base_version_id: request.baseVersionId,
        story_version_id: request.storyVersionId,
        version_number: null,
        status: "processing",
        direction: request.direction,
        content: null,
        script_text: null,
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
    findByRequest: vi.fn<EpisodeRepository["findByRequest"]>(async (userId, requestId) => {
      for (const row of versions.values()) {
        if (row.user_id === userId && row.request_id === requestId) return view(row);
      }
      return null;
    }),
    findById: vi.fn<EpisodeRepository["findById"]>(async (userId, id) => {
      const row = versions.get(id);
      return row && row.user_id === userId ? view(row) : null;
    }),
    deleteUnstarted: vi.fn<EpisodeRepository["deleteUnstarted"]>(async (id) => {
      if (versions.get(id)?.status === "processing") versions.delete(id);
    }),
    markCompleted: vi.fn<EpisodeRepository["markCompleted"]>(async (id, result) => {
      const row = versions.get(id);
      if (row?.status !== "processing") return false;
      if (result.scriptText.length < 1 || result.scriptText.length > EPISODE_LIMITS.scriptTextMax) {
        throw new Error("episode repository markCompleted failed: 23514 script_text");
      }
      Object.assign(row, {
        status: "completed",
        content: clone(result.content),
        script_text: result.scriptText,
        version_number: nextNumber(row.episode_id),
        ...(result.model === undefined ? {} : { model: result.model }),
        input_tokens: result.inputTokens ?? null,
        output_tokens: result.outputTokens ?? null,
        latency_ms: result.latencyMs ?? null,
        updated_at: stamp(),
      });
      const episode = episodes.get(row.episode_id);
      if (episode) episode.current_version_id = id;
      return true;
    }),
    markFailed: vi.fn<EpisodeRepository["markFailed"]>(async (id, failure) => {
      const row = versions.get(id);
      if (row?.status !== "processing") return false;
      Object.assign(row, {
        status: "failed",
        content: null,
        script_text: null,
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
    markRefunded: vi.fn<EpisodeRepository["markRefunded"]>(async (id) => {
      const row = versions.get(id);
      if (row?.status === "failed") Object.assign(row, { credits_refunded: true, updated_at: stamp() });
    }),
    findUnsettled: vi.fn<EpisodeRepository["findUnsettled"]>(async (userId, staleBefore) =>
      [...versions.values()]
        .filter(
          (row) =>
            row.user_id === userId &&
            ((row.status === "processing" && new Date(row.updated_at).getTime() < staleBefore.getTime()) ||
              (row.status === "failed" && !row.credits_refunded)),
        )
        .map(view),
    ),
    countProcessing: vi.fn<EpisodeRepository["countProcessing"]>(async (userId, since, cap) =>
      Math.min(
        cap,
        [...versions.values()].filter(
          (row) =>
            row.user_id === userId &&
            row.status === "processing" &&
            row.kind !== "edit" &&
            new Date(row.updated_at).getTime() >= since.getTime(),
        ).length,
      ),
    ),
  } satisfies EpisodeRepository;

  /** A story whose current version has `content` (null: no version yet). */
  function seedStory(content: unknown = withOutline(10), fields: Partial<StoryRecord> = {}): StoryRecord {
    const story: StoryRecord = {
      id: randomUUID(),
      user_id: USER,
      title: "The Lighthouse Ledger",
      premise: "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.",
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
    if (content !== null) {
      const versionId = randomUUID();
      storyVersions.set(versionId, { storyId: story.id, userId: story.user_id, content: clone(content) });
      story.current_version_id = versionId;
    }
    stories.set(story.id, story);
    return story;
  }

  function seedEpisode(story: StoryRecord, episodeNumber = 3): EpisodeRecord {
    const episode: EpisodeRecord = {
      id: randomUUID(),
      user_id: story.user_id,
      story_id: story.id,
      episode_number: episodeNumber,
      current_version_id: null,
    };
    episodes.set(episode.id, episode);
    return episode;
  }

  /** An existing version (completed and current by default), as an earlier request left it. */
  function seedVersion(
    episode: EpisodeRecord,
    fields: Partial<Omit<StoredVersion, "content">> & { content?: EpisodeScript | Json | null } = {},
  ): StoredVersion {
    const status = fields.status ?? "completed";
    const content = status === "completed" ? (fields.content ?? sampleEpisodeScript(3)) : null;
    const row: StoredVersion = {
      id: randomUUID(),
      episode_id: episode.id,
      user_id: episode.user_id,
      request_id: randomUUID(),
      kind: "episode",
      target: null,
      base_version_id: null,
      story_version_id: null,
      version_number: status === "completed" ? nextNumber(episode.id) : null,
      status,
      direction: null,
      content: null,
      script_text:
        status === "completed" && content && parseEpisodeScript(content).success
          ? renderScreenplay(content as EpisodeScript, { episodeNumber: episode.episode_number })
          : status === "completed"
            ? "SCRIPT"
            : null,
      error_code: null,
      credits_charged: EPISODE_COST,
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
    row.content = (content === null ? null : clone(content)) as Json | null;
    versions.set(row.id, row);
    if (status === "completed") episodes.get(episode.id)!.current_version_id = row.id;
    return row;
  }

  /** A story (with an outline) whose episode already has a script (version 1, current). */
  function seedScripted(options: { content?: unknown; script?: EpisodeScript | Json; episodeNumber?: number; user?: string } = {}) {
    const story = seedStory(options.content ?? withOutline(10), options.user ? { user_id: options.user } : {});
    const episode = seedEpisode(story, options.episodeNumber ?? 3);
    const version = seedVersion(episode, { content: options.script ?? sampleEpisodeScript(3) });
    return { story, episode, version };
  }

  const episodeOf = (storyId: string, episodeNumber = 3) => findEpisodeRecord(storyId, episodeNumber);
  const currentOf = (storyId: string, episodeNumber = 3) => episodeOf(storyId, episodeNumber)?.current_version_id ?? null;

  /** A generation request as a freshly loaded page sends it (its base is the episode's current version). */
  function generation(story: StoryRecord, overrides: Partial<GenerateEpisodeRequest> = {}): GenerateEpisodeRequest {
    const episodeNumber = overrides.episodeNumber ?? 3;
    return {
      userId: story.user_id,
      storyId: story.id,
      episodeNumber,
      requestId: randomUUID(),
      operation: "episode",
      target: null,
      direction: null,
      baseVersionId: currentOf(story.id, episodeNumber),
      ...overrides,
    };
  }

  function edit(story: StoryRecord, overrides: Partial<SaveEpisodeEditRequest> = {}): SaveEpisodeEditRequest {
    const episodeNumber = overrides.episodeNumber ?? 3;
    return {
      userId: story.user_id,
      storyId: story.id,
      episodeNumber,
      requestId: randomUUID(),
      scriptText: "EPISODE 3 — MY OWN CUT\n\nSCENE 1 — LIGHTHOUSE — NIGHT\nMARA QUINN:\nNot tonight.",
      baseVersionId: currentOf(story.id, episodeNumber) ?? randomUUID(),
      ...overrides,
    };
  }

  return {
    repo,
    storyRepo,
    stories,
    storyVersions,
    episodes,
    versions,
    seedStory,
    seedEpisode,
    seedVersion,
    seedScripted,
    episodeOf,
    currentOf,
    generation,
    edit,
  };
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
  function seedCharge(versionId: string, userId = USER, amount: number = EPISODE_COST) {
    balances.set(userId, balance(userId) - amount);
    charges.set(`episode:${versionId}`, { userId, amount, refunded: false });
  }

  return {
    deduct,
    refund,
    balance,
    seedCharge,
    setBalance: (userId: string, value: number) => balances.set(userId, value),
    charged: () => [...charges].map(([reference, charge]) => ({ reference, amount: charge.amount })),
    refundedReferences: () => [...charges].filter(([, charge]) => charge.refunded).map(([reference]) => reference),
  };
}

function setup(options: { balance?: number; provider?: HookedProvider | null } = {}) {
  const clock = { time: START };
  const now = () => new Date(clock.time);
  const provider = options.provider === undefined ? new HookedProvider() : options.provider;
  const store = createFakeStore(now);
  const credits = createFakeCredits(options.balance ?? BALANCE);
  // Running runs: this user's processing script changes (not stale) plus runs of the other tools.
  const running = { other: 0 };
  const { quota, limiter } = createFakeQuota({
    countRunning: async (userId, cap) =>
      Math.min(
        cap,
        running.other + (await store.repo.countProcessing(userId, new Date(clock.time - EPISODE_GENERATION_STALE_AFTER_MS), cap)),
      ),
  });
  const service = createEpisodeService({
    provider: () => provider,
    repo: store.repo,
    stories: store.storyRepo,
    deductCredits: credits.deduct,
    refundCredits: credits.refund,
    quota,
    now,
  });
  return { service, provider: provider as HookedProvider, store, credits, clock, limiter, running };
}

async function expectEpisodeError(promise: Promise<unknown>, code: EpisodeErrorCode) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(EpisodeError);
  expect(error).toMatchObject({ code });
  return error as EpisodeError;
}

const loggedEvents = (level: "info" | "warn" | "error") => vi.mocked(logger[level]).mock.calls.map(([event]) => event);

const longLine = (): ScriptLine => ({ kind: "action", character: null, text: "x".repeat(400), direction: null });

/** A valid 12-scene script whose screenplay is close to (but within) the stored limit. */
function nearLimitScript(): EpisodeScript {
  const script = sampleEpisodeScript(12);
  for (const scene of script.scenes) scene.lines.push(...Array.from({ length: 6 }, longLine));
  return script;
}

/** A valid scene on its own, too long to fit into nearLimitScript(). */
const longScene = (number: number): Scene => ({ ...sampleScene(number), lines: Array.from({ length: 30 }, longLine) });

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

// ------------------------------------------------------------------ tests

describe("generate — episode script", () => {
  it("writes the first script: charged once, validated, saved as version 1 with its screenplay, and made current", async () => {
    const { service, store, credits, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript(4));

    const outcome = await service.generate(store.generation(story));

    const episode = store.episodeOf(story.id, 3)!;
    expect(episode).toMatchObject({ user_id: USER, story_id: story.id, episode_number: 3 });
    expect(outcome).toEqual({ versionId: expect.any(String), episodeId: episode.id, status: "completed", replayed: false });
    const id = outcome.versionId;
    expect(store.versions.get(id)).toMatchObject({
      status: "completed",
      kind: "episode",
      target: null,
      base_version_id: null,
      story_version_id: story.current_version_id,
      version_number: 1,
      direction: null,
      error_code: null,
      credits_charged: EPISODE_COST,
      credits_refunded: false,
      content: sampleEpisodeScript(4),
      script_text: renderScreenplay(sampleEpisodeScript(4), { episodeNumber: 3 }),
      provider: "fake",
      model: "fake-model-1",
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(store.versions.get(id)?.script_text?.startsWith("EPISODE 3 — THE LEDGER TURNS\n")).toBe(true);
    expect(episode.current_version_id).toBe(id);
    expect(store.repo.ensureEpisode).toHaveBeenCalledWith(USER, story.id, 3);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: EPISODE_COST,
      referenceId: `episode:${id}`,
      type: "generation",
      description: "Episode script",
      metadata: { story_id: story.id, episode_id: episode.id, episode_version_id: id, operation: "episode" },
    });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
    expect(loggedEvents("info")).toContain("episodes.completed");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("saves the script with its Chinese punctuation made full-width, in the content and the screenplay", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    const script = sampleEpisodeScript(3);
    script.openingHook = "门被推开,雨声灌进来";
    script.scenes[0].lines[1] = { kind: "dialogue", character: "Mara Quinn", text: "你是谁?", direction: "低声,警惕" };
    provider.respondWith(script);

    const outcome = await service.generate(store.generation(story));

    const saved = store.versions.get(outcome.versionId)!;
    const content = saved.content as typeof script;
    expect(content.openingHook).toBe("门被推开，雨声灌进来");
    expect(content.scenes[0].lines[1]).toMatchObject({ text: "你是谁？", direction: "低声，警惕" });
    expect(saved.script_text).toContain("你是谁？");
    expect(saved.script_text).not.toContain("你是谁?");
  });

  it("records the request with the server's cost, provider, model, versions and the story version it was written from", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    const input = store.generation(story, { direction: "Open in the rain." });

    await service.generate(input);

    expect(store.repo.claimVersion).toHaveBeenCalledWith({
      userId: USER,
      episodeId: store.episodeOf(story.id)!.id,
      requestId: input.requestId,
      kind: "episode",
      target: null,
      baseVersionId: null,
      storyVersionId: story.current_version_id,
      direction: "Open in the rain.",
      creditsCharged: EPISODE_COST,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.generateEpisodeScript.promptVersion,
      schemaVersion: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
    });
  });

  it("sends the fenced script prompt with the operation's schema and limits", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());

    await service.generate(store.generation(story, { episodeNumber: 10 }));

    expect(provider.requests).toHaveLength(1);
    const [sent] = provider.requests;
    const config = AI_OPERATIONS.generateEpisodeScript;
    expect(sent).toMatchObject({
      operation: "generateEpisodeScript",
      system: EPISODE_SYSTEM_PROMPT,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      effort: config.effort,
      timeoutMs: config.timeoutMs,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.generateEpisodeScript);
    expect(sent.prompt).toBe(
      buildEpisodeScriptPrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        number: 10,
        previous: null,
        direction: null,
      }),
    );
    expect(sent.prompt).toContain("Task: write the script of episode 10,");
    expect(sent.prompt).toContain("Platform: TikTok");
  });

  it("hands the next script how the previous episode's current script ends — the user's edited text when they edited it", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory();
    const two = store.seedEpisode(story, 2);
    const previous = sampleEpisodeScript(3);
    store.seedVersion(two, { content: previous, script_text: "EPISODE 2\n\nEDITED BY THE USER: Mara keeps the key." });
    provider.respondWith(sampleEpisodeScript());

    await service.generate(store.generation(story, { episodeNumber: 3 }));

    expect(provider.requests[0].prompt).toBe(
      buildEpisodeScriptPrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        number: 3,
        previous: null,
        previousEnding: previousEpisodeEnding({ number: 2, script: previous, scriptText: "EPISODE 2\n\nEDITED BY THE USER: Mara keeps the key." }),
        direction: null,
      }),
    );
    expect(provider.requests[0].prompt).toContain("EDITED BY THE USER: Mara keeps the key.");
  });

  it("hands the script the names the story established beyond its cast (the outline's 许建山)", async () => {
    const { service, store, provider } = setup();
    const content = withOutline(10);
    const bible = { ...content.bible, characters: content.bible.characters.map((c, i) => ({ ...c, name: ["许棠", "顾承泽", "周巍"][i], relationships: [] })) };
    const outline = { ...content.outline!, episodes: content.outline!.episodes.map((e, i) => (i === 0 ? { ...e, summary: "她听见父亲许建山的名字。" } : e)) };
    const story = store.seedStory({ bible, outline });
    provider.respondWith(sampleEpisodeScript());

    await service.generate(store.generation(story, { episodeNumber: 8 }));

    expect(provider.requests[0].prompt).toBe(
      buildEpisodeScriptPrompt({ brief: toStoryBrief(story), bible, outline, number: 8, previous: null, establishedNames: ["许建山"], direction: null }),
    );
    expect(provider.requests[0].prompt).toContain('"establishedNames": [\n  "许建山"\n ]');
  });

  it("writes from the outline alone when the previous episode has no script, or it can't be read", async () => {
    const { service, store, provider } = setup();
    const noScript = store.seedStory();
    store.seedEpisode(noScript, 2);
    const unreadable = store.seedStory();
    store.seedVersion(store.seedEpisode(unreadable, 2), { content: { not: "a script" } as Json });
    provider.respondWith(sampleEpisodeScript()).respondWith(sampleEpisodeScript());

    await service.generate(store.generation(noScript, { episodeNumber: 3 }));
    await service.generate(store.generation(unreadable, { episodeNumber: 3 }));
    const plain = (story: StoryRecord) =>
      buildEpisodeScriptPrompt({ brief: toStoryBrief(story), bible: sampleStoryBible(), outline: sampleEpisodeOutline(10), number: 3, previous: null, direction: null });

    expect(provider.requests[0].prompt).toBe(plain(noScript));
    expect(provider.requests[1].prompt).toBe(plain(unreadable));
    expect(vi.mocked(logger.warn).mock.calls.map(([event]) => event)).toContain("episodes.previous_ending_unreadable");
  });

  it("rewrites the whole episode as a new version built on the current one; the earlier version is unchanged", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const snapshot = clone(v1);
    const rewritten = sampleEpisodeScript(5);
    rewritten.title = "The Ledger Burns";
    provider.respondWith(rewritten);

    const outcome = await service.generate(store.generation(story, { direction: "Make it darker." }));

    expect(outcome).toMatchObject({ episodeId: episode.id, status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "episode",
      status: "completed",
      base_version_id: v1.id,
      version_number: 2,
      direction: "Make it darker.",
      credits_charged: EPISODE_COST,
      content: rewritten,
      script_text: renderScreenplay(rewritten, { episodeNumber: 3 }),
    });
    expect(store.versions.get(v1.id)).toEqual(snapshot);
    expect(store.currentOf(story.id)).toBe(outcome.versionId);
    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(provider.requests[0].prompt).toBe(
      buildEpisodeScriptPrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        number: 3,
        previous: sampleEpisodeScript(3),
        direction: "Make it darker.",
      }),
    );
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("ignores any cost, model or provider smuggled into the request", async () => {
    const { service, store, credits, provider } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    const smuggled = {
      ...store.generation(story),
      amount: 1,
      creditsCharged: 0,
      cost: 0,
      model: "cheap-model",
      provider: "free",
      maxOutputTokens: 999_999,
    } as GenerateEpisodeRequest;

    await service.generate(smuggled);

    expect(credits.deduct).toHaveBeenCalledWith(expect.objectContaining({ amount: EPISODE_COST }));
    expect(store.repo.claimVersion).toHaveBeenCalledWith(
      expect.objectContaining({ creditsCharged: EPISODE_COST, model: "fake-model-1", provider: "fake" }),
    );
    expect(provider.requests[0].maxOutputTokens).toBe(AI_OPERATIONS.generateEpisodeScript.maxOutputTokens);
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("retries once when the script fails validation (misnumbered scenes), and sums the usage", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const misnumbered = sampleEpisodeScript(3);
    misnumbered.scenes[2].number = 5;
    provider.respondWith(misnumbered).respondWith(sampleEpisodeScript(3));

    const outcome = await service.generate(store.generation(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    // The retry is the same prompt plus a note naming what was wrong (paths and rules, no content).
    expect(provider.requests[1].prompt.startsWith(`${provider.requests[0].prompt}\n\n`)).toBe(true);
    expect(provider.requests[1].prompt).toContain("scenes[2].number: Scenes must be numbered in order.");
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      content: sampleEpisodeScript(3),
      input_tokens: 2400,
      output_tokens: 1800,
    });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 1, issues: ["scenes[2].number"] }),
    );
  });

  it("refunds a script that is invalid twice (dialogue without a speaker, then too few scenes)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const noSpeaker = sampleEpisodeScript(3);
    noSpeaker.scenes[0].lines[1].character = null;
    provider.respondWith(noSpeaker).respondWith(sampleEpisodeScript(1));

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.generateEpisodeScript.maxAttempts);
    const [failed] = store.versions.values();
    expect(failed).toMatchObject({
      status: "failed",
      error_code: "INVALID_OUTPUT",
      credits_charged: EPISODE_COST,
      credits_refunded: true,
      content: null,
      script_text: null,
      version_number: null,
    });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refund).toHaveBeenCalledWith({
      userId: USER,
      referenceId: `episode:${failed.id}`,
      description: "Refund: episode script did not complete",
      metadata: { episode_version_id: failed.id, reason: "INVALID_OUTPUT" },
    });
    expect(store.currentOf(story.id)).toBeNull();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 1, issues: ["scenes[0].lines[1].character"] }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 2, issues: expect.arrayContaining(["scenes"]) }),
    );
  });

  it("refunds a script whose screenplay would be too long to store (both attempts)", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: base } = store.seedScripted();
    const tooLong = sampleEpisodeScript(EPISODE_LIMITS.scenesMax);
    for (const scene of tooLong.scenes) scene.lines = Array.from({ length: EPISODE_LIMITS.linesPerSceneMax }, longLine);
    expect(episodeScriptSchema.safeParse(tooLong).success).toBe(true);
    provider.respondWith(tooLong).respondWith(tooLong);

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, script_text: null });
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 2, issues: ["scenes"] }),
    );
    // The retry is told the limit and how long the screenplay came out.
    expect(provider.requests[1].prompt).toContain(
      `- scenes: The script is too long: its screenplay would have ${renderScreenplay(tooLong).length} characters, at most ${SCREENPLAY_MAX}.`,
    );
  });

  it("writes the outline's last episode (and any other in it)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory(withOutline(12), { episode_count: 12 });
    provider.respondWith(sampleEpisodeScript()).respondWith(sampleEpisodeScript());

    const last = await service.generate(store.generation(story, { episodeNumber: 12 }));
    const first = await service.generate(store.generation(story, { episodeNumber: 1 }));

    expect(store.versions.get(last.versionId)?.script_text?.startsWith("EPISODE 12 — ")).toBe(true);
    expect(store.versions.get(first.versionId)?.script_text?.startsWith("EPISODE 1 — ")).toBe(true);
    expect(last.episodeId).not.toBe(first.episodeId);
    expect(credits.balance(USER)).toBe(BALANCE - 2 * EPISODE_COST);
  });

  it.each([[11], [20]])(
    "refuses episode %i, which the outline doesn't have, before creating, claiming or charging anything",
    async (episodeNumber) => {
      const { service, store, provider, credits } = setup();
      const story = store.seedStory(withOutline(10));

      await expectEpisodeError(service.generate(store.generation(story, { episodeNumber })), "EPISODE_NOT_FOUND");

      expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
      expect(store.repo.claimVersion).not.toHaveBeenCalled();
      expect(store.episodes.size).toBe(0);
      expect(provider.requests).toHaveLength(0);
      expect(credits.deduct).not.toHaveBeenCalled();
    },
  );

  it("requires the story's outline first (OUTLINE_REQUIRED), charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const empty = store.seedStory(null);
    const noOutline = store.seedStory(bibleOnly());

    await expectEpisodeError(service.generate(store.generation(empty)), "OUTLINE_REQUIRED");
    await expectEpisodeError(service.generate(store.generation(noOutline)), "OUTLINE_REQUIRED");

    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("fails without claiming or charging when the story's stored content is unreadable", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory({ bible: { overview: {} }, outline: null });

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(loggedEvents("error")).toContain("episodes.story_content_invalid");
  });

  it.each(["episode", "scene"] as const)(
    "fails a %s change without claiming or charging when the current script's stored content is unreadable",
    async (operation) => {
      const { service, store, provider, credits } = setup();
      const { story } = store.seedScripted({ script: { title: "Not a script" } });

      await expectEpisodeError(
        service.generate(store.generation(story, { operation, target: operation === "scene" ? 1 : null })),
        "GENERATION_FAILED",
      );

      expect(store.repo.claimVersion).not.toHaveBeenCalled();
      expect(provider.requests).toHaveLength(0);
      expect(credits.deduct).not.toHaveBeenCalled();
      expect(loggedEvents("error")).toContain("episodes.base_version_invalid");
    },
  );
});

describe("generate — scene regeneration", () => {
  it("replaces only the chosen scene and keeps the rest of the package; the earlier version is unchanged", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const snapshot = clone(v1);
    const rewritten: Scene = { ...sampleScene(2), location: "Ferry deck", summary: "Elias corners Mara on the last ferry." };
    provider.respondWith({ scene: rewritten });

    const outcome = await service.generate(
      store.generation(story, { operation: "scene", target: 2, direction: "Move it to the ferry." }),
    );

    const expected = sampleEpisodeScript(3);
    expected.scenes[1] = rewritten;
    expect(outcome).toMatchObject({ episodeId: episode.id, status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "scene",
      target: 2,
      status: "completed",
      base_version_id: v1.id,
      version_number: 2,
      direction: "Move it to the ferry.",
      credits_charged: SCENE_COST,
      content: expected,
      script_text: renderScreenplay(expected, { episodeNumber: 3 }),
    });
    expect(store.versions.get(v1.id)).toEqual(snapshot);
    expect(store.currentOf(story.id)).toBe(outcome.versionId);
    expect(store.repo.claimVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "scene",
        target: 2,
        baseVersionId: v1.id,
        creditsCharged: SCENE_COST,
        promptVersion: AI_OPERATIONS.regenerateEpisodeScene.promptVersion,
        schemaVersion: AI_OPERATIONS.regenerateEpisodeScene.schemaVersion,
      }),
    );
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: SCENE_COST,
      referenceId: `episode:${outcome.versionId}`,
      type: "generation",
      description: "Scene regeneration",
      metadata: { story_id: story.id, episode_id: episode.id, episode_version_id: outcome.versionId, operation: "scene" },
    });
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);

    const [sent] = provider.requests;
    expect(sent).toMatchObject({
      operation: "regenerateEpisodeScene",
      system: EPISODE_SYSTEM_PROMPT,
      maxOutputTokens: AI_OPERATIONS.regenerateEpisodeScene.maxOutputTokens,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.regenerateEpisodeScene);
    expect(sent.prompt).toBe(
      buildScenePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        episodeNumber: 3,
        script: sampleEpisodeScript(3),
        sceneNumber: 2,
        direction: "Move it to the ferry.",
      }),
    );
  });

  it("still regenerates a scene after the story's current version lost its outline (no outline in the prompt)", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedScripted({ content: bibleOnly() });
    provider.respondWith({ scene: sampleScene(1) });

    const outcome = await service.generate(store.generation(story, { operation: "scene", target: 1 }));

    expect(outcome.status).toBe("completed");
    expect(provider.requests[0].prompt).not.toContain("<outline>");
    expect(provider.requests[0].prompt).toBe(
      buildScenePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: null,
        episodeNumber: 3,
        script: sampleEpisodeScript(3),
        sceneNumber: 1,
        direction: null,
      }),
    );
  });

  it("refunds a scene that comes back with another number, then with malformed lines", async () => {
    const { service, store, provider, credits } = setup();
    const { story, version: v1 } = store.seedScripted();
    const malformed: Scene = { ...sampleScene(2), lines: [{ kind: "dialogue", character: null, text: "Who?", direction: null }] };
    provider.respondWith({ scene: sampleScene(3) }).respondWith({ scene: malformed });

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 2 })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ kind: "scene", status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`episode:${failed.id}`]);
    expect(store.currentOf(story.id)).toBe(v1.id);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 1, issues: ["scene.number"] }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 2, issues: ["scene.lines[0].character"] }),
    );
  });

  it("retries, then refunds, a scene that would make the whole script too long", async () => {
    const { service, store, provider, credits } = setup();
    const current = nearLimitScript();
    expect(parseEpisodeScript(current).success).toBe(true);
    expect(parseSceneRegeneration({ scene: longScene(2) }, 2).success).toBe(true);
    const { story, version: v1 } = store.seedScripted({ script: current });
    provider.respondWith({ scene: longScene(2) }).respondWith({ scene: longScene(2) });

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 2 })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null });
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(v1.id);
    expect(credits.balance(USER)).toBe(BALANCE);
    // Pathed against what the model wrote ({ scene }), not the whole script.
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 1, issues: ["scene"] }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 2, issues: ["scene"] }),
    );
    // The retry is told which constraint the scene broke, and by how much.
    const merged = { ...current, scenes: current.scenes.map((scene) => (scene.number === 2 ? longScene(2) : scene)) };
    const length = renderScreenplay(merged).length;
    expect(provider.requests[1].prompt).toContain(
      `- scene: Too long for the episode: with this scene its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the scene by at least ${length - SCREENPLAY_MAX} characters.`,
    );
    expect(provider.requests[1].prompt).not.toContain("- scenes");
  });

  it("saves the retry when only the first scene was too long (charged once)", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted({ script: nearLimitScript() });
    provider.respondWith({ scene: longScene(2) }).respondWith({ scene: sampleScene(2) });

    const outcome = await service.generate(store.generation(story, { operation: "scene", target: 2 }));

    expect(outcome.status).toBe("completed");
    const content = store.versions.get(outcome.versionId)?.content as unknown as EpisodeScript;
    expect(content.scenes[1]).toEqual(sampleScene(2));
    expect(store.versions.get(outcome.versionId)?.script_text?.length).toBeLessThanOrEqual(EPISODE_LIMITS.scriptTextMax);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);
  });

  it.each([[0], [4], [12], [null]])("refuses scene %s of a 3-scene script without charging (TARGET_NOT_FOUND)", async (target) => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted();

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target })), "TARGET_NOT_FOUND");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses a scene regeneration before the episode has a script (NOT_READY)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();
    const other = store.seedStory();
    store.seedEpisode(other, 3); // created earlier, but its script never completed

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 1 })), "NOT_READY");
    await expectEpisodeError(service.generate(store.generation(other, { operation: "scene", target: 1 })), "NOT_READY");

    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });
});

/** A dialogue rewrite of sampleScene()'s two dialogue lines (indexes 1 and 2; line 0 is action), in any order. */
const rewrittenDialogue = () => ({
  dialogue: [
    { index: 2, text: "Ink dries. People don't.", direction: "smiling, too calm" },
    { index: 1, text: "She was buried when you signed.", direction: "low, shaking" },
  ],
});

/** `script` with scene `sceneNumber`'s dialogue as rewrittenDialogue() writes it. */
function withRewrittenDialogue(script: EpisodeScript, sceneNumber: number): EpisodeScript {
  const expected = clone(script);
  const scene = expected.scenes[sceneNumber - 1];
  scene.lines[1] = { ...scene.lines[1], text: "She was buried when you signed.", direction: "low, shaking" };
  scene.lines[2] = { ...scene.lines[2], text: "Ink dries. People don't.", direction: "smiling, too calm" };
  return expected;
}

/** A valid script whose screenplay is within one long line of the stored limit. */
function fullScript(): EpisodeScript {
  const script = nearLimitScript();
  for (const scene of script.scenes) {
    while (scene.lines.length < EPISODE_LIMITS.linesPerSceneMax) {
      scene.lines.push(longLine());
      if (renderScreenplay(script).length > SCREENPLAY_MAX) {
        scene.lines.pop();
        return script;
      }
    }
  }
  return script;
}

const kindsAndSpeakers = (lines: ScriptLine[]) => lines.map(({ kind, character }) => ({ kind, character }));

describe("generate — dialogue regeneration", () => {
  it("rewrites only the scene's dialogue lines and keeps everything else; the earlier version is unchanged", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const snapshot = clone(v1);
    provider.respondWith(rewrittenDialogue());

    const outcome = await service.generate(
      store.generation(story, { operation: "dialogue", target: 2, direction: "Make him colder." }),
    );

    const before = sampleEpisodeScript(3);
    const expected = withRewrittenDialogue(before, 2);
    const saved = store.versions.get(outcome.versionId)!;
    expect(outcome).toMatchObject({ episodeId: episode.id, status: "completed", replayed: false });
    expect(saved).toMatchObject({
      kind: "dialogue",
      target: 2,
      status: "completed",
      base_version_id: v1.id,
      version_number: 2,
      direction: "Make him colder.",
      credits_charged: 3,
      content: expected,
      script_text: renderScreenplay(expected, { episodeNumber: 3 }),
    });

    // Everything but the dialogue lines' words and delivery is exactly as stored.
    const content = saved.content as unknown as EpisodeScript;
    const { lines: newLines, ...newScene } = content.scenes[1];
    const { lines: oldLines, ...oldScene } = before.scenes[1];
    expect(newScene).toEqual(oldScene);
    expect(newLines).toHaveLength(oldLines.length);
    expect(kindsAndSpeakers(newLines)).toEqual(kindsAndSpeakers(oldLines));
    expect(newLines[0]).toEqual(oldLines[0]);
    expect(newLines.slice(1).map((line) => line.text)).toEqual(["She was buried when you signed.", "Ink dries. People don't."]);
    expect([content.scenes[0], content.scenes[2]]).toEqual([before.scenes[0], before.scenes[2]]);
    expect({ ...content, scenes: [] }).toEqual({ ...before, scenes: [] });
    expect(store.versions.get(v1.id)).toEqual(snapshot);
    expect(store.currentOf(story.id)).toBe(outcome.versionId);

    expect(store.repo.claimVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "dialogue",
        target: 2,
        baseVersionId: v1.id,
        creditsCharged: CREDIT_COSTS.REGENERATE_EPISODE_SCENE,
        promptVersion: AI_OPERATIONS.regenerateEpisodeDialogue.promptVersion,
        schemaVersion: AI_OPERATIONS.regenerateEpisodeDialogue.schemaVersion,
      }),
    );
    // The scene regeneration's price, decided on the server (lib/config/credits.ts).
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: CREDIT_COSTS.REGENERATE_EPISODE_SCENE,
      referenceId: `episode:${outcome.versionId}`,
      type: "generation",
      description: "Dialogue regeneration",
      metadata: { story_id: story.id, episode_id: episode.id, episode_version_id: outcome.versionId, operation: "dialogue" },
    });
    expect(credits.balance(USER)).toBe(BALANCE - 3);

    const [sent] = provider.requests;
    expect(sent).toMatchObject({
      operation: "regenerateEpisodeDialogue",
      system: EPISODE_SYSTEM_PROMPT,
      maxOutputTokens: AI_OPERATIONS.regenerateEpisodeDialogue.maxOutputTokens,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.regenerateEpisodeDialogue);
    expect(sent.prompt).toBe(
      buildDialoguePrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        episodeNumber: 3,
        script: sampleEpisodeScript(3),
        sceneNumber: 2,
        direction: "Make him colder.",
      }),
    );
    expect(provider.requests[0].prompt).not.toContain(DEFAULT_DIALOGUE_AIM);
  });

  it("asks for the default aim without a direction, and works after the story lost its outline", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedScripted({ content: bibleOnly() });
    provider.respondWith(rewrittenDialogue());

    const outcome = await service.generate(store.generation(story, { operation: "dialogue", target: 3 }));

    expect(outcome.status).toBe("completed");
    expect(provider.requests[0].prompt).toContain(DEFAULT_DIALOGUE_AIM);
    expect(provider.requests[0].prompt).not.toContain("<outline>");
    expect(store.versions.get(outcome.versionId)?.content).toEqual(withRewrittenDialogue(sampleEpisodeScript(3), 3));
  });

  it("never takes speakers, line kinds or anything else of the scene or script from the model", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedScripted();
    provider.respondWith({
      dialogue: [
        { index: 1, text: "New words.", direction: null, character: "Intruder", kind: "action" },
        { index: 2, text: "More new words.", direction: "flat", character: "Intruder" },
      ],
      scene: { ...sampleScene(2), location: "Moon base" },
      title: "Hijacked",
      credits: 0,
    });

    const outcome = await service.generate(store.generation(story, { operation: "dialogue", target: 2 }));

    const expected = sampleEpisodeScript(3);
    expected.scenes[1].lines[1] = { kind: "dialogue", character: "Mara Quinn", text: "New words.", direction: null };
    expected.scenes[1].lines[2] = { kind: "dialogue", character: "Elias Venn", text: "More new words.", direction: "flat" };
    expect(store.versions.get(outcome.versionId)?.content).toEqual(expected);
  });

  it("retries with a correction note when the indexes aren't the scene's dialogue lines, then saves (charged once)", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const { story } = store.seedScripted();
    provider
      .respondWith({ dialogue: [{ index: 0, text: "SECRET-ACTION-TEXT", direction: null }, { index: 1, text: "Fine.", direction: null }] })
      .respondWith(rewrittenDialogue());

    const outcome = await service.generate(store.generation(story, { operation: "dialogue", target: 2 }));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.invalid_output",
      expect.objectContaining({ attempt: 1, issues: ["dialogue[0].index", "dialogue"] }),
    );
    const retry = provider.requests[1].prompt;
    expect(retry).toContain("- dialogue[0].index: Line 0 isn't one of the scene's dialogue lines (1, 2).");
    expect(retry).toContain("- dialogue: Missing dialogue lines: 2. Return one entry per dialogue line.");
    expect(retry).not.toContain("SECRET-ACTION-TEXT");
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - 3);
    expect(store.versions.get(outcome.versionId)?.content).toEqual(withRewrittenDialogue(sampleEpisodeScript(3), 2));
    expect(limiter.used("aiFailures", USER)).toBe(0);
  });

  const line = (index: number) => ({ index, text: `Line ${index}.`, direction: null });
  it.each([
    ["an action line", { dialogue: [line(0), line(1), line(2)] }, ["dialogue[0].index"]],
    ["too few lines", { dialogue: [line(1)] }, ["dialogue"]],
    ["the same line twice", { dialogue: [line(1), line(1), line(2)] }, ["dialogue[1].index"]],
    ["a line the scene doesn't have", { dialogue: [line(1), line(2), line(3)] }, ["dialogue[2].index"]],
    // Too few entries, and the two lines missing.
    ["no lines at all", { dialogue: [] }, ["dialogue", "dialogue"]],
    ["a whole scene instead", { scene: sampleScene(2) }, ["dialogue"]],
  ] as const)("refunds dialogue that names %s on both attempts (INVALID_OUTPUT, a counted failure)", async (_name, answer, issues) => {
    const { service, store, provider, credits, limiter } = setup();
    const { story, version: v1 } = store.seedScripted();
    provider.respondWith(clone(answer)).respondWith(clone(answer));

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 2 })), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith("episodes.invalid_output", expect.objectContaining({ attempt: 2, issues }));
    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ kind: "dialogue", target: 2, status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null });
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`episode:${failed.id}`]);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(store.currentOf(story.id)).toBe(v1.id);
    // Invalid output counts toward the user's daily failure budget.
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it("retries, then refunds, dialogue that would make the whole script too long", async () => {
    const { service, store, provider, credits } = setup();
    const current = fullScript();
    expect(parseEpisodeScript(current).success).toBe(true);
    const { story, version: v1 } = store.seedScripted({ script: current });
    const long = { dialogue: [1, 2].map((index) => ({ index, text: "y".repeat(400), direction: "d".repeat(120) })) };
    provider.respondWith(clone(long)).respondWith(clone(long));

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 2 })), "GENERATION_FAILED");

    const merged = { ...current, scenes: current.scenes.map((scene) => (scene.number === 2 ? mergeDialogue(scene, long.dialogue) : scene)) };
    const length = renderScreenplay(merged).length;
    expect(length).toBeGreaterThan(SCREENPLAY_MAX);
    expect(provider.requests[1].prompt).toContain(
      `- dialogue: Too long for the episode: with this dialogue its screenplay would have ${length} characters, at most ${SCREENPLAY_MAX}. Shorten the dialogue by at least ${length - SCREENPLAY_MAX} characters.`,
    );
    expect(provider.requests[1].prompt).not.toContain("- scenes");
    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(store.currentOf(story.id)).toBe(v1.id);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refuses a scene without dialogue before claiming, charging or using an attempt (NO_DIALOGUE)", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const script = sampleEpisodeScript(3);
    script.scenes[1].lines = [{ kind: "action", character: null, text: "Silence. The tide comes in.", direction: null }];
    const { story } = store.seedScripted({ script });

    const error = await expectEpisodeError(
      service.generate(store.generation(story, { operation: "dialogue", target: 2 })),
      "NO_DIALOGUE",
    );

    expect(error.message).toBe(EPISODE_ERROR_MESSAGES.NO_DIALOGUE);
    expect(error.message).toMatch(/You haven't been charged/);
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(limiter.used("aiAttempts", USER)).toBe(0);
    // The scene itself can still be regenerated.
    provider.respondWith({ scene: sampleScene(2) });
    await expect(service.generate(store.generation(story, { operation: "scene", target: 2 }))).resolves.toMatchObject({
      status: "completed",
    });
  });

  it.each([[0], [4], [12], [null]])("refuses the dialogue of scene %s of a 3-scene script without charging (TARGET_NOT_FOUND)", async (target) => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted();

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target })), "TARGET_NOT_FOUND");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses a dialogue rewrite before the episode has a script (NOT_READY)", async () => {
    const { service, store, provider, credits } = setup();
    const story = store.seedStory();

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 1 })), "NOT_READY");

    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses, uncharged, a dialogue rewrite from a stale page (EPISODE_CHANGED)", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const v2 = store.seedVersion(episode, { kind: "dialogue", target: 1, credits_charged: SCENE_COST });

    await expectEpisodeError(
      service.generate(store.generation(story, { operation: "dialogue", target: 2, baseVersionId: v1.id })),
      "EPISODE_CHANGED",
    );

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(v2.id);
  });

  it("is refused while another change of the episode runs (one at a time), charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    store.seedVersion(episode, { status: "processing", kind: "scene", target: 1, credits_charged: SCENE_COST });

    await expectEpisodeError(
      service.generate(store.generation(story, { operation: "dialogue", target: 2 })),
      "GENERATION_IN_PROGRESS",
    );

    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(v1.id);
  });

  it("returns the existing version for a replayed dialogue request without charging or generating again", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted();
    provider.respondWith(rewrittenDialogue());
    const input = store.generation(story, { operation: "dialogue", target: 2 });

    const first = await service.generate(input);
    // The same submission again (its base is no longer current, but a replay never gets that far).
    const again = await service.generate(input);

    expect(again).toEqual({ ...first, replayed: true });
    expect(provider.requests).toHaveLength(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE - 3);
  });

  it("charges once for a double submit that arrives while the first is still running", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted();
    provider.latencyMs = 20;
    provider.respondWith(rewrittenDialogue());
    const input = store.generation(story, { operation: "dialogue", target: 2 });

    const [first, second] = await Promise.all([service.generate(input), service.generate(input)]);

    expect(new Set([first.versionId, second.versionId]).size).toBe(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });

  it.each<[AIErrorCode[], EpisodeErrorCode]>([
    [["TIMEOUT"], "GENERATION_FAILED"],
    [["UNAVAILABLE", "UNAVAILABLE"], "GENERATOR_BUSY"],
  ])("refunds a provider failure (%s) after charging", async (failures, code) => {
    const { service, store, provider, credits } = setup();
    const { story, version: v1 } = store.seedScripted();
    for (const failure of failures) provider.failWith(failure);

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 2 })), code);

    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ kind: "dialogue", status: "failed", error_code: failures[0], credits_refunded: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`episode:${failed.id}`]);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(store.currentOf(story.id)).toBe(v1.id);
  });

  it("frees the claim when credits are short, and refuses past the per-user limits before claiming", async () => {
    const { service, store, provider, credits, limiter } = setup({ balance: 2 });
    const { story } = store.seedScripted();

    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 2 })), "INSUFFICIENT_CREDITS");
    expect([...store.versions.values()].filter((row) => row.kind === "dialogue")).toHaveLength(0);
    expect(provider.requests).toHaveLength(0);

    credits.setBalance(USER, BALANCE);
    limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit);
    await expectEpisodeError(service.generate(store.generation(story, { operation: "dialogue", target: 2 })), "ATTEMPT_LIMIT");
    expect(store.repo.claimVersion).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(0);
  });

  it("settles an interrupted dialogue rewrite first (failed, refunded once), so the scene can be rewritten again", async () => {
    const { service, store, provider, credits, clock } = setup();
    const { story, episode } = store.seedScripted();
    const stuck = store.seedVersion(episode, { status: "processing", kind: "dialogue", target: 2, credits_charged: SCENE_COST });
    credits.seedCharge(stuck.id, USER, SCENE_COST);
    clock.time += EPISODE_GENERATION_STALE_AFTER_MS + MINUTE;
    provider.respondWith(rewrittenDialogue());

    const outcome = await service.generate(store.generation(story, { operation: "dialogue", target: 2 }));

    expect(store.versions.get(stuck.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.refundedReferences()).toEqual([`episode:${stuck.id}`]);
    expect(outcome.status).toBe("completed");
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);
  });

  it("never logs the direction or the stored or generated dialogue", async () => {
    const { service, store, provider } = setup();
    const { story } = store.seedScripted();
    provider
      .respondWith({ dialogue: [{ index: 0, text: "LEAKED-REJECTED", direction: null }] })
      .respondWith(rewrittenDialogue());

    await service.generate(store.generation(story, { operation: "dialogue", target: 2, direction: "SECRET-DIRECTION" }));

    const logged = JSON.stringify([
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.error).mock.calls,
    ]);
    for (const secret of ["SECRET-DIRECTION", "LEAKED-REJECTED", "She was buried", "You signed it after she died."]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("generate — refused before charging", () => {
  it("is unavailable without a configured provider, and records or charges nothing", async () => {
    const { service, store, credits } = setup({ provider: null });
    const story = store.seedStory();

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATOR_UNAVAILABLE");

    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("refuses another user's story (and a missing one) as STORY_NOT_FOUND, touching nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story: theirs, version: theirVersion } = store.seedScripted({ user: OTHER_USER });
    const snapshot = clone(theirVersion);

    for (const [operation, target] of [
      ["episode", null],
      ["scene", 1],
    ] as const) {
      await expectEpisodeError(
        service.generate(store.generation(theirs, { userId: USER, operation, target, baseVersionId: theirVersion.id })),
        "STORY_NOT_FOUND",
      );
    }
    await expectEpisodeError(
      service.generate(store.generation(theirs, { userId: USER, storyId: randomUUID() })),
      "STORY_NOT_FOUND",
    );

    expect(store.storyRepo.findStory).toHaveBeenCalledWith(USER, theirs.id);
    expect(store.repo.findEpisode).not.toHaveBeenCalled();
    expect(store.storyRepo.findVersionContent).not.toHaveBeenCalled();
    expect(store.repo.findVersionContent).not.toHaveBeenCalled();
    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.versions.get(theirVersion.id)).toEqual(snapshot);
    expect(store.versions.size).toBe(1);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE);
  });

  it("refuses, uncharged, a change from a page showing another version than the current one (EPISODE_CHANGED)", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const v2 = store.seedVersion(episode, { kind: "scene", target: 1, credits_charged: SCENE_COST });
    const elsewhere = store.seedScripted();

    const stale = [
      // The page still shows version 1; another tab made version 2.
      store.generation(story, { operation: "scene", target: 2, baseVersionId: v1.id }),
      store.generation(story, { operation: "episode", baseVersionId: v1.id }),
      // The page showed no script yet; one exists now.
      store.generation(story, { operation: "episode", baseVersionId: null }),
      // A version of another episode, or one that doesn't exist.
      store.generation(story, { operation: "scene", target: 1, baseVersionId: elsewhere.version.id }),
      store.generation(story, { operation: "episode", baseVersionId: randomUUID() }),
    ];
    for (const input of stale) {
      const error = await expectEpisodeError(service.generate(input), "EPISODE_CHANGED");
      expect(error.message).toMatch(/You haven't been charged/);
    }
    // The page showed a script, but the episode has none.
    const fresh = store.seedStory();
    await expectEpisodeError(service.generate(store.generation(fresh, { baseVersionId: v2.id })), "EPISODE_CHANGED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.repo.ensureEpisode).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(v2.id);
    expect(store.versions.size).toBe(3);
  });

  it("re-checks the base after claiming: a change that landed in between is refused and the claim undone, uncharged", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const input = store.generation(story, { operation: "scene", target: 2, baseVersionId: v1.id });
    const claim = store.repo.claimVersion.getMockImplementation()!;
    let landed: string | null = null;
    store.repo.claimVersion.mockImplementationOnce(async (request) => {
      // Another tab's change completes after the pre-claim check, before this claim.
      landed = store.seedVersion(episode, { kind: "scene", target: 1, credits_charged: SCENE_COST }).id;
      return claim(request);
    });

    await expectEpisodeError(service.generate(input), "EPISODE_CHANGED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
    expect([...store.versions.values()].filter((v) => v.status === "processing")).toHaveLength(0);
    expect(store.currentOf(story.id)).toBe(landed);
  });

  it("refuses with GENERATION_IN_PROGRESS while a change of the episode runs (EPISODE_BUSY), charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const running = store.seedVersion(episode, { status: "processing", kind: "scene", target: 1, credits_charged: SCENE_COST });

    const error = await expectEpisodeError(
      service.generate(store.generation(story, { operation: "scene", target: 2 })),
      "GENERATION_IN_PROGRESS",
    );

    expect(error.message).toMatch(/already being changed/);
    expect(store.repo.claimVersion).toHaveBeenCalledTimes(1);
    expect(store.versions.size).toBe(2);
    expect(store.versions.get(running.id)?.status).toBe("processing");
    expect(store.currentOf(story.id)).toBe(v1.id);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("is busy only per episode: another episode of the story, or another story, can be written meanwhile", async () => {
    const { service, store, provider } = setup();
    const { story, episode } = store.seedScripted();
    store.seedVersion(episode, { status: "processing" });
    const otherStory = store.seedStory();
    provider.respondWith(sampleEpisodeScript()).respondWith(sampleEpisodeScript());

    await expect(service.generate(store.generation(story, { episodeNumber: 4 }))).resolves.toMatchObject({ status: "completed" });
    await expect(service.generate(store.generation(otherStory))).resolves.toMatchObject({ status: "completed" });
  });

  it.each([
    ["episode", null, EPISODE_COST],
    ["scene", 2, SCENE_COST],
  ] as const)(
    "rejects a %s change on insufficient credits: deletes the unstarted version, never calls the AI, refunds nothing",
    async (operation, target, cost) => {
      const { service, store, provider, credits } = setup({ balance: cost - 1 });
      const { story, version: v1 } = store.seedScripted();

      await expectEpisodeError(service.generate(store.generation(story, { operation, target })), "INSUFFICIENT_CREDITS");

      expect(store.repo.deleteUnstarted).toHaveBeenCalledTimes(1);
      expect([...store.versions.keys()]).toEqual([v1.id]);
      expect(store.currentOf(story.id)).toBe(v1.id);
      expect(provider.requests).toHaveLength(0);
      expect(credits.refund).not.toHaveBeenCalled();
      expect(credits.balance(USER)).toBe(cost - 1);
    },
  );

  it("frees the episode and the request id after insufficient credits (works after a top-up)", async () => {
    const { service, store, provider, credits } = setup({ balance: SCENE_COST - 1 });
    const { story } = store.seedScripted();
    const input = store.generation(story, { operation: "scene", target: 1 });

    await expectEpisodeError(service.generate(input), "INSUFFICIENT_CREDITS");
    credits.setBalance(USER, 10);
    provider.respondWith({ scene: sampleScene(1) });
    const outcome = await service.generate(input);

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(credits.balance(USER)).toBe(10 - SCENE_COST);
  });

  it("keeps the new (script-less) episode after insufficient credits; its first script can still be written", async () => {
    const { service, store, provider, credits } = setup({ balance: 0 });
    const story = store.seedStory();

    await expectEpisodeError(service.generate(store.generation(story)), "INSUFFICIENT_CREDITS");
    expect(store.episodeOf(story.id)).toMatchObject({ current_version_id: null });
    expect(store.versions.size).toBe(0);

    credits.setBalance(USER, EPISODE_COST);
    provider.respondWith(sampleEpisodeScript());
    const outcome = await service.generate(store.generation(story));
    expect(outcome).toMatchObject({ status: "completed", episodeId: store.episodeOf(story.id)!.id });
    expect(store.episodes.size).toBe(1);
  });

  it("still reports insufficient credits when the unstarted version can't be deleted", async () => {
    const { service, store, provider } = setup({ balance: 0 });
    const story = store.seedStory();
    store.repo.deleteUnstarted.mockRejectedValueOnce(new Error("connection reset"));

    await expectEpisodeError(service.generate(store.generation(story)), "INSUFFICIENT_CREDITS");

    expect(provider.requests).toHaveLength(0);
    expect(loggedEvents("error")).toContain("episodes.delete_unstarted_failed");
  });

  it("fails without calling the AI when the charge itself fails; 'nothing to refund' is final only once the charge can't still land", async () => {
    const { service, store, provider, credits, clock } = setup();
    const story = store.seedStory();
    credits.deduct.mockRejectedValueOnce(new CreditError("CREDIT_OPERATION_FAILED"));

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect(provider.requests).toHaveLength(0);
    expect(credits.refund).toHaveBeenCalledTimes(1);
    await expect(credits.refund.mock.results[0].value).rejects.toMatchObject({ code: "REFUND_NOT_ALLOWED" });
    const [row] = store.versions.values();
    // An ambiguous charge failure may still commit: the refund stays pending for now.
    expect(row).toMatchObject({ status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
    expect(loggedEvents("error")).toContain("episodes.charge_failed");
    expect(loggedEvents("error")).not.toContain("episodes.refund_failed");
    expect(credits.balance(USER)).toBe(BALANCE);

    // Still nothing to refund long after the claim: settled as never charged.
    clock.time += EPISODE_GENERATION_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("generate — failures after charging are refunded", () => {
  it.each<[AIErrorCode, EpisodeErrorCode]>([
    ["TIMEOUT", "GENERATION_FAILED"],
    ["RATE_LIMITED", "GENERATOR_BUSY"],
    ["REFUSED", "GENERATION_FAILED"],
    ["OUTPUT_TOO_LONG", "GENERATION_FAILED"],
    ["NOT_CONFIGURED", "GENERATION_FAILED"],
    ["REQUEST_REJECTED", "GENERATION_FAILED"],
  ])("refunds a provider %s (not retried) and reports %s", async (aiCode, episodeCode) => {
    const { service, provider, store, credits, clock } = setup();
    const { story, version: base } = store.seedScripted();
    provider.failWith(aiCode);
    provider.beforeAnswer = () => {
      clock.time += 2000;
    };

    const error = await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 2 })), episodeCode);

    expect(error.message).toMatch(/not charged/);
    expect(provider.requests).toHaveLength(1);
    const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: aiCode, credits_refunded: true, latency_ms: 2000 });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`episode:${failed.id}`]);
    expect(store.currentOf(story.id)).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("retries once after a transient provider failure (UNAVAILABLE)", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("UNAVAILABLE").respondWith(sampleEpisodeScript());

    const outcome = await service.generate(store.generation(story));

    expect(outcome.status).toBe("completed");
    expect(provider.requests).toHaveLength(2);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("refunds and reports busy when the provider is unavailable on both attempts", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("UNAVAILABLE").failWith("UNAVAILABLE");

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATOR_BUSY");

    expect(provider.requests).toHaveLength(AI_OPERATIONS.generateEpisodeScript.maxAttempts);
    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "UNAVAILABLE", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds and records INTERNAL when the provider crashes unexpectedly", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.crashWith(new TypeError("Cannot read properties of undefined (reading 'content')"));

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "INTERNAL", credits_refunded: true });
    expect(loggedEvents("error")).toContain("episodes.generate_crashed");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds when the result can't be saved (no row updated)", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    store.repo.markCompleted.mockResolvedValueOnce(false);

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(store.currentOf(story.id)).toBeNull();
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("refunds when saving the result throws", async () => {
    const { service, provider, store, credits } = setup();
    const { story, version: base } = store.seedScripted();
    provider.respondWith({ scene: sampleScene(1) });
    store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 1 })), "GENERATION_FAILED");

    const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(loggedEvents("error")).toContain("episodes.save_failed");
    expect(store.currentOf(story.id)).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("never refunds a run that completed: the save went through but its response was lost", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    const realMarkCompleted = store.repo.markCompleted.getMockImplementation()!;
    store.repo.markCompleted.mockImplementationOnce(async (id, result) => {
      await realMarkCompleted(id, result);
      throw new Error("connection reset after commit");
    });

    const outcome = await service.generate(store.generation(story));

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({ status: "completed", credits_refunded: false });
    expect(store.currentOf(story.id)).toBe(outcome.versionId);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("refunds exactly once when a slow run was already settled as interrupted elsewhere", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    provider.beforeAnswer = async () => {
      clock.time += EPISODE_GENERATION_STALE_AFTER_MS + MINUTE;
      await service.settleUnfinished(USER);
    };

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    const [row] = store.versions.values();
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true, content: null });
    expect(store.currentOf(story.id)).toBeNull();
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refundedReferences()).toEqual([`episode:${row.id}`]);
    expect(loggedEvents("warn")).toContain("episodes.already_settled");
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("does not throw when recording the failure fails; the stale sweep fails and refunds it later", async () => {
    const { service, provider, store, credits, clock } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    store.repo.markFailed.mockRejectedValueOnce(new Error("connection reset"));

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");
    const [row] = store.versions.values();
    expect(row.status).toBe("processing");
    expect(loggedEvents("error")).toContain("episodes.mark_failed_failed");
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);

    clock.time += EPISODE_GENERATION_STALE_AFTER_MS + MINUTE;
    await service.settleUnfinished(USER);
    expect(row).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });
});

describe("generate — output the database can't store", () => {
  /** The sample script with `bad` in a line of dialogue (as JSON's \u escapes can carry it). */
  const unstorableScript = (bad: string) => {
    const script = sampleEpisodeScript(3);
    script.scenes[1].lines[1].text = `You signed it${bad} after she died.`;
    return script;
  };

  it.each([
    ["U+0000", "\u0000"],
    ["a lone surrogate", "\ud800"],
  ])("fails a script containing %s as INVALID_OUTPUT after the retry: refunded, counted, nothing saved", async (_name, bad) => {
    const { service, provider, store, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(unstorableScript(bad)).respondWith(unstorableScript(bad));

    const error = await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect(error.message).toBe(EPISODE_ERROR_MESSAGES.GENERATION_FAILED);
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].prompt).toContain(`- scenes[1].lines[1].text: ${STORABLE_TEXT_MESSAGE}`);
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    expect([...store.versions.values()]).toEqual([
      expect.objectContaining({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true, content: null, script_text: null }),
    ]);
    expect(store.currentOf(story.id)).toBeNull();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it("fails a regenerated scene containing U+0000 the same way, pathed at the scene the model wrote", async () => {
    const { service, provider, store, credits, limiter } = setup();
    const { story, version: base } = store.seedScripted();
    const scene = { ...sampleScene(2), audioDirection: "Low foghorn\u0000" };
    provider.respondWith({ scene }).respondWith({ scene });

    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 2 })), "GENERATION_FAILED");

    expect(provider.requests[1].prompt).toContain(`- scene.audioDirection: ${STORABLE_TEXT_MESSAGE}`);
    expect(store.repo.markCompleted).not.toHaveBeenCalled();
    const failed = [...store.versions.values()].find((row) => row.id !== base.id)!;
    expect(failed).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(store.currentOf(story.id)).toBe(base.id);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it.each(["22P05", "22P02", "PGRST102", "22001", "23514"])(
    "refunds a result the database refused (%s) as SAVE_FAILED, and counts it toward the failure budget",
    async (code) => {
      const { service, provider, store, credits, limiter } = setup();
      const story = store.seedStory();
      provider.respondWith(sampleEpisodeScript());
      store.repo.markCompleted.mockRejectedValueOnce(repositoryError(`episode repository markCompleted failed: ${code} refused`, code));

      const error = await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

      expect(error.message).toBe(EPISODE_ERROR_MESSAGES.GENERATION_FAILED);
      expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
      expect(store.currentOf(story.id)).toBeNull();
      expect(credits.balance(USER)).toBe(BALANCE);
      expect(limiter.used("aiFailures", USER)).toBe(1);
    },
  );

  it.each([
    ["an outage", () => repositoryError("episode repository markCompleted failed: 57014 canceling statement due to statement timeout", "57014")],
    ["a network failure", () => new TypeError("fetch failed")],
  ])("refunds a save that failed because of %s, without counting it", async (_name, saveError) => {
    const { service, provider, store, credits, limiter } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    store.repo.markCompleted.mockRejectedValueOnce(saveError());

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    expect([...store.versions.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(0);
  });
});

describe("generate — idempotency and concurrency", () => {
  it("returns the existing version for a replayed request id without charging or generating again", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.respondWith(sampleEpisodeScript());
    const input = store.generation(story);

    const first = await service.generate(input);
    // Even if the replay claims a different operation, direction or base, the original submission is returned.
    const second = await service.generate({ ...input, operation: "scene", target: 1, direction: "Else.", baseVersionId: first.versionId });

    expect(second).toEqual({ versionId: first.versionId, episodeId: first.episodeId, status: "completed", replayed: true });
    expect(store.versions.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
    expect(loggedEvents("info")).toContain("episodes.replayed");
  });

  it("returns a failed change on replay instead of charging again", async () => {
    const { service, provider, store, credits } = setup();
    const { story } = store.seedScripted();
    provider.failWith("REFUSED");
    const input = store.generation(story, { operation: "scene", target: 1 });

    await expectEpisodeError(service.generate(input), "GENERATION_FAILED");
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
    provider.respondWith(sampleEpisodeScript());
    const input = store.generation(story);

    const outcomes = await Promise.all([service.generate(input), service.generate({ ...input })]);

    const episodeId = store.episodeOf(story.id)!.id;
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { versionId: outcomes[0].versionId, episodeId, status: "completed", replayed: false },
        { versionId: outcomes[0].versionId, episodeId, status: "processing", replayed: true },
      ]),
    );
    expect(store.versions.size).toBe(1);
    expect(store.episodes.size).toBe(1);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
  });

  it("replays (doesn't refuse) a double submit whose claim races the original's in the database", async () => {
    const { service, provider, store, credits } = setup();
    const { story, episode } = store.seedScripted();
    provider.latencyMs = 20;
    provider.respondWith({ scene: sampleScene(2) });
    // Postgres checks ON CONFLICT (user_id, request_id) before inserting; when two
    // claims of one request pass that check together, the later one fails on
    // episode_versions_one_processing_idx instead (the repository's EPISODE_BUSY).
    // Observed against the local stack in tests/integration/episodes.integration.test.ts.
    const realClaim = store.repo.claimVersion.getMockImplementation()!;
    store.repo.claimVersion.mockImplementation(async (request) => {
      const result = await realClaim(request);
      const busy = [...store.versions.values()].some((row) => row.episode_id === request.episodeId && row.status === "processing");
      return result === null && busy ? EPISODE_BUSY : result;
    });
    const input = store.generation(story, { operation: "scene", target: 2 });

    const results = await Promise.allSettled([service.generate(input), service.generate({ ...input })]);

    expect(results).toEqual([
      { status: "fulfilled", value: { versionId: expect.any(String), episodeId: episode.id, status: "completed", replayed: false } },
      { status: "fulfilled", value: { versionId: expect.any(String), episodeId: episode.id, status: "processing", replayed: true } },
    ]);
    expect(store.versions.size).toBe(2);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(provider.requests).toHaveLength(1);
  });

  it("runs one of several different concurrent changes of the same episode; the others are refused uncharged", async () => {
    const { service, provider, store, credits } = setup();
    const { story, version: v1 } = store.seedScripted();
    provider.latencyMs = 20;
    provider.respondWith({ scene: sampleScene(1) }).respondWith({ scene: sampleScene(3) }).respondWith(sampleEpisodeScript());

    const results = await Promise.allSettled([
      service.generate(store.generation(story, { operation: "scene", target: 1 })),
      service.generate(store.generation(story, { operation: "scene", target: 3 })),
      service.generate(store.generation(story, { operation: "episode" })),
    ]);

    expect(results[0]).toMatchObject({ status: "fulfilled", value: { status: "completed", replayed: false } });
    for (const result of results.slice(1)) {
      expect(result.status).toBe("rejected");
      expect((result as PromiseRejectedResult).reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
    }
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);
    expect(provider.requests).toHaveLength(1);
    expect([...store.versions.values()].map((row) => [row.kind, row.target, row.status])).toEqual([
      ["episode", null, "completed"],
      ["scene", 1, "completed"],
    ]);
    expect(store.versions.get(store.currentOf(story.id)!)?.base_version_id).toBe(v1.id);
  });

  it("runs one of several concurrent first scripts of a new episode (one episode row); the others are refused uncharged", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.latencyMs = 20;
    for (let i = 0; i < 3; i++) provider.respondWith(sampleEpisodeScript());

    const results = await Promise.allSettled(Array.from({ length: 3 }, () => service.generate(store.generation(story))));

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results.filter((r): r is PromiseRejectedResult => r.status === "rejected")) {
      expect(result.reason).toMatchObject({ code: "GENERATION_IN_PROGRESS" });
    }
    expect(store.episodes.size).toBe(1);
    expect(store.versions.size).toBe(1);
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("writes different episodes of the same story in parallel", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.latencyMs = 20;
    for (let i = 0; i < 3; i++) provider.respondWith(sampleEpisodeScript());

    const outcomes = await Promise.all(
      [1, 2, 3].map((episodeNumber) => service.generate(store.generation(story, { episodeNumber }))),
    );

    expect(outcomes.map((outcome) => outcome.status)).toEqual(["completed", "completed", "completed"]);
    expect(new Set(outcomes.map((outcome) => outcome.episodeId)).size).toBe(3);
    for (const outcome of outcomes) expect(store.versions.get(outcome.versionId)?.version_number).toBe(1);
    expect(credits.balance(USER)).toBe(BALANCE - 3 * EPISODE_COST);
  });

  it("treats the same request id from another user as a separate request", async () => {
    const { service, provider, store, credits } = setup();
    const mine = store.seedStory();
    const theirs = store.seedStory(withOutline(10), { user_id: OTHER_USER });
    provider.respondWith(sampleEpisodeScript()).respondWith(sampleEpisodeScript());
    const requestId = randomUUID();

    const a = await service.generate(store.generation(mine, { requestId }));
    const b = await service.generate(store.generation(theirs, { requestId }));

    expect(b.replayed).toBe(false);
    expect(b.versionId).not.toBe(a.versionId);
    expect(store.versions.get(b.versionId)?.user_id).toBe(OTHER_USER);
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE - EPISODE_COST);
  });

  it("replays a request claimed concurrently by the same submission, and fails safely if it can't be found", async () => {
    const { service, provider, store, credits } = setup();
    const { story, episode } = store.seedScripted();
    const existing = store.seedVersion(episode, { status: "processing", kind: "scene", target: 1 });
    store.repo.findByRequest.mockResolvedValueOnce(null);
    store.repo.claimVersion.mockResolvedValueOnce(null);
    const input = store.generation(story, { requestId: existing.request_id, operation: "scene", target: 1 });

    await expect(service.generate(input)).resolves.toEqual({
      versionId: existing.id,
      episodeId: episode.id,
      status: "processing",
      replayed: true,
    });

    store.repo.claimVersion.mockResolvedValueOnce(null);
    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 1 })), "GENERATION_FAILED");

    expect(credits.deduct).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
  });
});

describe("saveEdit", () => {
  it("saves the user's text as a free new version on the current one; the package carries over", async () => {
    const { service, provider, store, credits } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const snapshot = clone(v1);
    const input = store.edit(story);

    const outcome = await service.saveEdit(input);

    expect(outcome).toEqual({ versionId: expect.any(String), episodeId: episode.id, status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({
      kind: "edit",
      target: null,
      status: "completed",
      base_version_id: v1.id,
      story_version_id: story.current_version_id,
      version_number: 2,
      direction: null,
      content: sampleEpisodeScript(3),
      script_text: input.scriptText,
      credits_charged: 0,
      credits_refunded: false,
      provider: null,
      model: null,
      prompt_version: null,
      schema_version: PACKAGE_SCHEMA_VERSION,
      input_tokens: null,
      output_tokens: null,
    });
    expect(store.repo.claimVersion).toHaveBeenCalledWith({
      userId: USER,
      episodeId: episode.id,
      requestId: input.requestId,
      kind: "edit",
      target: null,
      baseVersionId: v1.id,
      storyVersionId: story.current_version_id,
      direction: null,
      creditsCharged: 0,
      provider: null,
      model: null,
      promptVersion: null,
      schemaVersion: PACKAGE_SCHEMA_VERSION,
    });
    expect(store.repo.markCompleted).toHaveBeenCalledWith(outcome.versionId, {
      content: sampleEpisodeScript(3),
      scriptText: input.scriptText,
    });
    expect(store.versions.get(v1.id)).toEqual(snapshot);
    expect(store.currentOf(story.id)).toBe(outcome.versionId);
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(loggedEvents("info")).toContain("episodes.edited");
  });

  it("works without a configured AI provider (no model is involved)", async () => {
    const { service, store } = setup({ provider: null });
    const { story } = store.seedScripted();

    await expect(service.saveEdit(store.edit(story))).resolves.toMatchObject({ status: "completed", replayed: false });
  });

  it("is idempotent: the same request id returns the saved version without saving again", async () => {
    const { service, store, credits } = setup();
    const { story } = store.seedScripted();
    const input = store.edit(story, { scriptText: "First text." });

    const first = await service.saveEdit(input);
    const again = await service.saveEdit({ ...input, scriptText: "Second text.", baseVersionId: first.versionId });

    expect(again).toEqual({ ...first, replayed: true });
    expect(store.versions.size).toBe(2);
    expect(store.versions.get(first.versionId)?.script_text).toBe("First text.");
    expect(store.repo.claimVersion).toHaveBeenCalledTimes(1);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("saves concurrent duplicates of one edit once", async () => {
    const { service, store } = setup();
    const { story } = store.seedScripted();
    const input = store.edit(story);

    const outcomes = await Promise.all([service.saveEdit(input), service.saveEdit({ ...input })]);

    expect(new Set(outcomes.map((outcome) => outcome.versionId)).size).toBe(1);
    expect(outcomes.filter((outcome) => outcome.replayed)).toHaveLength(1);
    expect(store.versions.size).toBe(2);
  });

  it("replays (doesn't refuse) a duplicate edit whose claim races the original's in the database", async () => {
    const { service, store } = setup();
    const { story, episode } = store.seedScripted();
    // As in generate: the later of two racing claims of one request fails on the processing index.
    const realClaim = store.repo.claimVersion.getMockImplementation()!;
    store.repo.claimVersion.mockImplementation(async (request) => {
      const result = await realClaim(request);
      const busy = [...store.versions.values()].some((row) => row.episode_id === request.episodeId && row.status === "processing");
      return result === null && busy ? EPISODE_BUSY : result;
    });
    const input = store.edit(story);

    const results = await Promise.allSettled([service.saveEdit(input), service.saveEdit({ ...input })]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const outcomes = results.map((result) => (result as PromiseFulfilledResult<{ versionId: string; replayed: boolean }>).value);
    expect(new Set(outcomes.map((outcome) => outcome.versionId)).size).toBe(1);
    expect(outcomes.map((outcome) => outcome.replayed)).toEqual([false, true]);
    expect(store.versions.size).toBe(2);
    expect(store.episodes.get(episode.id)?.current_version_id).toBe(outcomes[0].versionId);
  });

  it("refuses an edit that changes nothing (NO_CHANGES), saving nothing", async () => {
    const { service, store } = setup();
    const { story, version: v1 } = store.seedScripted();
    const unchanged = `  ${store.versions.get(v1.id)!.script_text}\n`;

    await expectEpisodeError(service.saveEdit(store.edit(story, { scriptText: unchanged })), "NO_CHANGES");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(1);
  });

  it("refuses edits and generations once the episode has reached its version limit (VERSION_LIMIT), charging nothing", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = store.seedScripted();
    store.repo.claimVersion.mockResolvedValue(EPISODE_FULL);

    await expectEpisodeError(service.saveEdit(store.edit(story)), "VERSION_LIMIT");
    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 1 })), "VERSION_LIMIT");

    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(1);
  });

  it("requires the current version as its base (EPISODE_CHANGED), saving nothing", async () => {
    const { service, store } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const v2 = store.seedVersion(episode, { kind: "scene", target: 2, credits_charged: SCENE_COST });

    await expectEpisodeError(service.saveEdit(store.edit(story, { baseVersionId: v1.id })), "EPISODE_CHANGED");
    await expectEpisodeError(service.saveEdit(store.edit(story, { baseVersionId: randomUUID() })), "EPISODE_CHANGED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.currentOf(story.id)).toBe(v2.id);
    expect(store.versions.size).toBe(2);
  });

  it("requires a script to edit (NOT_READY)", async () => {
    const { service, store } = setup();
    const story = store.seedStory();
    const other = store.seedStory();
    store.seedEpisode(other);

    await expectEpisodeError(service.saveEdit(store.edit(story)), "NOT_READY");
    await expectEpisodeError(service.saveEdit(store.edit(other)), "NOT_READY");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.episodes.size).toBe(1);
  });

  it("refuses another user's story as STORY_NOT_FOUND", async () => {
    const { service, store } = setup();
    const { story: theirs, version } = store.seedScripted({ user: OTHER_USER });

    await expectEpisodeError(
      service.saveEdit(store.edit(theirs, { userId: USER, baseVersionId: version.id })),
      "STORY_NOT_FOUND",
    );

    expect(store.repo.findEpisode).not.toHaveBeenCalled();
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(store.versions.size).toBe(1);
  });

  it("is refused while a script change of the episode runs (GENERATION_IN_PROGRESS)", async () => {
    const { service, store } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    store.seedVersion(episode, { status: "processing", kind: "scene", target: 1 });

    await expectEpisodeError(service.saveEdit(store.edit(story, { baseVersionId: v1.id })), "GENERATION_IN_PROGRESS");

    expect(store.currentOf(story.id)).toBe(v1.id);
    expect(store.versions.size).toBe(2);
  });

  it.each([
    ["isn't saved (no row updated)", false],
    ["throws while saving", true],
  ] as const)("records an edit that %s as failed and settled (nothing was charged)", async (_case, throws) => {
    const { service, store, credits } = setup();
    const { story, version: v1 } = store.seedScripted();
    if (throws) store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));
    else store.repo.markCompleted.mockResolvedValueOnce(false);

    await expectEpisodeError(service.saveEdit(store.edit(story)), "SAVE_FAILED");

    const failed = [...store.versions.values()].find((row) => row.id !== v1.id)!;
    expect(failed).toMatchObject({ kind: "edit", status: "failed", error_code: "SAVE_FAILED", credits_refunded: true, script_text: null });
    expect(store.currentOf(story.id)).toBe(v1.id);
    if (throws) expect(loggedEvents("error")).toContain("episodes.edit_save_failed");

    // Nothing is left to settle, and the episode isn't blocked.
    await service.settleUnfinished(USER);
    expect(credits.refund).not.toHaveBeenCalled();
    await expect(service.saveEdit(store.edit(story))).resolves.toMatchObject({ status: "completed" });
  });

  it("reports the edit saved when the save went through but its response was lost", async () => {
    const { service, store } = setup();
    const { story } = store.seedScripted();
    const realMarkCompleted = store.repo.markCompleted.getMockImplementation()!;
    store.repo.markCompleted.mockImplementationOnce(async (id, result) => {
      await realMarkCompleted(id, result);
      throw new Error("connection reset after commit");
    });

    const outcome = await service.saveEdit(store.edit(story));

    expect(outcome).toMatchObject({ status: "completed", replayed: false });
    expect(store.versions.get(outcome.versionId)).toMatchObject({ status: "completed", kind: "edit" });
    expect(store.currentOf(story.id)).toBe(outcome.versionId);
  });

  it("fails without claiming when the base version's stored package is unreadable", async () => {
    const { service, store } = setup();
    const { story } = store.seedScripted({ script: { scenes: "broken" } });

    await expectEpisodeError(service.saveEdit(store.edit(story)), "SAVE_FAILED");

    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(loggedEvents("error")).toContain("episodes.base_version_invalid");
  });
});

describe("per-user limits", () => {
  it("refuses a script change while the user has the maximum running (any tool), before claiming or charging", async () => {
    const { service, store, provider, credits, running } = setup();
    const story = store.seedStory();
    running.other = RATE_LIMITS.aiInFlight.limit;

    const error = await expectEpisodeError(service.generate(store.generation(story)), "RUNNING_LIMIT");

    expect(error.message).toBe(EPISODE_ERROR_MESSAGES.RUNNING_LIMIT);
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
    expect(credits.deduct).not.toHaveBeenCalled();
  });

  it("counts the user's other running script changes, but not edits", async () => {
    const { service, store, provider, running } = setup();
    running.other = RATE_LIMITS.aiInFlight.limit - 2;
    const { story, episode } = store.seedScripted({ episodeNumber: 5 });
    store.seedVersion(episode, { status: "processing", kind: "edit" });
    store.seedVersion(store.seedEpisode(story, 6), { status: "processing", kind: "episode" });

    // One slot left: the edit doesn't take it.
    provider.respondWith(sampleEpisodeScript(3));
    await expect(service.generate(store.generation(store.seedStory()))).resolves.toMatchObject({ status: "completed" });

    store.seedVersion(store.seedEpisode(story, 7), { status: "processing", kind: "scene" });
    await expectEpisodeError(service.generate(store.generation(store.seedStory())), "RUNNING_LIMIT");
  });

  it("holds the running limit under a burst: claims past it are undone uncharged", async () => {
    const { service, store, provider, credits, running } = setup();
    running.other = RATE_LIMITS.aiInFlight.limit - 1;
    provider.latencyMs = 20;
    const story = store.seedStory();

    const results = await Promise.allSettled([
      service.generate(store.generation(story, { episodeNumber: 1 })),
      service.generate(store.generation(story, { episodeNumber: 2 })),
    ]);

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

      await expectEpisodeError(service.generate(store.generation(store.seedStory())), code);

      expect(store.versions.size).toBe(0);
      expect(provider.requests).toHaveLength(0);
      expect(credits.deduct).not.toHaveBeenCalled();
    }
  });

  it("still replays a submitted change when the limits are used up", async () => {
    const { service, store, provider, credits, limiter, running } = setup();
    const story = store.seedStory();
    const input = store.generation(story);
    provider.respondWith(sampleEpisodeScript(3));
    const first = await service.generate(input);
    limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit).setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);
    running.other = RATE_LIMITS.aiInFlight.limit;

    await expect(service.generate({ ...input })).resolves.toMatchObject({ versionId: first.versionId, replayed: true });
    expect(credits.deduct).toHaveBeenCalledTimes(1);
  });

  it.each(["RUNNING_LIMIT", "ATTEMPT_LIMIT", "FAILURE_LIMIT"] as const)(
    "replays a twin submission claimed after this one's replay check instead of refusing it (%s)",
    async (code) => {
      const { service, store, provider, credits, limiter, running } = setup();
      const story = store.seedStory();
      const input = store.generation(story);
      // The twin (same requestId: another tab, a network retry) created the
      // episode and claimed right after this request's replay check, taking the
      // last slot or attempt.
      store.repo.findByRequest.mockResolvedValueOnce(null);
      const twin = store.seedVersion(store.seedEpisode(story, 3), { status: "processing", request_id: input.requestId });
      if (code === "RUNNING_LIMIT") running.other = RATE_LIMITS.aiInFlight.limit - 1;
      if (code === "ATTEMPT_LIMIT") limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit);
      if (code === "FAILURE_LIMIT") limiter.setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);

      await expect(service.generate(input)).resolves.toEqual({
        versionId: twin.id,
        episodeId: twin.episode_id,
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

  it("replays a twin edit that used the last free edit after this one's replay check", async () => {
    const { service, store, limiter } = setup();
    const { story, episode } = store.seedScripted();
    const input = store.edit(story);
    store.repo.findByRequest.mockResolvedValueOnce(null);
    const twin = store.seedVersion(episode, { status: "processing", kind: "edit", request_id: input.requestId });
    limiter.setUsed("episodeEdits", USER, RATE_LIMITS.episodeEdits.limit);

    await expect(service.saveEdit(input)).resolves.toEqual({
      versionId: twin.id,
      episodeId: episode.id,
      status: "processing",
      replayed: true,
    });

    expect(logger.warn).toHaveBeenCalledWith("ai_quota.refused", { userId: USER, reason: "EDIT_LIMIT" });
    expect(store.repo.claimVersion).not.toHaveBeenCalled();
  });

  it("ties a provider failure's log lines to the run and the user, and logs its diagnostics on the failed line", async () => {
    const { service, store, provider } = setup();
    const failure = (requestId: string) =>
      new AIError("UNAVAILABLE", "fake UNAVAILABLE", { details: { status: 529, type: "overloaded_error", requestId } });
    vi.spyOn(provider, "generateStructured").mockRejectedValueOnce(failure("req_first")).mockRejectedValueOnce(failure("req_retry"));

    await expectEpisodeError(service.generate(store.generation(store.seedStory())), "GENERATOR_BUSY");

    const [version] = [...store.versions.values()].filter((row) => row.status === "failed");
    const ids = { versionId: version.id, userId: USER };
    const diagnostics = { providerStatus: 529, providerErrorType: "overloaded_error" };
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.attempt_failed",
      expect.objectContaining({ ...ids, attempt: 1, code: "UNAVAILABLE", ...diagnostics, providerRequestId: "req_first" }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      "episodes.generation_failed",
      expect.objectContaining({ ...ids, attempts: 2, code: "UNAVAILABLE", ...diagnostics, providerRequestId: "req_retry" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "episodes.failed",
      expect.objectContaining({ ...ids, errorCode: "UNAVAILABLE", refunded: true, ...diagnostics, providerRequestId: "req_retry" }),
    );
  });

  it("uses the failure budget for a run that timed out, and stores what an invalid script cost", async () => {
    const { service, store, provider, limiter } = setup();
    provider.failWith("TIMEOUT");
    await expectEpisodeError(service.generate(store.generation(store.seedStory())), "GENERATION_FAILED");
    expect(limiter.used("aiFailures", USER)).toBe(1);

    provider.respondWith({}).respondWith({});
    await expectEpisodeError(service.generate(store.generation(store.seedStory())), "GENERATION_FAILED");
    expect(limiter.used("aiFailures", USER)).toBe(2);
    const failed = [...store.versions.values()].filter((row) => row.status === "failed");
    expect(failed.map((row) => [row.error_code, row.input_tokens, row.output_tokens])).toEqual([
      ["TIMEOUT", null, null],
      ["INVALID_OUTPUT", 2400, 1800],
    ]);
  });

  it("limits free edits per day: refused before claiming once used up, and a replay still replays", async () => {
    const { service, store, limiter } = setup();
    const { story } = store.seedScripted();
    limiter.limits.episodeEdits = 1;
    const input = store.edit(story, { scriptText: "First text." });

    const first = await service.saveEdit(input);
    expect(limiter.used("episodeEdits", USER)).toBe(1);

    // The same edit again replays (not refused, not counted).
    await expect(service.saveEdit({ ...input })).resolves.toMatchObject({ versionId: first.versionId, replayed: true });

    const error = await expectEpisodeError(
      service.saveEdit(store.edit(story, { scriptText: "Second text.", baseVersionId: first.versionId })),
      "EDIT_LIMIT",
    );
    expect(error.message).toBe(EPISODE_ERROR_MESSAGES.EDIT_LIMIT);
    expect(store.repo.claimVersion).toHaveBeenCalledTimes(1);
    expect(limiter.used("episodeEdits", USER)).toBe(1);
  });

  it("doesn't count an edit that changes nothing", async () => {
    const { service, store, limiter } = setup();
    const { story, version } = store.seedScripted();

    await expectEpisodeError(service.saveEdit(store.edit(story, { scriptText: version.script_text ?? "" })), "NO_CHANGES");

    expect(limiter.used("episodeEdits", USER)).toBe(0);
  });

  it("doesn't use the AI limits for edits", async () => {
    const { service, store, limiter, running } = setup();
    const { story } = store.seedScripted();
    limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit).setUsed("aiFailures", USER, RATE_LIMITS.aiFailures.limit);
    running.other = RATE_LIMITS.aiInFlight.limit;

    await expect(service.saveEdit(store.edit(story))).resolves.toMatchObject({ status: "completed" });
  });
});

describe("versions and snapshots", () => {
  it("numbers versions 1, 2, 3… across scripts, scenes and edits, skips failures, and never changes earlier snapshots", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    const rewrittenScene: Scene = { ...sampleScene(2), location: "Ferry deck" };
    const rewrite = sampleEpisodeScript(4);
    rewrite.title = "The Ledger Burns";
    provider
      .respondWith(sampleEpisodeScript(3))
      .failWith("REFUSED")
      .respondWith({ scene: rewrittenScene })
      .respondWith(rewrite);
    const snapshots = new Map<string, StoredVersion>();
    const keep = (id: string) => snapshots.set(id, clone(store.versions.get(id)!));

    const v1 = await service.generate(store.generation(story));
    keep(v1.versionId);
    await expectEpisodeError(service.generate(store.generation(story, { operation: "scene", target: 2 })), "GENERATION_FAILED");
    const v2 = await service.generate(store.generation(story, { operation: "scene", target: 2 }));
    keep(v2.versionId);
    const v3 = await service.saveEdit(store.edit(story, { scriptText: "My own cut." }));
    keep(v3.versionId);
    const v4 = await service.generate(store.generation(story));
    keep(v4.versionId);

    const ids = [v1, v2, v3, v4].map((outcome) => outcome.versionId);
    expect(ids.map((id) => store.versions.get(id)?.version_number)).toEqual([1, 2, 3, 4]);
    expect(ids.map((id) => store.versions.get(id)?.kind)).toEqual(["episode", "scene", "edit", "episode"]);
    expect(ids.map((id) => store.versions.get(id)?.base_version_id)).toEqual([null, ids[0], ids[1], ids[2]]);
    for (const [id, snapshot] of snapshots) expect(store.versions.get(id)).toEqual(snapshot);
    expect(store.currentOf(story.id)).toBe(ids[3]);

    const withScene = sampleEpisodeScript(3);
    withScene.scenes[1] = rewrittenScene;
    expect(store.versions.get(ids[0])?.content).toEqual(sampleEpisodeScript(3));
    expect(store.versions.get(ids[1])?.content).toEqual(withScene);
    expect(store.versions.get(ids[2])).toMatchObject({ content: withScene, script_text: "My own cut." });
    expect(store.versions.get(ids[3])?.content).toEqual(rewrite);
    // The rewrite was asked to replace the current (edited) version's package.
    expect(provider.requests.at(-1)?.prompt).toBe(
      buildEpisodeScriptPrompt({
        brief: toStoryBrief(story),
        bible: sampleStoryBible(),
        outline: sampleEpisodeOutline(10),
        number: 3,
        previous: withScene,
        direction: null,
      }),
    );
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST - SCENE_COST - EPISODE_COST);
    expect(credits.charged().map((charge) => charge.amount).sort((a, b) => a - b)).toEqual([3, 3, 10, 10]);
    expect(credits.refundedReferences()).toHaveLength(1);
  });

  it("builds on the version the user restored", async () => {
    const { service, provider, store } = setup();
    const { story, episode, version: v1 } = store.seedScripted();
    const altered = sampleEpisodeScript(3);
    altered.scenes[0].location = "Altered";
    store.seedVersion(episode, { kind: "scene", target: 1, content: altered });
    store.episodes.get(episode.id)!.current_version_id = v1.id;
    provider.respondWith({ scene: sampleScene(3) });

    const outcome = await service.generate(store.generation(story, { operation: "scene", target: 3 }));

    expect(store.versions.get(outcome.versionId)).toMatchObject({ base_version_id: v1.id, version_number: 3 });
    const content = store.versions.get(outcome.versionId)?.content as unknown as EpisodeScript;
    expect(content.scenes[0].location).toBe("Lighthouse stairwell");
  });
});

describe("refund failures and settleUnfinished", () => {
  it("records an unrefunded failure when the refund fails, and retries the refund later", async () => {
    const { service, provider, store, credits } = setup();
    const story = store.seedStory();
    provider.failWith("TIMEOUT");
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await expectEpisodeError(service.generate(store.generation(story)), "GENERATION_FAILED");

    const [row] = store.versions.values();
    expect(row).toMatchObject({ status: "failed", error_code: "TIMEOUT", credits_refunded: false });
    expect(loggedEvents("error")).toContain("episodes.refund_failed");
    expect(credits.balance(USER)).toBe(BALANCE - EPISODE_COST);

    await service.settleUnfinished(USER);

    expect(row.credits_refunded).toBe(true);
    expect(store.repo.markRefunded).toHaveBeenCalledWith(row.id);
    expect(credits.refund).toHaveBeenLastCalledWith({
      userId: USER,
      referenceId: `episode:${row.id}`,
      description: "Refund: episode script did not complete",
      metadata: { episode_version_id: row.id, reason: "TIMEOUT" },
    });
    expect(credits.balance(USER)).toBe(BALANCE);

    credits.refund.mockClear();
    await service.settleUnfinished(USER);
    expect(credits.refund).not.toHaveBeenCalled();
  });

  it("fails and refunds only this user's stale processing changes; completed ones are never refunded", async () => {
    const { service, store, credits, clock } = setup();
    const { story, episode } = store.seedScripted();
    const otherEpisode = store.seedEpisode(story, 4);
    const foreign = store.seedScripted({ user: OTHER_USER });
    const old = new Date(START - EPISODE_GENERATION_STALE_AFTER_MS - MINUTE).toISOString();
    const completed = store.versions.get(store.currentOf(story.id)!)!;
    const stale = store.seedVersion(episode, { status: "processing", updated_at: old, created_at: old });
    const fresh = store.seedVersion(otherEpisode, { status: "processing", updated_at: new Date(START - MINUTE).toISOString() });
    const foreignStale = store.seedVersion(foreign.episode, { status: "processing", updated_at: old, created_at: old });
    for (const row of [completed, stale, fresh]) credits.seedCharge(row.id);
    credits.seedCharge(foreignStale.id, OTHER_USER);

    await service.settleUnfinished(USER);

    expect(store.repo.findUnsettled).toHaveBeenCalledWith(USER, new Date(clock.time - EPISODE_GENERATION_STALE_AFTER_MS));
    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(fresh).toMatchObject({ status: "processing", credits_refunded: false });
    expect(completed).toMatchObject({ status: "completed", credits_refunded: false });
    expect(foreignStale).toMatchObject({ status: "processing", credits_refunded: false });
    expect(credits.refundedReferences()).toEqual([`episode:${stale.id}`]);
    expect(credits.balance(USER)).toBe(BALANCE - 2 * EPISODE_COST);
    expect(credits.balance(OTHER_USER)).toBe(BALANCE - EPISODE_COST);
    expect(store.currentOf(story.id)).toBe(completed.id);
  });

  it("marks a failed change refunded when there was no charge to refund (claimed long ago)", async () => {
    const { service, store, credits } = setup();
    const { episode } = store.seedScripted();
    const claimedLongAgo = new Date(START - EPISODE_GENERATION_STALE_AFTER_MS - MINUTE).toISOString();
    const row = store.seedVersion(episode, { status: "failed", error_code: "CREDITS_FAILED", created_at: claimedLongAgo });

    await service.settleUnfinished(USER);

    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(row.credits_refunded).toBe(true);
    expect(loggedEvents("error")).not.toContain("episodes.settle_refund_failed");
  });

  it("keeps a failed change unrefunded (and retryable) when the refund fails again", async () => {
    const { service, store, credits } = setup();
    const { episode } = store.seedScripted();
    const row = store.seedVersion(episode, { status: "failed", error_code: "TIMEOUT" });
    credits.seedCharge(row.id);
    credits.refund.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));

    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(false);
    expect(loggedEvents("error")).toContain("episodes.settle_refund_failed");

    await service.settleUnfinished(USER);
    expect(row.credits_refunded).toBe(true);
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("settles an interrupted change of the episode first, so it doesn't block the next one", async () => {
    const { service, provider, store, credits } = setup();
    const { story, episode } = store.seedScripted();
    const stale = store.seedVersion(episode, {
      status: "processing",
      kind: "scene",
      target: 1,
      credits_charged: SCENE_COST,
      updated_at: new Date(START - EPISODE_GENERATION_STALE_AFTER_MS - 1).toISOString(),
    });
    credits.seedCharge(stale.id, USER, SCENE_COST);
    provider.respondWith({ scene: sampleScene(2) });

    const outcome = await service.generate(store.generation(story, { operation: "scene", target: 2 }));

    expect(outcome.status).toBe("completed");
    expect(stale).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.refund.mock.invocationCallOrder[0]).toBeLessThan(credits.deduct.mock.invocationCallOrder[0]);
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);
  });

  it("settles an interrupted (uncharged) edit without crediting anything", async () => {
    const { service, provider, store, credits } = setup();
    const { story, episode } = store.seedScripted();
    const old = new Date(START - EPISODE_GENERATION_STALE_AFTER_MS - MINUTE).toISOString();
    const interrupted = store.seedVersion(episode, {
      status: "processing",
      kind: "edit",
      credits_charged: 0,
      provider: null,
      model: null,
      prompt_version: null,
      created_at: old,
      updated_at: old,
    });
    provider.respondWith({ scene: sampleScene(1) });

    const outcome = await service.generate(store.generation(story, { operation: "scene", target: 1 }));

    expect(outcome.status).toBe("completed");
    expect(interrupted).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE - SCENE_COST);
  });

  it("swallows a failed lookup (and generation still proceeds)", async () => {
    const { service, provider, store } = setup();
    const story = store.seedStory();
    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    await expect(service.settleUnfinished(USER)).resolves.toBeUndefined();
    expect(loggedEvents("error")).toContain("episodes.settle_lookup_failed");

    store.repo.findUnsettled.mockRejectedValueOnce(new Error("db down"));
    provider.respondWith(sampleEpisodeScript());
    await expect(service.generate(store.generation(story))).resolves.toMatchObject({ status: "completed" });
  });
});

describe("logging", () => {
  const TITLE_MARKER = "UNIQUE-TITLE-MARKER-9921";
  const PREMISE_MARKER = "UNIQUE-PREMISE-MARKER-4417";
  const DIRECTION_MARKER = "UNIQUE-DIRECTION-MARKER-1180";
  const OUTPUT_MARKER = "UNIQUE-OUTPUT-MARKER-5308";
  const STORED_MARKER = "UNIQUE-STORED-SCRIPT-MARKER-7731";
  const EDIT_MARKER = "UNIQUE-EDIT-TEXT-MARKER-2290";

  function serializeLogs(): string {
    const calls = [logger.info, logger.warn, logger.error].flatMap((fn) => vi.mocked(fn).mock.calls);
    return JSON.stringify(calls, (_key, value: unknown) =>
      value instanceof Error ? { name: value.name, message: value.message, cause: value.cause } : value,
    );
  }

  it("never logs the brief, the direction, the stored or generated script, or the user's edited text", async () => {
    const storyFields = { title: `Title ${TITLE_MARKER}`, premise: `A premise long enough ${PREMISE_MARKER}` };
    const storedScript = sampleEpisodeScript(3);
    storedScript.scenes[0].lines[1].text = `Stored ${STORED_MARKER}`;
    const scripted = (store: ReturnType<typeof setup>["store"]) => {
      const story = store.seedStory(withOutline(10), storyFields);
      const episode = store.seedEpisode(story);
      store.seedVersion(episode, { content: storedScript });
      return story;
    };
    const invalid = sampleEpisodeScript(3);
    invalid.scenes[0].location = OUTPUT_MARKER;
    invalid.scenes[1].number = 9;
    const tooLongScene = { ...longScene(2), summary: OUTPUT_MARKER };
    const direction = `Darker ${DIRECTION_MARKER}`;

    {
      const { service, store, provider } = setup();
      provider.respondWith(sampleEpisodeScript());
      await service.generate(store.generation(store.seedStory(withOutline(10), storyFields), { direction }));
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(invalid).respondWith(sampleEpisodeScript());
      await service.generate(store.generation(scripted(store), { direction }));
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(invalid).respondWith(invalid);
      await expectEpisodeError(service.generate(store.generation(scripted(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store, provider } = setup();
      const story = store.seedStory(withOutline(10), storyFields);
      store.seedVersion(store.seedEpisode(story), { content: nearLimitScript() });
      provider.respondWith({ scene: tooLongScene }).respondWith({ scene: tooLongScene });
      await expectEpisodeError(
        service.generate(store.generation(story, { operation: "scene", target: 2, direction })),
        "GENERATION_FAILED",
      );
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith({ scene: { ...sampleScene(1), summary: OUTPUT_MARKER } });
      await service.generate(store.generation(scripted(store), { operation: "scene", target: 1, direction }));
    }
    {
      const { service, store, provider } = setup();
      provider.crashWith(new Error("socket hang up"));
      await expectEpisodeError(service.generate(store.generation(scripted(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store, provider } = setup();
      provider.respondWith(sampleEpisodeScript());
      store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));
      await expectEpisodeError(service.generate(store.generation(scripted(store), { direction })), "GENERATION_FAILED");
    }
    {
      const { service, store } = setup({ balance: 0 });
      await expectEpisodeError(service.generate(store.generation(scripted(store), { direction })), "INSUFFICIENT_CREDITS");
    }
    {
      const { service, store } = setup();
      const story = scripted(store);
      await service.saveEdit(store.edit(story, { scriptText: `My cut ${EDIT_MARKER}` }));
      store.repo.markCompleted.mockRejectedValueOnce(new Error("statement timeout"));
      await expectEpisodeError(service.saveEdit(store.edit(story, { scriptText: `Again ${EDIT_MARKER}` })), "SAVE_FAILED");
    }

    const logs = serializeLogs();
    expect(vi.mocked(logger.info).mock.calls.length + vi.mocked(logger.warn).mock.calls.length).toBeGreaterThan(8);
    for (const marker of [TITLE_MARKER, PREMISE_MARKER, DIRECTION_MARKER, OUTPUT_MARKER, STORED_MARKER, EDIT_MARKER]) {
      expect(logs).not.toContain(marker);
    }
  });

  it("logs the completed operation's cost, model and usage", async () => {
    const { service, store, provider } = setup();
    const { story, episode } = store.seedScripted();
    provider.respondWith({ scene: sampleScene(1) });

    const { versionId } = await service.generate(store.generation(story, { operation: "scene", target: 1 }));

    expect(logger.info).toHaveBeenCalledWith("episodes.completed", {
      versionId,
      episodeId: episode.id,
      storyId: story.id,
      userId: USER,
      operation: "scene",
      provider: "fake",
      model: "fake-model-1",
      credits: SCENE_COST,
      inputTokens: 1200,
      outputTokens: 900,
      latencyMs: 0,
    });
  });
});

describe("costs", () => {
  it.each([
    ["episode", 10],
    ["scene", 3],
    ["dialogue", 3],
  ] as const)("a %s change costs %i credits", (operation, cost) => {
    expect(episodeOperationCost(operation)).toBe(cost);
  });
});

describe("time budget", () => {
  it("the episode page (whose actions run script changes) allows a whole run, and ends before runs count as stale", () => {
    const page = readFileSync("app/(app)/dashboard/stories/[id]/episodes/[number]/page.tsx", "utf8");
    const maxDurationMs = Number(/export const maxDuration = (\d+);/.exec(page)?.[1]) * 1000;
    expect(maxDurationMs).toBeGreaterThan(0);
    for (const name of ["generateEpisodeScript", "regenerateEpisodeScene", "regenerateEpisodeDialogue"] as const) {
      // Each attempt's timeout is capped at what's left of the deadline; 30 s covers saving and settling.
      expect(AI_OPERATIONS[name].deadlineMs + 30_000).toBeLessThanOrEqual(maxDurationMs);
    }
    expect(maxDurationMs).toBeLessThan(EPISODE_GENERATION_STALE_AFTER_MS);
  });
});
