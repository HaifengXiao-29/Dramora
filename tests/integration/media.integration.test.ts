/**
 * M11 P1.1 / P1.2 media integration tests: the REAL media service and worker
 * (lib/media/*) against the local Supabase stack — media tables and their
 * triggers, media_claim_jobs / media_reserve_spend, the credit ledger
 * (deduct_credits / refund_credits), rate-limit counters, the invite-only
 * media_access table and Supabase Storage (the private "media" bucket) — with
 * the providers replaced by the scriptable fakes (tests/support/fake-media.ts)
 * or, once, the local image simulator. Nothing calls a provider over the
 * network, no provider key exists (GEMINI_API_KEY is blanked for every test),
 * nothing costs money.
 *
 * P1.2 adds character references: saving a profile (compare-and-swap on
 * profile_revision) → generating a reference from the revision the page
 * showed → approving it, the stale-page and empty-appearance refusals (before
 * any charge; after a claim the claim is undone), media_access failing closed
 * under real RLS, the approval rules (the service's and the database's), the
 * page's RLS reads (lib/db/media.ts) with a real session, and cancelling,
 * settling and serving files for a user whose access was withdrawn.
 *
 * Delivery goes through the real route handler (GET /api/media/assets/[id])
 * with real session cookies: users sign in through the app's own server
 * client (lib/supabase/server.ts → @supabase/ssr), the cookies it writes are
 * sent back with the request, and getAuthContext() verifies them with
 * Supabase Auth. Only Next.js's request scope is stood in for (next/headers
 * reads the test request's cookies; connection() is a no-op).
 *
 * Needs the local stack WITH Storage:
 *   npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor
 * Run with: npm run test:integration   (reads .env.local; local URLs only)
 *
 * Creates throwaway users and deletes them, their files, spend rows and
 * rate-limit counters afterwards.
 */
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { inflateSync } from "node:zlib";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Next.js's request scope, for the route handler and the server Supabase client.
const request = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...request.cookies].map(([name, value]) => ({ name, value })),
    get: (name: string) => (request.cookies.has(name) ? { name, value: request.cookies.get(name) as string } : undefined),
    has: (name: string) => request.cookies.has(name),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (options?.maxAge === 0) request.cookies.delete(name);
      else request.cookies.set(name, value);
    },
    delete: (name: string) => request.cookies.delete(name),
  }),
  headers: async () => request.headers,
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => undefined,
}));

import { GET as getAssetRoute } from "@/app/api/media/assets/[id]/route";
import { sessionCookieName } from "@/lib/auth/stored-session";
import { MEDIA_CREDIT_COSTS, mediaJobCost } from "@/lib/config/credits";
import { MEDIA_LIMITS, MEDIA_MIME } from "@/lib/config/media";
import { listStoryCharacterMedia } from "@/lib/db/media";
import { MEDIA_TIMINGS, getMediaConfig, getMediaImageProviderKind, getMediaProviders } from "@/lib/media/config";
import { MediaError, type MediaErrorCode, type MediaFailureCode } from "@/lib/media/errors";
import { SIMULATED_IMAGE_PROVIDER_NAME, createSimulatedImageProvider } from "@/lib/media/providers/simulated-image";
import { isMediaRuleError } from "@/lib/media/repository";
import { MEDIA_BUCKET, MediaStorageError, isMediaStorageError, mediaPath } from "@/lib/media/storage";
import { validateImage, validateVideo } from "@/lib/media/validate";
import { deliverLateResult, handleMediaCallback } from "@/lib/media/worker";
import { createMaintenanceDeps } from "@/lib/ops/maintenance";
import { createClient as createServerSupabase } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

import {
  FAKE_IMAGE_PRICES,
  FAKE_RESULT_HOST,
  FAKE_VIDEO_PRICES_PER_SECOND,
  FakeVideoProvider,
  NOT_MEDIA,
  mp4Bytes,
  pngBytes,
} from "../support/fake-media";
import {
  ACCESS_GRANTED_BY,
  NO_REAL_PROVIDER_ENV,
  ROOMY_CAP_ENV,
  anonKey,
  clientOptions,
  createFixtures,
  createRig,
  runnable,
  serviceKey,
  sha256,
  url,
  type Fixtures,
  type Rig,
  type RigOptions,
  type TestUser,
} from "./media-support";

const IMAGE_COST = MEDIA_CREDIT_COSTS.IMAGE;
const CLIP_COST = mediaJobCost({ kind: "video_clip", durationSeconds: 5, audioMode: "native" });

/** One HS256 access token for `sub`, shaped like Supabase Auth's (the local stack's JWT secret). */
function mintToken(sub: string, claims: Record<string, unknown>): string {
  const secret =
    process.env.SUPABASE_JWT_SECRET ??
    (
      JSON.parse(
        execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
      ) as { JWT_SECRET?: string }
    ).JWT_SECRET;
  if (!secret) throw new Error("no JWT secret (run the local stack)");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = encode({ alg: "HS256", typ: "JWT" });
  const body = encode({ iss: `${url}/auth/v1`, sub, aud: "authenticated", role: "authenticated", iat: now, exp: now + 600, ...claims });
  return `${head}.${body}.${createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url")}`;
}

/**
 * Decodes a PNG's pixel data (all IDAT chunks inflated): a browser can show
 * it only if this works and yields exactly one filter byte plus a full row of
 * pixels per line. Returns the size and colour type it found.
 */
function decodePng(bytes: Uint8Array): { width: number; height: number; colorType: number; rows: number } {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  let offset = 8;
  let header: { width: number; height: number; bitDepth: number; colorType: number } | null = null;
  let paletteEntries = 0;
  const data: Buffer[] = [];
  while (offset < view.byteLength) {
    const length = view.readUInt32BE(offset);
    const type = view.toString("latin1", offset + 4, offset + 8);
    const body = view.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), bitDepth: body[8], colorType: body[9] };
    if (type === "PLTE") paletteEntries = length / 3;
    if (type === "IDAT") data.push(body);
    offset += 12 + length;
    if (type === "IEND") break;
  }
  if (!header) throw new Error("no IHDR");
  expect(header.bitDepth).toBe(8);
  // Samples per pixel: greyscale, RGB, palette index, greyscale + alpha, RGBA.
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[header.colorType];
  expect(channels, "colour type").toBeDefined();
  if (header.colorType === 3) expect(paletteEntries).toBeGreaterThan(0);
  const pixels = inflateSync(Buffer.concat(data));
  const stride = 1 + header.width * channels;
  expect(pixels.byteLength).toBe(header.height * stride);
  for (let row = 0; row < header.height; row++) {
    // Each scanline starts with a filter type 0–4; unfiltered palette rows must name existing palette entries.
    const filter = pixels[row * stride];
    expect(filter).toBeLessThanOrEqual(4);
    if (header.colorType === 3 && filter === 0) {
      for (let x = 1; x < stride; x++) if (pixels[row * stride + x] >= paletteEntries) throw new Error(`row ${row}: index out of the palette`);
    }
  }
  return { width: header.width, height: header.height, colorType: header.colorType, rows: pixels.byteLength / stride };
}

describe.skipIf(!runnable)("media integration (local Supabase + Storage, fake providers)", () => {
  let admin: SupabaseClient<Database>;
  let fx: Fixtures;

  beforeAll(() => {
    admin = createClient<Database>(url!, serviceKey!, clientOptions);
    fx = createFixtures(admin);
  });

  beforeEach(() => {
    for (const [name, value] of Object.entries({ ...ROOMY_CAP_ENV, ...NO_REAL_PROVIDER_ENV })) vi.stubEnv(name, value);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    request.cookies = new Map();
    request.headers = new Headers();
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  // ------------------------------------------------------------------ helpers

  function rig(user: TestUser | TestUser[], options: RigOptions = {}): Rig {
    const r = createRig(admin, options);
    for (const u of Array.isArray(user) ? user : [user]) r.own(u);
    return r;
  }

  /** A reference of the profile at `shownRevision` (the revision the page showed; seedCharacter's profiles are at 1). */
  const startRef = (r: Rig, user: TestUser, characterId: string, requestId = randomUUID(), shownRevision = 1) =>
    r.service.startJob(user.id, { kind: "character_reference", subjectId: characterId, requestId, shownRevision });
  const startClip = (r: Rig, user: TestUser, shotId: string, requestId = randomUUID()) =>
    r.service.startJob(user.id, { kind: "video_clip", subjectId: shotId, requestId });

  async function expectMediaError(promise: Promise<unknown>, code: MediaErrorCode) {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error, `expected MediaError ${code}`).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe(code);
  }

  /** Signs the user in through the app's server client; returns the Cookie header it would send back. */
  async function sessionCookieFor(user: TestUser): Promise<string> {
    request.cookies = new Map();
    request.headers = new Headers();
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    const header = [...request.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    request.cookies = new Map();
    expect(header).toContain(sessionCookieName(url!));
    return header;
  }

  /** A session cookie carrying `token` (as @supabase/ssr stores a session). */
  function cookieWithToken(token: string, userId: string): string {
    const now = Math.floor(Date.now() / 1000);
    const session = {
      access_token: token,
      refresh_token: "not-a-real-refresh-token",
      token_type: "bearer",
      expires_in: 600,
      expires_at: now + 600,
      user: { id: userId, aud: "authenticated", role: "authenticated" },
    };
    return `${sessionCookieName(url!)}=base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  }

  /** GET /api/media/assets/<id> through the real route handler, with `cookie` as the browser's cookies. */
  async function getAsset(id: string, cookie: string | null, options: { range?: string; query?: string } = {}) {
    request.cookies = new Map(
      (cookie ?? "")
        .split("; ")
        .filter(Boolean)
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as [string, string]),
    );
    const headers = new Headers();
    if (cookie) headers.set("cookie", cookie);
    if (options.range) headers.set("range", options.range);
    request.headers = new Headers(headers);
    const response = await getAssetRoute(
      new Request(`http://localhost:3000/api/media/assets/${id}${options.query ?? ""}`, { headers }),
      { params: Promise.resolve({ id }) },
    );
    request.cookies = new Map();
    return response;
  }

  async function bodyOf(response: Response): Promise<Uint8Array> {
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Runs `read` in a request scope carrying `cookie` (as the browser sends it), e.g. the page's lib/db reads. */
  async function withSession<T>(cookie: string, read: () => Promise<T>): Promise<T> {
    request.cookies = new Map(
      cookie
        .split("; ")
        .filter(Boolean)
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as [string, string]),
    );
    request.headers = new Headers({ cookie });
    try {
      return await read();
    } finally {
      request.cookies = new Map();
      request.headers = new Headers();
    }
  }

  /** A supabase-js client (anon key) signed in as the user: what a browser holding their session could do. */
  async function signedInClient(user: TestUser): Promise<SupabaseClient<Database>> {
    const client = createClient<Database>(url!, anonKey!, clientOptions);
    const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    return client;
  }

  /** The job settled as failed with `code`, refunded exactly once, and nothing more happens on later ticks and sweeps. */
  async function expectRefundedOnce(r: Rig, user: TestUser, jobId: string, code: MediaFailureCode, cost: number, balance: number) {
    for (let i = 0; i < 2; i++) {
      await r.tick();
      await r.service.settleUnfinished(user.id);
    }
    expect(await fx.job(jobId)).toMatchObject({ status: "failed", error_code: code, credits_refunded: true, lease_owner: null });
    expect(await fx.ledgerFor(user.id, jobId)).toEqual([
      { type: "generation", amount: -cost },
      { type: "refund", amount: cost },
    ]);
    expect(await fx.balanceOf(user.id)).toBe(balance);
    // No asset for a failed job, and no file of it left in the bucket.
    expect((await fx.assetsOf(user.id)).filter((asset) => asset.job_id === jobId)).toEqual([]);
  }

  // ======================================================================
  // End to end
  // ======================================================================

  describe("end to end", () => {
    it("reference image → approved → keyframe → clip: real ledger rows, stored and validated files, spend recorded, owner-only delivery", async () => {
      const user = await fx.createUser("media-e2e");
      const other = await fx.createUser("media-e2e-other");
      const r = rig(user);
      const startBalance = await fx.balanceOf(user.id);
      const { storyId } = await fx.seedStory(user);
      const { versionId } = await fx.seedScript(user, storyId);

      // ------------------------------------------------ the character's reference image
      const character = await r.service.ensureCharacterProfile(user.id, storyId, "  mara quinn ");
      expect(character).toMatchObject({ display_name: "Mara Quinn", name_key: "mara quinn", story_id: storyId });
      const profile = await r.service.updateCharacterProfile(user.id, character.id, {
        appearance: "Short dark hair, a scar over the left brow.",
        wardrobe: "Green raincoat, brass compass on a cord.",
        consistentTraits: "Always carries the ledger.",
      });
      expect(profile.profile_revision).toBe(2);

      const refStart = await startRef(r, user, character.id, randomUUID(), profile.profile_revision);
      expect(refStart).toMatchObject({ kind: "character_reference", status: "queued", creditsCharged: IMAGE_COST, replayed: false });
      expect(await fx.reservation(refStart.jobId)).toMatchObject({
        user_id: user.id,
        estimate_micros: FAKE_IMAGE_PRICES["1K"],
        actual_micros: null,
        released_at: null,
      });

      expect(await r.tick()).toMatchObject({ claimed: 1, succeeded: 1, failed: 0 });
      const refJob = await fx.job(refStart.jobId);
      expect(refJob).toMatchObject({
        status: "succeeded",
        output_asset_id: refStart.jobId,
        actual_usd_micros: FAKE_IMAGE_PRICES["1K"],
        credits_refunded: false,
        lease_owner: null,
        error_code: null,
      });
      expect(refJob.completed_at).not.toBeNull();
      expect(r.image.requests).toHaveLength(1);
      expect(r.image.requests[0].prompt).toContain("Short dark hair");
      expect(r.image.requests[0].referenceImages).toEqual([]);
      expect(await fx.reservation(refStart.jobId)).toMatchObject({ actual_micros: FAKE_IMAGE_PRICES["1K"], released_at: null });

      const [refAsset] = await fx.assetsOf(user.id);
      expect(refAsset).toMatchObject({
        id: refStart.jobId,
        job_id: refStart.jobId,
        kind: "character_reference",
        character_id: character.id,
        story_id: storyId,
        bucket: MEDIA_BUCKET,
        mime: MEDIA_MIME.png,
        width: 768,
        height: 1376,
        status: "ready",
        provider: r.image.name,
        model: r.image.model,
      });
      expect(refAsset.path).toMatch(new RegExp(`^${user.id}/${storyId}/[0-9a-f-]{36}\\.png$`));
      const refBytes = await fx.download(refAsset.path);
      expect(refBytes).not.toBeNull();
      expect(sha256(refBytes!)).toBe(refAsset.sha256);
      expect(refBytes!.byteLength).toBe(refAsset.byte_size);
      // What was stored is a real, valid 9:16 image.
      expect(validateImage(refBytes!, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: [[768, 1376]] })).toMatchObject({
        mime: MEDIA_MIME.png,
        width: 768,
        height: 1376,
      });

      // Approval (the P1.2 flow): only a ready reference of this character (the service checks, the database enforces).
      const approved = await r.service.approveReference(user.id, character.id, refAsset.id);
      expect(approved).toMatchObject({ character: { id: character.id, approved_asset_id: refAsset.id, profile_revision: 2 }, changed: true });
      expect((await fx.character(character.id)).approved_asset_id).toBe(refAsset.id);

      // ------------------------------------------------ the shot's keyframe (from the approved reference)
      const shot = await r.service.createShot(user.id, {
        episodeVersionId: versionId,
        sceneNumber: 2,
        prompt: "Mara climbs the lighthouse stairs, ledger under her arm.",
        durationSeconds: 5,
        audioMode: "native",
        characterIds: [character.id],
      });
      expect(shot).toMatchObject({ episode_version_id: versionId, scene_number: 2, aspect: "9:16", resolution: "720p" });

      const keyStart = await r.service.startJob(user.id, { kind: "keyframe", subjectId: shot.id, requestId: randomUUID() });
      expect(keyStart).toMatchObject({ status: "queued", creditsCharged: IMAGE_COST });
      await r.untilSettled(keyStart.jobId);
      expect(await fx.job(keyStart.jobId)).toMatchObject({ status: "succeeded", output_asset_id: keyStart.jobId });
      // The provider got the approved reference, read back from the bucket byte for byte.
      expect(r.image.requests).toHaveLength(2);
      expect(r.image.requests[1].referenceImages).toHaveLength(1);
      expect(sha256(r.image.requests[1].referenceImages[0].bytes)).toBe(refAsset.sha256);
      const keyAsset = (await fx.assetsOf(user.id)).find((asset) => asset.id === keyStart.jobId)!;
      expect(keyAsset).toMatchObject({ kind: "keyframe", shot_id: shot.id, mime: MEDIA_MIME.png });

      const setKeyframe = await admin.from("media_shots").update({ keyframe_asset_id: keyAsset.id }).eq("id", shot.id);
      expect(setKeyframe.error).toBeNull();

      // ------------------------------------------------ the clip (image-to-video from the keyframe)
      const clipStart = await startClip(r, user, shot.id);
      expect(clipStart).toMatchObject({ kind: "video_clip", status: "queued", creditsCharged: CLIP_COST });
      expect(CLIP_COST).toBe(MEDIA_CREDIT_COSTS.VIDEO_PER_SECOND_NATIVE_AUDIO * 5);

      await r.tick();
      const submitted = await fx.job(clipStart.jobId);
      expect(submitted).toMatchObject({ status: "provider_processing", provider_task_id: "fake-task-1", lease_owner: null });
      expect(submitted.submitted_at).not.toBeNull();
      expect(submitted.reconcile_until).not.toBeNull();
      expect(r.video.submits).toHaveLength(1);
      const [submit] = r.video.submits;
      expect(submit).toMatchObject({ jobId: clipStart.jobId, durationSeconds: 5, audio: "native", outcome: "accepted" });
      // The first frame the provider fetches: a working short-lived signed URL of exactly the approved keyframe.
      const frame = await fetch(submit.firstFrameUrl);
      expect(frame.status).toBe(200);
      expect(sha256(new Uint8Array(await frame.arrayBuffer()))).toBe(keyAsset.sha256);

      // Duplicate verified callbacks only wake the job; the worker re-reads the task.
      expect(await handleMediaCallback(r.workerDeps, { provider: r.video.name, taskId: "fake-task-1" })).toBe("woken");
      expect(await handleMediaCallback(r.workerDeps, { provider: r.video.name, taskId: "fake-task-1" })).toBe("woken");
      expect(await handleMediaCallback(r.workerDeps, { provider: r.video.name, taskId: "someone-elses-task" })).toBe("ignored");

      const clipJob = await r.untilSettled(clipStart.jobId);
      expect(clipJob).toMatchObject({
        status: "succeeded",
        output_asset_id: clipStart.jobId,
        actual_usd_micros: FAKE_VIDEO_PRICES_PER_SECOND.native * 5,
        credits_refunded: false,
      });
      expect(r.video.submits).toHaveLength(1);
      expect(r.video.tasksFor(clipStart.jobId)).toHaveLength(1);
      expect(r.video.fetches.every((href) => new URL(href).hostname === FAKE_RESULT_HOST)).toBe(true);

      const clipAsset = (await fx.assetsOf(user.id)).find((asset) => asset.id === clipStart.jobId)!;
      expect(clipAsset).toMatchObject({
        kind: "video_clip",
        shot_id: shot.id,
        mime: MEDIA_MIME.mp4,
        width: 720,
        height: 1280,
        duration_ms: 5_000,
        has_audio: true,
        video_codec: "avc1",
      });
      const clipBytes = await fx.download(clipAsset.path);
      expect(sha256(clipBytes!)).toBe(clipAsset.sha256);
      expect(
        validateVideo(clipBytes!, { maxBytes: MEDIA_LIMITS.maxClipBytes, expectedDurationMs: 5_000, toleranceMs: 1_000, requireAudio: true }),
      ).toMatchObject({ durationMs: 5_000, hasAudio: true });

      // ------------------------------------------------ the ledger: three charges, no refunds
      const { data: ledger } = await admin
        .from("credit_transactions")
        .select("type, amount, reference_id, description, metadata")
        .eq("user_id", user.id)
        .like("reference_id", "media_job:%")
        .order("seq");
      expect(ledger).toEqual([
        {
          type: "generation",
          amount: -IMAGE_COST,
          reference_id: `media_job:${refStart.jobId}`,
          description: "Character reference image",
          metadata: { media_job_id: refStart.jobId, operation: "image" },
        },
        {
          type: "generation",
          amount: -IMAGE_COST,
          reference_id: `media_job:${keyStart.jobId}`,
          description: "Shot keyframe image",
          metadata: { media_job_id: keyStart.jobId, operation: "image" },
        },
        {
          type: "generation",
          amount: -CLIP_COST,
          reference_id: `media_job:${clipStart.jobId}`,
          description: "Video clip",
          metadata: { media_job_id: clipStart.jobId, operation: "video" },
        },
      ]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - 2 * IMAGE_COST - CLIP_COST);

      // ------------------------------------------------ delivery: the owner only
      const ownerCookie = await sessionCookieFor(user);
      const whole = await getAsset(clipAsset.id, ownerCookie);
      expect(whole.status).toBe(200);
      expect(whole.headers.get("content-type")).toBe(MEDIA_MIME.mp4);
      expect(sha256(await bodyOf(whole))).toBe(clipAsset.sha256);
      const otherCookie = await sessionCookieFor(other);
      const denied = await getAsset(clipAsset.id, otherCookie);
      expect(denied.status).toBe(404);
      expect((await bodyOf(denied)).byteLength).toBe(0);
    });
  });

  // ======================================================================
  // Duplicate requests
  // ======================================================================

  describe("duplicate requests", () => {
    it("the same clip request sent five times at once: one job, one ledger charge, one provider task", async () => {
      const user = await fx.createUser("media-dup");
      const r = rig(user);
      const { shot } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);
      const requestId = randomUUID();

      const outcomes = await Promise.all(Array.from({ length: 5 }, () => startClip(r, user, shot.id, requestId)));

      const jobIds = new Set(outcomes.map((outcome) => outcome.jobId));
      expect(jobIds.size).toBe(1);
      const [jobId] = jobIds;
      expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
      expect(await fx.jobsOf(user.id)).toHaveLength(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - CLIP_COST);

      // Sent again after it started: replayed, not charged again.
      expect(await startClip(r, user, shot.id, requestId)).toMatchObject({ jobId, replayed: true });

      expect(await r.untilSettled(jobId)).toMatchObject({ status: "succeeded" });
      expect(r.video.submits).toHaveLength(1);
      expect(r.video.tasksFor(jobId)).toHaveLength(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
      expect(await startClip(r, user, shot.id, requestId)).toMatchObject({ jobId, status: "succeeded", replayed: true });
      expect(await fx.balanceOf(user.id)).toBe(startBalance - CLIP_COST);
    });

    it("the same image request sent five times at once: one job, one charge, one provider call", async () => {
      const user = await fx.createUser("media-dup-image");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const requestId = randomUUID();

      const outcomes = await Promise.all(Array.from({ length: 5 }, () => startRef(r, user, character.id, requestId)));
      const [jobId] = new Set(outcomes.map((outcome) => outcome.jobId));
      expect(new Set(outcomes.map((outcome) => outcome.jobId)).size).toBe(1);
      await r.untilSettled(jobId);

      expect(await fx.job(jobId)).toMatchObject({ status: "succeeded" });
      expect(r.image.calls).toBe(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      expect(await fx.assetsOf(user.id)).toHaveLength(1);
    });

    it("different requests for one subject at once: one job and one charge; the others are refused uncharged", async () => {
      const user = await fx.createUser("media-busy");
      const r = rig(user);
      const { shot } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);

      const results = await Promise.allSettled(Array.from({ length: 3 }, () => startClip(r, user, shot.id)));

      const started = results.filter((result) => result.status === "fulfilled");
      expect(started).toHaveLength(1);
      for (const result of results) {
        if (result.status === "rejected") {
          expect(result.reason).toBeInstanceOf(MediaError);
          expect((result.reason as MediaError).code).toBe("GENERATION_IN_PROGRESS");
        }
      }
      expect(await fx.jobsOf(user.id)).toHaveLength(1);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - CLIP_COST);
      await r.untilSettled((started[0] as PromiseFulfilledResult<{ jobId: string }>).value.jobId);
      expect(r.video.submits).toHaveLength(1);
    });
  });

  // ======================================================================
  // Injected failures: settled, refunded exactly once
  // ======================================================================

  describe("injected failures refund exactly once", () => {
    type ImageCase = {
      name: string;
      code: MediaFailureCode;
      script?: (r: Rig) => void;
      options?: () => RigOptions;
    };
    const imageCases: ImageCase[] = [
      { name: "the provider refuses the content", code: "REFUSED", script: (r) => r.image.rejectContent() },
      { name: "the provider refuses the request", code: "PROVIDER_REJECTED", script: (r) => r.image.failWith("INVALID_REQUEST") },
      { name: "HTML served as a PNG", code: "INVALID_OUTPUT", script: (r) => r.image.respondHtml() },
      { name: "SVG served as a PNG", code: "INVALID_OUTPUT", script: (r) => r.image.respondSvg() },
      { name: "a PNG declared as JPEG", code: "INVALID_OUTPUT", script: (r) => r.image.respondWrongSignature() },
      { name: "a truncated PNG", code: "INVALID_OUTPUT", script: (r) => r.image.respondTruncated() },
      { name: "a square image (not 9:16)", code: "INVALID_OUTPUT", script: (r) => r.image.respondWrongSize() },
      { name: "an image over the size limit", code: "INVALID_OUTPUT", script: (r) => r.image.respondOversize() },
      { name: "the call never answers", code: "TIMEOUT", script: (r) => r.image.hang() },
      {
        name: "the provider stays unavailable through every attempt",
        code: "PROVIDER_UNAVAILABLE",
        script: (r) => r.image.failTransiently(MEDIA_TIMINGS.submitMaxAttempts),
      },
      {
        name: "storage refuses every upload",
        code: "SAVE_FAILED",
        options: () => ({
          storage: {
            upload: async () => {
              throw new MediaStorageError("UNAVAILABLE", { status: 503 });
            },
          },
        }),
      },
      {
        name: "the asset row can't be written (the uploaded file is removed again)",
        code: "SAVE_FAILED",
        options: () => ({
          repo: {
            insertAsset: async () => {
              throw new Error("connection reset");
            },
          },
        }),
      },
    ];

    it.each(imageCases)("image: $name → $code", async ({ code, script, options }) => {
      const user = await fx.createUser("media-fail-image");
      const r = rig(user, options?.() ?? {});
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const startBalance = await fx.balanceOf(user.id);
      script?.(r);

      const { jobId } = await startRef(r, user, character.id);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      const settled = await r.untilSettled(jobId);

      expect(settled).toMatchObject({ status: "failed", error_code: code });
      await expectRefundedOnce(r, user, jobId, code, IMAGE_COST, startBalance);
      // Nothing was stored: the bucket holds no file of this user.
      expect(await fx.objectsOf(user.id)).toEqual([]);
      if (code === "PROVIDER_UNAVAILABLE") expect(r.image.calls).toBe(MEDIA_TIMINGS.submitMaxAttempts);
      else if (code !== "SAVE_FAILED") expect(r.image.calls).toBe(1);
    });

    type ClipCase = { name: string; code: MediaFailureCode; script: (r: Rig) => void; submits?: number };
    const clipCases: ClipCase[] = [
      { name: "the provider refuses the content at submit", code: "REFUSED", script: (r) => r.video.rejectContentAtSubmit() },
      {
        name: "the provider refuses the request at submit",
        code: "PROVIDER_REJECTED",
        script: (r) => r.video.onSubmit({ kind: "error", code: "INVALID_REQUEST" }),
      },
      {
        name: "the provider stays unavailable through every submit",
        code: "PROVIDER_UNAVAILABLE",
        script: (r) => r.video.failSubmitTransiently(MEDIA_TIMINGS.submitMaxAttempts),
        submits: MEDIA_TIMINGS.submitMaxAttempts,
      },
      {
        name: "the task fails on the content",
        code: "REFUSED",
        script: (r) => r.video.nextTask({ outcome: { kind: "failed", contentRejected: true } }),
      },
      {
        name: "the task fails for another reason",
        code: "PROVIDER_FAILED",
        script: (r) => r.video.nextTask({ outcome: { kind: "failed", contentRejected: false } }),
      },
      {
        name: "the clip is over the size limit",
        code: "INVALID_OUTPUT",
        script: (r) => r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "oversize" } } }),
      },
      {
        name: "the clip has the wrong duration",
        code: "INVALID_OUTPUT",
        script: (r) => r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "wrong_duration" } } }),
      },
      {
        name: "the clip has no audio track",
        code: "INVALID_OUTPUT",
        script: (r) => r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "missing_audio" } } }),
      },
      {
        name: "a PNG served as the clip",
        code: "INVALID_OUTPUT",
        script: (r) => r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "wrong_signature" } } }),
      },
      {
        name: "HTML served as the clip",
        code: "INVALID_OUTPUT",
        script: (r) =>
          r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "bytes", bytes: NOT_MEDIA.html, contentType: "video/mp4" } } }),
      },
      {
        name: "the result redirects off the provider's hosts",
        code: "PROVIDER_FAILED",
        script: (r) =>
          r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "redirect", location: "https://attacker.example/x.mp4" } } }),
      },
      {
        name: "the result can't be fetched through every save attempt",
        code: "SAVE_FAILED",
        script: (r) => r.video.nextTask({ outcome: { kind: "succeeded", output: { kind: "gone" } } }),
      },
    ];

    it.each(clipCases)("clip: $name → $code", async ({ code, script, submits }) => {
      const user = await fx.createUser("media-fail-clip");
      const r = rig(user);
      const { shot, keyframe } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);
      script(r);

      const { jobId } = await startClip(r, user, shot.id);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
      const settled = await r.untilSettled(jobId, 40);

      expect(settled).toMatchObject({ status: "failed", error_code: code });
      await expectRefundedOnce(r, user, jobId, code, CLIP_COST, startBalance);
      // Only the seeded keyframe is in the bucket: nothing of the failed clip was stored.
      expect(await fx.objectsOf(user.id)).toEqual([keyframe.path]);
      expect(r.video.submitsFor(jobId)).toHaveLength(submits ?? 1);
      expect(r.video.tasksFor(jobId).length).toBeLessThanOrEqual(1);
      expect(r.video.fetches.some((href) => new URL(href).hostname !== FAKE_RESULT_HOST)).toBe(false);
    });

    it("an image job whose worker died mid-call: INTERRUPTED and refunded once, the provider never called again", async () => {
      const user = await fx.createUser("media-interrupted");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const startBalance = await fx.balanceOf(user.id);
      const { jobId } = await startRef(r, user, character.id);

      // A worker leased the job, started the call and died: the job is running under its expired lease.
      const dead = `dead-${randomUUID()}`;
      const leased = await r.workerDeps.repo.claimJobs(dead, 1, 120, r.slots);
      expect(leased.map((job) => job.id)).toEqual([jobId]);
      expect(await r.base.updateLeased(jobId, dead, ["queued"], { status: "running", attempts: 1 })).toBe(true);
      await expireLease(jobId);

      await r.untilSettled(jobId);

      expect(r.image.calls).toBe(0);
      await expectRefundedOnce(r, user, jobId, "INTERRUPTED", IMAGE_COST, startBalance);
    });

    it("a clip that never finishes: deadline → reconciling → EXPIRED, refunded once; the late result is delivered free", async () => {
      const user = await fx.createUser("media-expired");
      const r = rig(user, { timings: { videoDeadlineMs: 0, reconcileHorizonMs: 1_500 } });
      const { shot } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);
      r.video.nextTask({ outcome: { kind: "never" } });
      const { jobId } = await startClip(r, user, shot.id);

      await r.tick();
      const atProvider = await fx.job(jobId);
      expect(atProvider.status).toBe("provider_processing");
      await r.tickUntil(jobId, (job) => job.status === "reconciling");
      // Still polled (never resubmitted) until the horizon.
      const settled = await r.tickUntil(jobId, (job) => job.status === "failed", 200);
      expect(settled).toMatchObject({ status: "failed", error_code: "EXPIRED", credits_refunded: true });
      expect(r.video.submits).toHaveLength(1);
      await expectRefundedOnce(r, user, jobId, "EXPIRED", CLIP_COST, startBalance);

      // The provider finishes after all: delivered without charging again, its cost recorded.
      r.video.setOutcome(atProvider.provider_task_id!, { kind: "succeeded" });
      expect(await deliverLateResult(r.workerDeps, jobId)).toBe("delivered");
      expect(await deliverLateResult(r.workerDeps, jobId)).toBe("already_delivered");
      const [late] = (await fx.assetsOf(user.id)).filter((asset) => asset.job_id === jobId);
      expect(late).toMatchObject({ kind: "video_clip", mime: MEDIA_MIME.mp4, status: "ready" });
      expect(sha256((await fx.download(late.path))!)).toBe(late.sha256);
      expect(await fx.job(jobId)).toMatchObject({
        status: "failed",
        error_code: "EXPIRED",
        credits_refunded: true,
        actual_usd_micros: FAKE_VIDEO_PRICES_PER_SECOND.native * 5,
      });
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([
        { type: "generation", amount: -CLIP_COST },
        { type: "refund", amount: CLIP_COST },
      ]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
    });

    it("a queued job cancelled before submission: cancelled and refunded once; anything later can't be cancelled", async () => {
      const user = await fx.createUser("media-cancel");
      const r = rig(user);
      const { shot } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);
      const { jobId } = await startClip(r, user, shot.id);

      expect(await r.service.cancelJob(user.id, jobId)).toMatchObject({ jobId, status: "cancelled" });
      expect(await r.service.cancelJob(user.id, jobId)).toMatchObject({ jobId, status: "cancelled", replayed: true });
      await r.tick();
      expect(r.video.submits).toHaveLength(0);
      expect(await fx.job(jobId)).toMatchObject({ status: "cancelled", error_code: "CANCELLED", credits_refunded: true });
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([
        { type: "generation", amount: -CLIP_COST },
        { type: "refund", amount: CLIP_COST },
      ]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
      expect(await fx.reservation(jobId)).toMatchObject({ actual_micros: null });
      expect((await fx.reservation(jobId))?.released_at).not.toBeNull();

      // Once sent to the provider, a clip can't be cancelled (the provider has no cancel).
      const second = await startClip(r, user, shot.id);
      await r.tick();
      expect((await fx.job(second.jobId)).status).toBe("provider_processing");
      await expectMediaError(r.service.cancelJob(user.id, second.jobId), "NOT_CANCELLABLE");
      await r.untilSettled(second.jobId);
      expect(await fx.ledgerFor(user.id, second.jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
    });
  });

  /** The lease of a worker that stopped: expired a moment ago (the test can't wait out a real one). */
  async function expireLease(jobId: string) {
    const { data, error } = await admin
      .from("media_jobs")
      .update({ lease_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq("id", jobId)
      .not("lease_owner", "is", null)
      .select("id");
    if (error) throw error;
    expect(data).toHaveLength(1);
  }

  // ======================================================================
  // Worker crashes and unknown submit outcomes: reconcile by job id, never a blind resubmit
  // ======================================================================

  describe("recovery without blind resubmission", () => {
    it("the worker dies after the submit, before storing the task id: the lease expires, the task is found by job id and adopted — one submit", async () => {
      const user = await fx.createUser("media-crash");
      // The crashing worker: the provider accepts the task, then every write of its id is lost and the worker is gone.
      const crashing = rig(user, {
        repo: {
          updateLeased: async (...args) => {
            const [, , , patch] = args;
            if (patch.provider_task_id) throw new Error("connection lost");
            return crashing.base.updateLeased(...args);
          },
        },
      });
      const { shot } = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);
      const { jobId } = await startClip(crashing, user, shot.id);

      await crashing.tick();
      const orphaned = await fx.job(jobId);
      expect(orphaned).toMatchObject({ status: "running", provider_task_id: null });
      expect(orphaned.lease_owner).not.toBeNull();
      expect(crashing.video.submitsFor(jobId)).toHaveLength(1);
      expect(crashing.video.tasksFor(jobId)).toHaveLength(1);

      // A new worker (same provider account, healthy database) after the dead worker's lease ran out.
      await expireLease(jobId);
      const recovering = rig(user, { providersOf: crashing });
      const provider = crashing.video;
      const settled = await recovering.untilSettled(jobId);

      expect(settled).toMatchObject({ status: "succeeded", provider_task_id: provider.tasksFor(jobId)[0].taskId });
      expect(provider.lookups).toContain(jobId);
      expect(provider.submitsFor(jobId)).toHaveLength(1);
      expect(provider.tasksFor(jobId)).toHaveLength(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - CLIP_COST);
    });

    it("an ambiguous submit that did create the task: reconciled by job id and adopted — one submit, one task", async () => {
      const user = await fx.createUser("media-ambiguous");
      const r = rig(user);
      const { shot } = await fx.seedClipShot(user);
      r.video.ambiguousSubmitCreated();
      const { jobId } = await startClip(r, user, shot.id);

      await r.tick();
      expect(await fx.job(jobId)).toMatchObject({ status: "reconciling", provider_task_id: null });
      const settled = await r.untilSettled(jobId);

      expect(settled.status).toBe("succeeded");
      expect(r.video.lookups).toContain(jobId);
      expect(r.video.submitsFor(jobId)).toHaveLength(1);
      expect(r.video.tasksFor(jobId)).toHaveLength(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
    });

    it("an ambiguous submit that created nothing: resubmitted with the same job id only after two lookups apart found nothing", async () => {
      const user = await fx.createUser("media-ambiguous-none");
      const gapMs = 400;
      const r = rig(user, { timings: { reconcileLookupGapMs: gapMs } });
      const { shot } = await fx.seedClipShot(user);
      r.video.ambiguousSubmitNotCreated();
      const { jobId } = await startClip(r, user, shot.id);

      await r.tick();
      expect(await fx.job(jobId)).toMatchObject({ status: "reconciling" });
      // First lookup only after the gap; it finds nothing.
      await r.tickUntil(jobId, () => r.video.lookups.length >= 1, 60);
      expect(r.video.lookups).toEqual([jobId]);
      expect((await fx.job(jobId)).status).toBe("reconciling");
      expect(r.video.submitsFor(jobId)).toHaveLength(1);
      // Until the second lookup, at least the gap later, nothing is sent again.
      const firstMissAt = Date.parse((await fx.job(jobId)).deadline_at!);
      await r.tickUntil(jobId, (job) => job.status !== "reconciling", 60);
      expect(r.video.lookups).toEqual([jobId, jobId]);
      expect(Date.now() - firstMissAt).toBeGreaterThanOrEqual(gapMs);

      const settled = await r.untilSettled(jobId);
      expect(settled.status).toBe("succeeded");
      expect(r.video.submitsFor(jobId).map((submit) => [submit.jobId, submit.outcome])).toEqual([
        [jobId, "ambiguous_not_created"],
        [jobId, "accepted"],
      ]);
      expect(r.video.tasksFor(jobId)).toHaveLength(1);
      expect(await fx.ledgerFor(user.id, jobId)).toEqual([{ type: "generation", amount: -CLIP_COST }]);
    });

    it("the video provider is switched: a queued clip never sent is settled without a call (refunded, spend released); one queued for a resubmit is only reconciled until its horizon", async () => {
      const user = await fx.createUser("media-provider-switch");
      const replacement = new FakeVideoProvider(`fake-video-next-${randomUUID().slice(0, 8)}`);
      let switched = false;
      const r = rig(user, {
        timings: { reconcileHorizonMs: 4_000 },
        // As getMediaConfig builds it once another video provider is wired in: slots for that one only.
        config: (providers, slots) =>
          switched
            ? getMediaConfig({ providers: { ...providers, video: replacement }, providerSlots: { [replacement.name]: 3 } })
            : getMediaConfig({ providers, providerSlots: slots }),
      });
      const resend = await fx.seedClipShot(user);
      const fresh = await fx.seedClipShot(user);
      const startBalance = await fx.balanceOf(user.id);

      // A clip whose first send's outcome was unknown and that two lookups didn't find: queued for a resubmit…
      r.video.ambiguousSubmitNotCreated();
      const resubmit = await startClip(r, user, resend.shot.id);
      await r.tickUntil(resubmit.jobId, (job) => job.status === "queued" && job.submitted_at !== null, 60);
      // …and one never sent.
      const unsent = await startClip(r, user, fresh.shot.id);

      switched = true;
      await r.tick();

      // media_claim_jobs leased both although the old provider has no slot entry any more.
      expect(await fx.job(unsent.jobId)).toMatchObject({ status: "failed", error_code: "PROVIDER_UNAVAILABLE", credits_refunded: true });
      expect((await fx.reservation(unsent.jobId))?.released_at).not.toBeNull();
      expect(await fx.job(resubmit.jobId)).toMatchObject({ status: "reconciling", credits_refunded: false });
      await expectMediaError(r.service.cancelJob(user.id, resubmit.jobId), "NOT_CANCELLABLE");

      const expired = await r.tickUntil(resubmit.jobId, (job) => job.status === "failed", 400);
      expect(expired).toMatchObject({ status: "failed", error_code: "EXPIRED", credits_refunded: true });
      expect((await fx.reservation(resubmit.jobId))?.released_at).toBeNull();
      expect(r.video.submitsFor(unsent.jobId)).toHaveLength(0);
      expect(r.video.submitsFor(resubmit.jobId)).toHaveLength(1);
      expect(replacement.submits).toHaveLength(0);
      for (const jobId of [unsent.jobId, resubmit.jobId]) {
        expect(await fx.ledgerFor(user.id, jobId)).toEqual([
          { type: "generation", amount: -CLIP_COST },
          { type: "refund", amount: CLIP_COST },
        ]);
      }
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
      expect(await r.base.countActiveJobs(user.id, 10)).toBe(0);
    }, 60_000);
  });

  // ======================================================================
  // Spending caps fail closed
  // ======================================================================

  describe("spending caps fail closed", () => {
    /** Nothing was written for the refused start: no job, no charge, no spend reserved. */
    async function expectNothingStarted(user: TestUser, startBalance: number) {
      expect(await fx.jobsOf(user.id)).toEqual([]);
      const { data: charges } = await admin.from("credit_transactions").select("id").eq("user_id", user.id).like("reference_id", "media_job:%");
      expect(charges).toEqual([]);
      const { data: spend } = await admin.from("media_spend_reservations").select("job_id").eq("user_id", user.id);
      expect(spend).toEqual([]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
    }

    async function characterOf(user: TestUser) {
      const { storyId } = await fx.seedStory(user);
      return fx.seedCharacter(user, storyId);
    }

    it.each([
      ["a cap is missing", { MEDIA_SPEND_GLOBAL_MONTHLY_USD: "" }],
      ["a cap is not a number", { MEDIA_SPEND_USER_DAILY_USD: "lots" }],
      ["a cap is zero", { MEDIA_SPEND_USER_MONTHLY_USD: "0" }],
      ["a cap is negative", { MEDIA_SPEND_GLOBAL_DAILY_USD: "-5" }],
    ])("%s: media is unavailable and nothing is written", async (_, env) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const user = await fx.createUser("media-caps-missing");
      const r = rig(user);
      expect(r.config()).toMatchObject({ enabled: false, spendCaps: null });
      const character = await characterOf(user);
      const startBalance = await fx.balanceOf(user.id);

      await expectMediaError(startRef(r, user, character.id), "MEDIA_UNAVAILABLE");
      await expectNothingStarted(user, startBalance);
    });

    it("over the user's daily cap: refused before any charge, the claim undone", async () => {
      // Room for one image ($0.0336), not two.
      vi.stubEnv("MEDIA_SPEND_USER_DAILY_USD", "0.05");
      const user = await fx.createUser("media-caps-user");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const first = await fx.seedCharacter(user, storyId, "Mara Quinn");
      const second = await fx.seedCharacter(user, storyId, "Elias Venn");
      const startBalance = await fx.balanceOf(user.id);

      const { jobId } = await startRef(r, user, first.id);
      await r.untilSettled(jobId);
      expect(await fx.reservation(jobId)).toMatchObject({ actual_micros: FAKE_IMAGE_PRICES["1K"], released_at: null });

      await expectMediaError(startRef(r, user, second.id), "SPEND_LIMIT");
      const jobs = await fx.jobsOf(user.id);
      expect(jobs.map((job) => job.id)).toEqual([jobId]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - IMAGE_COST);
      const { data: spend } = await admin.from("media_spend_reservations").select("job_id").eq("user_id", user.id);
      expect(spend).toEqual([{ job_id: jobId }]);
      expect(r.image.calls).toBe(1);
    });

    it("over the global daily cap: refused for everyone, nothing written", async () => {
      const user = await fx.createUser("media-caps-global");
      const character = await characterOf(user);
      const startBalance = await fx.balanceOf(user.id);
      // Today's global spend so far, plus one image, minus one micro-dollar.
      const today = new Date().toISOString().slice(0, 10);
      const { data: rows, error } = await admin
        .from("media_spend_reservations")
        .select("estimate_micros, actual_micros")
        .eq("day", today)
        .is("released_at", null);
      if (error) throw error;
      const spent = rows.reduce((sum, row) => sum + Number(row.actual_micros ?? row.estimate_micros), 0);
      const cap = spent + FAKE_IMAGE_PRICES["1K"] - 1;
      vi.stubEnv("MEDIA_SPEND_GLOBAL_DAILY_USD", `${Math.floor(cap / 1e6)}.${String(cap % 1e6).padStart(6, "0")}`);
      const r = rig(user);
      expect(r.config().spendCaps?.globalDayMicros).toBe(cap);

      await expectMediaError(startRef(r, user, character.id), "SPEND_LIMIT");
      await expectNothingStarted(user, startBalance);
    });

    it("the database refuses caps it can't apply (a non-positive cap reaching it): refused, nothing written", async () => {
      const user = await fx.createUser("media-caps-db");
      const r = rig(user, {
        config: (providers, slots) => ({
          enabled: true,
          spendCaps: { userDayMicros: 0, userMonthMicros: 1, globalDayMicros: 1, globalMonthMicros: 1 },
          providerSlots: slots,
          providers,
        }),
      });
      const character = await characterOf(user);
      const startBalance = await fx.balanceOf(user.id);

      await expectMediaError(startRef(r, user, character.id), "SPEND_LIMIT");
      await expectNothingStarted(user, startBalance);
    });

    it("the cap check itself fails (RPC error): refused, the claim undone, nothing charged", async () => {
      const user = await fx.createUser("media-caps-rpc");
      const r = rig(user, {
        repo: {
          reserveSpend: async () => {
            throw new Error("media repository reserveSpend failed: 08006 connection failure");
          },
        },
      });
      const character = await characterOf(user);
      const startBalance = await fx.balanceOf(user.id);

      await expectMediaError(startRef(r, user, character.id), "SPEND_LIMIT");
      await expectNothingStarted(user, startBalance);
      expect(r.image.calls).toBe(0);
    });
  });

  // ======================================================================
  // Private storage and delivery
  // ======================================================================

  describe("private storage and delivery", () => {
    /** User A's story with a reference image (PNG) and a clip (MP4), stored and ready. */
    async function storedFiles(user: TestUser) {
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const shot = await fx.seedShot(user, storyId);
      const image = await fx.seedAsset(user, { kind: "character_reference", storyId, characterId: character.id });
      const clip = await fx.seedAsset(user, { kind: "video_clip", storyId, shotId: shot.id });
      return { storyId, character, shot, image, clip };
    }

    it("the bucket is private, capped at the clip size and limited to PNG, JPEG and MP4", async () => {
      const { data, error } = await admin.storage.getBucket(MEDIA_BUCKET);
      expect(error).toBeNull();
      expect(data).toMatchObject({ id: MEDIA_BUCKET, public: false, file_size_limit: MEDIA_LIMITS.maxClipBytes });
      expect([...(data?.allowed_mime_types ?? [])].sort()).toEqual([MEDIA_MIME.jpeg, MEDIA_MIME.png, MEDIA_MIME.mp4].sort());
    });

    it("refuses every direct access without the service role: the anon key, another user, even the owner's own session", async () => {
      const owner = await fx.createUser("media-direct-a");
      const intruder = await fx.createUser("media-direct-b");
      const { storyId, image } = await storedFiles(owner);
      const signedIn = async (user: TestUser) => {
        const client = createClient<Database>(url!, anonKey!, clientOptions);
        const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
        if (error) throw error;
        return client;
      };
      const clients: [string, SupabaseClient<Database>][] = [
        ["anon key", createClient<Database>(url!, anonKey!, clientOptions)],
        ["user B's session", await signedIn(intruder)],
        ["the owner's own session", await signedIn(owner)],
      ];

      for (const [who, client] of clients) {
        const bucket = client.storage.from(MEDIA_BUCKET);
        const read = await bucket.download(image.asset.path);
        expect(read.data, `${who}: download`).toBeNull();
        expect(read.error, `${who}: download`).not.toBeNull();

        const signed = await bucket.createSignedUrl(image.asset.path, 60);
        expect(signed.data?.signedUrl, `${who}: signed URL`).toBeUndefined();
        expect(signed.error, `${who}: signed URL`).not.toBeNull();

        const listed = await bucket.list(`${owner.id}/${storyId}`);
        expect(listed.data ?? [], `${who}: list`).toEqual([]);

        const written = await bucket.upload(mediaPath(owner.id, storyId, randomUUID(), "png"), pngBytes(), {
          contentType: MEDIA_MIME.png,
        });
        expect(written.error, `${who}: upload`).not.toBeNull();
        const overwritten = await bucket.upload(image.asset.path, pngBytes({ width: 1536, height: 2752 }), {
          contentType: MEDIA_MIME.png,
          upsert: true,
        });
        expect(overwritten.error, `${who}: overwrite`).not.toBeNull();

        await bucket.remove([image.asset.path]);
        // The public endpoint doesn't serve a private bucket.
        const publicUrl = bucket.getPublicUrl(image.asset.path).data.publicUrl;
        expect((await fetch(publicUrl)).status, `${who}: public URL`).not.toBe(200);
      }

      // Still there and unchanged; nothing else was written.
      expect(sha256((await fx.download(image.asset.path))!)).toBe(image.asset.sha256);
      expect(await fx.objectsOf(owner.id)).toHaveLength(2);
    });

    it("the asset route streams only the owner's ready files (200 / 206 / 416); everyone else gets the same empty 404", async () => {
      const owner = await fx.createUser("media-route-a");
      const intruder = await fx.createUser("media-route-b");
      const { image, clip } = await storedFiles(owner);
      const ownerCookie = await sessionCookieFor(owner);
      const intruderCookie = await sessionCookieFor(intruder);

      // The owner: the whole file, with the stored type and private caching.
      const whole = await getAsset(image.asset.id, ownerCookie);
      expect(whole.status).toBe(200);
      expect(whole.headers.get("content-type")).toBe(MEDIA_MIME.png);
      expect(whole.headers.get("cache-control")).toBe("private, no-store");
      expect(whole.headers.get("content-disposition")).toMatch(/^inline; filename="[a-z0-9-]+-character_reference-[0-9a-f]{8}\.png"$/);
      expect(await bodyOf(whole)).toEqual(image.bytes);

      // Byte ranges for video seeking.
      const part = await getAsset(clip.asset.id, ownerCookie, { range: "bytes=4-19" });
      expect(part.status).toBe(206);
      expect(part.headers.get("content-type")).toBe(MEDIA_MIME.mp4);
      expect(part.headers.get("content-range")).toBe(`bytes 4-19/${clip.bytes.byteLength}`);
      expect(part.headers.get("content-length")).toBe("16");
      expect(await bodyOf(part)).toEqual(clip.bytes.subarray(4, 20));
      const tail = await getAsset(clip.asset.id, ownerCookie, { range: "bytes=-8" });
      expect(tail.status).toBe(206);
      expect(await bodyOf(tail)).toEqual(clip.bytes.subarray(clip.bytes.byteLength - 8));
      const beyond = await getAsset(clip.asset.id, ownerCookie, { range: `bytes=${clip.bytes.byteLength + 10}-` });
      expect(beyond.status).toBe(416);
      expect(beyond.headers.get("content-range")).toBe(`bytes */${clip.bytes.byteLength}`);
      const download = await getAsset(clip.asset.id, ownerCookie, { query: "?download=1" });
      expect(download.status).toBe(200);
      expect(download.headers.get("content-disposition")).toMatch(/^attachment; filename="[a-z0-9-]+-video_clip-[0-9a-f]{8}\.mp4"$/);
      expect(sha256(await bodyOf(download))).toBe(clip.asset.sha256);

      // A minted token carrying the owner's id is accepted by the auth check (control) …
      const ownerToken = await getAsset(image.asset.id, cookieWithToken(mintToken(owner.id, { is_anonymous: false }), owner.id));
      expect(ownerToken.status).toBe(200);
      await ownerToken.arrayBuffer();

      // … so these 404s are the access rules, not a broken session.
      const deleted = await fx.seedAsset(owner, { kind: "character_reference", storyId: image.asset.story_id, characterId: image.asset.character_id! });
      const softDelete = await admin.from("media_assets").update({ status: "deleted" }).eq("id", deleted.asset.id);
      expect(softDelete.error).toBeNull();
      const refused: [string, string, string | null, { range?: string; query?: string }?][] = [
        ["another user's session", image.asset.id, intruderCookie],
        ["another user's session, with a range", clip.asset.id, intruderCookie, { range: "bytes=0-9" }],
        ["another user's session, download", clip.asset.id, intruderCookie, { query: "?download=1" }],
        ["signed out", image.asset.id, null],
        ["a malformed session cookie", image.asset.id, `${sessionCookieName(url!)}=base64-bm90LWEtc2Vzc2lvbg`],
        ["an anonymous session with the owner's id", image.asset.id, cookieWithToken(mintToken(owner.id, { is_anonymous: true }), owner.id)],
        ["an unknown id", randomUUID(), ownerCookie],
        ["a deleted asset", deleted.asset.id, ownerCookie],
        ["a malformed id", "not-a-uuid", ownerCookie],
        ["a storage path instead of an id", encodeURIComponent(image.asset.path), ownerCookie],
      ];
      for (const [why, id, cookie, options] of refused) {
        const response = await getAsset(id, cookie, options);
        expect(response.status, why).toBe(404);
        expect([...response.headers.keys()], why).toEqual(["cache-control"]);
        expect(response.headers.get("cache-control"), why).toBe("private, no-store");
        expect((await bodyOf(response)).byteLength, why).toBe(0);
      }
    });

    it("a signed URL with a 2-second lifetime works, then expires", async () => {
      const user = await fx.createUser("media-signed");
      const { image } = await storedFiles(user);

      const signed = await fx.storage.signedUrl(image.asset.path, 2);
      expect(signed.startsWith(`${url}/storage/v1/object/sign/${MEDIA_BUCKET}/`)).toBe(true);
      const fresh = await fetch(signed);
      expect(fresh.status).toBe(200);
      expect(new Uint8Array(await fresh.arrayBuffer())).toEqual(image.bytes);

      await new Promise((resolve) => setTimeout(resolve, 3_200));
      const expired = await fetch(signed);
      expect(expired.status).not.toBe(200);
      expect([400, 401, 403]).toContain(expired.status);
      await expired.arrayBuffer();

      // A new grant works again; the file was never exposed in between.
      const again = await fetch(await fx.storage.signedUrl(image.asset.path, 2));
      expect(again.status).toBe(200);
      await again.arrayBuffer();
    });

    it("the bucket itself refuses files over its size limit and of any other type, even from the server", async () => {
      const user = await fx.createUser("media-bucket-limits");
      const { storyId } = await fx.seedStory(user);
      const path = (ext: "png" | "mp4") => {
        const value = mediaPath(user.id, storyId, randomUUID(), ext);
        fx.extraPaths.add(value);
        return value;
      };

      const refusedTypes: [Uint8Array, string][] = [
        [NOT_MEDIA.html, "text/html"],
        [NOT_MEDIA.svg, "image/svg+xml"],
        [NOT_MEDIA.gif, "image/gif"],
        [NOT_MEDIA.webp, "image/webp"],
        [NOT_MEDIA.quicktime, "video/quicktime"],
        [NOT_MEDIA.text, "application/octet-stream"],
      ];
      for (const [bytes, mime] of refusedTypes) {
        const target = path("png");
        const error = await fx.storage.upload(target, bytes, mime).then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(isMediaStorageError(error), mime).toBe(true);
        expect(await fx.download(target), mime).toBeNull();
      }

      const oversized = new Uint8Array(MEDIA_LIMITS.maxClipBytes + 1);
      oversized.set(mp4Bytes(), 0);
      const tooBig = path("mp4");
      const error = await fx.storage.upload(tooBig, oversized, MEDIA_MIME.mp4).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(isMediaStorageError(error)).toBe(true);
      expect(await fx.download(tooBig)).toBeNull();

      // Files are written once: a second upload to a path never replaces it.
      const once = path("png");
      await fx.storage.upload(once, pngBytes(), MEDIA_MIME.png);
      const replace = await fx.storage.upload(once, pngBytes({ width: 1536, height: 2752 }), MEDIA_MIME.png).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(isMediaStorageError(replace) && replace.code).toBe("ALREADY_EXISTS");
      expect(await fx.download(once)).toEqual(pngBytes());
      // The bucket checks only the declared type: the bytes themselves are validated before any upload
      // (validateImage / validateVideo), which the provider-output failures above prove end to end
      // (HTML, SVG, a PNG posing as JPEG or MP4: refused, nothing reached the bucket).
    });

    it("deleted assets leave tombstones the worker drains: the files go, approvals are cleared, the route stops serving them", async () => {
      const user = await fx.createUser("media-tombstones");
      const r = rig(user);
      const { character, image, clip } = await storedFiles(user);
      const ownerCookie = await sessionCookieFor(user);
      const approve = await admin.from("media_characters").update({ approved_asset_id: image.asset.id }).eq("id", character.id);
      expect(approve.error).toBeNull();

      // Soft delete (marked deleted) and hard delete (row removed) both leave a tombstone for the file.
      const marked = await admin.from("media_assets").update({ status: "deleted" }).eq("id", image.asset.id);
      expect(marked.error).toBeNull();
      await r.repo.deleteAsset(clip.asset.id);
      const { data: character2 } = await admin.from("media_characters").select("approved_asset_id").eq("id", character.id).single();
      expect(character2?.approved_asset_id).toBeNull();
      const tombstones = async () =>
        (
          await admin
            .from("media_storage_tombstones")
            .select("bucket, path")
            .in("path", [image.asset.path, clip.asset.path])
            .order("path")
        ).data;
      expect(await tombstones()).toEqual(
        [image.asset.path, clip.asset.path].sort().map((path) => ({ bucket: MEDIA_BUCKET, path })),
      );
      // Not served any more, even before the files are gone.
      expect((await getAsset(image.asset.id, ownerCookie)).status).toBe(404);
      expect((await getAsset(clip.asset.id, ownerCookie)).status).toBe(404);
      expect(await fx.download(image.asset.path)).not.toBeNull();

      let removed = 0;
      for (let i = 0; i < 5 && ((await tombstones())?.length ?? 0) > 0; i++) removed += (await r.tick()).tombstonesRemoved;

      expect(removed).toBeGreaterThanOrEqual(2);
      expect(await tombstones()).toEqual([]);
      expect(await fx.download(image.asset.path)).toBeNull();
      expect(await fx.download(clip.asset.path)).toBeNull();
      expect(await fx.objectsOf(user.id)).toEqual([]);
    });

    it("a result stored for a job that was settled meanwhile is dropped and tombstoned, a refunded job takes no new result, and the maintenance sweep removes the file while media is off", async () => {
      const user = await fx.createUser("media-settled-result");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const { jobId } = await startRef(r, user, character.id);

      // Worker A runs the job; its lease lapses mid-save and its result goes in after another worker looked.
      const worker = `slow-${randomUUID()}`;
      expect((await r.workerDeps.repo.claimJobs(worker, 1, 120, r.slots)).map((job) => job.id)).toEqual([jobId]);
      expect(await r.base.updateLeased(jobId, worker, ["queued"], { status: "running", attempts: 1 })).toBe(true);
      const bytes = pngBytes();
      const stored = validateImage(bytes, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: [[768, 1376]] });
      const result = (path: string) => ({
        id: jobId,
        userId: user.id,
        storyId,
        kind: "character_reference" as const,
        characterId: character.id,
        shotId: null,
        jobId,
        bucket: MEDIA_BUCKET,
        path,
        mime: stored.mime,
        byteSize: stored.byteSize,
        width: stored.width,
        height: stored.height,
        durationMs: null,
        videoCodec: null,
        hasAudio: null,
        sha256: stored.sha256,
        provider: r.image.name,
        model: r.image.model,
      });
      const path = mediaPath(user.id, storyId, randomUUID(), "png");
      fx.extraPaths.add(path);
      await r.storage.upload(path, bytes, MEDIA_MIME.png);
      expect(await r.base.insertAsset(result(path))).toBe("inserted");

      // The other worker had found nothing and interrupts the job (its settlement, then the refund).
      expect(await r.base.forLease(jobId, worker).markFailed(jobId, { errorCode: "INTERRUPTED", refunded: false })).toBe(true);
      await r.service.settleUnfinished(user.id);
      expect(await fx.job(jobId)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
      const [dropped] = (await fx.assetsOf(user.id)).filter((asset) => asset.job_id === jobId);
      expect(dropped).toMatchObject({ status: "deleted", path });
      expect(await r.service.getOwnedAsset(user.id, jobId)).toBeNull();
      const tombstone = async () =>
        (await admin.from("media_storage_tombstones").select("path").eq("bucket", MEDIA_BUCKET).eq("path", path)).data;
      expect(await tombstone()).toEqual([{ path }]);

      // A stale worker's later store for the refunded job is refused by the database.
      const late = mediaPath(user.id, storyId, randomUUID(), "png");
      await admin.from("media_assets").delete().eq("id", jobId);
      const refused = await r.base.insertAsset(result(late)).then(
        () => null,
        (error: unknown) => error,
      );
      expect(isMediaRuleError(refused) && refused.hint).toBe("media_asset_job_settled");

      // Media switched off: the media cron does nothing, but the maintenance sweep still removes the file.
      vi.stubEnv("MEDIA_ENABLED", "false");
      expect(getMediaConfig().enabled).toBe(false);
      for (let i = 0; i < 5 && ((await tombstone())?.length ?? 0) > 0; i++) {
        expect(await createMaintenanceDeps().drainMediaTombstones()).toMatchObject({ failed: false });
      }
      expect(await tombstone()).toEqual([]);
      expect(await fx.download(path)).toBeNull();
    });
  });

  // ======================================================================
  // Character references (P1.2): profiles, references, approval, invite-only access
  // ======================================================================

  describe("character references (P1.2)", () => {
    const PROFILE = {
      appearance: "Short dark hair, a scar over the left brow.",
      wardrobe: "Green raincoat, brass compass on a cord.",
      consistentTraits: "Always carries the ledger.",
    };
    type Profile = typeof PROFILE;

    const save = (r: Rig, user: TestUser, storyId: string, name: string, profile: Profile, shownRevision: number) =>
      r.service.saveCharacterProfile(user.id, { storyId, name, profile, shownRevision });

    /** Nothing of a refused start was written: no job, no media charge, no spend reserved, the balance unchanged. */
    async function expectNothingCharged(user: TestUser, startBalance: number, jobs = 0) {
      expect(await fx.jobsOf(user.id)).toHaveLength(jobs);
      if (jobs === 0) {
        expect(await fx.mediaLedgerOf(user.id)).toEqual([]);
        expect(await fx.reservationsOf(user.id)).toEqual([]);
      }
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
    }

    it("the suite never wires a real provider: no Gemini key, no simulator", () => {
      expect(process.env.GEMINI_API_KEY).toBe("");
      expect(getMediaImageProviderKind()).toBe("none");
      expect(getMediaProviders().image).toBeNull();
    });

    it("save a profile → generate a reference from the shown revision → stored → approved; edits keep the approval; the page reads it through RLS", async () => {
      const user = await fx.createUser("media-ref-flow");
      const stranger = await fx.createUser("media-ref-stranger");
      const r = rig(user);
      const startBalance = await fx.balanceOf(user.id);
      const { storyId, storyVersionId } = await fx.seedStory(user);

      expect(await r.service.getAvailability(user.id)).toEqual({ available: true, imageProvider: "gemini" });

      // A name that isn't in the story's current bible: refused, nothing created.
      await expectMediaError(save(r, user, storyId, "Nobody Atall", PROFILE, 0), "CHARACTER_NOT_IN_STORY");
      expect(await fx.charactersOf(user.id)).toEqual([]);

      // The first save from a page that showed no profile: created (revision 1) and saved (revision 2).
      const saved = await save(r, user, storyId, "  mara QUINN ", PROFILE, 0);
      expect(saved).toMatchObject({
        user_id: user.id,
        story_id: storyId,
        display_name: "Mara Quinn",
        name_key: "mara quinn",
        linked_story_version_id: storyVersionId,
        appearance: PROFILE.appearance,
        wardrobe: PROFILE.wardrobe,
        consistent_traits: PROFILE.consistentTraits,
        approved_asset_id: null,
        profile_revision: 2,
      });

      // Another tab that also showed no profile, or showed an older revision: refused, never overwriting.
      await expectMediaError(save(r, user, storyId, "Mara Quinn", { ...PROFILE, appearance: "Long red hair." }, 0), "PROFILE_CHANGED");
      await expectMediaError(save(r, user, storyId, "Mara Quinn", { ...PROFILE, appearance: "Long red hair." }, 1), "PROFILE_CHANGED");
      await expectMediaError(save(r, user, storyId, "Mara Quinn", { ...PROFILE, appearance: "Long red hair." }, 7), "PROFILE_CHANGED");
      expect(await fx.character(saved.id)).toMatchObject({ appearance: PROFILE.appearance, profile_revision: 2 });

      // Two tabs saving the same revision at once: the database's compare-and-swap lets exactly one win.
      const racing = await Promise.allSettled([
        save(r, user, storyId, "Mara Quinn", { ...PROFILE, wardrobe: "A grey wool coat." }, 2),
        save(r, user, storyId, "Mara Quinn", { ...PROFILE, wardrobe: "A yellow oilskin." }, 2),
      ]);
      const won = racing.filter((result) => result.status === "fulfilled");
      expect(won).toHaveLength(1);
      const lost = racing.find((result) => result.status === "rejected");
      expect(lost?.reason).toBeInstanceOf(MediaError);
      expect((lost?.reason as MediaError).code).toBe("PROFILE_CHANGED");
      const winner = won[0].value;
      expect(winner.profile_revision).toBe(3);
      expect(await fx.character(saved.id)).toMatchObject({ wardrobe: winner.wardrobe, profile_revision: 3 });
      expect(await fx.charactersOf(user.id)).toHaveLength(1);
      expect(await fx.mediaLedgerOf(user.id)).toEqual([]);

      // Generate from the revision the page shows now: charged once, queued, run by the worker, stored.
      const revision = winner.profile_revision;
      const started = await startRef(r, user, saved.id, randomUUID(), revision);
      expect(started).toMatchObject({ kind: "character_reference", status: "queued", creditsCharged: IMAGE_COST, replayed: false });
      expect(await fx.ledgerFor(user.id, started.jobId)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      expect(await r.tick()).toMatchObject({ claimed: 1, succeeded: 1, failed: 0 });
      expect(await fx.job(started.jobId)).toMatchObject({ status: "succeeded", output_asset_id: started.jobId, credits_refunded: false });
      // The prompt carried the saved description the page showed.
      expect(r.image.requests).toHaveLength(1);
      expect(r.image.requests[0].prompt).toContain(winner.wardrobe);
      expect(r.image.requests[0].prompt).toContain(PROFILE.appearance);
      const [asset] = await fx.assetsOf(user.id);
      expect(asset).toMatchObject({
        id: started.jobId,
        job_id: started.jobId,
        kind: "character_reference",
        character_id: saved.id,
        story_id: storyId,
        status: "ready",
        mime: MEDIA_MIME.png,
      });
      const stored = await fx.download(asset.path);
      expect(sha256(stored!)).toBe(asset.sha256);
      expect(validateImage(stored!, { maxBytes: MEDIA_LIMITS.maxImageBytes, allowedSizes: [[768, 1376]] })).toMatchObject({
        width: 768,
        height: 1376,
      });

      // Approve it: the pointer is set, the profile revision doesn't move.
      const approved = await r.service.approveReference(user.id, saved.id, asset.id);
      expect(approved).toMatchObject({ character: { id: saved.id, approved_asset_id: asset.id, profile_revision: revision }, changed: true });
      expect((await fx.character(saved.id)).approved_asset_id).toBe(asset.id);

      // Editing the profile keeps the approved reference (the PO's default).
      const edited = await save(
        r,
        user,
        storyId,
        "Mara Quinn",
        { appearance: winner.appearance, wardrobe: winner.wardrobe, consistentTraits: "Hums sea shanties." },
        revision,
      );
      expect(edited).toMatchObject({ approved_asset_id: asset.id, profile_revision: revision + 1, consistent_traits: "Hums sea shanties." });

      // Clear, clear again (nothing to clear), approve again.
      expect(await r.service.clearReference(user.id, saved.id)).toMatchObject({ approved_asset_id: null, profile_revision: revision + 1 });
      expect(await r.service.clearReference(user.id, saved.id)).toMatchObject({ approved_asset_id: null });
      expect((await fx.character(saved.id)).approved_asset_id).toBeNull();
      expect(await r.service.approveReference(user.id, saved.id, asset.id)).toMatchObject({
        character: { approved_asset_id: asset.id },
        changed: true,
      });

      // The page that showed the revision before the edit can't start a new reference from it.
      await expectMediaError(startRef(r, user, saved.id, randomUUID(), revision), "PROFILE_CHANGED");
      expect(await fx.jobsOf(user.id)).toHaveLength(1);

      // The page's reads (lib/db/media.ts) through the user's own session and RLS: granted columns only.
      const cookie = await sessionCookieFor(user);
      const media = await withSession(cookie, () => listStoryCharacterMedia(storyId));
      expect(media).toHaveLength(1);
      expect(media[0].profile).toMatchObject({
        id: saved.id,
        storyId,
        displayName: "Mara Quinn",
        nameKey: "mara quinn",
        linkedStoryVersionId: storyVersionId,
        appearance: PROFILE.appearance,
        consistentTraits: "Hums sea shanties.",
        approvedAssetId: asset.id,
        profileRevision: revision + 1,
      });
      expect(media[0].references).toEqual([
        { id: asset.id, characterId: saved.id, jobId: started.jobId, mime: MEDIA_MIME.png, width: 768, height: 1376, createdAt: expect.any(String) },
      ]);
      expect(media[0].latestJob).toMatchObject({
        id: started.jobId,
        characterId: saved.id,
        status: "succeeded",
        creditsCharged: IMAGE_COST,
        creditsRefunded: false,
        outputAssetId: asset.id,
        errorCode: null,
      });
      expect(media[0].generationsUsed).toBe(1);
      // The browser loads the image from the asset route (the card's <img src="/api/media/assets/<id>">).
      const image = await getAsset(asset.id, cookie);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toBe(MEDIA_MIME.png);
      expect(sha256(await bodyOf(image))).toBe(asset.sha256);

      // Someone else sees and changes none of it.
      const strangerCookie = await sessionCookieFor(stranger);
      expect(await withSession(strangerCookie, () => listStoryCharacterMedia(storyId))).toEqual([]);
      const denied = await getAsset(asset.id, strangerCookie);
      expect(denied.status).toBe(404);
      await denied.arrayBuffer();
      await expectMediaError(r.service.approveReference(stranger.id, saved.id, asset.id), "CHARACTER_NOT_FOUND");
      await expectMediaError(r.service.clearReference(stranger.id, saved.id), "CHARACTER_NOT_FOUND");
      await expectMediaError(save(r, stranger, storyId, "Mara Quinn", PROFILE, 0), "STORY_NOT_FOUND");
      await expectMediaError(startRef(r, stranger, saved.id, randomUUID(), revision + 1), "CHARACTER_NOT_FOUND");
      expect((await fx.character(saved.id)).approved_asset_id).toBe(asset.id);

      // One charge, no refund; nothing else was spent.
      expect(await fx.mediaLedgerOf(user.id)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - IMAGE_COST);
      expect(await fx.jobsOf(stranger.id)).toEqual([]);
    });

    it("a stale page's revision is refused before anything is claimed or charged; a save landing right after the claim undoes the claim", async () => {
      const user = await fx.createUser("media-ref-stale");
      const { storyId } = await fx.seedStory(user);
      const claims: string[] = [];
      let saveAfterClaim: Profile | null = null;
      // Another tab's save lands between the start's profile check and its re-check after the claim.
      const r: Rig = rig(user, {
        repo: {
          claimJob: async (job) => {
            const claimed = await r.base.claimJob(job);
            if (claimed && typeof claimed === "object") claims.push(claimed.id);
            if (saveAfterClaim && job.characterId) {
              const current = await fx.character(job.characterId);
              expect(await r.base.updateCharacterProfile(user.id, job.characterId, current.profile_revision, saveAfterClaim)).not.toBeNull();
            }
            return claimed;
          },
        },
      });
      const startBalance = await fx.balanceOf(user.id);

      const first = await save(r, user, storyId, "Mara Quinn", PROFILE, 0);
      // Saved again in another tab: the first page still shows revision 2.
      const second = await save(r, user, storyId, "Mara Quinn", { ...PROFILE, appearance: "Shaved head, a gold earring." }, 2);
      expect(second.profile_revision).toBe(3);

      await expectMediaError(startRef(r, user, first.id, randomUUID(), first.profile_revision), "PROFILE_CHANGED");
      // A start without the shown revision is malformed: refused too.
      await expectMediaError(
        r.service.startJob(user.id, { kind: "character_reference", subjectId: first.id, requestId: randomUUID() }),
        "START_FAILED",
      );
      expect(claims).toEqual([]);
      await expectNothingCharged(user, startBalance);

      // The page now shows revision 3, but another tab saves right after the claim: the claim is undone, nothing charged.
      saveAfterClaim = { ...PROFILE, appearance: "Silver hair in a braid." };
      await expectMediaError(startRef(r, user, first.id, randomUUID(), 3), "PROFILE_CHANGED");
      saveAfterClaim = null;
      expect(claims).toHaveLength(1);
      const { data: undone, error } = await admin.from("media_jobs").select("id").eq("id", claims[0]);
      expect(error).toBeNull();
      expect(undone).toEqual([]);
      await expectNothingCharged(user, startBalance);
      expect(await fx.character(first.id)).toMatchObject({ appearance: "Silver hair in a braid.", profile_revision: 4 });
      await r.tick();
      expect(r.image.calls).toBe(0);

      // The subject's slot was freed: the page showing revision 4 starts normally (control).
      const started = await startRef(r, user, first.id, randomUUID(), 4);
      expect(started).toMatchObject({ status: "queued", replayed: false });
      expect(await r.untilSettled(started.jobId)).toMatchObject({ status: "succeeded" });
      expect(r.image.requests[0].prompt).toContain("Silver hair in a braid.");
      expect(await fx.mediaLedgerOf(user.id)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - IMAGE_COST);
    });

    it("generating needs a described appearance: refused before anything is claimed or charged", async () => {
      const user = await fx.createUser("media-ref-appearance");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const startBalance = await fx.balanceOf(user.id);

      // A profile that exists but describes nothing yet (revision 1, all empty).
      const bare = await r.service.ensureCharacterProfile(user.id, storyId, "Elias Venn");
      expect(bare).toMatchObject({ appearance: "", wardrobe: "", consistent_traits: "", profile_revision: 1 });
      await expectMediaError(startRef(r, user, bare.id, randomUUID(), 1), "APPEARANCE_REQUIRED");

      // Wardrobe and traits alone, or an appearance of only whitespace (saved trimmed), aren't enough.
      const noLooks = await save(r, user, storyId, "Elias Venn", { appearance: "  \n\t ", wardrobe: "Navy peacoat.", consistentTraits: "Limps." }, 1);
      expect(noLooks).toMatchObject({ appearance: "", wardrobe: "Navy peacoat.", profile_revision: 2 });
      await expectMediaError(startRef(r, user, bare.id, randomUUID(), 2), "APPEARANCE_REQUIRED");
      await expectNothingCharged(user, startBalance);
      expect(r.image.calls).toBe(0);

      // Described: it starts (control).
      const described = await save(r, user, storyId, "Elias Venn", { appearance: "Tall, silver-rimmed glasses.", wardrobe: "Navy peacoat.", consistentTraits: "Limps." }, 2);
      const started = await startRef(r, user, bare.id, randomUUID(), described.profile_revision);
      expect(started).toMatchObject({ status: "queued", creditsCharged: IMAGE_COST });
      expect(await r.untilSettled(started.jobId)).toMatchObject({ status: "succeeded" });
      expect(await fx.balanceOf(user.id)).toBe(startBalance - IMAGE_COST);
    });

    it("media_access fails closed: without an invitation (or when it can't be checked) nothing can be created, changed or started", async () => {
      const user = await fx.createUser("media-no-access", { mediaAccess: false });
      expect(await fx.mediaAccessRow(user.id)).toBeNull();
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      // Written by the server directly (as if access had existed once).
      const character = await fx.seedCharacter(user, storyId);
      const { asset } = await fx.seedAsset(user, { kind: "character_reference", storyId, characterId: character.id });
      const startBalance = await fx.balanceOf(user.id);

      expect(await r.service.getAvailability(user.id)).toEqual({ available: false, reason: "no_access" });
      await expectMediaError(save(r, user, storyId, "Elias Venn", PROFILE, 0), "NO_MEDIA_ACCESS");
      await expectMediaError(save(r, user, storyId, "Mara Quinn", PROFILE, 1), "NO_MEDIA_ACCESS");
      await expectMediaError(r.service.ensureCharacterProfile(user.id, storyId, "Juno Park"), "NO_MEDIA_ACCESS");
      await expectMediaError(r.service.updateCharacterProfile(user.id, character.id, PROFILE), "NO_MEDIA_ACCESS");
      await expectMediaError(startRef(r, user, character.id), "NO_MEDIA_ACCESS");
      await expectMediaError(r.service.approveReference(user.id, character.id, asset.id), "NO_MEDIA_ACCESS");
      await expectMediaError(r.service.clearReference(user.id, character.id), "NO_MEDIA_ACCESS");
      const { versionId } = await fx.seedScript(user, storyId);
      await expectMediaError(
        r.service.createShot(user.id, {
          episodeVersionId: versionId,
          sceneNumber: 1,
          prompt: "Mara climbs the lighthouse stairs.",
          durationSeconds: 5,
          audioMode: "native",
          characterIds: [character.id],
        }),
        "NO_MEDIA_ACCESS",
      );
      const shots = await admin.from("media_shots").select("id").eq("user_id", user.id);
      expect(shots.error).toBeNull();
      expect(shots.data).toEqual([]);
      expect((await fx.charactersOf(user.id)).map((row) => [row.id, row.profile_revision, row.approved_asset_id, row.appearance])).toEqual([
        [character.id, 1, null, "Short dark hair, green raincoat."],
      ]);
      await expectNothingCharged(user, startBalance);
      expect(r.image.calls).toBe(0);

      // A failed lookup counts as no access: an invited user whose access check errors is refused the same way.
      const invited = await fx.createUser("media-access-error");
      const broken = rig(invited, {
        repo: {
          hasMediaAccess: async () => {
            throw new Error("media repository hasMediaAccess failed: 08006 connection failure");
          },
        },
      });
      const story2 = await fx.seedStory(invited);
      const character2 = await fx.seedCharacter(invited, story2.storyId);
      const invitedBalance = await fx.balanceOf(invited.id);
      expect(await broken.service.getAvailability(invited.id)).toEqual({ available: false, reason: "no_access" });
      await expectMediaError(startRef(broken, invited, character2.id), "NO_MEDIA_ACCESS");
      await expectMediaError(save(broken, invited, story2.storyId, "Elias Venn", PROFILE, 0), "NO_MEDIA_ACCESS");
      await expectNothingCharged(invited, invitedBalance);
      expect(await fx.charactersOf(invited.id)).toHaveLength(1);
      // The same user with a working lookup is available (control).
      expect(await rig(invited).service.getAvailability(invited.id)).toEqual({ available: true, imageProvider: "gemini" });

      // An operator grants access: available at once, and the same start goes through (control).
      await fx.grantMediaAccess(user);
      expect(await r.service.getAvailability(user.id)).toEqual({ available: true, imageProvider: "gemini" });
      const started = await startRef(r, user, character.id);
      expect(started).toMatchObject({ status: "queued", creditsCharged: IMAGE_COST });
      expect(await r.untilSettled(started.jobId)).toMatchObject({ status: "succeeded" });
    });

    it("media_access is server-only under real RLS: no session — anon key, the invited user's own, another user's — can read or write it; the service role can", async () => {
      const invited = await fx.createUser("media-access-rls-a");
      const outsider = await fx.createUser("media-access-rls-b", { mediaAccess: false });
      const clients: [string, SupabaseClient<Database>][] = [
        ["anon key", createClient<Database>(url!, anonKey!, clientOptions)],
        ["the invited user's own session", await signedInClient(invited)],
        ["another user's session", await signedInClient(outsider)],
      ];

      for (const [who, client] of clients) {
        const all = await client.from("media_access").select("*");
        expect(all.error?.code, `${who}: select`).toBe("42501");
        expect(all.data, `${who}: select`).toBeNull();
        const own = await client.from("media_access").select("user_id").eq("user_id", invited.id);
        expect(own.error?.code, `${who}: select own row`).toBe("42501");
        const insert = await client.from("media_access").insert({ user_id: outsider.id, granted_by: "self-service" });
        expect(insert.error?.code, `${who}: insert`).toBe("42501");
        const insertSelf = await client.from("media_access").upsert({ user_id: invited.id, granted_by: "self-service" });
        expect(insertSelf.error?.code, `${who}: upsert`).toBe("42501");
        const update = await client.from("media_access").update({ granted_by: "tampered" }).eq("user_id", invited.id);
        expect(update.error?.code, `${who}: update`).toBe("42501");
        const remove = await client.from("media_access").delete().eq("user_id", invited.id);
        expect(remove.error?.code, `${who}: delete`).toBe("42501");
      }

      // Unchanged: the invited user's row as the operator granted it, nothing for the outsider.
      expect(await fx.mediaAccessRow(invited.id)).toMatchObject({ user_id: invited.id, granted_by: ACCESS_GRANTED_BY });
      expect(await fx.mediaAccessRow(outsider.id)).toBeNull();
      const r = rig([invited, outsider]);
      expect(await r.service.getAvailability(outsider.id)).toEqual({ available: false, reason: "no_access" });

      // The service role reads and writes it: how operators grant and revoke access.
      const granted = await admin.from("media_access").insert({ user_id: outsider.id, granted_by: "ops-ticket-42" }).select("*").single();
      expect(granted.error).toBeNull();
      expect(granted.data).toMatchObject({ user_id: outsider.id, granted_by: "ops-ticket-42" });
      expect(Date.parse(granted.data!.granted_at)).toBeGreaterThan(Date.now() - 60_000);
      expect(await r.service.getAvailability(outsider.id)).toEqual({ available: true, imageProvider: "gemini" });
      const twice = await admin.from("media_access").insert({ user_id: outsider.id });
      expect(twice.error?.code).toBe("23505");
      const noted = await admin.from("media_access").update({ granted_by: "ops-ticket-43" }).eq("user_id", outsider.id).select("granted_by");
      expect(noted.data).toEqual([{ granted_by: "ops-ticket-43" }]);
      // granted_by is an operator's short note (≤ 80 characters).
      const tooLong = await admin.from("media_access").update({ granted_by: "x".repeat(81) }).eq("user_id", outsider.id);
      expect(tooLong.error?.code).toBe("23514");
      const nobody = await admin.from("media_access").insert({ user_id: randomUUID() });
      expect(nobody.error?.code).toBe("23503");
      const revoked = await admin.from("media_access").delete().eq("user_id", outsider.id).select("user_id");
      expect(revoked.data).toEqual([{ user_id: outsider.id }]);
      expect(await r.service.getAvailability(outsider.id)).toEqual({ available: false, reason: "no_access" });

      // Deleting the account removes its invitation (on delete cascade).
      const leaving = await fx.createUser("media-access-cascade");
      expect(await fx.mediaAccessRow(leaving.id)).not.toBeNull();
      const deleted = await admin.auth.admin.deleteUser(leaving.id);
      expect(deleted.error).toBeNull();
      expect(await fx.mediaAccessRow(leaving.id)).toBeNull();
    });

    it("approval takes only a ready reference image of that character that the user owns — the service refuses the rest, and so does the database", async () => {
      const owner = await fx.createUser("media-approve-a");
      const other = await fx.createUser("media-approve-b");
      const { storyId } = await fx.seedStory(owner);
      const mara = await fx.seedCharacter(owner, storyId, "Mara Quinn");
      const elias = await fx.seedCharacter(owner, storyId, "Elias Venn");
      const marasOwn = (await fx.seedAsset(owner, { kind: "character_reference", storyId, characterId: mara.id })).asset;
      const eliasOwn = (await fx.seedAsset(owner, { kind: "character_reference", storyId, characterId: elias.id })).asset;
      const deleted = (await fx.seedAsset(owner, { kind: "character_reference", storyId, characterId: mara.id })).asset;
      const markDeleted = await admin.from("media_assets").update({ status: "deleted" }).eq("id", deleted.id);
      expect(markDeleted.error).toBeNull();
      const shot = await fx.seedShot(owner, storyId);
      const keyframe = (await fx.seedAsset(owner, { kind: "keyframe", storyId, shotId: shot.id })).asset;
      const theirStory = await fx.seedStory(other);
      const theirCharacter = await fx.seedCharacter(other, theirStory.storyId, "Mara Quinn");
      const theirs = (await fx.seedAsset(other, { kind: "character_reference", storyId: theirStory.storyId, characterId: theirCharacter.id })).asset;

      let deleteBeforeWrite: string | null = null;
      let writes = 0;
      const r: Rig = rig([owner, other], {
        repo: {
          // Counts the pointer writes the service attempts; can delete the image after the service checked it.
          approveReference: async (userId, characterId, assetId) => {
            writes += 1;
            if (deleteBeforeWrite) {
              const { error } = await admin.from("media_assets").update({ status: "deleted" }).eq("id", deleteBeforeWrite);
              if (error) throw error;
            }
            return r.base.approveReference(userId, characterId, assetId);
          },
        },
      });
      const pointer = async (characterId: string) => (await fx.character(characterId)).approved_asset_id;

      const refused: [string, string, string, MediaErrorCode][] = [
        ["another character's reference", mara.id, eliasOwn.id, "REFERENCE_NOT_APPROVABLE"],
        ["a deleted reference", mara.id, deleted.id, "REFERENCE_NOT_APPROVABLE"],
        ["a keyframe, not a reference", mara.id, keyframe.id, "REFERENCE_NOT_APPROVABLE"],
        ["another user's reference", mara.id, theirs.id, "REFERENCE_NOT_APPROVABLE"],
        ["an unknown image", mara.id, randomUUID(), "REFERENCE_NOT_APPROVABLE"],
        ["a malformed image id", mara.id, "not-a-uuid", "REFERENCE_NOT_APPROVABLE"],
        ["another user's character", theirCharacter.id, theirs.id, "CHARACTER_NOT_FOUND"],
        ["an unknown character", randomUUID(), marasOwn.id, "CHARACTER_NOT_FOUND"],
      ];
      for (const [why, characterId, assetId, code] of refused) {
        const error = await r.service.approveReference(owner.id, characterId, assetId).then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(error, why).toBeInstanceOf(MediaError);
        expect((error as MediaError).code, why).toBe(code);
      }
      // The service refused every one before attempting a write (the database would refuse them too, below).
      expect(writes).toBe(0);
      expect(await pointer(mara.id)).toBeNull();
      expect(await pointer(elias.id)).toBeNull();
      expect(await pointer(theirCharacter.id)).toBeNull();

      // The character's own ready reference is accepted (control).
      expect(await r.service.approveReference(owner.id, mara.id, marasOwn.id)).toMatchObject({
        character: { approved_asset_id: marasOwn.id },
        changed: true,
      });
      expect(writes).toBe(1);
      expect(await pointer(mara.id)).toBe(marasOwn.id);
      // The same image again (a second tab, a double submit): nothing written, reported as unchanged.
      expect(await r.service.approveReference(owner.id, mara.id, marasOwn.id)).toMatchObject({
        character: { approved_asset_id: marasOwn.id },
        changed: false,
      });
      expect(writes).toBe(1);

      // The database enforces the same rule when the service's check is skipped (media_characters_guard).
      for (const [why, assetId] of [
        ["another character's reference", eliasOwn.id],
        ["a deleted reference", deleted.id],
        ["a keyframe", keyframe.id],
        ["another user's reference", theirs.id],
      ] as const) {
        const error = await r.base.approveReference(owner.id, mara.id, assetId).then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(isMediaRuleError(error) && error.hint, why).toBe("media_asset_pointer");
      }
      expect(await pointer(mara.id)).toBe(marasOwn.id);

      // Deleted between the service's check and the write: the database refuses and the user is told it can't be used.
      const doomed = (await fx.seedAsset(owner, { kind: "character_reference", storyId, characterId: mara.id })).asset;
      deleteBeforeWrite = doomed.id;
      await expectMediaError(r.service.approveReference(owner.id, mara.id, doomed.id), "REFERENCE_NOT_APPROVABLE");
      deleteBeforeWrite = null;
      expect(writes).toBe(2);
      expect(await pointer(mara.id)).toBe(marasOwn.id);

      // Another user can't clear it either.
      await expectMediaError(r.service.clearReference(other.id, mara.id), "CHARACTER_NOT_FOUND");
      expect(await pointer(mara.id)).toBe(marasOwn.id);
      // No credits move for approvals.
      expect(await fx.mediaLedgerOf(owner.id)).toEqual([]);
    });

    it("withdrawing access stops new work at once, but never what the user already has: cancel, settle (refunds) and their files still work", async () => {
      const user = await fx.createUser("media-revoked");
      const r = rig(user);
      const { storyId } = await fx.seedStory(user);
      const mara = await fx.seedCharacter(user, storyId, "Mara Quinn");
      const elias = await fx.seedCharacter(user, storyId, "Elias Venn");
      const juno = await fx.seedCharacter(user, storyId, "Juno Park");
      const { asset, bytes } = await fx.seedAsset(user, { kind: "character_reference", storyId, characterId: mara.id });
      const startBalance = await fx.balanceOf(user.id);

      // A job a worker started and that failed without its refund going through yet …
      const failing = await startRef(r, user, elias.id);
      const dead = `dead-${randomUUID()}`;
      // Room for other due jobs in the database: the rig hands those back and keeps only this user's.
      expect((await r.workerDeps.repo.claimJobs(dead, 10, 120, r.slots)).map((job) => job.id)).toEqual([failing.jobId]);
      expect(await r.base.updateLeased(failing.jobId, dead, ["queued"], { status: "running", attempts: 1 })).toBe(true);
      // … and a queued one no worker has touched.
      const queuedRequest = randomUUID();
      const queued = await startRef(r, user, juno.id, queuedRequest);
      expect(await r.base.forLease(failing.jobId, dead).markFailed(failing.jobId, { errorCode: "INTERRUPTED", refunded: false })).toBe(true);
      expect(await fx.job(failing.jobId)).toMatchObject({ status: "failed", credits_refunded: false });

      await fx.revokeMediaAccess(user);
      expect(await r.service.getAvailability(user.id)).toEqual({ available: false, reason: "no_access" });

      // New work is refused at once (access is checked on every call) …
      await expectMediaError(startRef(r, user, mara.id), "NO_MEDIA_ACCESS");
      await expectMediaError(save(r, user, storyId, "Mara Quinn", PROFILE, 1), "NO_MEDIA_ACCESS");
      await expectMediaError(r.service.approveReference(user.id, mara.id, asset.id), "NO_MEDIA_ACCESS");
      expect(await fx.jobsOf(user.id)).toHaveLength(2);
      // … except a retry of a start that was charged (its answer lost): it gets its job back, never "not charged".
      expect(await startRef(r, user, juno.id, queuedRequest)).toEqual({ ...queued, replayed: true });
      expect(await fx.jobsOf(user.id)).toHaveLength(2);
      expect(await fx.ledgerFor(user.id, queued.jobId)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);

      // … but the queued job can still be cancelled (refunded) …
      expect(await r.service.cancelJob(user.id, queued.jobId)).toMatchObject({ jobId: queued.jobId, status: "cancelled", replayed: false });
      expect(await fx.job(queued.jobId)).toMatchObject({ status: "cancelled", error_code: "CANCELLED", credits_refunded: true });
      expect(await fx.ledgerFor(user.id, queued.jobId)).toEqual([
        { type: "generation", amount: -IMAGE_COST },
        { type: "refund", amount: IMAGE_COST },
      ]);
      // … the failed job is settled (its refund goes through) …
      await r.service.settleUnfinished(user.id);
      expect(await fx.job(failing.jobId)).toMatchObject({ status: "failed", error_code: "INTERRUPTED", credits_refunded: true });
      expect(await fx.ledgerFor(user.id, failing.jobId)).toEqual([
        { type: "generation", amount: -IMAGE_COST },
        { type: "refund", amount: IMAGE_COST },
      ]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
      // … and the user's own files are still theirs to see.
      expect(await r.service.getOwnedAsset(user.id, asset.id)).toMatchObject({ id: asset.id, status: "ready" });
      const served = await getAsset(asset.id, await sessionCookieFor(user));
      expect(served.status).toBe(200);
      expect(await bodyOf(served)).toEqual(bytes);

      // Settled once: later sweeps and ticks change nothing, and no provider was ever called.
      await r.service.settleUnfinished(user.id);
      await r.tick();
      expect(r.image.calls).toBe(0);
      expect(await fx.mediaLedgerOf(user.id)).toHaveLength(4);
      expect(await fx.balanceOf(user.id)).toBe(startBalance);
    });

    it("the local image simulator (no provider, no network) makes a real 9:16 PNG that the worker validates, stores and the asset route serves", async () => {
      const user = await fx.createUser("media-simulated");
      const r = rig(user, { imageProvider: createSimulatedImageProvider() });
      const { storyId } = await fx.seedStory(user);
      const character = await fx.seedCharacter(user, storyId);
      const startBalance = await fx.balanceOf(user.id);

      expect(await r.service.getAvailability(user.id)).toEqual({ available: true, imageProvider: "simulated" });
      const started = await startRef(r, user, character.id);
      expect(started).toMatchObject({ status: "queued", creditsCharged: IMAGE_COST });
      expect(await r.untilSettled(started.jobId)).toMatchObject({
        status: "succeeded",
        provider: SIMULATED_IMAGE_PROVIDER_NAME,
        model: "simulated",
        actual_usd_micros: 0,
      });
      // The simulator's estimate is a token micro-dollar (a start needs one above zero); it spends nothing.
      expect(await fx.reservation(started.jobId)).toMatchObject({ estimate_micros: 1, actual_micros: 0 });
      expect(r.image.calls).toBe(0);

      const [asset] = await fx.assetsOf(user.id);
      expect(asset).toMatchObject({ id: started.jobId, mime: MEDIA_MIME.png, width: 768, height: 1376, provider: SIMULATED_IMAGE_PROVIDER_NAME });
      const stored = await fx.download(asset.path);
      expect(sha256(stored!)).toBe(asset.sha256);
      expect(decodePng(stored!)).toMatchObject({ width: 768, height: 1376, rows: 1376 });

      const served = await getAsset(asset.id, await sessionCookieFor(user));
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe(MEDIA_MIME.png);
      expect(sha256(await bodyOf(served))).toBe(asset.sha256);
      // Credits are still charged (and refunded on failure) in the local ledger.
      expect(await fx.mediaLedgerOf(user.id)).toEqual([{ type: "generation", amount: -IMAGE_COST }]);
      expect(await fx.balanceOf(user.id)).toBe(startBalance - IMAGE_COST);
    });
  });
});
