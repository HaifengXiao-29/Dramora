import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import type { AIErrorCode } from "@/lib/ai/errors";
import { AI_OPERATIONS } from "@/lib/ai/operations";
import { repositoryError } from "@/lib/ai/paid-operation";
import {
  VISUAL_BIBLE_LOCATIONS_SYSTEM_PROMPT,
  VISUAL_BIBLE_SYSTEM_PROMPT,
  buildCastLooksPrompt,
  buildCharacterLookPrompt,
} from "@/lib/ai/prompts/visual-bible";
import type { StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { lookNameKey, toVisualBibleResult, type CastLooksAnswer } from "@/lib/ai/schemas/visual-bible";
import { CREDIT_COSTS, MEDIA_CREDIT_COSTS, VISUAL_BIBLE_CREDIT_COSTS } from "@/lib/config/credits";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { VISUAL_BIBLE_LOCATION_LIMITS, VISUAL_BIBLE_STALE_AFTER_MS } from "@/lib/config/visual-bible";
import { CreditError } from "@/lib/credits/errors";
import type { deductCredits, refundCredits } from "@/lib/credits/service";
import type { CreditOperationResult } from "@/lib/credits/types";
import type { EpisodeVersionLink } from "@/lib/episodes/ancestor";
import type { EpisodeRecord } from "@/lib/episodes/repository";
import { logger } from "@/lib/logger";
import type { StoryRecord } from "@/lib/stories/repository";
import type { SavedLook } from "@/lib/visual-bible/digest";
import { VISUAL_BIBLE_ERROR_MESSAGES, VisualBibleError, type VisualBibleErrorCode } from "@/lib/visual-bible/errors";
import type { LocationSceneRow } from "@/lib/visual-bible/locations";
import { latestLookWords, type LookRunQueries, type LookRunRecord } from "@/lib/visual-bible/look-words";
import {
  VISUAL_BIBLE_BUSY,
  type LocationRepository,
  type LocationRow,
  type NewVisualBibleRun,
  type VisualBibleRepository,
  type VisualBibleRunRow,
} from "@/lib/visual-bible/repository";
import {
  createVisualBibleService,
  type DraftLooksRequest,
  type ExtractLocationsRequest,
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

type StoredLocation = LocationRow & { name_key: string; extracted_by_run_id: string | null };

type StoredScene = {
  user_id: string;
  story_id: string;
  episode_id: string;
  episode_version_id: string;
  scene_number: number;
  source_location: string;
  source_time_of_day: string;
  location_id: string | null;
  assigned_by: "ai" | "user" | "carried";
  run_id: string | null;
};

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

  // ---------------------------------------------------------------- locations (phase 2)

  const locationRows = new Map<string, StoredLocation>();
  const sceneRows = new Map<string, StoredScene>();
  /** Locations with media jobs (reference images, R-15 phase 3): media_jobs_location_owner_fk keeps them. */
  const usedLocations = new Set<string>();
  const sceneKey = (versionId: string, sceneNumber: number) => `${versionId}:${sceneNumber}`;
  const nameKey = (name: string) => name.replace(/^ +| +$/g, "").toLowerCase();
  const locationView = (row: StoredLocation): LocationRow => ({
    id: row.id,
    user_id: row.user_id,
    story_id: row.story_id,
    name: row.name,
    description: row.description,
    day_notes: row.day_notes,
    night_notes: row.night_notes,
    origin: row.origin,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
  const sceneView = (row: StoredScene): LocationSceneRow => ({
    episodeVersionId: row.episode_version_id,
    sceneNumber: row.scene_number,
    sourceLocation: row.source_location,
    sourceTimeOfDay: row.source_time_of_day,
    locationId: row.location_id,
    assignedBy: row.assigned_by,
  });
  const dbError = (operation: string, code: string, hint: string) => repositoryError(`location repository ${operation} failed: ${code} ${hint}`, code);

  /** media_location_scenes_guard on insert, and the location foreign key. */
  function checkScene(operation: string, row: StoredScene): "location_missing" | null {
    const version = episodeVersions.get(row.episode_version_id);
    const episode = episodes.get(row.episode_id);
    if (
      !version ||
      !episode ||
      version.episodeId !== row.episode_id ||
      version.status !== "completed" ||
      version.kind === "edit" ||
      version.userId !== row.user_id ||
      episode.user_id !== row.user_id ||
      episode.story_id !== row.story_id
    ) {
      throw dbError(operation, "P0001", "media_location_scene_version");
    }
    const list = (version.content as { scenes?: { number: number; location: string; timeOfDay: string }[] }).scenes ?? [];
    if (!list.some((scene) => scene.number === row.scene_number)) throw dbError(operation, "P0001", "media_location_scene_scene");
    if (!list.some((scene) => scene.number === row.scene_number && scene.location === row.source_location && scene.timeOfDay === row.source_time_of_day)) {
      throw dbError(operation, "P0001", "media_location_scene_snapshot");
    }
    if (row.location_id === null && row.assigned_by !== "user") throw dbError(operation, "P0001", "media_location_scene_no_location");
    if (row.location_id !== null && locationRows.get(row.location_id)?.story_id !== row.story_id) return "location_missing";
    return null;
  }

  function addLocation(input: { userId: string; storyId: string; name: string; description: string; dayNotes: string; nightNotes: string; origin: "user" | "extracted"; runId: string | null }) {
    const row: StoredLocation = {
      id: randomUUID(),
      user_id: input.userId,
      story_id: input.storyId,
      name: input.name,
      name_key: nameKey(input.name),
      description: input.description,
      day_notes: input.dayNotes,
      night_notes: input.nightNotes,
      origin: input.origin,
      extracted_by_run_id: input.runId,
      revision: 1,
      created_at: stamp(),
      updated_at: stamp(),
    };
    locationRows.set(row.id, row);
    return row;
  }

  const storyLocations = (storyId: string) => [...locationRows.values()].filter((row) => row.story_id === storyId);

  const locations = {
    listLocations: vi.fn<LocationRepository["listLocations"]>(async (userId, storyId) =>
      storyLocations(storyId)
        .filter((row) => row.user_id === userId)
        .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1))
        .slice(0, VISUAL_BIBLE_LOCATION_LIMITS.perStory)
        .map(locationView),
    ),
    findLocation: vi.fn<LocationRepository["findLocation"]>(async (userId, id) => {
      const row = locationRows.get(id);
      return row && row.user_id === userId ? locationView(row) : null;
    }),
    listSceneRows: vi.fn<LocationRepository["listSceneRows"]>(async (userId, versionIds) => {
      expect(versionIds.length).toBeLessThanOrEqual(80);
      return [...sceneRows.values()].filter((row) => row.user_id === userId && versionIds.includes(row.episode_version_id)).map(sceneView);
    }),
    insertLocation: vi.fn<LocationRepository["insertLocation"]>(async (input) => {
      const story = stories.get(input.storyId);
      if (!story || story.user_id !== input.userId) return "story_missing";
      const others = storyLocations(input.storyId);
      if (others.length >= VISUAL_BIBLE_LOCATION_LIMITS.perStory) return "limit";
      if (others.some((row) => row.name_key === nameKey(input.name))) return "name_taken";
      return locationView(addLocation({ ...input, origin: "user", runId: null }));
    }),
    updateLocation: vi.fn<LocationRepository["updateLocation"]>(async (input) => {
      const row = locationRows.get(input.id);
      if (!row || row.user_id !== input.userId || row.revision !== input.shownRevision) return null;
      if (storyLocations(row.story_id).some((other) => other.id !== row.id && other.name_key === nameKey(input.name))) return "name_taken";
      const changed =
        row.name !== input.name || row.description !== input.description || row.day_notes !== input.dayNotes || row.night_notes !== input.nightNotes;
      Object.assign(row, {
        name: input.name,
        name_key: nameKey(input.name),
        description: input.description,
        day_notes: input.dayNotes,
        night_notes: input.nightNotes,
        revision: changed ? row.revision + 1 : row.revision,
        updated_at: stamp(),
      });
      return locationView(row);
    }),
    locationInUse: vi.fn<LocationRepository["locationInUse"]>(async (userId, id) => {
      const row = locationRows.get(id);
      return Boolean(row && row.user_id === userId && usedLocations.has(id));
    }),
    deleteLocation: vi.fn<LocationRepository["deleteLocation"]>(async (userId, id, shownRevision) => {
      const row = locationRows.get(id);
      if (!row || row.user_id !== userId || row.revision !== shownRevision) return false;
      if (usedLocations.has(id)) return "in_use";
      locationRows.delete(id);
      // ON DELETE CASCADE: its mappings in every version.
      for (const [key, scene] of sceneRows) if (scene.location_id === id) sceneRows.delete(key);
      return true;
    }),
    mergeLocations: vi.fn<LocationRepository["mergeLocations"]>(async (input) => {
      const source = locationRows.get(input.sourceId);
      const target = locationRows.get(input.targetId);
      if (!source || source.user_id !== input.userId || !target || target.user_id !== input.userId) return "not_found";
      if (source.story_id !== target.story_id) return "not_found";
      if (source.revision !== input.sourceRevision) return "changed";
      if (usedLocations.has(source.id)) return "in_use";
      let movedScenes = 0;
      for (const scene of sceneRows.values()) {
        if (scene.location_id === source.id) {
          scene.location_id = target.id;
          movedScenes += 1;
        }
      }
      locationRows.delete(source.id);
      return { movedScenes };
    }),
    setSceneLocation: vi.fn<LocationRepository["setSceneLocation"]>(async (input) => {
      const row: StoredScene = {
        user_id: input.userId,
        story_id: input.storyId,
        episode_id: input.episodeId,
        episode_version_id: input.episodeVersionId,
        scene_number: input.sceneNumber,
        source_location: input.sourceLocation,
        source_time_of_day: input.sourceTimeOfDay,
        location_id: input.locationId,
        assigned_by: "user",
        run_id: null,
      };
      if (checkScene("setSceneLocation", row) === "location_missing") return "location_missing";
      const existing = sceneRows.get(sceneKey(row.episode_version_id, row.scene_number));
      if (existing) Object.assign(existing, { location_id: row.location_id, assigned_by: "user", run_id: null });
      else sceneRows.set(sceneKey(row.episode_version_id, row.scene_number), row);
      return "saved";
    }),
    insertCarriedScenes: vi.fn<LocationRepository["insertCarriedScenes"]>(async (input) => {
      const rows: StoredScene[] = input.rows.map((row) => ({
        user_id: input.userId,
        story_id: input.storyId,
        episode_id: row.episodeId,
        episode_version_id: row.episodeVersionId,
        scene_number: row.sceneNumber,
        source_location: row.sourceLocation,
        source_time_of_day: row.sourceTimeOfDay,
        location_id: row.locationId,
        assigned_by: "carried",
        run_id: null,
      }));
      // One statement: any refused row refuses them all.
      for (const row of rows) {
        if (checkScene("insertCarriedScenes", row) === "location_missing") throw dbError("insertCarriedScenes", "23503", "media_location_scenes_location_fk");
      }
      let inserted = 0;
      for (const row of rows) {
        const key = sceneKey(row.episode_version_id, row.scene_number);
        if (sceneRows.has(key)) continue;
        sceneRows.set(key, row);
        inserted += 1;
      }
      return inserted;
    }),
    applyExtraction: vi.fn<LocationRepository["applyExtraction"]>(async (input) => {
      const run = runs.get(input.runId);
      if (!run || run.user_id !== input.userId || run.kind !== "locations") throw dbError("applyExtraction", "P0001", "media_location_apply_run");
      if (run.status === "completed") return { replayed: true, result: clone(run.result) };
      if (run.status !== "processing") return "settled";
      const pinned = new Map(run.episode_versions.map((pin) => [pin.episodeVersionId, pin.episodeId]));
      const seen = new Set<string>();
      for (const scene of input.scenes) {
        const key = sceneKey(scene.episodeVersionId, scene.sceneNumber);
        if (!pinned.has(scene.episodeVersionId) || seen.has(key)) throw dbError("applyExtraction", "P0001", "media_location_apply_input");
        seen.add(key);
      }
      if (input.unplacedScenes > 240 - input.scenes.length) throw dbError("applyExtraction", "P0001", "media_location_apply_input");
      // All or nothing, like the transaction.
      const snapshot = { locations: new Map(locationRows), scenes: new Map([...sceneRows].map(([key, row]) => [key, { ...row }])) };
      try {
        const ids: string[] = [];
        const created: { id: string; name: string }[] = [];
        for (const entry of input.newLocations) {
          const same = storyLocations(run.story_id).find((row) => row.name_key === nameKey(entry.name));
          if (same) {
            ids.push(same.id);
            continue;
          }
          if (storyLocations(run.story_id).length >= VISUAL_BIBLE_LOCATION_LIMITS.perStory) throw dbError("applyExtraction", "P0001", "media_location_limit");
          const row = addLocation({ userId: input.userId, storyId: run.story_id, ...entry, origin: "extracted", runId: run.id });
          ids.push(row.id);
          created.push({ id: row.id, name: row.name });
        }
        let inserted = 0;
        let kept = 0;
        let dropped = 0;
        for (const scene of input.scenes) {
          const target = "locationId" in scene ? scene.locationId : ids[scene.newLocationIndex];
          if (!locationRows.has(target)) {
            dropped += 1;
            continue;
          }
          const version = episodeVersions.get(scene.episodeVersionId)!;
          const source = (version.content as { scenes: { number: number; location: string; timeOfDay: string }[] }).scenes.find(
            (entry) => entry.number === scene.sceneNumber,
          )!;
          const row: StoredScene = {
            user_id: input.userId,
            story_id: run.story_id,
            episode_id: pinned.get(scene.episodeVersionId)!,
            episode_version_id: scene.episodeVersionId,
            scene_number: scene.sceneNumber,
            source_location: source.location,
            source_time_of_day: source.timeOfDay,
            location_id: target,
            assigned_by: "ai",
            run_id: run.id,
          };
          checkScene("applyExtraction", row);
          const key = sceneKey(row.episode_version_id, row.scene_number);
          if (sceneRows.has(key)) kept += 1;
          else {
            sceneRows.set(key, row);
            inserted += 1;
          }
        }
        const result = { newLocations: created, mappedScenes: inserted, unplacedScenes: input.unplacedScenes + dropped, keptScenes: kept };
        Object.assign(run, {
          status: "completed",
          result: clone(result),
          error_code: null,
          model: input.model,
          input_tokens: input.inputTokens,
          output_tokens: input.outputTokens,
          latency_ms: input.latencyMs,
          updated_at: stamp(),
          completed_at: stamp(),
        });
        return { replayed: false, result };
      } catch (error) {
        locationRows.clear();
        for (const [key, row] of snapshot.locations) locationRows.set(key, row);
        sceneRows.clear();
        for (const [key, row] of snapshot.scenes) sceneRows.set(key, row);
        throw error;
      }
    }),
  } satisfies LocationRepository;

  /** The look rule's queries (lib/visual-bible/look-words.ts) over the stored runs, as the repository makes them. */
  const lookRuns = vi.fn((userId: string, storyId: string): LookRunQueries => {
    const record = (row: StoredRun): LookRunRecord => ({
      id: row.id,
      user_id: row.user_id,
      story_id: row.story_id,
      kind: row.kind,
      target_name_key: row.target_name_key,
      story_version_id: row.story_version_id,
      status: row.status,
      result: clone(row.result),
      error_code: row.error_code,
      credits_charged: row.credits_charged,
      credits_refunded: row.credits_refunded,
      created_at: row.created_at,
      updated_at: row.updated_at,
      completed_at: row.completed_at,
    });
    const own = () => [...runs.values()].filter((row) => row.user_id === userId && row.story_id === storyId);
    const newest = (at: (row: StoredRun) => string) => (a: StoredRun, b: StoredRun) =>
      at(a) === at(b) ? (a.id < b.id ? 1 : -1) : at(a) < at(b) ? 1 : -1;
    const completed = (row: StoredRun) => row.completed_at ?? "";
    return {
      recent: async (limit) => own().sort(newest((row) => row.created_at)).slice(0, limit).map(record),
      latestCompletedCast: async () => {
        const [row] = own().filter((run) => run.kind === "cast_looks" && run.status === "completed").sort(newest(completed));
        return row ? record(row) : null;
      },
      latestRedraftAfter: async (key, after) => {
        const [row] = own()
          .filter((run) => run.kind === "character_look" && run.status === "completed" && run.target_name_key === key && completed(run) > after)
          .sort(newest(completed));
        return row ? record(row) : null;
      },
    };
  });

  /** A saved location of the story (as the user or an extraction made it). */
  function seedLocation(story: StoryRecord, fields: Partial<Pick<StoredLocation, "name" | "description" | "day_notes" | "night_notes">> = {}) {
    return addLocation({
      userId: story.user_id,
      storyId: story.id,
      name: fields.name ?? `Place ${locationRows.size + 1}`,
      description: fields.description ?? "A quiet room.",
      dayNotes: fields.day_notes ?? "",
      nightNotes: fields.night_notes ?? "",
      origin: "user",
      runId: null,
    });
  }

  /** A stored mapping of a scene (checked like the table's guard). */
  function seedScene(
    story: StoryRecord,
    episodeId: string,
    versionId: string,
    sceneNumber: number,
    locationId: string | null,
    assignedBy: StoredScene["assigned_by"] = "user",
  ) {
    const version = episodeVersions.get(versionId)!;
    const scene = (version.content as EpisodeScript).scenes.find((entry) => entry.number === sceneNumber)!;
    const row: StoredScene = {
      user_id: story.user_id,
      story_id: story.id,
      episode_id: episodeId,
      episode_version_id: versionId,
      scene_number: sceneNumber,
      source_location: scene.location,
      source_time_of_day: scene.timeOfDay,
      location_id: locationId,
      assigned_by: assignedBy,
      run_id: null,
    };
    expect(checkScene("seed", row)).toBeNull();
    sceneRows.set(sceneKey(versionId, sceneNumber), row);
    return row;
  }

  /** A newer completed version of an episode becomes current. */
  function addEpisodeVersion(episode: EpisodeRecord, kind: EpisodeVersionLink["kind"], script: unknown) {
    const id = randomUUID();
    episodeVersions.set(id, {
      id,
      kind,
      baseVersionId: kind === "edit" ? episode.current_version_id : null,
      status: "completed",
      content: clone(script),
      episodeId: episode.id,
      userId: episode.user_id,
    });
    episodes.get(episode.id)!.current_version_id = id;
    return id;
  }

  return {
    repo,
    storyReads,
    episodeReads,
    stories,
    runs,
    seedStory,
    advanceStory,
    seedEpisode,
    seedRun,
    locations,
    locationRows,
    sceneRows,
    usedLocations,
    lookRuns,
    seedLocation,
    seedScene,
    addEpisodeVersion,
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
    locations: store.locations,
    lookRuns: store.lookRuns,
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
    locations: true,
    lookRuns: true,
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

// ------------------------------------------------------------- V-4 (decision S-9)

describe("a redraft of a character the current story makes a minor (V-4)", () => {
  /** A completed whole-cast draft of the story's current version that skipped `skipped` (cast numbers). */
  function completedCastDraft(store: ReturnType<typeof setup>["store"], story: StoryRecord, skipped: number[], fields: Partial<StoredRun> = {}) {
    return store.seedRun(story, {
      status: "completed",
      result: toVisualBibleResult(answer(3, skipped), SAMPLE_CAST) as unknown as Json,
      completed_at: new Date(START).toISOString(),
      ...fields,
    });
  }

  it("is refused before anything is claimed or charged when the latest word on them, read on this story version, is a skip", async () => {
    const context = setup();
    const story = context.store.seedStory();
    completedCastDraft(context.store, story, [2]);

    await expectVisualBibleError(context.service.generate(lookRequest(story, "Elias Venn")), "CHARACTER_SKIPPED_MINOR");

    expect(context.provider.requests).toHaveLength(0);
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.limiter.used("aiAttempts", USER)).toBe(0);
    expect([...context.store.runs.values()].filter((run) => run.status === "processing")).toHaveLength(0);
    expect(context.store.lookRuns).toHaveBeenCalledWith(USER, story.id);
    expect(VISUAL_BIBLE_ERROR_MESSAGES.CHARACTER_SKIPPED_MINOR).toMatch(/minor/);
  });

  it("matches the character by the bible name's key, whatever the request's spelling", async () => {
    const context = setup();
    const story = context.store.seedStory();
    completedCastDraft(context.store, story, [2]);

    await expectVisualBibleError(context.service.generate(lookRequest(story, "  elias VENN ")), "CHARACTER_SKIPPED_MINOR");
  });

  it("doesn't refuse a skip read on an earlier story version (the story may have changed since)", async () => {
    const context = setup();
    const story = context.store.seedStory();
    completedCastDraft(context.store, story, [2]);
    context.store.advanceStory(story);
    context.provider.respondWith(answer(1));

    await expect(context.service.generate(lookRequest(story, "Elias Venn"))).resolves.toMatchObject({ status: "completed" });
  });

  it("doesn't refuse once a redraft completed after the skip (the latest word is that look)", async () => {
    const context = setup();
    const story = context.store.seedStory();
    completedCastDraft(context.store, story, [2]);
    context.store.seedRun(story, {
      kind: "character_look",
      target_name_key: "elias venn",
      status: "completed",
      result: toVisualBibleResult(answer(1), [{ ...SAMPLE_CAST[1], number: 1 }]) as unknown as Json,
      completed_at: new Date(START + MINUTE).toISOString(),
      created_at: new Date(START + MINUTE).toISOString(),
    });
    context.clock.time = START + 2 * MINUTE;
    context.provider.respondWith(answer(1));

    await expect(context.service.generate(lookRequest(story, "Elias Venn"))).resolves.toMatchObject({ status: "completed" });
  });

  it("refuses again when a later whole-cast draft skipped them after that redraft", async () => {
    const context = setup();
    const story = context.store.seedStory();
    context.store.seedRun(story, {
      kind: "character_look",
      target_name_key: "elias venn",
      status: "completed",
      result: toVisualBibleResult(answer(1), [{ ...SAMPLE_CAST[1], number: 1 }]) as unknown as Json,
      completed_at: new Date(START).toISOString(),
    });
    completedCastDraft(context.store, story, [2], {
      created_at: new Date(START + MINUTE).toISOString(),
      completed_at: new Date(START + MINUTE).toISOString(),
    });

    await expectVisualBibleError(context.service.generate(lookRequest(story, "Elias Venn")), "CHARACTER_SKIPPED_MINOR");
  });

  it("never refuses a whole-cast draft or another character (the model decides who is a minor)", async () => {
    const context = setup();
    const story = context.store.seedStory();
    completedCastDraft(context.store, story, [2]);
    context.clock.time = START + MINUTE;
    context.provider.respondWith(answer(1)).respondWith(answer(3, [2]));

    await expect(context.service.generate(lookRequest(story, "Mara Quinn"))).resolves.toMatchObject({ status: "completed" });
    await expect(context.service.generate(castRequest(story))).resolves.toMatchObject({ status: "completed", skippedCount: 1 });
  });

  it("answers a replay of a redraft before the check (never refused)", async () => {
    const context = setup();
    const story = context.store.seedStory();
    const earlier = context.store.seedRun(story, { kind: "character_look", target_name_key: "elias venn", status: "failed", error_code: "TIMEOUT" });
    completedCastDraft(context.store, story, [2]);

    await expect(context.service.generate(lookRequest(story, "Elias Venn", { requestId: earlier.request_id }))).resolves.toMatchObject({
      runId: earlier.id,
      replayed: true,
    });
  });
});

describe("the minors backstop (lib/visual-bible/minors.ts)", () => {
  /** The sample story with Juno Park (cast number 3) made seventeen by the bible. */
  function minorJuno(): StoryContent {
    const content = withOutline(3);
    const characters = content.bible.characters.map((character) =>
      character.name === "Juno Park" ? { ...character, personality: "Seventeen, cheerful, nosy, fiercely loyal." } : character,
    );
    return { ...content, bible: { ...content.bible, characters } };
  }

  const youngLook = (number: number) => ({
    number,
    appearance: "十八九岁的年轻女性，身形纤细，圆脸，大眼睛。",
    wardrobe: "蓝白色校服外套，白色运动鞋。",
    consistentTraits: "蓝色双肩书包。",
  });

  it("refuses a redraft of a character the bible makes a minor before anything is claimed or charged", async () => {
    const context = setup();
    const story = context.store.seedStory(minorJuno());

    await expectVisualBibleError(context.service.generate(lookRequest(story, "Juno Park")), "CHARACTER_SKIPPED_MINOR");

    expect(context.provider.requests).toHaveLength(0);
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.store.runs.size).toBe(0);
    expect(vi.mocked(logger.info).mock.calls).toContainEqual(["visual_bible.redraft_refused_minor", { userId: USER, storyId: story.id, reason: "stated_age" }]);
  });

  it("skips a character the bible makes a minor even when the model drafted a look for them", async () => {
    const context = setup();
    const story = context.store.seedStory(minorJuno());
    context.provider.respondWith(answer(3));

    const outcome = await context.service.generate(castRequest(story));

    expect(outcome).toMatchObject({ status: "completed", skippedCount: 1 });
    const result = context.store.runs.get(outcome.runId)!.result as { characters: { name: string }[]; skipped: { name: string }[] };
    expect(result.characters.map((character) => character.name)).toEqual(["Mara Quinn", "Elias Venn"]);
    expect(result.skipped.map((character) => character.name)).toEqual(["Juno Park"]);
    expect(context.credits.balance(USER)).toBe(BALANCE - CAST_COST);
    expect(vi.mocked(logger.warn).mock.calls).toContainEqual(["visual_bible.minor_guard", { runId: outcome.runId, kind: "cast_looks", forced: 1, dropped: 0 }]);
  });

  it("drops a look that reads as a minor redrawn as an adult, without recording a skip", async () => {
    const context = setup();
    const story = context.store.seedStory();
    const drafted = answer(3);
    context.provider.respondWith({ ...drafted, characters: drafted.characters.map((look) => (look.number === 3 ? youngLook(3) : look)) });

    const outcome = await context.service.generate(castRequest(story));

    expect(outcome).toMatchObject({ status: "completed", skippedCount: 0 });
    const result = context.store.runs.get(outcome.runId)!.result as { characters: { name: string }[]; skipped: unknown[] };
    expect(result.characters.map((character) => character.name)).toEqual(["Mara Quinn", "Elias Venn"]);
    expect(result.skipped).toEqual([]);
    expect(vi.mocked(logger.warn).mock.calls).toContainEqual(["visual_bible.minor_guard", { runId: outcome.runId, kind: "cast_looks", forced: 0, dropped: 1 }]);
  });

  it("settles a redraft whose only look is dropped as REFUSED, refunded", async () => {
    const context = setup();
    const story = context.store.seedStory();
    context.provider.respondWith({ characters: [youngLook(1)], skipped: [] });

    await expectVisualBibleError(context.service.generate(lookRequest(story, "Juno Park")), "REFUSED");

    const [run] = context.store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "REFUSED", credits_refunded: true });
    expect(context.credits.balance(USER)).toBe(BALANCE);
  });

  it("never shows a stored look that reads as a minor, and skips what the bible makes a minor whatever the runs say", () => {
    const castRun = (result: unknown, completedAt: string): LookRunRecord => ({
      id: randomUUID(),
      user_id: USER,
      story_id: randomUUID(),
      kind: "cast_looks",
      target_name_key: null,
      story_version_id: "v-current",
      status: "completed",
      result,
      error_code: null,
      credits_charged: CAST_COST,
      credits_refunded: false,
      created_at: completedAt,
      updated_at: completedAt,
      completed_at: completedAt,
    });
    const drafted = answer(3);
    const older = castRun(toVisualBibleResult(answer(3), SAMPLE_CAST), new Date(START).toISOString());
    const newer = castRun(
      toVisualBibleResult({ ...drafted, characters: drafted.characters.map((look) => (look.number === 2 ? youngLook(2) : look)) }, SAMPLE_CAST),
      new Date(START + MINUTE).toISOString(),
    );

    const words = latestLookWords([older, newer], "v-current", { userId: USER }, new Map([["mara quinn", "Mara Quinn"]]));

    // Elias's newest look reads as a minor: hidden, and the older look isn't brought back.
    expect(Object.keys(words.drafts)).toEqual(["juno park"]);
    expect(words.skipped["mara quinn"]).toEqual({
      nameKey: "mara quinn",
      name: "Mara Quinn",
      runId: newer.id,
      storyVersionId: "v-current",
      fromCurrentStoryVersion: true,
    });
    expect(Object.hasOwn(words.skipped, "elias venn")).toBe(false);
    expect(loggedEvents("warn")).toContain("visual_bible.stored_draft_hidden");
  });
});

// ------------------------------------------------------------- locations (phase 2)

const LOCATIONS_COST = VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS;

type DraftedLocation = { existing?: number; name?: string; description?: string; dayNotes?: string; nightNotes?: string; groups: number[] };

/** An extraction answer: each entry new (existing 0) unless it names a saved location's number. */
function extraction(locations: DraftedLocation[], unplaced: number[] = []) {
  return {
    locations: locations.map((entry) => ({
      existing: entry.existing ?? 0,
      name: entry.name ?? (entry.existing ? "" : `Place ${entry.groups.join("-")}`),
      description: entry.description ?? (entry.existing ? "" : "A narrow stone stairwell, salt-stained walls, iron rail."),
      dayNotes: entry.dayNotes ?? "",
      nightNotes: entry.nightNotes ?? "",
      groups: entry.groups,
    })),
    unplaced,
  };
}

/** A script whose scenes have these location texts (scene n at index n − 1) and times of day. */
function scriptWith(places: { location: string; timeOfDay?: string }[]): EpisodeScript {
  const script = sampleEpisodeScript(places.length);
  places.forEach((place, index) => {
    script.scenes[index].location = place.location;
    script.scenes[index].timeOfDay = (place.timeOfDay ?? "day") as EpisodeScript["scenes"][number]["timeOfDay"];
  });
  return script;
}

const extractRequest = (story: StoryRecord, overrides: Partial<ExtractLocationsRequest> = {}): ExtractLocationsRequest => ({
  userId: story.user_id,
  storyId: story.id,
  requestId: randomUUID(),
  baseStoryVersionId: story.current_version_id!,
  ...overrides,
});

/** A story with `count` episodes, each with one generated script (scenes 1/3 "Lighthouse stairwell" at night, 2 "Town archive" by day). */
function storyWithScripts(store: ReturnType<typeof setup>["store"], count = 2) {
  const story = store.seedStory(withOutline(3));
  const episodes = Array.from({ length: count }, (_, index) => store.seedEpisode(story, index + 1, [{ kind: "episode" }]));
  return { story, episodes };
}

const mappingsOf = (store: ReturnType<typeof setup>["store"]) => [...store.sceneRows.values()];

describe("extract locations", () => {
  it("charges once, generates, adds the new locations and maps every unmapped scene in one apply (S-5, S-6)", async () => {
    const { service, store, credits, provider } = setup();
    const { story, episodes } = storyWithScripts(store);
    // Groups by first appearance: 1 = Lighthouse stairwell (E1S1, E1S3, E2S1, E2S3), 2 = Town archive (E1S2, E2S2).
    provider.respondWith(
      extraction([
        { name: "Lighthouse stairwell", nightNotes: "Only the lamp at the top.", groups: [1] },
        { name: "Town archive", dayNotes: "Dust in the window light.", groups: [2] },
      ]),
    );

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome).toEqual({
      runId: expect.any(String),
      storyId: story.id,
      status: "completed",
      replayed: false,
      summary: { newLocations: 2, mappedScenes: 6, unplacedScenes: 0, keptScenes: 0 },
    });
    const run = store.runs.get(outcome.runId)!;
    expect(run).toMatchObject({
      kind: "locations",
      status: "completed",
      target_name_key: null,
      direction: null,
      story_version_id: story.current_version_id,
      credits_charged: LOCATIONS_COST,
      prompt_version: AI_OPERATIONS.extractLocations.promptVersion,
      schema_version: AI_OPERATIONS.extractLocations.schemaVersion,
      input_tokens: 1200,
      output_tokens: 900,
    });
    expect(run.episode_versions).toEqual([
      { episodeNumber: 1, episodeId: episodes[0].episode.id, episodeVersionId: episodes[0].ids[0] },
      { episodeNumber: 2, episodeId: episodes[1].episode.id, episodeVersionId: episodes[1].ids[0] },
    ]);
    const saved = [...store.locationRows.values()];
    expect(saved.map((row) => [row.name, row.origin, row.extracted_by_run_id])).toEqual([
      ["Lighthouse stairwell", "extracted", run.id],
      ["Town archive", "extracted", run.id],
    ]);
    expect(saved[0].night_notes).toBe("Only the lamp at the top.");
    const stairwell = saved[0].id;
    expect(
      mappingsOf(store)
        .map((row) => `${row.episode_version_id === episodes[0].ids[0] ? "E1" : "E2"}S${row.scene_number}:${row.location_id === stairwell ? "stairwell" : "archive"}:${row.assigned_by}`)
        .sort(),
    ).toEqual(["E1S1:stairwell:ai", "E1S2:archive:ai", "E1S3:stairwell:ai", "E2S1:stairwell:ai", "E2S2:archive:ai", "E2S3:stairwell:ai"]);
    expect(credits.deduct).toHaveBeenCalledTimes(1);
    expect(credits.deduct).toHaveBeenCalledWith({
      userId: USER,
      amount: LOCATIONS_COST,
      referenceId: `visual_bible:${outcome.runId}`,
      type: "generation",
      description: "Location extraction",
      metadata: { story_id: story.id, visual_bible_run_id: outcome.runId, operation: "locations" },
    });
    expect(credits.balance(USER)).toBe(BALANCE - LOCATIONS_COST);
    expect(credits.refund).not.toHaveBeenCalled();
    expect(loggedEvents("info")).toContain("visual_bible.completed");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("sends the fenced locations prompt with its own system prompt, provider schema and limits", async () => {
    const { service, store, provider } = setup();
    const { story } = storyWithScripts(store);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));

    await service.extractLocations(extractRequest(story));

    const [sent] = provider.requests;
    const config = AI_OPERATIONS.extractLocations;
    expect(sent).toMatchObject({
      operation: "extractLocations",
      system: VISUAL_BIBLE_LOCATIONS_SYSTEM_PROMPT,
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
    });
    expect(sent.schema).toBe(PROVIDER_SCHEMAS.extractLocations);
    expect(sent.prompt).toContain("<scene_groups>");
    expect(sent.prompt).toContain("E1S1");
    expect(sent.prompt).not.toContain("<existing_locations>");
    expect(sent.prompt).toContain("Add at most 20 new locations");
  });

  it("re-extracts only unmapped scenes, reuses saved locations by number and never changes their text; a hand-made mapping stays", async () => {
    const { service, store, provider } = setup();
    const { story, episodes } = storyWithScripts(store);
    const stairwell = store.seedLocation(story, { name: "Lighthouse stairwell", description: "The user's own words.", night_notes: "Lamp." });
    store.seedScene(story, episodes[0].episode.id, episodes[0].ids[0], 1, stairwell.id, "user");
    // Unmapped, in script order: E1S2 (Town archive → group 1), E1S3 (stairwell → group 2), E2S1…
    provider.respondWith(
      extraction([
        { existing: 1, name: "REWRITTEN", description: "REWRITTEN", nightNotes: "REWRITTEN", groups: [2] },
        { name: "Town archive", groups: [1] },
      ]),
    );

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome.summary).toEqual({ newLocations: 1, mappedScenes: 5, unplacedScenes: 0, keptScenes: 0 });
    expect(store.locationRows.get(stairwell.id)).toMatchObject({
      name: "Lighthouse stairwell",
      description: "The user's own words.",
      night_notes: "Lamp.",
      revision: 1,
    });
    const prompt = provider.requests[0].prompt;
    expect(prompt).toContain("<existing_locations>");
    expect(prompt).toContain("The user's own words.");
    expect(prompt).not.toContain("E1S1");
    const e1s1 = store.sceneRows.get(`${episodes[0].ids[0]}:1`);
    expect(e1s1).toMatchObject({ location_id: stairwell.id, assigned_by: "user" });
    expect(mappingsOf(store).filter((row) => row.location_id === stairwell.id)).toHaveLength(4);
  });

  it("treats a new location named like a saved one as that location (its text ignored)", async () => {
    const { service, store, provider } = setup();
    const { story } = storyWithScripts(store, 1);
    const archive = store.seedLocation(story, { name: "Town Archive", description: "Saved text." });
    provider.respondWith(extraction([{ name: "town  archive", description: "Model text.", groups: [2] }, { name: "Stairwell", groups: [1] }]));

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome.summary).toMatchObject({ newLocations: 1, mappedScenes: 3 });
    expect(store.locationRows.get(archive.id)?.description).toBe("Saved text.");
    expect(store.locationRows.size).toBe(2);
  });

  it("keeps a mapping the user made while the model ran (it wins; counted as kept)", async () => {
    const { service, store, provider } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const mine = store.seedLocation(story, { name: "My stairs" });
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    provider.beforeAnswer = () => {
      store.seedScene(story, episodes[0].episode.id, episodes[0].ids[0], 1, mine.id, "user");
    };

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome.summary).toEqual({ newLocations: 2, mappedScenes: 2, unplacedScenes: 0, keptScenes: 1 });
    expect(store.sceneRows.get(`${episodes[0].ids[0]}:1`)).toMatchObject({ location_id: mine.id, assigned_by: "user" });
  });

  it("runs the free carry-over first: a scene it keeps isn't sent or charged for", async () => {
    const { service, store, provider } = setup();
    const { story, episodes } = storyWithScripts(store, 2);
    const stairwell = store.seedLocation(story, { name: "Lighthouse stairwell" });
    const archive = store.seedLocation(story, { name: "Town archive" });
    const [one] = episodes;
    for (const scene of [1, 2, 3]) store.seedScene(story, one.episode.id, one.ids[0], scene, scene === 2 ? archive.id : stairwell.id, "ai");
    // A regenerated episode 1: the same scenes (scene 2's text in another case and spacing).
    const changed = scriptFor(1);
    changed.scenes[1].location = "  TOWN   archive ";
    const newer = store.addEpisodeVersion(one.episode, "episode", { ...changed, scenes: changed.scenes.map((scene) => ({ ...scene, location: scene.location.trim() })) });
    provider.respondWith(extraction([{ existing: 2, groups: [1] }, { existing: 1, groups: [2] }]));

    const outcome = await service.extractLocations(extractRequest(story));

    const carried = mappingsOf(store).filter((row) => row.episode_version_id === newer);
    expect(carried.map((row) => [row.scene_number, row.assigned_by, row.location_id])).toEqual([
      [1, "carried", stairwell.id],
      [2, "carried", archive.id],
      [3, "carried", stairwell.id],
    ]);
    // The new version's own snapshot, exactly as stored.
    expect(carried[1].source_location).toBe("TOWN   archive");
    expect(provider.requests[0].prompt).not.toContain("E1S");
    expect(outcome.summary).toMatchObject({ mappedScenes: 3 });
    expect(loggedEvents("info")).toContain("visual_bible.locations_carried");
  });

  it("refuses NOTHING_TO_EXTRACT when the carry-over kept every scene (nothing charged)", async () => {
    const context = setup();
    const { story, episodes } = storyWithScripts(context.store, 1);
    const place = context.store.seedLocation(story);
    const [one] = episodes;
    for (const scene of [1, 2, 3]) context.store.seedScene(story, one.episode.id, one.ids[0], scene, place.id, "user");
    context.store.addEpisodeVersion(one.episode, "episode", scriptFor(1));

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "NOTHING_TO_EXTRACT");

    expect(mappingsOf(context.store).filter((row) => row.assigned_by === "carried")).toHaveLength(3);
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.provider.requests).toHaveLength(0);
    expect(context.store.runs.size).toBe(0);
  });

  it("extracts a scene the newer script moved (outdated: based on an earlier script) and carries the rest", async () => {
    const { service, store, provider } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const place = store.seedLocation(story, { name: "Lighthouse stairwell" });
    const [one] = episodes;
    for (const scene of [1, 2, 3]) store.seedScene(story, one.episode.id, one.ids[0], scene, place.id, "ai");
    const moved = scriptFor(1);
    moved.scenes[0].location = "Harbor wall";
    const newer = store.addEpisodeVersion(one.episode, "episode", moved);
    provider.respondWith(extraction([{ name: "Harbor wall", groups: [1] }]));

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome.summary).toMatchObject({ newLocations: 1, mappedScenes: 1 });
    expect(provider.requests[0].prompt).toContain("Harbor wall");
    expect(provider.requests[0].prompt).toContain("E1S1");
    expect(provider.requests[0].prompt).not.toContain("E1S2");
    expect(mappingsOf(store).filter((row) => row.episode_version_id === newer).map((row) => row.assigned_by).sort()).toEqual(["ai", "carried", "carried"]);
    // The earlier script's mappings are history: never moved or removed.
    expect(mappingsOf(store).filter((row) => row.episode_version_id === one.ids[0])).toHaveLength(3);
  });

  it("logs a failed carry-over and maps those scenes itself", async () => {
    const { service, store, provider } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const place = store.seedLocation(story, { name: "Lighthouse stairwell" });
    const [one] = episodes;
    for (const scene of [1, 2, 3]) store.seedScene(story, one.episode.id, one.ids[0], scene, place.id, "ai");
    store.addEpisodeVersion(one.episode, "episode", scriptFor(1));
    store.locations.insertCarriedScenes.mockRejectedValueOnce(new Error("connection reset"));
    provider.respondWith(extraction([{ existing: 1, groups: [1, 2] }]));

    const outcome = await service.extractLocations(extractRequest(story));

    expect(loggedEvents("error")).toContain("visual_bible.carry_failed");
    expect(provider.requests[0].prompt).toContain("E1S1");
    expect(outcome.summary).toMatchObject({ mappedScenes: 3 });
  });

  it("reads each outlined episode's current generated script (an edit's generated ancestor) and skips episodes outside the outline", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory(withOutline(2));
    const { episode, ids } = store.seedEpisode(story, 1, [{ kind: "episode" }, { kind: "edit" }]);
    store.seedEpisode(story, 3, [{ kind: "episode", script: scriptWith([{ location: "Outside the outline" }]) }]);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));

    const outcome = await service.extractLocations(extractRequest(story));

    expect(store.runs.get(outcome.runId)!.episode_versions).toEqual([{ episodeNumber: 1, episodeId: episode.id, episodeVersionId: ids[0] }]);
    expect(provider.requests[0].prompt).not.toContain("Outside the outline");
    expect(mappingsOf(store).every((row) => row.episode_version_id === ids[0])).toBe(true);
  });

  it("caps new locations at what the story has room for: unplaced groups only once that many were added", async () => {
    const { service, store, provider } = setup();
    const { story } = storyWithScripts(store, 1);
    for (let i = 0; i < VISUAL_BIBLE_LOCATION_LIMITS.perStory - 1; i += 1) store.seedLocation(story, { name: `Saved ${i + 1}` });
    // One new location at most: a second is invalid (retried), then the leftover goes to "unplaced".
    provider
      .respondWith(extraction([{ name: "Stairwell", groups: [1] }, { name: "Archive", groups: [2] }]))
      .respondWith(extraction([{ name: "Stairwell", groups: [1] }], [2]));

    const outcome = await service.extractLocations(extractRequest(story));

    expect(provider.requests[0].prompt).toContain("Add at most 1 new location.");
    expect(provider.requests).toHaveLength(2);
    expect(outcome.summary).toEqual({ newLocations: 1, mappedScenes: 2, unplacedScenes: 1, keptScenes: 0 });
    expect(store.locationRows.size).toBe(VISUAL_BIBLE_LOCATION_LIMITS.perStory);
  });

  it("prices the run only from VISUAL_BIBLE_CREDIT_COSTS.EXTRACT_LOCATIONS (provisional)", () => {
    expect(LOCATIONS_COST).toBe(10);
    expect(Object.keys(CREDIT_COSTS)).not.toContain("EXTRACT_LOCATIONS");
    expect(Object.keys(MEDIA_CREDIT_COSTS)).not.toContain("EXTRACT_LOCATIONS");
  });
});

describe("extract locations: refused before anything is claimed or charged", () => {
  async function expectNothingStarted(context: ReturnType<typeof setup>) {
    expect(context.store.runs.size).toBe(0);
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.provider.requests).toHaveLength(0);
  }

  it("is unavailable without a configured provider", async () => {
    const context = setup({ provider: null });
    const { story } = storyWithScripts(context.store);
    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "GENERATOR_UNAVAILABLE");
    expect(context.store.runs.size).toBe(0);
  });

  it.each(["MEDIA_UNAVAILABLE", "NO_MEDIA_ACCESS"] as const)("refuses with %s exactly when the media section is hidden", async (refusal) => {
    const context = setup({ gate: refusal });
    const { story } = storyWithScripts(context.store);

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), refusal);

    expect(context.store.storyReads.findStory).not.toHaveBeenCalled();
    expect(context.store.locations.insertCarriedScenes).not.toHaveBeenCalled();
    expect(context.limiter.used("aiAttempts", USER)).toBe(0);
    await expectNothingStarted(context);
  });

  it("refuses another user's story, a stale page and a story without a readable bible", async () => {
    const context = setup();
    const theirs = context.store.seedStory(withOutline(3), { user_id: OTHER_USER });
    await expectVisualBibleError(context.service.extractLocations(extractRequest(theirs, { userId: USER })), "STORY_NOT_FOUND");

    const { story } = storyWithScripts(context.store);
    const shown = story.current_version_id!;
    context.store.advanceStory(story);
    await expectVisualBibleError(context.service.extractLocations(extractRequest(story, { baseStoryVersionId: shown })), "STORY_CHANGED");

    const unreadable = context.store.seedStory({ not: "a story" });
    await expectVisualBibleError(context.service.extractLocations(extractRequest(unreadable)), "NOT_READY");
    await expectNothingStarted(context);
  });

  it("refuses NO_SCRIPTS when no episode of the current outline has a readable script (and without an outline)", async () => {
    const context = setup();
    const story = context.store.seedStory(withOutline(3));
    context.store.seedEpisode(story, 5, [{ kind: "episode" }]);
    context.store.seedEpisode(story, 2, [{ kind: "episode", script: { broken: true } }]);
    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "NO_SCRIPTS");

    const bare = context.store.seedStory({ bible: sampleStoryBible(), outline: null });
    await expectVisualBibleError(context.service.extractLocations(extractRequest(bare)), "NO_SCRIPTS");
    await expectNothingStarted(context);
  });

  it("refuses NOTHING_TO_EXTRACT when every current scene has a mapping (the user's \"No location\" included)", async () => {
    const context = setup();
    const { story, episodes } = storyWithScripts(context.store, 1);
    const place = context.store.seedLocation(context.store.stories.get(story.id)!);
    const [one] = episodes;
    context.store.seedScene(story, one.episode.id, one.ids[0], 1, place.id, "ai");
    context.store.seedScene(story, one.episode.id, one.ids[0], 2, null, "user");
    context.store.seedScene(story, one.episode.id, one.ids[0], 3, place.id, "carried");

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "NOTHING_TO_EXTRACT");
    await expectNothingStarted(context);
  });

  it("refuses LOCATION_LIMIT when the story already has its most locations", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    for (let i = 0; i < VISUAL_BIBLE_LOCATION_LIMITS.perStory; i += 1) context.store.seedLocation(story, { name: `Saved ${i + 1}` });

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "LOCATION_LIMIT");
    await expectNothingStarted(context);
  });

  it("refuses GENERATION_IN_PROGRESS while another visual-bible run of the story is processing (a looks draft too)", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    context.store.seedRun(story, { kind: "cast_looks" });

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "GENERATION_IN_PROGRESS");
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.store.runs.size).toBe(1);
  });

  it("refuses at the shared per-user limits", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    context.limiter.setUsed("aiAttempts", USER, RATE_LIMITS.aiAttempts.limit);

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "ATTEMPT_LIMIT");
    await expectNothingStarted(context);
  });

  it("rejects insufficient credits: deletes the unstarted run and never calls the AI", async () => {
    const context = setup({ balance: LOCATIONS_COST - 1 });
    const { story } = storyWithScripts(context.store, 1);

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "INSUFFICIENT_CREDITS");
    expect(context.store.runs.size).toBe(0);
    expect(context.provider.requests).toHaveLength(0);
    expect(context.credits.refund).not.toHaveBeenCalled();
  });

  it("undoes the claim, uncharged, when the story changed between the check and the claim", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    const claim = context.store.repo.claimRun.getMockImplementation()!;
    context.store.repo.claimRun.mockImplementationOnce(async (request) => {
      const claimed = await claim(request);
      context.store.advanceStory(story);
      return claimed;
    });

    await expectVisualBibleError(context.service.extractLocations(extractRequest(story)), "STORY_CHANGED");
    await expectNothingStarted(context);
  });
});

describe("extract locations: replays and failures", () => {
  it("answers a replay before the gate and the checks, never charged again", async () => {
    const context = setup({ gate: "NO_MEDIA_ACCESS" });
    const { story } = storyWithScripts(context.store, 1);
    const earlier = context.store.seedRun(story, { kind: "locations", status: "completed", result: { newLocations: [], mappedScenes: 3, unplacedScenes: 0, keptScenes: 0 } as unknown as Json });

    const outcome = await context.service.extractLocations(extractRequest(story, { requestId: earlier.request_id }));

    expect(outcome).toEqual({ runId: earlier.id, storyId: story.id, status: "completed", replayed: true, summary: null });
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.mediaGate).not.toHaveBeenCalled();
  });

  it.each([
    ["UNAVAILABLE", "GENERATOR_BUSY", 2],
    ["TIMEOUT", "GENERATION_FAILED", 1],
    ["REFUSED", "REFUSED", 1],
  ] as const)("%s → %s: failed, refunded once, nothing written", async (failure, code, attempts) => {
    const { service, store, provider, credits } = setup();
    const { story } = storyWithScripts(store, 1);
    for (let i = 0; i < attempts; i += 1) provider.failWith(failure as AIErrorCode, { inputTokens: 100, outputTokens: 5 });

    await expectVisualBibleError(service.extractLocations(extractRequest(story)), code);

    const [run] = store.runs.values();
    expect(run).toMatchObject({ kind: "locations", status: "failed", error_code: failure, credits_refunded: true });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.refund).toHaveBeenCalledWith({
      userId: USER,
      referenceId: `visual_bible:${run.id}`,
      description: "Refund: visual bible draft did not complete",
      metadata: { visual_bible_run_id: run.id, reason: failure },
    });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(store.locationRows.size).toBe(0);
    expect(store.sceneRows.size).toBe(0);
  });

  it("refunds an answer that is invalid twice (a group left out), counted toward the failure budget", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const { story } = storyWithScripts(store, 1);
    provider.respondWith(extraction([{ groups: [1] }])).respondWith(extraction([{ groups: [2] }]));

    await expectVisualBibleError(service.extractLocations(extractRequest(story)), "GENERATION_FAILED");

    expect([...store.runs.values()][0]).toMatchObject({ status: "failed", error_code: "INVALID_OUTPUT", credits_refunded: true });
    expect(provider.requests[1].prompt).toContain("Missing group: 2");
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
  });

  it("refunds an answer the database refused to store (SAVE_FAILED, counted), leaving nothing behind", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const { story } = storyWithScripts(store, 1);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    store.locations.applyExtraction.mockRejectedValueOnce(repositoryError("location repository applyExtraction failed: 23514", "23514"));

    await expectVisualBibleError(service.extractLocations(extractRequest(story)), "SAVE_FAILED");

    expect([...store.runs.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(1);
    expect(store.locationRows.size).toBe(0);
  });

  it("refunds, uncounted, when the story filled up with locations while the model ran (the apply refuses the whole answer)", async () => {
    const { service, store, provider, credits, limiter } = setup();
    const { story } = storyWithScripts(store, 1);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    provider.beforeAnswer = () => {
      for (let i = store.locationRows.size; i < VISUAL_BIBLE_LOCATION_LIMITS.perStory; i += 1) store.seedLocation(story, { name: `Hand ${i}` });
    };

    await expectVisualBibleError(service.extractLocations(extractRequest(story)), "SAVE_FAILED");

    expect([...store.runs.values()][0]).toMatchObject({ status: "failed", error_code: "SAVE_FAILED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(limiter.used("aiFailures", USER)).toBe(0);
    expect(store.sceneRows.size).toBe(0);
    expect(store.locationRows.size).toBe(VISUAL_BIBLE_LOCATION_LIMITS.perStory);
  });

  it("refunds exactly once when the run was settled elsewhere before the apply", async () => {
    const { service, store, provider, credits, clock } = setup();
    const { story } = storyWithScripts(store, 1);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    provider.beforeAnswer = async () => {
      clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;
      await service.settleUnfinished(USER);
    };

    await expectVisualBibleError(service.extractLocations(extractRequest(story)), "SAVE_FAILED");

    const [run] = store.runs.values();
    expect(run).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.refund).toHaveBeenCalledTimes(1);
    expect(credits.balance(USER)).toBe(BALANCE);
    expect(store.locationRows.size).toBe(0);
  });

  it("never refunds a run whose apply committed but whose response was lost", async () => {
    const { service, store, provider, credits } = setup();
    const { story } = storyWithScripts(store, 1);
    provider.respondWith(extraction([{ groups: [1] }, { groups: [2] }]));
    const apply = store.locations.applyExtraction.getMockImplementation()!;
    store.locations.applyExtraction.mockImplementationOnce(async (input) => {
      await apply(input);
      throw new Error("connection reset after commit");
    });

    const outcome = await service.extractLocations(extractRequest(story));

    expect(outcome).toMatchObject({ status: "completed", replayed: false, summary: null });
    expect(credits.refund).not.toHaveBeenCalled();
    expect(credits.balance(USER)).toBe(BALANCE - LOCATIONS_COST);
    expect(store.locationRows.size).toBe(2);
  });

  it("settles an interrupted extraction like any run (settleUnfinished covers every kind)", async () => {
    const { service, store, credits, clock } = setup();
    const { story } = storyWithScripts(store, 1);
    const run = store.seedRun(story, { kind: "locations", credits_charged: LOCATIONS_COST });
    credits.seedCharge(run.id, USER, LOCATIONS_COST);
    clock.time += VISUAL_BIBLE_STALE_AFTER_MS + MINUTE;

    await service.settleUnfinished(USER);

    expect(run).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(credits.balance(USER)).toBe(BALANCE);
  });

  it("never logs the scripts' places, the bible or the model's answer", async () => {
    const { service, store, provider } = setup();
    const story = store.seedStory(withOutline(3));
    store.seedEpisode(story, 1, [{ kind: "episode", script: scriptWith([{ location: "SECRET HARBOR" }, { location: "Mill" }]) }]);
    provider.failWith("UNAVAILABLE").respondWith(extraction([{ name: "SECRET NAME", description: "SECRET DESCRIPTION", groups: [1, 2] }]));

    await service.extractLocations(extractRequest(story));

    const logged = JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls, vi.mocked(logger.error).mock.calls]);
    for (const text of ["SECRET HARBOR", "SECRET NAME", "SECRET DESCRIPTION", "lighthouse"]) expect(logged).not.toContain(text);
  });
});

describe("carry-over on the story page (carryLocationScenes)", () => {
  /** Episode 1 with all three scenes mapped (scene 2 to `archive`, the rest to `stairwell`), then a newer generated script. */
  function remapped(context: ReturnType<typeof setup>, next: EpisodeScript, assignedBy: StoredScene["assigned_by"] = "ai") {
    const { story, episodes } = storyWithScripts(context.store, 1);
    const stairwell = context.store.seedLocation(story, { name: "Lighthouse stairwell" });
    const archive = context.store.seedLocation(story, { name: "Town archive" });
    const [one] = episodes;
    for (const scene of [1, 2, 3]) context.store.seedScene(story, one.episode.id, one.ids[0], scene, scene === 2 ? archive.id : stairwell.id, assignedBy);
    const newer = context.store.addEpisodeVersion(one.episode, "episode", next);
    return { story, one, stairwell, archive, newer };
  }

  it("keeps a mapping for each scene with the same number, location text (normalized) and time of day; free and logged", async () => {
    const context = setup();
    const next = scriptFor(1);
    next.scenes[0].location = "LIGHTHOUSE  stairwell"; // same once normalized
    next.scenes[1].timeOfDay = "night"; // another time of day: not kept
    const { story, newer, stairwell } = remapped(context, next);

    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(2);

    const rows = mappingsOf(context.store).filter((row) => row.episode_version_id === newer);
    expect(rows.map((row) => [row.scene_number, row.assigned_by, row.location_id, row.source_location])).toEqual([
      [1, "carried", stairwell.id, "LIGHTHOUSE  stairwell"],
      [3, "carried", stairwell.id, "Lighthouse stairwell"],
    ]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith("visual_bible.locations_carried", { userId: USER, storyId: story.id, count: 2 });
    expect(context.credits.deduct).not.toHaveBeenCalled();
    expect(context.provider.requests).toHaveLength(0);
    // Idempotent.
    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(0);
  });

  it("carries the user's and carried mappings too, but never a \"No location\" and never over a mapping the new script has", async () => {
    const context = setup();
    const { story, one, newer, stairwell } = remapped(context, scriptFor(1), "carried");
    context.store.sceneRows.get(`${one.ids[0]}:3`)!.location_id = null;
    context.store.sceneRows.get(`${one.ids[0]}:3`)!.assigned_by = "user";
    const mine = context.store.seedLocation(story, { name: "Mine" });
    context.store.seedScene(story, one.episode.id, newer, 1, mine.id, "user");

    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(1);

    const rows = mappingsOf(context.store).filter((row) => row.episode_version_id === newer);
    expect(rows.map((row) => [row.scene_number, row.assigned_by, row.location_id === mine.id ? "mine" : row.location_id === stairwell.id ? "stairwell" : "archive"])).toEqual([
      [1, "user", "mine"],
      [2, "carried", "archive"],
    ]);
  });

  it("carries from the most recent other mapped version, through an edit to its generated ancestor", async () => {
    const context = setup();
    const { story, one, newer, archive } = remapped(context, scriptFor(1));
    // The current version is an edit of the newer script: mappings pin its generated ancestor.
    context.store.addEpisodeVersion({ ...one.episode, current_version_id: newer }, "edit", scriptFor(1));

    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(3);
    expect(context.store.sceneRows.get(`${newer}:2`)).toMatchObject({ location_id: archive.id, assigned_by: "carried" });
  });

  it("does nothing where the media section is hidden", async () => {
    const context = setup({ gate: "NO_MEDIA_ACCESS" });
    const { story } = remapped(context, scriptFor(1));

    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(0);
    expect(context.store.locations.insertCarriedScenes).not.toHaveBeenCalled();
  });

  it("never throws: a failure is logged and nothing is carried", async () => {
    const context = setup();
    const { story } = remapped(context, scriptFor(1));
    context.store.locations.insertCarriedScenes.mockRejectedValueOnce(new Error("23503"));

    await expect(context.service.carryLocationScenes(USER, story.id)).resolves.toBe(0);
    expect(loggedEvents("error")).toContain("visual_bible.carry_failed");
    await expect(context.service.carryLocationScenes(USER, randomUUID())).resolves.toBe(0);
  });
});

describe("free location edits", () => {
  const fields = { name: "Harbor wall", description: "Wet granite, gulls.", dayNotes: "", nightNotes: "Sodium lamps." };

  it("adds a location (origin user, revision 1): free, no quota, no AI", async () => {
    const { service, store, credits, limiter, provider } = setup();
    const { story } = storyWithScripts(store, 1);

    await expect(service.createLocation({ userId: USER, storyId: story.id, ...fields })).resolves.toEqual({ changed: true });

    expect([...store.locationRows.values()]).toEqual([expect.objectContaining({ name: "Harbor wall", origin: "user", revision: 1, night_notes: "Sodium lamps." })]);
    expect(credits.deduct).not.toHaveBeenCalled();
    expect(limiter.used("aiAttempts", USER)).toBe(0);
    expect(provider.requests).toHaveLength(0);
  });

  it("refuses a name the story has (normalized), the location limit, another user's story and the hidden media section", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    context.store.seedLocation(story, { name: "Harbor Wall" });
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: story.id, ...fields, name: "ＨＡＲＢＯＲ  wall" }), "LOCATION_NAME_TAKEN");

    for (let i = context.store.locationRows.size; i < VISUAL_BIBLE_LOCATION_LIMITS.perStory; i += 1) context.store.seedLocation(story, { name: `Saved ${i}` });
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: story.id, ...fields, name: "Fresh" }), "LOCATION_LIMIT");

    const theirs = context.store.seedStory(withOutline(3), { user_id: OTHER_USER });
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: theirs.id, ...fields }), "STORY_NOT_FOUND");

    context.gate.refusal = "MEDIA_UNAVAILABLE";
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: story.id, ...fields }), "MEDIA_UNAVAILABLE");
  });

  it("maps the database's own refusals (a racing name, the cap) to the same codes", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    context.store.locations.insertLocation.mockResolvedValueOnce("name_taken").mockResolvedValueOnce("limit");
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: story.id, ...fields }), "LOCATION_NAME_TAKEN");
    await expectVisualBibleError(context.service.createLocation({ userId: USER, storyId: story.id, ...fields }), "LOCATION_LIMIT");
  });

  it("saves a location at the revision the page showed (compare-and-swap); the same text changes nothing", async () => {
    const { service, store } = setup();
    const { story } = storyWithScripts(store, 1);
    const place = store.seedLocation(story, { name: "Harbor" });

    await expect(service.updateLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1, ...fields })).resolves.toEqual({ changed: true });
    expect(store.locationRows.get(place.id)).toMatchObject({ name: "Harbor wall", revision: 2 });

    store.locations.updateLocation.mockClear();
    await expect(service.updateLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 2, ...fields })).resolves.toEqual({ changed: false });
    expect(store.locations.updateLocation).not.toHaveBeenCalled();

    await expectVisualBibleError(
      service.updateLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1, ...fields, description: "Stale tab." }),
      "LOCATION_CHANGED",
    );
    expect(store.locationRows.get(place.id)?.description).toBe(fields.description);
  });

  it("refuses a save racing another (LOCATION_CHANGED), a removed location, another story's or user's, and a taken name", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    const place = context.store.seedLocation(story, { name: "Harbor" });
    context.store.seedLocation(story, { name: "Mill" });
    const request = { userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1, ...fields };

    const update = context.store.locations.updateLocation.getMockImplementation()!;
    context.store.locations.updateLocation.mockImplementationOnce(async (input) => {
      context.store.locationRows.get(place.id)!.revision = 5;
      return update(input);
    });
    await expectVisualBibleError(context.service.updateLocation(request), "LOCATION_CHANGED");

    await expectVisualBibleError(context.service.updateLocation({ ...request, shownRevision: 5, name: "mill" }), "LOCATION_NAME_TAKEN");
    await expectVisualBibleError(context.service.updateLocation({ ...request, storyId: randomUUID() }), "LOCATION_NOT_FOUND");
    await expectVisualBibleError(context.service.updateLocation({ ...request, userId: OTHER_USER }), "LOCATION_NOT_FOUND");
    await expectVisualBibleError(context.service.updateLocation({ ...request, locationId: randomUUID() }), "LOCATION_NOT_FOUND");
  });

  it("moves a scene of the current generated script: inserts the user's mapping with the stored snapshot, or takes over an existing one", async () => {
    const { service, store } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const [one] = episodes;
    const harbor = store.seedLocation(story, { name: "Harbor" });
    const mill = store.seedLocation(story, { name: "Mill" });
    store.seedScene(story, one.episode.id, one.ids[0], 2, mill.id, "ai");
    const move = { userId: USER, storyId: story.id, episodeId: one.episode.id, episodeVersionId: one.ids[0] };

    await expect(service.moveScene({ ...move, sceneNumber: 1, locationId: harbor.id })).resolves.toEqual({ changed: true });
    expect(store.sceneRows.get(`${one.ids[0]}:1`)).toMatchObject({
      location_id: harbor.id,
      assigned_by: "user",
      source_location: "Lighthouse stairwell",
      source_time_of_day: "night",
      run_id: null,
    });

    await expect(service.moveScene({ ...move, sceneNumber: 2, locationId: null })).resolves.toEqual({ changed: true });
    expect(store.sceneRows.get(`${one.ids[0]}:2`)).toMatchObject({ location_id: null, assigned_by: "user" });

    await expect(service.moveScene({ ...move, sceneNumber: 2, locationId: null })).resolves.toEqual({ changed: false });
  });

  it("moves a scene of an edited script through its generated ancestor, and refuses any other version (SCRIPT_CHANGED)", async () => {
    const context = setup();
    const story = context.store.seedStory(withOutline(3));
    const { episode, ids } = context.store.seedEpisode(story, 1, [{ kind: "episode" }, { kind: "episode" }, { kind: "edit" }]);
    const place = context.store.seedLocation(story);
    const move = { userId: USER, storyId: story.id, episodeId: episode.id, sceneNumber: 1, locationId: place.id };

    await expect(context.service.moveScene({ ...move, episodeVersionId: ids[1] })).resolves.toEqual({ changed: true });
    await expectVisualBibleError(context.service.moveScene({ ...move, episodeVersionId: ids[2] }), "SCRIPT_CHANGED");
    await expectVisualBibleError(context.service.moveScene({ ...move, episodeVersionId: ids[0] }), "SCRIPT_CHANGED");
    expect(mappingsOf(context.store).map((row) => row.episode_version_id)).toEqual([ids[1]]);
  });

  it("refuses a scene the script doesn't have, another episode, another story's location and a location removed meanwhile", async () => {
    const context = setup();
    const { story, episodes } = storyWithScripts(context.store, 1);
    const [one] = episodes;
    const place = context.store.seedLocation(story);
    const other = context.store.seedStory(withOutline(3));
    const elsewhere = context.store.seedLocation(other);
    const move = { userId: USER, storyId: story.id, episodeId: one.episode.id, episodeVersionId: one.ids[0], sceneNumber: 1, locationId: place.id };

    await expectVisualBibleError(context.service.moveScene({ ...move, sceneNumber: 9 }), "SCENE_NOT_FOUND");
    await expectVisualBibleError(context.service.moveScene({ ...move, episodeId: randomUUID() }), "SCENE_NOT_FOUND");
    await expectVisualBibleError(context.service.moveScene({ ...move, locationId: elsewhere.id }), "LOCATION_NOT_FOUND");
    context.store.locations.setSceneLocation.mockResolvedValueOnce("location_missing");
    await expectVisualBibleError(context.service.moveScene(move), "LOCATION_NOT_FOUND");
    expect(context.store.sceneRows.size).toBe(0);
  });

  it("merges A into B: every mapping of A (every version) moves, keeping who assigned it; A goes, B's text stays", async () => {
    const { service, store } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const [one] = episodes;
    const a = store.seedLocation(story, { name: "Banquet hall" });
    const b = store.seedLocation(story, { name: "Su family banquet hall", description: "B's own text." });
    store.seedScene(story, one.episode.id, one.ids[0], 1, a.id, "ai");
    store.seedScene(story, one.episode.id, one.ids[0], 2, a.id, "user");
    const newer = store.addEpisodeVersion(one.episode, "episode", scriptFor(1));
    store.seedScene(story, one.episode.id, newer, 3, a.id, "carried");

    await expect(service.mergeLocations({ userId: USER, storyId: story.id, sourceId: a.id, sourceRevision: 1, targetId: b.id })).resolves.toEqual({ changed: true });

    expect(store.locationRows.has(a.id)).toBe(false);
    expect(store.locationRows.get(b.id)).toMatchObject({ description: "B's own text.", revision: 1 });
    expect(mappingsOf(store).map((row) => [row.scene_number, row.location_id === b.id, row.assigned_by])).toEqual([
      [1, true, "ai"],
      [2, true, "user"],
      [3, true, "carried"],
    ]);
    expect(loggedEvents("info")).toContain("visual_bible.locations_merged");
  });

  it("refuses a stale merge, another story's target and merging a location into itself", async () => {
    const context = setup();
    const { story } = storyWithScripts(context.store, 1);
    const a = context.store.seedLocation(story, { name: "A" });
    const b = context.store.seedLocation(story, { name: "B" });
    const other = context.store.seedLocation(context.store.seedStory(withOutline(3)), { name: "C" });

    await expectVisualBibleError(context.service.mergeLocations({ userId: USER, storyId: story.id, sourceId: a.id, sourceRevision: 2, targetId: b.id }), "LOCATION_CHANGED");
    await expectVisualBibleError(context.service.mergeLocations({ userId: USER, storyId: story.id, sourceId: a.id, sourceRevision: 1, targetId: other.id }), "LOCATION_NOT_FOUND");
    await expectVisualBibleError(context.service.mergeLocations({ userId: USER, storyId: story.id, sourceId: a.id, sourceRevision: 1, targetId: a.id }), "INVALID_INPUT");
    context.store.locations.mergeLocations.mockResolvedValueOnce("changed");
    await expectVisualBibleError(context.service.mergeLocations({ userId: USER, storyId: story.id, sourceId: a.id, sourceRevision: 1, targetId: b.id }), "LOCATION_CHANGED");
    expect(context.store.locationRows.size).toBe(3);
  });

  it("removes a location at the revision shown: its mappings go and its scenes are unmapped again", async () => {
    const { service, store } = setup();
    const { story, episodes } = storyWithScripts(store, 1);
    const [one] = episodes;
    const place = store.seedLocation(story);
    store.seedScene(story, one.episode.id, one.ids[0], 1, place.id, "ai");

    await expectVisualBibleError(service.removeLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 3 }), "LOCATION_CHANGED");
    await expect(service.removeLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1 })).resolves.toEqual({ changed: true });

    expect(store.locationRows.size).toBe(0);
    expect(store.sceneRows.size).toBe(0);
    await expectVisualBibleError(service.removeLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1 }), "LOCATION_NOT_FOUND");
  });

  it("keeps a location that has reference images (R-15 phase 3): no merge away, no removal — its text still changes", async () => {
    const { service, store } = setup();
    const { story } = storyWithScripts(store, 1);
    const used = store.seedLocation(story, { name: "Harbor office" });
    const other = store.seedLocation(story, { name: "Lighthouse" });
    store.usedLocations.add(used.id);

    await expectVisualBibleError(service.removeLocation({ userId: USER, storyId: story.id, locationId: used.id, shownRevision: 1 }), "LOCATION_IN_USE");
    await expectVisualBibleError(
      service.mergeLocations({ userId: USER, storyId: story.id, sourceId: used.id, sourceRevision: 1, targetId: other.id }),
      "LOCATION_IN_USE",
    );
    expect(store.locationRows.has(used.id)).toBe(true);
    // Merging another location INTO it is fine (it stays), and its text can still be edited.
    await expect(service.mergeLocations({ userId: USER, storyId: story.id, sourceId: other.id, sourceRevision: 1, targetId: used.id })).resolves.toEqual({
      changed: true,
    });
    await expect(
      service.updateLocation({ userId: USER, storyId: story.id, locationId: used.id, shownRevision: 1, name: "Harbor office", description: "Rain on glass.", dayNotes: "", nightNotes: "" }),
    ).resolves.toEqual({ changed: true });
  });

  it("answers a job claimed between the check and the removal as LOCATION_IN_USE (the database's deferred key)", async () => {
    const { service, store } = setup();
    const { story } = storyWithScripts(store, 1);
    const place = store.seedLocation(story);
    const other = store.seedLocation(story, { name: "Other" });
    // The check finds nothing; the write is refused at commit.
    store.locations.deleteLocation.mockResolvedValueOnce("in_use");
    await expectVisualBibleError(service.removeLocation({ userId: USER, storyId: story.id, locationId: place.id, shownRevision: 1 }), "LOCATION_IN_USE");
    store.locations.mergeLocations.mockResolvedValueOnce("in_use");
    await expectVisualBibleError(
      service.mergeLocations({ userId: USER, storyId: story.id, sourceId: place.id, sourceRevision: 1, targetId: other.id }),
      "LOCATION_IN_USE",
    );
  });

  it("passes the media gate on every edit", async () => {
    const context = setup({ gate: "NO_MEDIA_ACCESS" });
    const { story, episodes } = storyWithScripts(context.store, 1);
    const place = context.store.seedLocation(story);
    const other = context.store.seedLocation(story, { name: "Other" });
    const [one] = episodes;
    const base = { userId: USER, storyId: story.id };

    await expectVisualBibleError(context.service.updateLocation({ ...base, locationId: place.id, shownRevision: 1, ...fields }), "NO_MEDIA_ACCESS");
    await expectVisualBibleError(
      context.service.moveScene({ ...base, episodeId: one.episode.id, episodeVersionId: one.ids[0], sceneNumber: 1, locationId: null }),
      "NO_MEDIA_ACCESS",
    );
    await expectVisualBibleError(context.service.mergeLocations({ ...base, sourceId: place.id, sourceRevision: 1, targetId: other.id }), "NO_MEDIA_ACCESS");
    await expectVisualBibleError(context.service.removeLocation({ ...base, locationId: place.id, shownRevision: 1 }), "NO_MEDIA_ACCESS");
    expect(context.store.locations.findLocation).not.toHaveBeenCalled();
    expect(context.store.locationRows.size).toBe(2);
  });
});
