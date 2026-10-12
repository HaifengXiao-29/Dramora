/**
 * Maintenance sweep integration test: the REAL sweep (lib/ops/maintenance.ts)
 * with its production dependencies — ops_unsettled_users over the service
 * role, each tool's settleUnfinished() and the credit service — against the
 * local Supabase stack. A user who never comes back has an interrupted
 * analysis, story generation and episode generation plus a failed analysis
 * whose refund didn't go through; one sweep fails and refunds each exactly
 * once, and a second sweep changes nothing. Media jobs (M11) are settled the
 * same way, database-only: claims a start request left behind and refunds
 * that didn't go through — never a job the media worker holds — and the
 * per-job cost view (ops_media_job_costs) shows each job's charge and refund
 * as the ledger has them. Media retention (P1.4) is off unless the Product
 * Owner sets days: the sweep reports it "skipped" and leaves even old files
 * alone (the retention rules themselves are tested in the media suite,
 * tests/integration/media.integration.test.ts, and scripts/db/media-test.sql).
 *
 * The sweep is limited to this test's users (the lookup is filtered), so it
 * never settles other rows of the local database.
 *
 * Run with: npm run test:integration   (reads .env.local)
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { deductCredits, getBalance, initializeCredits } from "@/lib/credits/service";
import {
  SWEEP_STALE_AFTER_MS,
  createMaintenanceDeps,
  runMaintenance,
  type MaintenanceDeps,
  type MaintenanceLimits,
} from "@/lib/ops/maintenance";
import type { Database } from "@/types/database";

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

// One page covers every user, so filtering the lookup to this test's users can't end paging early.
const LIMITS: MaintenanceLimits = { batchSize: 500, maxUsers: 500, concurrency: 4, timeBudgetMs: 40_000 };

describe.skipIf(!runnable)("maintenance sweep integration (local Supabase)", () => {
  let admin: SupabaseClient<Database>;
  const userIds: string[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
  });

  // Retention stays off here whatever .env.local says: with days set it would act on the whole local database.
  beforeEach(() => {
    vi.stubEnv("MEDIA_RETENTION_UNAPPROVED_DAYS", "");
    vi.stubEnv("MEDIA_RETENTION_APPROVED_DAYS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (userIds.length > 0) {
      await admin.from("episode_versions").delete().in("user_id", userIds);
      await admin.from("story_versions").delete().in("user_id", userIds);
      await admin.from("drama_analyses").delete().in("user_id", userIds);
    }
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  async function createUser(): Promise<string> {
    const { data, error } = await admin.auth.admin.createUser({
      email: `ops-${randomUUID()}@integration.test`,
      password: randomUUID(),
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    userIds.push(data.user.id);
    await initializeCredits(data.user.id);
    return data.user.id;
  }

  function sweepDeps(): MaintenanceDeps {
    const deps = createMaintenanceDeps();
    const mine = new Set(userIds);
    return {
      ...deps,
      findUnsettledUsers: async (...args) =>
        (await deps.findUnsettledUsers(...args)).filter((user) => mine.has(user.userId)),
      // The media files step drains every tombstone in the database: it is tested in the media suite
      // (tests/integration/media.integration.test.ts), whose own assertions a parallel drain here would race.
      drainMediaTombstones: async () => ({ removed: 0, failed: false }),
    };
  }

  async function single<T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
    const { data, error } = await query;
    if (error) throw error;
    if (data === null || data === undefined) throw new Error("no row");
    return data;
  }

  async function ledgerFor(userId: string, referenceId: string) {
    const { data, error } = await admin
      .from("credit_transactions")
      .select("type, amount")
      .eq("user_id", userId)
      .eq("reference_id", referenceId)
      .order("seq");
    if (error) throw error;
    return data;
  }

  async function charge(userId: string, referenceId: string) {
    await deductCredits({ userId, amount: 1, referenceId, type: "generation" });
  }

  it("fails and refunds the runs of a user who never returns, exactly once", async () => {
    const userId = await createUser();
    const startBalance = (await getBalance(userId))?.balance;
    const stale = new Date(Date.now() - SWEEP_STALE_AFTER_MS - 60_000).toISOString();
    const recent = new Date(Date.now() - 60_000).toISOString();
    const analysisRow = (updatedAt: string) => ({
      user_id: userId,
      request_id: randomUUID(),
      title: "Ops sweep",
      source_kind: "script",
      source_text: "INT. ROOFTOP - NIGHT",
      credits_charged: 1,
      provider: "fake",
      model: "fake-model-1",
      prompt_version: AI_OPERATIONS.analyzeDrama.promptVersion,
      schema_version: AI_OPERATIONS.analyzeDrama.schemaVersion,
      created_at: updatedAt,
      updated_at: updatedAt,
    });

    // An interrupted analysis, a failed one whose refund didn't go through, and one still running.
    const interrupted = await single(admin.from("drama_analyses").insert(analysisRow(stale)).select("id").single());
    const failed = await single(admin.from("drama_analyses").insert(analysisRow(stale)).select("id").single());
    const running = await single(admin.from("drama_analyses").insert(analysisRow(recent)).select("id").single());
    for (const { id } of [interrupted, failed, running]) await charge(userId, `analysis:${id}`);
    const { error: failError } = await admin
      .from("drama_analyses")
      .update({ status: "failed", error_code: "TIMEOUT" })
      .eq("id", failed.id);
    if (failError) throw failError;

    // An interrupted story generation and an interrupted episode generation.
    const story = await single(
      admin
        .from("stories")
        .insert({
          user_id: userId,
          request_id: randomUUID(),
          title: "Ops sweep story",
          premise: "A courier finds a letter that rewrites her past.",
          episode_count: 5,
          episode_length_seconds: 60,
        })
        .select("id")
        .single(),
    );
    const storyVersion = await single(
      admin
        .from("story_versions")
        .insert({
          user_id: userId,
          story_id: story.id,
          request_id: randomUUID(),
          kind: "story",
          brief: {},
          credits_charged: 1,
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.generateStoryBible.promptVersion,
          schema_version: AI_OPERATIONS.generateStoryBible.schemaVersion,
          created_at: stale,
          updated_at: stale,
        })
        .select("id")
        .single(),
    );
    await charge(userId, `story:${storyVersion.id}`);
    const episode = await single(
      admin.from("episodes").insert({ user_id: userId, story_id: story.id, episode_number: 1 }).select("id").single(),
    );
    const episodeVersion = await single(
      admin
        .from("episode_versions")
        .insert({
          user_id: userId,
          episode_id: episode.id,
          request_id: randomUUID(),
          kind: "episode",
          credits_charged: 1,
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.generateEpisodeScript.promptVersion,
          schema_version: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
          created_at: stale,
          updated_at: stale,
        })
        .select("id")
        .single(),
    );
    await charge(userId, `episode:${episodeVersion.id}`);
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 5);

    // ------------------------------------------------------------ first sweep
    const first = await runMaintenance(sweepDeps(), LIMITS);

    expect(first.ok).toBe(true);
    expect(first.settlement).toMatchObject({
      users: 1,
      runsFound: { analyses: 2, stories: 1, episodes: 1 },
      failedCalls: 0,
      lookupFailed: false,
      remainingUsers: 0,
    });
    expect(first.rateLimits.failed).toBe(false);

    const analyses = await single(
      admin.from("drama_analyses").select("id, status, error_code, credits_refunded").eq("user_id", userId),
    );
    const byId = new Map(analyses.map((row) => [row.id, row]));
    expect(byId.get(interrupted.id)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(byId.get(failed.id)).toMatchObject({ status: "failed", error_code: "TIMEOUT", credits_refunded: true });
    expect(byId.get(running.id)).toMatchObject({ status: "processing", credits_refunded: false });
    expect(
      await single(admin.from("story_versions").select("status, error_code, credits_refunded").eq("id", storyVersion.id).single()),
    ).toEqual({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(
      await single(
        admin.from("episode_versions").select("status, error_code, credits_refunded").eq("id", episodeVersion.id).single(),
      ),
    ).toEqual({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });

    const refunded = [
      `analysis:${interrupted.id}`,
      `analysis:${failed.id}`,
      `story:${storyVersion.id}`,
      `episode:${episodeVersion.id}`,
    ];
    for (const reference of refunded) {
      expect(await ledgerFor(userId, reference), reference).toEqual([
        { type: "generation", amount: -1 },
        { type: "refund", amount: 1 },
      ]);
    }
    expect(await ledgerFor(userId, `analysis:${running.id}`)).toEqual([{ type: "generation", amount: -1 }]);
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 1);

    // ----------------------------------------------------------- second sweep
    const second = await runMaintenance(sweepDeps(), LIMITS);

    expect(second.ok).toBe(true);
    expect(second.settlement).toMatchObject({ users: 0, remainingUsers: 0 });
    for (const reference of refunded) expect(await ledgerFor(userId, reference)).toHaveLength(2);
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 1);
  });

  it("settles media claims left behind and pending media refunds once, never touching a job the worker holds", async () => {
    const userId = await createUser();
    const startBalance = (await getBalance(userId))?.balance;
    const longAgo = new Date(Date.now() - 15 * 60_000).toISOString();
    const COST = 10;
    /**
     * A media job on its own character, as the media service claims it (status claimed). Each on a story of
     * its own: several stay in progress at once, and a story may have at most 2 (media_jobs_story_in_flight).
     */
    async function mediaJob(name: string, createdAt?: string): Promise<string> {
      const story = await single(
        admin
          .from("stories")
          .insert({
            user_id: userId,
            request_id: randomUUID(),
            title: "Ops sweep media",
            premise: "A courier finds a letter that rewrites her past.",
            episode_count: 5,
            episode_length_seconds: 60,
          })
          .select("id")
          .single(),
      );
      const character = await single(
        admin.from("media_characters").insert({ user_id: userId, story_id: story.id, display_name: name }).select("id").single(),
      );
      const job = await single(
        admin
          .from("media_jobs")
          .insert({
            user_id: userId,
            request_id: randomUUID(),
            kind: "character_reference",
            character_id: character.id,
            credits_charged: COST,
            estimate_usd_micros: 33_600,
            provider: "fake-image",
            model: "fake-image-1",
            price_version: "fake-image-2026-10",
            input: { v: 1 },
            ...(createdAt ? { created_at: createdAt } : {}),
          })
          .select("id")
          .single(),
      );
      return job.id;
    }
    const chargeMedia = (jobId: string) =>
      deductCredits({
        userId,
        amount: COST,
        referenceId: `media_job:${jobId}`,
        type: "generation",
        metadata: { media_job_id: jobId, operation: "image" },
      });
    async function setStatus(jobId: string, status: "queued" | "failed" | "cancelled", errorCode?: string) {
      const { error } = await admin
        .from("media_jobs")
        .update({ status, ...(errorCode ? { error_code: errorCode } : {}) })
        .eq("id", jobId);
      if (error) throw error;
    }

    // A start request that charged and then died before queueing, and one that died before charging.
    const chargedClaim = await mediaJob("Mara Quinn", longAgo);
    await chargeMedia(chargedClaim);
    const unchargedClaim = await mediaJob("Elias Venn", longAgo);
    // Failed and cancelled jobs whose refunds didn't go through.
    const failed = await mediaJob("Juno Park");
    await chargeMedia(failed);
    await setStatus(failed, "failed", "PROVIDER_FAILED");
    const cancelled = await mediaJob("Ada Reyes");
    await chargeMedia(cancelled);
    await setStatus(cancelled, "cancelled");
    // Not the sweep's: a claim whose start request may still be running, and a queued job (the worker's), however old.
    const recentClaim = await mediaJob("Tomas Hale");
    await chargeMedia(recentClaim);
    const queued = await mediaJob("Iris Vale", longAgo);
    await chargeMedia(queued);
    await setStatus(queued, "queued");
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 5 * COST);

    // ------------------------------------------------------------ first sweep
    const first = await runMaintenance(sweepDeps(), LIMITS);

    expect(first.ok).toBe(true);
    expect(first.settlement).toMatchObject({
      users: 1,
      runsFound: { analyses: 0, stories: 0, episodes: 0, media: 4 },
      failedCalls: 0,
      lookupFailed: false,
      remainingUsers: 0,
    });
    const jobs = await single(
      admin.from("media_jobs").select("id, status, error_code, credits_refunded").eq("user_id", userId),
    );
    const byId = new Map(jobs.map((row) => [row.id, row]));
    expect(byId.get(chargedClaim)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(byId.get(unchargedClaim)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
    expect(byId.get(failed)).toMatchObject({ status: "failed", error_code: "PROVIDER_FAILED", credits_refunded: true });
    expect(byId.get(cancelled)).toMatchObject({ status: "cancelled", error_code: "CANCELLED", credits_refunded: true });
    expect(byId.get(recentClaim)).toMatchObject({ status: "claimed", credits_refunded: false });
    expect(byId.get(queued)).toMatchObject({ status: "queued", credits_refunded: false });

    for (const jobId of [chargedClaim, failed, cancelled]) {
      expect(await ledgerFor(userId, `media_job:${jobId}`), jobId).toEqual([
        { type: "generation", amount: -COST },
        { type: "refund", amount: COST },
      ]);
    }
    expect(await ledgerFor(userId, `media_job:${unchargedClaim}`)).toEqual([]);
    expect(await ledgerFor(userId, `media_job:${recentClaim}`)).toEqual([{ type: "generation", amount: -COST }]);
    expect(await ledgerFor(userId, `media_job:${queued}`)).toEqual([{ type: "generation", amount: -COST }]);
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 2 * COST);

    // The per-job reconciliation view shows what the ledger has for each job (not the job's flag alone).
    const { data: costs, error: costsError } = await admin
      .from("ops_media_job_costs")
      .select("job_id, status, price_credits, credits_charged, credits_refunded, refund_recorded, estimate_usd_micros")
      .eq("user_id", userId);
    expect(costsError).toBeNull();
    const costOf = new Map((costs ?? []).map((row) => [row.job_id, row]));
    expect(costOf.size).toBe(6);
    for (const jobId of [chargedClaim, failed, cancelled]) {
      expect(costOf.get(jobId), jobId).toMatchObject({ price_credits: COST, credits_charged: COST, credits_refunded: COST, refund_recorded: true });
    }
    expect(costOf.get(unchargedClaim)).toMatchObject({ credits_charged: 0, credits_refunded: 0, refund_recorded: true });
    for (const jobId of [recentClaim, queued]) {
      expect(costOf.get(jobId), jobId).toMatchObject({ credits_charged: COST, credits_refunded: 0, refund_recorded: false });
    }
    expect(costOf.get(queued)).toMatchObject({ status: "queued", estimate_usd_micros: 33_600 });

    // ----------------------------------------------------------- second sweep
    const second = await runMaintenance(sweepDeps(), LIMITS);

    expect(second.ok).toBe(true);
    expect(second.settlement).toMatchObject({ users: 0, remainingUsers: 0 });
    for (const jobId of [chargedClaim, failed, cancelled]) expect(await ledgerFor(userId, `media_job:${jobId}`)).toHaveLength(2);
    expect((await getBalance(userId))?.balance).toBe(startBalance! - 2 * COST);
  });

  it("leaves media files alone while retention is off (the default) and reports the step skipped", async () => {
    const userId = await createUser();
    const story = await single(
      admin
        .from("stories")
        .insert({
          user_id: userId,
          request_id: randomUUID(),
          title: "Ops sweep retention",
          premise: "A courier finds a letter that rewrites her past.",
          episode_count: 5,
          episode_length_seconds: 60,
        })
        .select("id")
        .single(),
    );
    const character = await single(
      admin.from("media_characters").insert({ user_id: userId, story_id: story.id, display_name: "Mara Quinn" }).select("id").single(),
    );
    // Years old, but younger than the longest rule (3650 days): a parallel retention test with that rule never takes it.
    const createdAt = new Date(Date.now() - 3_000 * 86_400_000).toISOString();
    const asset = await single(
      admin
        .from("media_assets")
        .insert({
          user_id: userId,
          story_id: story.id,
          kind: "character_reference",
          character_id: character.id,
          bucket: "media",
          path: `ops-itest/${randomUUID()}.png`,
          mime: "image/png",
          byte_size: 100,
          width: 768,
          height: 1376,
          sha256: "a".repeat(64),
          created_at: createdAt,
        })
        .select("id, path")
        .single(),
    );
    const ledger = async () =>
      (await admin.from("credit_transactions").select("type, amount, reference_id").eq("user_id", userId).order("seq")).data;
    const ledgerBefore = await ledger();
    expect(ledgerBefore?.length).toBeGreaterThan(0); // the signup grant

    const summary = await runMaintenance(sweepDeps(), LIMITS);

    expect(summary.ok).toBe(true);
    expect(summary.mediaRetention).toEqual({
      status: "skipped",
      unapprovedDays: null,
      approvedDays: null,
      unapproved: null,
      approved: null,
      more: false,
    });
    expect(await single(admin.from("media_assets").select("status, created_at").eq("id", asset.id).single())).toMatchObject({
      status: "ready",
    });
    const { data: tombstones } = await admin.from("media_storage_tombstones").select("path").eq("path", asset.path);
    expect(tombstones).toEqual([]);
    expect(await ledger()).toEqual(ledgerBefore);
  });
});
