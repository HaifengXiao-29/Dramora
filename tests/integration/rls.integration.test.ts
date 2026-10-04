/**
 * Row Level Security over the Data API for projects and profiles, against a
 * running Supabase stack (`npx supabase start`): two signed-in users and an
 * anonymous client call PostgREST directly with the public anon key — the
 * path that skips the app's server actions and Zod validation entirely.
 * Also checks the database-side limits on that path (raw length bounds and
 * the per-user project/story caps from 20261009120000_hardening.sql).
 *
 * Run with: npm run test:integration   (reads .env.local)
 * Creates throwaway users and deletes them afterwards. Refuses to run against
 * a non-local Supabase URL unless ALLOW_REMOTE_INTEGRATION=1 is set, because
 * it uses the service-role key to create and delete users.
 */
import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { USER_ROW_LIMIT_HINTS, USER_ROW_LIMITS } from "@/lib/config/limits";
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

const runnable = configured && (isLocalUrl(url) || process.env.ALLOW_REMOTE_INTEGRATION === "1");

/** The per-user caps enforced by the database (20261009120000_hardening.sql; lib/config/limits.ts). */
const PROJECT_CAP = USER_ROW_LIMITS.projects;
const STORY_CAP = USER_ROW_LIMITS.stories;

type TestUser = { id: string; email: string; password: string };

describe.skipIf(!runnable)("RLS over the Data API: projects and profiles (local Supabase)", () => {
  // Created in beforeAll so a skipped suite never touches the environment.
  let admin: SupabaseClient<Database>;
  let anon: SupabaseClient<Database>;
  let alice: TestUser;
  let bob: TestUser;
  let asAlice: SupabaseClient<Database>;
  let asBob: SupabaseClient<Database>;
  let aliceProjectId: string;
  const created: TestUser[] = [];

  const options = { auth: { persistSession: false, autoRefreshToken: false } };

  async function createUser(label: string): Promise<TestUser> {
    const email = `rls-${label}-${randomUUID()}@integration.test`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser returned no user");
    const user = { id: data.user.id, email, password };
    created.push(user);
    return user;
  }

  async function signedInClient(user: TestUser): Promise<SupabaseClient<Database>> {
    const client = createClient<Database>(url!, anonKey!, options);
    const { error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
    if (error) throw error;
    return client;
  }

  async function projectAsAdmin(id: string) {
    const { data, error } = await admin.from("projects").select("id, user_id, name").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function profileAsAdmin(id: string) {
    const { data, error } = await admin.from("profiles").select("id, email, display_name").eq("id", id).maybeSingle();
    if (error) throw error;
    return data;
  }

  beforeAll(async () => {
    admin = createClient<Database>(url!, serviceKey!, options);
    anon = createClient<Database>(url!, anonKey!, options);
    alice = await createUser("alice");
    bob = await createUser("bob");
    asAlice = await signedInClient(alice);
    asBob = await signedInClient(bob);

    const { data, error } = await asAlice
      .from("projects")
      .insert({ user_id: alice.id, name: "Alice's drama" })
      .select("id")
      .single();
    if (error) throw error;
    aliceProjectId = data.id;
  });

  afterAll(async () => {
    // ON DELETE CASCADE removes their profiles, projects and stories.
    for (const user of created) await admin.auth.admin.deleteUser(user.id);
  });

  it("lets a user read only their own project and profile", async () => {
    const own = await asAlice.from("projects").select("id").eq("id", aliceProjectId);
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);

    const byId = await asBob.from("projects").select("id").eq("id", aliceProjectId);
    expect(byId.error).toBeNull();
    expect(byId.data).toEqual([]);

    const all = await asBob.from("projects").select("id, user_id");
    expect(all.error).toBeNull();
    expect(all.data?.some((p) => p.user_id === alice.id)).toBe(false);

    const profile = await asBob.from("profiles").select("id, email").eq("id", alice.id);
    expect(profile.error).toBeNull();
    expect(profile.data).toEqual([]);

    const profiles = await asBob.from("profiles").select("id");
    expect(profiles.error).toBeNull();
    expect(profiles.data).toEqual([{ id: bob.id }]);
  });

  it("makes another user's project and profile updates match nothing", async () => {
    const project = await asBob.from("projects").update({ name: "Hijacked" }).eq("id", aliceProjectId).select("id");
    expect(project.error).toBeNull();
    expect(project.data).toEqual([]);
    expect((await projectAsAdmin(aliceProjectId))?.name).toBe("Alice's drama");

    const profile = await asBob.from("profiles").update({ display_name: "Hijacked" }).eq("id", alice.id).select("id");
    expect(profile.error).toBeNull();
    expect(profile.data).toEqual([]);
    expect((await profileAsAdmin(alice.id))?.display_name).not.toBe("Hijacked");
  });

  it("never deletes another user's project, and nobody deletes profiles", async () => {
    const project = await asBob.from("projects").delete().eq("id", aliceProjectId).select("id");
    expect(project.error).toBeNull();
    expect(project.data).toEqual([]);
    expect(await projectAsAdmin(aliceProjectId)).not.toBeNull();

    const othersProfile = await asBob.from("profiles").delete().eq("id", alice.id);
    expect(othersProfile.error?.code).toBe("42501");
    const ownProfile = await asAlice.from("profiles").delete().eq("id", alice.id);
    expect(ownProfile.error?.code).toBe("42501");
    expect(await profileAsAdmin(alice.id)).not.toBeNull();
  });

  it("rejects inserting a project or profile for another user", async () => {
    const project = await asBob.from("projects").insert({ user_id: alice.id, name: "Forged" });
    expect(project.error?.code).toBe("42501");

    const otherProfile = await asBob.from("profiles").insert({ id: alice.id, email: "forged@example.test" });
    expect(otherProfile.error?.code).toBe("42501");
    const ownProfile = await asBob.from("profiles").insert({ id: bob.id });
    expect(ownProfile.error?.code).toBe("42501");

    const { count } = await admin
      .from("projects")
      .select("id", { count: "exact", head: true })
      .eq("user_id", alice.id);
    expect(count).toBe(1);
  });

  it("does not let owners change ownership or trigger-managed columns", async () => {
    const owner = await asAlice.from("projects").update({ user_id: bob.id }).eq("id", aliceProjectId);
    expect(owner.error?.code).toBe("42501");
    expect((await projectAsAdmin(aliceProjectId))?.user_id).toBe(alice.id);

    const email = await asAlice.from("profiles").update({ email: "spoof@example.test" }).eq("id", alice.id);
    expect(email.error?.code).toBe("42501");
    expect((await profileAsAdmin(alice.id))?.email).toBe(alice.email);

    const name = await asAlice.from("profiles").update({ display_name: "Alice" }).eq("id", alice.id).select("id");
    expect(name.error).toBeNull();
    expect(name.data).toEqual([{ id: alice.id }]);
  });

  it("gives the anonymous role no access to projects or profiles", async () => {
    expect((await anon.from("projects").select("id")).error?.code).toBe("42501");
    expect((await anon.from("profiles").select("id")).error?.code).toBe("42501");
    expect((await anon.from("projects").insert({ user_id: alice.id, name: "Anon" })).error?.code).toBe("42501");
    expect((await anon.from("projects").update({ name: "Anon" }).eq("id", aliceProjectId)).error?.code).toBe("42501");
    expect((await anon.from("projects").delete().eq("id", aliceProjectId)).error?.code).toBe("42501");
    expect((await anon.from("profiles").update({ display_name: "Anon" }).eq("id", alice.id)).error?.code).toBe("42501");
  });

  it("bounds the stored project name, not just its trimmed length", async () => {
    const padded = await asAlice.from("projects").insert({ user_id: alice.id, name: `x${" ".repeat(5_000)}` });
    expect(padded.error?.code).toBe("23514");
  });

  it("caps a user's projects at 500 (hint project_limit) without affecting other users", async () => {
    const user = await createUser("project-cap");
    const client = await signedInClient(user);

    const fill = await client
      .from("projects")
      .insert(Array.from({ length: PROJECT_CAP }, (_, i) => ({ user_id: user.id, name: `Project ${i + 1}` })));
    expect(fill.error).toBeNull();

    const over = await client.from("projects").insert({ user_id: user.id, name: "One too many" });
    expect(over.error?.code).toBe("P0001");
    expect(over.error?.hint).toBe(USER_ROW_LIMIT_HINTS.projects);

    const { count } = await admin
      .from("projects")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    expect(count).toBe(PROJECT_CAP);

    // Other users are unaffected.
    const other = await asBob.from("projects").insert({ user_id: bob.id, name: "Bob's drama" }).select("id");
    expect(other.error).toBeNull();
    expect(other.data).toHaveLength(1);
  });

  it("caps a user's stories at 1000 (hint story_limit); a replayed create still finds its story", async () => {
    const user = await createUser("story-cap");
    const client = await signedInClient(user);
    const story = (requestId: string, title: string) => ({
      user_id: user.id,
      request_id: requestId,
      title,
      premise: "A courier finds a ledger in the rain.",
      episode_count: 5,
      episode_length_seconds: 90,
    });
    const firstRequestId = randomUUID();

    const fill = await client
      .from("stories")
      .insert([
        story(firstRequestId, "Story 1"),
        ...Array.from({ length: STORY_CAP - 1 }, (_, i) => story(randomUUID(), `Story ${i + 2}`)),
      ]);
    expect(fill.error).toBeNull();

    const over = await client.from("stories").insert(story(randomUUID(), "One too many"));
    expect(over.error?.code).toBe("P0001");
    expect(over.error?.hint).toBe(USER_ROW_LIMIT_HINTS.stories);

    // The idempotent create path (lib/db/stories.ts) relies on the unique key.
    const replay = await client.from("stories").insert(story(firstRequestId, "Retry"));
    expect(replay.error?.code).toBe("23505");

    const { count } = await admin
      .from("stories")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    expect(count).toBe(STORY_CAP);
  });
});
