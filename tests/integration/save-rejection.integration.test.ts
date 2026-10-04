/**
 * What the database does with AI output it can't store, through the REAL
 * repositories and database (local Supabase stack): a save it refuses because
 * of the content throws a ContentRejectedError (counted toward the user's
 * failure budget by the services, lib/ai/paid-operation.ts), and the Story
 * Generator's size limit (STORY_CONTENT_MAX_BYTES) fits under the
 * story_versions size check. The AI schemas reject such strings before any
 * save (lib/ai/schemas/text.ts); these saves bypass them on purpose.
 *
 * Run with: npm run test:integration   (reads .env.local)
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { ContentRejectedError } from "@/lib/ai/paid-operation";
import type { StoryContent } from "@/lib/ai/schemas/story";
import { createAnalyzerRepository } from "@/lib/analyzer/repository";
import { CREDIT_COSTS } from "@/lib/config/credits";
import { STORY_CONTENT_MAX_BYTES } from "@/lib/config/stories";
import { createEpisodeRepository } from "@/lib/episodes/repository";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { createStoryRepository } from "@/lib/stories/repository";
import type { Database, Json } from "@/types/database";

import { SAMPLE_SOURCE } from "../support/drama-source";
import { cjkEpisodeOutline, cjkStoryBible, sampleAnalysis, sampleEpisodeScript, sampleStoryBible } from "../support/fake-ai";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const isLocal = (() => {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
})();
const runnable = Boolean(url && serviceKey) && (isLocal || process.env.ALLOW_REMOTE_INTEGRATION === "1");

const PREMISE = "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.";
const RESULT = { model: "fake-model-1", inputTokens: 1200, outputTokens: 900, latencyMs: 1000 };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

async function rejection(save: Promise<boolean>): Promise<unknown> {
  return save.then(
    () => null,
    (caught: unknown) => caught,
  );
}

describe.skipIf(!runnable)("saves the database refuses (local Supabase)", () => {
  let admin: SupabaseClient<Database>;
  const users: string[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  });

  afterAll(async () => {
    // Cascades to stories, versions, episodes and analyses.
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  async function createUser(): Promise<string> {
    const { data, error } = await admin.auth.admin.createUser({
      email: `save-rejection-${randomUUID()}@integration.test`,
      password: randomUUID(),
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    users.push(data.user.id);
    return data.user.id;
  }

  async function createStory(userId: string): Promise<string> {
    const { data, error } = await admin
      .from("stories")
      .insert({ user_id: userId, request_id: randomUUID(), title: "Save probe", premise: PREMISE, episode_count: 20, episode_length_seconds: 90 })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  /** A processing story generation, as the service claims it. */
  async function claimStoryVersion(userId: string, storyId: string): Promise<string> {
    const claimed = await createStoryRepository(admin).claimVersion({
      userId,
      storyId,
      requestId: randomUUID(),
      kind: "outline",
      target: null,
      baseVersionId: null,
      brief: {},
      direction: null,
      creditsCharged: CREDIT_COSTS.GENERATE_STORY,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.generateEpisodeOutline.promptVersion,
      schemaVersion: AI_OPERATIONS.generateEpisodeOutline.schemaVersion,
    });
    if (!claimed || typeof claimed === "symbol") throw new Error("claimVersion failed");
    return claimed.id;
  }

  async function statusOf(table: "story_versions" | "drama_analyses" | "episode_versions", id: string) {
    const { data, error } = await admin.from(table).select("status").eq("id", id).single();
    if (error) throw error;
    return data.status;
  }

  describe("story versions", () => {
    async function save(content: unknown) {
      const userId = await createUser();
      const versionId = await claimStoryVersion(userId, await createStory(userId));
      const error = await rejection(createStoryRepository(admin).markCompleted(versionId, { content: content as Json, ...RESULT }));
      return { error, status: await statusOf("story_versions", versionId) };
    }

    it("refuses U+0000 in the content as a ContentRejectedError (22P05); the run stays processing for its settlement", async () => {
      const bible = sampleStoryBible();
      bible.overview.title = "The Lighthouse\u0000 Ledger";

      const { error, status } = await save({ bible, outline: null });

      expect(error).toBeInstanceOf(ContentRejectedError);
      expect(error).toMatchObject({ code: "22P05" });
      expect(status).toBe("processing");
    });

    it("refuses a lone surrogate in the content as a ContentRejectedError", async () => {
      const bible = sampleStoryBible();
      bible.overview.title = "The Lighthouse\ud800 Ledger";

      const { error, status } = await save({ bible, outline: null });

      expect(error).toBeInstanceOf(ContentRejectedError);
      expect(["PGRST102", "22P02"]).toContain((error as ContentRejectedError).code);
      expect(status).toBe("processing");
    });

    it("refuses a schema-valid snapshot larger than the size check as a ContentRejectedError (23514)", async () => {
      const maximal: StoryContent = { bible: cjkStoryBible(), outline: cjkEpisodeOutline(20) };
      expect(bytes(maximal)).toBeGreaterThan(300_000);

      const { error, status } = await save(maximal);

      expect(error).toBeInstanceOf(ContentRejectedError);
      expect(error).toMatchObject({ code: "23514" });
      expect(status).toBe("processing");
    });

    it("stores a snapshot just within STORY_CONTENT_MAX_BYTES (the margin covers jsonb's overhead)", async () => {
      const nearLimit: StoryContent = { bible: cjkStoryBible(0.875), outline: cjkEpisodeOutline(20, 0.875) };
      expect(bytes(nearLimit)).toBeLessThanOrEqual(STORY_CONTENT_MAX_BYTES);
      expect(bytes(nearLimit)).toBeGreaterThan(STORY_CONTENT_MAX_BYTES - 2_000);

      const { error, status } = await save(nearLimit);

      expect(error).toBeNull();
      expect(status).toBe("completed");
    });
  });

  it("refuses U+0000 in an analysis as a ContentRejectedError (22P05)", async () => {
    const userId = await createUser();
    const repo = createAnalyzerRepository(admin);
    const claimed = await repo.claimRequest({
      userId,
      requestId: randomUUID(),
      projectId: null,
      title: "Save probe",
      sourceKind: "transcript",
      genre: null,
      sourceText: SAMPLE_SOURCE,
      creditsCharged: CREDIT_COSTS.ANALYZE_DRAMA,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.analyzeDrama.promptVersion,
      schemaVersion: AI_OPERATIONS.analyzeDrama.schemaVersion,
    });
    if (!claimed) throw new Error("claimRequest failed");
    const analysis = sampleAnalysis();
    analysis.characters[0].name = "Heir\u0000ess";

    const error = await rejection(repo.markCompleted(claimed.id, { analysis: analysis as unknown as Json, ...RESULT }));

    expect(error).toBeInstanceOf(ContentRejectedError);
    expect(error).toMatchObject({ code: "22P05" });
    expect(await statusOf("drama_analyses", claimed.id)).toBe("processing");
  });

  it("refuses U+0000 in an episode's screenplay as a ContentRejectedError (22P05)", async () => {
    const userId = await createUser();
    const repo = createEpisodeRepository(admin);
    const episode = await repo.ensureEpisode(userId, await createStory(userId), 1);
    const claimed = await repo.claimVersion({
      userId,
      episodeId: episode.id,
      requestId: randomUUID(),
      kind: "episode",
      target: null,
      baseVersionId: null,
      storyVersionId: null,
      direction: null,
      creditsCharged: CREDIT_COSTS.GENERATE_EPISODE_SCRIPT,
      provider: "fake",
      model: "fake-model-1",
      promptVersion: AI_OPERATIONS.generateEpisodeScript.promptVersion,
      schemaVersion: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
    });
    if (!claimed || typeof claimed === "symbol") throw new Error("claimVersion failed");
    const script = sampleEpisodeScript(3);
    script.scenes[0].lines[0].text = "Fog\u0000 presses against the window.";

    const error = await rejection(
      repo.markCompleted(claimed.id, {
        content: script as unknown as Json,
        scriptText: renderScreenplay(script, { episodeNumber: 1 }),
        ...RESULT,
      }),
    );

    expect(error).toBeInstanceOf(ContentRejectedError);
    expect(error).toMatchObject({ code: "22P05" });
    expect(await statusOf("episode_versions", claimed.id)).toBe("processing");
  });
});
