/**
 * Drama Analyzer integration tests: the REAL analyzer service, repository,
 * credit service and database (local Supabase stack), with the AI provider
 * replaced by a scriptable fake (tests/support/fake-ai.ts). No network calls
 * to an AI vendor and no API key are needed.
 *
 * Reads (lib/db/analyses.ts) run through real signed-in RLS clients; only the
 * session lookup is substituted, so RLS stays the final authority.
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
import { parseDramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import { AnalyzerError } from "@/lib/analyzer/errors";
import { createAnalyzerRepository, type AnalyzerRepository } from "@/lib/analyzer/repository";
import { createAnalyzerService, type AnalyzeRequest } from "@/lib/analyzer/service";
import { ANALYSIS_STALE_AFTER_MS } from "@/lib/config/analyzer";
import { CREDIT_COSTS, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { RATE_LIMITS } from "@/lib/config/rate-limits";
import { deductCredits, getBalance, grantCredits, initializeCredits, refundCredits } from "@/lib/credits/service";
import { getAnalysis, listAnalyses } from "@/lib/db/analyses";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import type { Database, Json } from "@/types/database";

import { SAMPLE_SOURCE } from "../support/drama-source";
import { FakeAIProvider, sampleAnalysis } from "../support/fake-ai";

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

const OPERATION = AI_OPERATIONS.analyzeDrama;
const COST = CREDIT_COSTS.ANALYZE_DRAMA;

type TestUser = { id: string; email: string; password: string };
type AnalysisInsert = Database["public"]["Tables"]["drama_analyses"]["Insert"];

describe.skipIf(!runnable)("analyzer integration (local Supabase + fake AI)", () => {
  let admin: SupabaseClient<Database>;
  let repo: AnalyzerRepository;
  const users: TestUser[] = [];

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    repo = createAnalyzerRepository(admin);
  });

  afterEach(() => {
    session.context = null;
  });

  afterAll(async () => {
    const ids = users.map((user) => user.id);
    if (ids.length > 0) await admin.from("drama_analyses").delete().in("user_id", ids);
    // Cascades to projects, credits and anything else the users own.
    for (const id of ids) await admin.auth.admin.deleteUser(id);
  });

  // ------------------------------------------------------------------ helpers

  async function createUser(): Promise<TestUser> {
    const email = `analyzer-${randomUUID()}@integration.test`;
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

  /** Makes `client` the session that lib/db/analyses.ts reads with, claiming to be `userId`. */
  function useSession(client: SupabaseClient<Database>, userId: string) {
    session.context = { supabase: client as unknown as AuthContext["supabase"], user: { id: userId, email: null } };
  }

  function makeService(provider: FakeAIProvider | null) {
    return createAnalyzerService({
      provider: () => provider,
      repo,
      deductCredits,
      refundCredits,
      // The production quota: running runs counted in the database, budgets in rate_limit_counters.
      quota: getAIQuota(),
      now: () => new Date(),
    });
  }

  function analyzeRequest(user: TestUser, overrides: Partial<AnalyzeRequest> = {}): AnalyzeRequest {
    return {
      userId: user.id,
      requestId: randomUUID(),
      projectId: null,
      title: "Signed in Rain",
      sourceKind: "transcript",
      genre: "romance",
      sourceText: SAMPLE_SOURCE,
      ...overrides,
    };
  }

  async function createProject(user: TestUser): Promise<string> {
    const { data, error } = await admin
      .from("projects")
      .insert({ user_id: user.id, name: "Analyzer test project" })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  /** Writes a row directly (service role), as an interrupted or older request would have left it. */
  async function insertAnalysis(user: TestUser, values: Partial<AnalysisInsert> = {}): Promise<string> {
    const { data, error } = await admin
      .from("drama_analyses")
      .insert({
        user_id: user.id,
        request_id: randomUUID(),
        title: "Direct row",
        source_kind: "script",
        source_text: SAMPLE_SOURCE,
        credits_charged: COST,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: OPERATION.promptVersion,
        schema_version: OPERATION.schemaVersion,
        ...values,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  async function analysisRow(id: string) {
    const { data, error } = await admin.from("drama_analyses").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function analysesOf(userId: string) {
    const { data, error } = await admin.from("drama_analyses").select("id, request_id, status").eq("user_id", userId);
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

  /** Ledger entries for one analysis (reference "analysis:{id}"). */
  async function chargesFor(userId: string, analysisId: string) {
    return (await ledger(userId))
      .filter((entry) => entry.reference_id === `analysis:${analysisId}`)
      .map(({ type, amount }) => ({ type, amount }));
  }

  async function balanceOf(userId: string) {
    return (await getBalance(userId))?.balance;
  }

  // ------------------------------------------------------------ paid workflow

  describe("paid analysis workflow", () => {
    it("charges exactly the analysis cost once and stores a valid completed analysis", async () => {
      const user = await createUser();
      const ai = new FakeAIProvider();
      const request = analyzeRequest(user);

      const outcome = await makeService(ai).analyze(request);

      expect(outcome).toMatchObject({ status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - COST);
      expect(await chargesFor(user.id, outcome.analysisId)).toEqual([{ type: "generation", amount: -COST }]);
      expect(ai.requests).toHaveLength(1);
      expect(ai.requests[0]).toMatchObject({
        operation: "analyzeDrama",
        maxOutputTokens: OPERATION.maxOutputTokens,
        timeoutMs: OPERATION.timeoutMs,
      });

      const row = await analysisRow(outcome.analysisId);
      expect(row).toMatchObject({
        user_id: user.id,
        request_id: request.requestId,
        project_id: null,
        title: request.title,
        source_kind: "transcript",
        genre: "romance",
        source_text: SAMPLE_SOURCE,
        source_chars: SAMPLE_SOURCE.length,
        status: "completed",
        error_code: null,
        credits_charged: COST,
        credits_refunded: false,
        provider: "fake",
        model: "fake-model-1",
        prompt_version: OPERATION.promptVersion,
        schema_version: OPERATION.schemaVersion,
        input_tokens: 1200,
        output_tokens: 900,
      });
      expect(row?.completed_at).not.toBeNull();
      expect(row?.latency_ms).toBeGreaterThanOrEqual(0);
      const stored = parseDramaAnalysis(row?.analysis);
      expect(stored.success).toBe(true);
      expect(stored.data).toEqual(sampleAnalysis());
    });

    it("charges a repeated request id once and returns the same analysis", async () => {
      const user = await createUser();
      const ai = new FakeAIProvider();
      const service = makeService(ai);
      const request = analyzeRequest(user);

      const first = await service.analyze(request);
      const again = await service.analyze(request);
      const thirdTime = await service.analyze({ ...request, title: "Edited title" });

      expect(again).toEqual({ analysisId: first.analysisId, status: "completed", replayed: true });
      expect(thirdTime).toEqual(again);
      expect(ai.requests).toHaveLength(1);
      expect(await analysesOf(user.id)).toHaveLength(1);
      expect((await analysisRow(first.analysisId))?.title).toBe("Signed in Rain");
      expect(await chargesFor(user.id, first.analysisId)).toEqual([{ type: "generation", amount: -COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - COST);
    });

    it("charges concurrent duplicates of one request once (one row, one AI call)", async () => {
      const user = await createUser();
      const ai = new FakeAIProvider();
      ai.latencyMs = 300;
      const service = makeService(ai);
      const request = analyzeRequest(user);

      const outcomes = await Promise.all(Array.from({ length: 6 }, () => service.analyze(request)));

      expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
      expect(new Set(outcomes.map((outcome) => outcome.analysisId)).size).toBe(1);
      const [analysisId] = outcomes.map((outcome) => outcome.analysisId);
      expect(ai.requests).toHaveLength(1);
      expect(await analysesOf(user.id)).toEqual([{ id: analysisId, request_id: request.requestId, status: "completed" }]);
      expect(await chargesFor(user.id, analysisId)).toEqual([{ type: "generation", amount: -COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - COST);
    });

    it("saves the analysis when the first output is invalid and the retry is valid", async () => {
      const user = await createUser();
      const ai = new FakeAIProvider().respondWith({ overview: "not an analysis" });

      const outcome = await makeService(ai).analyze(analyzeRequest(user));

      expect(outcome.status).toBe("completed");
      expect(ai.requests).toHaveLength(2);
      const row = await analysisRow(outcome.analysisId);
      expect(parseDramaAnalysis(row?.analysis).success).toBe(true);
      // Usage is summed over both attempts; the user pays once.
      expect(row).toMatchObject({ input_tokens: 2400, output_tokens: 1800, credits_refunded: false });
      expect(await chargesFor(user.id, outcome.analysisId)).toEqual([{ type: "generation", amount: -COST }]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - COST);
    });

    it("refuses to start when AI isn't configured (no row, no charge)", async () => {
      const user = await createUser();
      await expect(makeService(null).analyze(analyzeRequest(user))).rejects.toMatchObject({
        code: "ANALYZER_UNAVAILABLE",
      });
      expect(await analysesOf(user.id)).toEqual([]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    });
  });

  // ---------------------------------------------------------------- failures

  describe("failures and refunds", () => {
    it.each([
      { name: "a provider timeout", script: (ai: FakeAIProvider) => ai.failWith("TIMEOUT"), errorCode: "TIMEOUT", userError: "ANALYSIS_FAILED" },
      { name: "a rate limit", script: (ai: FakeAIProvider) => ai.failWith("RATE_LIMITED"), errorCode: "RATE_LIMITED", userError: "ANALYZER_BUSY" },
      { name: "a refusal", script: (ai: FakeAIProvider) => ai.failWith("REFUSED"), errorCode: "REFUSED", userError: "ANALYSIS_FAILED" },
      {
        name: "invalid output twice",
        script: (ai: FakeAIProvider) => ai.respondWith({}).respondWith({ overview: null }),
        errorCode: "INVALID_OUTPUT",
        userError: "ANALYSIS_FAILED",
      },
      {
        name: "an unexpected crash",
        script: (ai: FakeAIProvider) => ai.crashWith(new Error("socket hang up")),
        errorCode: "INTERNAL",
        userError: "ANALYSIS_FAILED",
      },
    ])("refunds the charge and records the failure after $name", async ({ script, errorCode, userError }) => {
      const user = await createUser();
      const ai = new FakeAIProvider();
      script(ai);
      const service = makeService(ai);
      const request = analyzeRequest(user);

      const error = await service.analyze(request).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AnalyzerError);
      expect((error as AnalyzerError).code).toBe(userError);

      const [row] = await analysesOf(user.id);
      expect(row.status).toBe("failed");
      expect(await analysisRow(row.id)).toMatchObject({
        error_code: errorCode,
        credits_charged: COST,
        credits_refunded: true,
        analysis: null,
        // What the answered attempts cost (the fake reports 1200/900 per answer); unknown without an answer.
        input_tokens: errorCode === "INVALID_OUTPUT" ? 2400 : null,
        output_tokens: errorCode === "INVALID_OUTPUT" ? 1800 : null,
      });
      expect(await chargesFor(user.id, row.id)).toEqual([
        { type: "generation", amount: -COST },
        { type: "refund", amount: COST },
      ]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);

      // Re-sending the same request reports the failure; nothing moves again.
      const replay = await service.analyze(request);
      expect(replay).toEqual({ analysisId: row.id, status: "failed", replayed: true });
      expect(await chargesFor(user.id, row.id)).toHaveLength(2);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    });

    it("refuses without a row or a charge when credits are insufficient; the same request works after a top-up", async () => {
      const user = await createUser();
      // Leave one credit less than an analysis costs.
      await deductCredits({ userId: user.id, amount: FREE_SIGNUP_CREDITS - COST + 1, referenceId: `drain-${user.id}` });
      const ledgerBefore = await ledger(user.id);
      const ai = new FakeAIProvider();
      const service = makeService(ai);
      const request = analyzeRequest(user);

      await expect(service.analyze(request)).rejects.toMatchObject({ code: "INSUFFICIENT_CREDITS" });

      expect(ai.requests).toHaveLength(0);
      expect(await analysesOf(user.id)).toEqual([]);
      expect(await ledger(user.id)).toEqual(ledgerBefore);
      expect(await balanceOf(user.id)).toBe(COST - 1);

      // The unstarted request was removed, so its id is free to run once paid for.
      await grantCredits({ userId: user.id, amount: 1, type: "admin_grant", referenceId: `topup-${user.id}` });
      const outcome = await service.analyze(request);
      expect(outcome).toMatchObject({ status: "completed", replayed: false });
      expect(await balanceOf(user.id)).toBe(0);
    });

    it("fails and refunds an interrupted request exactly once, leaving running requests alone", async () => {
      const user = await createUser();
      const interrupted = await insertAnalysis(user, {
        updated_at: new Date(Date.now() - ANALYSIS_STALE_AFTER_MS - 60_000).toISOString(),
      });
      await deductCredits({ userId: user.id, amount: COST, referenceId: `analysis:${interrupted}`, type: "generation" });
      const running = await insertAnalysis(user);
      await deductCredits({ userId: user.id, amount: COST, referenceId: `analysis:${running}`, type: "generation" });
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - 2 * COST);

      // A new analysis settles first; concurrent recovery passes race it.
      const service = makeService(new FakeAIProvider());
      const [outcome] = await Promise.all([
        service.analyze(analyzeRequest(user)),
        service.settleUnfinished(user.id),
        service.settleUnfinished(user.id),
      ]);
      await service.settleUnfinished(user.id);

      expect(await analysisRow(interrupted)).toMatchObject({
        status: "failed",
        error_code: "INTERRUPTED",
        credits_refunded: true,
      });
      expect(await chargesFor(user.id, interrupted)).toEqual([
        { type: "generation", amount: -COST },
        { type: "refund", amount: COST },
      ]);
      expect((await analysisRow(running))?.status).toBe("processing");
      expect(await chargesFor(user.id, running)).toEqual([{ type: "generation", amount: -COST }]);
      expect(outcome.status).toBe("completed");
      // Interrupted: charged and refunded. Running: charged. New: charged.
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - 2 * COST);
    });

    it("retries refunds that didn't go through, and settles failures that were never charged", async () => {
      const user = await createUser();
      const charged = await insertAnalysis(user, { status: "failed", error_code: "TIMEOUT", credits_refunded: false });
      await deductCredits({ userId: user.id, amount: COST, referenceId: `analysis:${charged}`, type: "generation" });
      const uncharged = await insertAnalysis(user, {
        status: "failed",
        error_code: "CREDITS_FAILED",
        credits_refunded: false,
      });
      // Claimed just now: its charge might still be landing, so "no charge" isn't final yet.
      const recent = await insertAnalysis(user, { status: "failed", error_code: "CREDITS_FAILED", credits_refunded: false });
      // "No charge to refund" is final only for requests older than the stale threshold.
      const { error } = await admin
        .from("drama_analyses")
        .update({ created_at: new Date(Date.now() - ANALYSIS_STALE_AFTER_MS - 60_000).toISOString() })
        .eq("id", uncharged);
      if (error) throw error;
      const service = makeService(new FakeAIProvider());

      await Promise.all([service.settleUnfinished(user.id), service.settleUnfinished(user.id)]);
      await service.settleUnfinished(user.id);

      expect((await analysisRow(recent))?.credits_refunded).toBe(false);

      expect((await analysisRow(charged))?.credits_refunded).toBe(true);
      expect(await chargesFor(user.id, charged)).toEqual([
        { type: "generation", amount: -COST },
        { type: "refund", amount: COST },
      ]);
      expect((await analysisRow(uncharged))?.credits_refunded).toBe(true);
      expect(await chargesFor(user.id, uncharged)).toEqual([]);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS);
    });
  });

  // ---------------------------------------------------------------- security

  describe("per-user limits (real counters)", () => {
    async function counter(bucket: string, userId: string) {
      const { data, error } = await admin.from("rate_limit_counters").select("count").eq("bucket", bucket).eq("subject", userSubject(userId));
      if (error) throw error;
      return data.reduce((sum, row) => sum + row.count, 0);
    }

    it("counts attempts and refused-content failures per user, and stores what a failed run cost", async () => {
      const user = await createUser();
      const ai = new FakeAIProvider().respondWith(sampleAnalysis()).failWith("OUTPUT_TOO_LONG", { inputTokens: 4000, outputTokens: 16_000 });
      const service = makeService(ai);

      await service.analyze(analyzeRequest(user));
      const error = await service.analyze(analyzeRequest(user)).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: "ANALYSIS_FAILED" });
      expect(await counter("ai_attempts", user.id)).toBe(2);
      expect(await counter("ai_failures", user.id)).toBe(1);
      const failed = (await analysesOf(user.id)).find((row) => row.status === "failed")!;
      expect(await analysisRow(failed.id)).toMatchObject({ error_code: "OUTPUT_TOO_LONG", input_tokens: 4000, output_tokens: 16_000 });
    });

    it("refuses a new run while the maximum are processing, without a row or a charge; stale runs don't count", async () => {
      const user = await createUser();
      for (let i = 0; i < RATE_LIMITS.aiInFlight.limit - 1; i++) await insertAnalysis(user, { status: "processing" });
      // Interrupted long ago: it's settled before the check and doesn't count.
      const stale = new Date(Date.now() - ANALYSIS_STALE_AFTER_MS - 60_000).toISOString();
      await insertAnalysis(user, { status: "processing", created_at: stale, updated_at: stale });
      const service = makeService(new FakeAIProvider());

      // One slot left: this run takes it.
      await expect(service.analyze(analyzeRequest(user))).resolves.toMatchObject({ status: "completed" });

      await insertAnalysis(user, { status: "processing" });
      const before = await balanceOf(user.id);
      const ai = new FakeAIProvider();
      const error = await makeService(ai).analyze(analyzeRequest(user)).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: "RUNNING_LIMIT" });
      expect(ai.requests).toHaveLength(0);
      expect((await analysesOf(user.id)).length).toBe(RATE_LIMITS.aiInFlight.limit + 2);
      expect(await balanceOf(user.id)).toBe(before);
    });

    it("pauses new runs once the day's failure budget is used up, but still replays a submitted request", async () => {
      const user = await createUser();
      const service = makeService(new FakeAIProvider());
      const request = analyzeRequest(user);
      const first = await service.analyze(request);
      expect(await consumeRateLimit("aiFailures", userSubject(user.id), RATE_LIMITS.aiFailures.limit)).toBe(true);

      const error = await service.analyze(analyzeRequest(user)).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: "FAILURE_LIMIT" });
      await expect(service.analyze(request)).resolves.toEqual({ analysisId: first.analysisId, status: "completed", replayed: true });
      expect((await analysesOf(user.id)).length).toBe(1);
      expect(await balanceOf(user.id)).toBe(FREE_SIGNUP_CREDITS - COST);
    });
  });

  describe("security (signed-in users via the Data API)", () => {
    it("users read only their own analyses and can never write them", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const projectId = await createProject(owner);
      const { analysisId } = await makeService(new FakeAIProvider()).analyze(analyzeRequest(owner, { projectId }));

      const otherClient = await signedInClient(other);
      const lookup = await otherClient.from("drama_analyses").select("id, title, analysis").eq("id", analysisId);
      expect(lookup.error).toBeNull();
      expect(lookup.data).toEqual([]);
      const everything = await otherClient.from("drama_analyses").select("id");
      expect(everything.data).toEqual([]);

      const ownerClient = await signedInClient(owner);
      const own = await ownerClient.from("drama_analyses").select("id, project_id, status, analysis");
      expect(own.error).toBeNull();
      expect(own.data).toHaveLength(1);
      expect(own.data?.[0]).toMatchObject({ id: analysisId, project_id: projectId, status: "completed" });
      expect(own.data?.[0].analysis).toEqual(sampleAnalysis());

      for (const column of ["request_id", "provider", "model", "input_tokens", "output_tokens", "latency_ms"] as const) {
        const internal = await ownerClient.from("drama_analyses").select(column);
        expect(internal.error?.code, column).toBe("42501");
      }
      const wildcard = await ownerClient.from("drama_analyses").select("*");
      expect(wildcard.error?.code).toBe("42501");

      const update = await ownerClient
        .from("drama_analyses")
        .update({ status: "failed", error_code: "X", credits_refunded: false })
        .eq("id", analysisId);
      expect(update.error?.code).toBe("42501");
      const insert = await ownerClient.from("drama_analyses").insert({
        user_id: owner.id,
        request_id: randomUUID(),
        title: "Free analysis",
        source_text: SAMPLE_SOURCE,
        status: "completed",
        analysis: sampleAnalysis() as unknown as Json,
        prompt_version: OPERATION.promptVersion,
        schema_version: OPERATION.schemaVersion,
      });
      expect(insert.error?.code).toBe("42501");
      const remove = await ownerClient.from("drama_analyses").delete().eq("id", analysisId);
      expect(remove.error?.code).toBe("42501");

      const anon = createClient<Database>(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
      const anonymous = await anon.from("drama_analyses").select("id");
      expect(anonymous.error?.code).toBe("42501");

      expect((await analysisRow(analysisId))?.status).toBe("completed");
    });

    it("an analysis can't be attached to another user's project (the database enforces it)", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const projectId = await createProject(owner);

      await expect(
        repo.claimRequest({
          userId: other.id,
          requestId: randomUUID(),
          projectId,
          title: "Into someone else's project",
          sourceKind: "script",
          genre: null,
          sourceText: SAMPLE_SOURCE,
          creditsCharged: COST,
          provider: "fake",
          model: "fake-model-1",
          promptVersion: OPERATION.promptVersion,
          schemaVersion: OPERATION.schemaVersion,
        }),
      ).rejects.toThrow(/23503/);

      // Even if the action's project check were bypassed, the service charges nothing.
      const ai = new FakeAIProvider();
      await expect(makeService(ai).analyze(analyzeRequest(other, { projectId }))).rejects.toThrow();
      expect(ai.requests).toHaveLength(0);
      expect(await analysesOf(other.id)).toEqual([]);
      expect(await ledger(other.id)).toEqual([
        { type: "initial_grant", amount: FREE_SIGNUP_CREDITS, reference_id: expect.any(String) },
      ]);
      expect(await balanceOf(other.id)).toBe(FREE_SIGNUP_CREDITS);
    });

    it("history and detail reads return only the signed-in user's analyses", async () => {
      const [owner, other] = [await createUser(), await createUser()];
      const projectId = await createProject(owner);
      const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
      const analysis = sampleAnalysis() as unknown as Json;

      const older = await insertAnalysis(owner, {
        project_id: projectId,
        status: "completed",
        analysis,
        completed_at: at(30),
        created_at: at(30),
      });
      // Two rows with the same timestamp: the id breaks the tie.
      const tiedAt = at(20);
      const tied = [
        await insertAnalysis(owner, { created_at: tiedAt }),
        await insertAnalysis(owner, { created_at: tiedAt, status: "failed", error_code: "TIMEOUT", credits_refunded: true }),
      ].sort().reverse();
      // Completed, but the stored JSON no longer matches the schema.
      const unreadable = await insertAnalysis(owner, {
        status: "completed",
        analysis: { overview: {} },
        completed_at: at(40),
        created_at: at(40),
      });
      const othersAnalysis = await insertAnalysis(other, { status: "completed", analysis, created_at: at(10) });

      const ownerClient = await signedInClient(owner);
      useSession(ownerClient, owner.id);

      const firstPage = await listAnalyses({ limit: 2 });
      expect(firstPage.items.map((item) => item.id)).toEqual(tied);
      expect(firstPage.nextCursor).not.toBeNull();
      const secondPage = await listAnalyses({ limit: 2, cursor: firstPage.nextCursor! });
      expect(secondPage.items.map((item) => item.id)).toEqual([older, unreadable]);
      expect(secondPage.nextCursor).toBeNull();

      const all = await listAnalyses();
      expect(all.items.map((item) => item.id)).not.toContain(othersAnalysis);
      expect(all.items).toHaveLength(4);
      expect(all.items.find((item) => item.id === older)).toMatchObject({
        projectId,
        status: "completed",
        creditsCharged: COST,
        sourceChars: SAMPLE_SOURCE.length,
        sourcePreview: SAMPLE_SOURCE.replace(/\s+/g, " ").slice(0, 160),
      });

      const byProject = await listAnalyses({ projectId });
      expect(byProject.items.map((item) => item.id)).toEqual([older]);

      const detail = await getAnalysis(older);
      expect(detail).toMatchObject({ id: older, status: "completed", sourceText: SAMPLE_SOURCE, errorCode: null });
      expect(detail?.analysis).toEqual(sampleAnalysis());
      expect(await getAnalysis(unreadable)).toMatchObject({ status: "completed", analysis: null });
      expect(await getAnalysis(othersAnalysis)).toBeNull();
      expect(await getAnalysis("not-a-uuid")).toBeNull();

      // RLS is the final authority: another user's session claiming the
      // owner's id still sees nothing of the owner's.
      const otherClient = await signedInClient(other);
      useSession(otherClient, owner.id);
      expect((await listAnalyses()).items).toEqual([]);
      expect(await getAnalysis(older)).toBeNull();

      useSession(otherClient, other.id);
      expect((await listAnalyses()).items.map((item) => item.id)).toEqual([othersAnalysis]);
      expect(await getAnalysis(older)).toBeNull();
    });
  });
});
