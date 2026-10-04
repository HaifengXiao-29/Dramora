/**
 * Anonymous sessions over the Data API, against a running Supabase stack
 * (`npx supabase start`). Supabase anonymous sign-ins mint JWTs with role
 * `authenticated` and `is_anonymous: true`; the restrictive guard policies
 * (supabase/migrations/20261009150000_anonymous_guard.sql) must deny such a
 * session every read and write through PostgREST, even on rows owned by its
 * own user id, while the same user with a normal token keeps full access.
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

import type { Database } from "@/types/database";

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

    const secret = jwtSecret();
    asAnonymous = clientWithToken(mintToken(secret, userId, { is_anonymous: true }));
    asAnonymousString = clientWithToken(mintToken(secret, userId, { is_anonymous: "true" }));
    asAccount = clientWithToken(mintToken(secret, userId, { is_anonymous: false }));
  });

  afterAll(async () => {
    // ON DELETE CASCADE removes the profile, projects, stories and credits.
    if (userId) await admin.auth.admin.deleteUser(userId);
  });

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
});
