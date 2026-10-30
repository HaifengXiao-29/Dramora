/**
 * Anonymous sessions over the Data API, against a running Supabase stack
 * (`npx supabase start`). Supabase anonymous sign-ins mint JWTs with role
 * `authenticated` and `is_anonymous: true`; the restrictive guard policies
 * (supabase/migrations/20261009150000_anonymous_guard.sql) must deny such a
 * session every read and write through PostgREST, even on rows owned by its
 * own user id, while the same user with a normal token keeps full access.
 * The media tables (M11: characters, shots, shot characters, jobs, assets)
 * and the visual bible's locations and scene mappings (R-15 phase 2) carry
 * the same guard; users only ever read them (every write is the server's),
 * so no session can write them at all.
 *
 * Anonymous sign-ins are off (supabase/config.toml), so the tokens are minted
 * here with the stack's JWT secret (HS256, which the local PostgREST accepts):
 * SUPABASE_JWT_SECRET, or the local stack's own (`npx supabase status`). A
 * control token without the anonymous claim proves PostgREST accepts them.
 *
 * Run with: npm run test:integration   (reads .env.local)
 * Creates throwaway users and deletes them afterwards. Refuses to run against
 * a non-local Supabase URL unless ALLOW_REMOTE_INTEGRATION=1 is set (and then
 * needs SUPABASE_JWT_SECRET).
 */
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AI_OPERATIONS } from "@/lib/ai/operations";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import type { Database, Json } from "@/types/database";

import { sampleEpisodeScript } from "../support/fake-ai";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anonKey && serviceKey);

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const { hostname } = new URL(value);
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

const local = isLocalUrl(url);
const runnable =
  configured && (local || (process.env.ALLOW_REMOTE_INTEGRATION === "1" && Boolean(process.env.SUPABASE_JWT_SECRET)));

/** The stack's JWT secret: SUPABASE_JWT_SECRET, else the local CLI stack's. */
function jwtSecret(): string {
  const fromEnv = process.env.SUPABASE_JWT_SECRET;
  if (fromEnv) return fromEnv;
  const status = execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const secret = (JSON.parse(status) as { JWT_SECRET?: unknown }).JWT_SECRET;
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("No JWT secret: set SUPABASE_JWT_SECRET or run the local stack (npx supabase start).");
  }
  return secret;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** An HS256 access token for `sub`, shaped like the ones Supabase Auth issues. */
function mintToken(secret: string, sub: string, claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: `${url}/auth/v1`,
      sub,
      aud: "authenticated",
      role: "authenticated",
      iat: now,
      exp: now + 600,
      ...claims,
    }),
  );
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

describe.skipIf(!runnable)("RLS over the Data API: anonymous sessions (local Supabase)", () => {
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  let admin: SupabaseClient<Database>;
  let userId: string;
  let projectId: string;
  let storyId: string;
  /** The user's own media rows (written by the server), one per media table. */
  const media = { characterId: "", shotId: "", jobId: "", assetId: "", assetPath: "", locationId: "", versionId: "" };
  let asAnonymous: SupabaseClient<Database>;
  let asAnonymousString: SupabaseClient<Database>;
  let asAccount: SupabaseClient<Database>;

  function clientWithToken(token: string): SupabaseClient<Database> {
    return createClient<Database>(url!, anonKey!, {
      ...options,
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
  }

  /** What the server (service_role) sees: the stored values. */
  async function stored() {
    const [profile, project, story] = await Promise.all([
      admin.from("profiles").select("display_name").eq("id", userId).single(),
      admin.from("projects").select("name").eq("id", projectId).maybeSingle(),
      admin.from("stories").select("title").eq("id", storyId).single(),
    ]);
    for (const result of [profile, project, story]) if (result.error) throw result.error;
    return { displayName: profile.data?.display_name, projectName: project.data?.name, storyTitle: story.data?.title };
  }

  async function count(table: "projects" | "stories", owner: string): Promise<number> {
    const { count: n, error } = await admin.from(table).select("id", { count: "exact", head: true }).eq("user_id", owner);
    if (error) throw error;
    return n ?? 0;
  }

  beforeAll(async () => {
    admin = createClient<Database>(url!, serviceKey!, options);
    const { data, error } = await admin.auth.admin.createUser({
      email: `rls-anonymous-${randomUUID()}@integration.test`,
      password: randomUUID(),
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    userId = data.user.id;

    // Rows of the user's own, written by the server.
    const project = await admin.from("projects").insert({ user_id: userId, name: "Own project" }).select("id").single();
    if (project.error) throw project.error;
    projectId = project.data.id;
    const story = await admin
      .from("stories")
      .insert({
        user_id: userId,
        request_id: randomUUID(),
        title: "Own story",
        premise: "A courier finds a ledger in the rain.",
        episode_count: 5,
        episode_length_seconds: 90,
      })
      .select("id")
      .single();
    if (story.error) throw story.error;
    storyId = story.data.id;
    const credits = await admin.rpc("initialize_user_credits", { p_user_id: userId, p_amount: 10 });
    if (credits.error) throw credits.error;
    await seedMedia();

    const secret = jwtSecret();
    asAnonymous = clientWithToken(mintToken(secret, userId, { is_anonymous: true }));
    asAnonymousString = clientWithToken(mintToken(secret, userId, { is_anonymous: "true" }));
    asAccount = clientWithToken(mintToken(secret, userId, { is_anonymous: false }));
  });

  afterAll(async () => {
    // ON DELETE CASCADE removes the profile, projects, stories, credits and media rows.
    if (userId) await admin.auth.admin.deleteUser(userId);
    // The asset row's tombstone (no file was ever stored for it).
    if (media.assetPath) await admin.from("media_storage_tombstones").delete().eq("path", media.assetPath);
  });

  async function single<T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
    const { data, error } = await query;
    if (error) throw error;
    if (data === null || data === undefined) throw new Error("no row");
    return data;
  }

  /** A character, a shot of a completed script with that character, a job and an asset: the user's own. */
  async function seedMedia() {
    const character = await single(
      admin.from("media_characters").insert({ user_id: userId, story_id: storyId, display_name: "Mara Quinn" }).select("id").single(),
    );
    media.characterId = character.id;
    const episode = await single(
      admin.from("episodes").insert({ user_id: userId, story_id: storyId, episode_number: 1 }).select("id").single(),
    );
    const version = await single(
      admin
        .from("episode_versions")
        .insert({
          user_id: userId,
          episode_id: episode.id,
          request_id: randomUUID(),
          kind: "episode",
          provider: "fake",
          model: "fake-model-1",
          prompt_version: AI_OPERATIONS.generateEpisodeScript.promptVersion,
          schema_version: AI_OPERATIONS.generateEpisodeScript.schemaVersion,
        })
        .select("id")
        .single(),
    );
    const script = sampleEpisodeScript(2);
    const completed = await admin
      .from("episode_versions")
      .update({ status: "completed", content: script as unknown as Json, script_text: renderScreenplay(script) })
      .eq("id", version.id);
    if (completed.error) throw completed.error;
    const shot = await single(
      admin
        .from("media_shots")
        .insert({
          user_id: userId,
          story_id: storyId,
          episode_id: episode.id,
          episode_version_id: version.id,
          scene_number: 1,
          prompt: "Mara on the lighthouse stairs.",
          duration_seconds: 5,
          audio_mode: "native",
        })
        .select("id")
        .single(),
    );
    media.shotId = shot.id;
    // A location, and scene 1 of the script mapped to it by hand (its snapshot from the script).
    const location = await single(
      admin.from("media_locations").insert({ user_id: userId, story_id: storyId, name: "Lighthouse" }).select("id").single(),
    );
    media.locationId = location.id;
    media.versionId = version.id;
    const mapping = await admin.from("media_location_scenes").insert({
      user_id: userId,
      story_id: storyId,
      episode_id: episode.id,
      episode_version_id: version.id,
      scene_number: script.scenes[0].number,
      source_location: script.scenes[0].location,
      source_time_of_day: script.scenes[0].timeOfDay,
      location_id: location.id,
      assigned_by: "user",
    });
    if (mapping.error) throw mapping.error;
    const link = await admin.from("media_shot_characters").insert({ shot_id: shot.id, character_id: character.id, user_id: userId });
    if (link.error) throw link.error;
    const job = await single(
      admin
        .from("media_jobs")
        .insert({
          user_id: userId,
          request_id: randomUUID(),
          kind: "character_reference",
          character_id: character.id,
          credits_charged: 10,
          estimate_usd_micros: 33_600,
          provider: "fake-image",
          model: "fake-image-1",
          price_version: "fake-image-2026-10",
          input: { v: 1 },
        })
        .select("id")
        .single(),
    );
    media.jobId = job.id;
    media.assetPath = `${userId}/${storyId}/${randomUUID()}.png`;
    const asset = await single(
      admin
        .from("media_assets")
        .insert({
          user_id: userId,
          story_id: storyId,
          kind: "character_reference",
          character_id: character.id,
          bucket: "media",
          path: media.assetPath,
          mime: "image/png",
          byte_size: 1024,
          width: 768,
          height: 1376,
          sha256: "0".repeat(64),
        })
        .select("id")
        .single(),
    );
    media.assetId = asset.id;
  }

  const MEDIA_TABLES = ["media_characters", "media_shots", "media_shot_characters", "media_jobs", "media_assets"] as const;
  /** The visual bible's locations and scene mappings (supabase/migrations/20261018220708_media_locations.sql). */
  const LOCATION_TABLES = ["media_locations", "media_location_scenes"] as const;

  it("keeps anonymous sign-ins switched off", async () => {
    const client = createClient<Database>(url!, anonKey!, options);
    const { data, error } = await client.auth.signInAnonymously();
    expect(error).not.toBeNull();
    expect(data.session).toBeNull();
  });

  it("accepts the minted tokens: the same user with a normal session reads their rows", async () => {
    const profile = await asAccount.from("profiles").select("id").eq("id", userId);
    expect(profile.error).toBeNull();
    expect(profile.data).toEqual([{ id: userId }]);
    const projects = await asAccount.from("projects").select("id");
    expect(projects.error).toBeNull();
    expect(projects.data).toEqual([{ id: projectId }]);
    const balance = await asAccount.from("credit_balances").select("user_id");
    expect(balance.error).toBeNull();
    expect(balance.data).toHaveLength(1);
    // The user's own media rows, through the columns users may read.
    for (const table of [...MEDIA_TABLES, ...LOCATION_TABLES]) {
      const rows = await asAccount.from(table).select("user_id");
      expect(rows.error, table).toBeNull();
      expect(rows.data, table).toEqual([{ user_id: userId }]);
    }
    const job = await asAccount.from("media_jobs").select("id, status, credits_charged");
    expect(job.data).toEqual([{ id: media.jobId, status: "claimed", credits_charged: 10 }]);
  });

  it("lets an anonymous session read none of its own rows", async () => {
    for (const client of [asAnonymous, asAnonymousString]) {
      for (const table of [
        "profiles",
        "projects",
        "stories",
        "credit_balances",
        "credit_transactions",
        "subscriptions",
        "drama_analyses",
        "story_versions",
        "episodes",
        "episode_versions",
        // No row is seeded here (a run needs a completed story version); the SQL suites
        // (scripts/db/visual-bible-test.sql, anonymous-test.sql) read a seeded one.
        "visual_bible_runs",
        ...MEDIA_TABLES,
        ...LOCATION_TABLES,
      ] as const) {
        // Only granted columns (internal ones are hidden from every user).
        const result = await client.from(table).select(table === "profiles" ? "id" : "user_id");
        expect(result.error, table).toBeNull();
        expect(result.data, table).toEqual([]);
      }
    }
  });

  it("rejects an anonymous session's inserts, even for its own user id", async () => {
    const project = await asAnonymous.from("projects").insert({ user_id: userId, name: "Anonymous project" });
    expect(project.error?.code).toBe("42501");
    const story = await asAnonymous.from("stories").insert({
      user_id: userId,
      request_id: randomUUID(),
      title: "Anonymous story",
      premise: "A courier finds a ledger in the rain.",
      episode_count: 5,
      episode_length_seconds: 90,
    });
    expect(story.error?.code).toBe("42501");

    expect(await count("projects", userId)).toBe(1);
    expect(await count("stories", userId)).toBe(1);
  });

  it("makes an anonymous session's updates and deletes match nothing", async () => {
    const profile = await asAnonymous.from("profiles").update({ display_name: "Anonymous" }).eq("id", userId).select("id");
    expect(profile.error).toBeNull();
    expect(profile.data).toEqual([]);

    const rename = await asAnonymous.from("projects").update({ name: "Renamed" }).eq("id", projectId).select("id");
    expect(rename.error).toBeNull();
    expect(rename.data).toEqual([]);
    const story = await asAnonymous.from("stories").update({ title: "Renamed" }).eq("id", storyId).select("id");
    expect(story.error).toBeNull();
    expect(story.data).toEqual([]);

    const removed = await asAnonymous.from("projects").delete().eq("id", projectId).select("id");
    expect(removed.error).toBeNull();
    expect(removed.data).toEqual([]);

    const after = await stored();
    expect(after.displayName).not.toBe("Anonymous");
    expect(after.projectName).toBe("Own project");
    expect(after.storyTitle).toBe("Own story");
  });

  it("leaves the same user's normal session able to write", async () => {
    const rename = await asAccount.from("projects").update({ name: "Renamed by owner" }).eq("id", projectId).select("id");
    expect(rename.error).toBeNull();
    expect(rename.data).toEqual([{ id: projectId }]);
    const created = await asAccount.from("projects").insert({ user_id: userId, name: "Second project" }).select("id");
    expect(created.error).toBeNull();
    expect(created.data).toHaveLength(1);
    expect(await count("projects", userId)).toBe(2);
  });

  it("lets no session write the media tables, anonymous or not (every write is the server's)", async () => {
    for (const [who, client] of [
      ["anonymous", asAnonymous],
      ["account", asAccount],
    ] as const) {
      const character = await client
        .from("media_characters")
        .insert({ user_id: userId, story_id: storyId, display_name: "Juno Park" });
      expect(character.error?.code, `${who}: insert character`).toBe("42501");
      const job = await client.from("media_jobs").insert({
        user_id: userId,
        request_id: randomUUID(),
        kind: "character_reference",
        character_id: media.characterId,
        credits_charged: 1,
        estimate_usd_micros: 1,
        provider: "fake-image",
        model: "fake-image-1",
        price_version: "fake-image-2026-10",
        input: { v: 1 },
      });
      expect(job.error?.code, `${who}: insert job`).toBe("42501");
      const refund = await client.from("media_jobs").update({ credits_refunded: true }).eq("id", media.jobId);
      expect(refund.error?.code, `${who}: update job`).toBe("42501");
      const pointer = await client.from("media_characters").update({ approved_asset_id: media.assetId }).eq("id", media.characterId);
      expect(pointer.error?.code, `${who}: update character`).toBe("42501");
      const shot = await client.from("media_shots").update({ prompt: "Rewritten" }).eq("id", media.shotId);
      expect(shot.error?.code, `${who}: update shot`).toBe("42501");
      const removed = await client.from("media_assets").delete().eq("id", media.assetId);
      expect(removed.error?.code, `${who}: delete asset`).toBe("42501");
      const unlink = await client.from("media_shot_characters").delete().eq("shot_id", media.shotId);
      expect(unlink.error?.code, `${who}: delete shot character`).toBe("42501");
      const location = await client.from("media_locations").insert({ user_id: userId, story_id: storyId, name: "Harbor" });
      expect(location.error?.code, `${who}: insert location`).toBe("42501");
      const rename = await client.from("media_locations").update({ description: "Rewritten" }).eq("id", media.locationId);
      expect(rename.error?.code, `${who}: update location`).toBe("42501");
      const removeLocation = await client.from("media_locations").delete().eq("id", media.locationId);
      expect(removeLocation.error?.code, `${who}: delete location`).toBe("42501");
      const move = await client
        .from("media_location_scenes")
        .update({ location_id: null })
        .eq("episode_version_id", media.versionId);
      expect(move.error?.code, `${who}: update scene mapping`).toBe("42501");
      const unmap = await client.from("media_location_scenes").delete().eq("episode_version_id", media.versionId);
      expect(unmap.error?.code, `${who}: delete scene mapping`).toBe("42501");
      const merge = await client.rpc("media_merge_locations", {
        p_user_id: userId,
        p_source_id: media.locationId,
        p_target_id: media.locationId,
        p_source_revision: 1,
      });
      expect(merge.error?.code, `${who}: merge locations`).toBe("42501");
    }

    // Internal columns stay hidden even from the owner's normal session.
    const internal = await asAccount.from("media_jobs").select("provider_task_id");
    expect(internal.error?.code).toBe("42501");
    const path = await asAccount.from("media_assets").select("path");
    expect(path.error?.code).toBe("42501");

    // Nothing changed.
    const [job, character, asset, links, location, mapping] = await Promise.all([
      admin.from("media_jobs").select("status, credits_refunded").eq("id", media.jobId).single(),
      admin.from("media_characters").select("approved_asset_id").eq("user_id", userId),
      admin.from("media_assets").select("status").eq("id", media.assetId).single(),
      admin.from("media_shot_characters").select("character_id").eq("shot_id", media.shotId),
      admin.from("media_locations").select("name, description, revision").eq("user_id", userId),
      admin.from("media_location_scenes").select("location_id, assigned_by").eq("user_id", userId),
    ]);
    expect(job.data).toEqual({ status: "claimed", credits_refunded: false });
    expect(character.data).toEqual([{ approved_asset_id: null }]);
    expect(asset.data).toEqual({ status: "ready" });
    expect(links.data).toEqual([{ character_id: media.characterId }]);
    expect(location.data).toEqual([{ name: "Lighthouse", description: "", revision: 1 }]);
    expect(mapping.data).toEqual([{ location_id: media.locationId, assigned_by: "user" }]);
  });
});
