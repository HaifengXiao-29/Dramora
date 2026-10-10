import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * logout(): a normal (global) sign-out, and — when the auth server can't be
 * reached — deleting this browser's Supabase session cookies directly, since
 * every signOut variant needs the server (an expired access token is
 * refreshed first). The password-reset marker never outlives the session.
 */

const mocks = vi.hoisted(() => {
  const jar = new Map<string, string>();
  return {
    jar,
    signOut: vi.fn(),
    clearRecovery: vi.fn(async () => {}),
    revalidatePath: vi.fn(),
    createClient: vi.fn(),
    headers: new Headers(),
    redirect: vi.fn((url: string) => {
      throw Object.assign(new Error("NEXT_REDIRECT"), { url });
    }),
    cookieStore: {
      getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
      delete: vi.fn((name: string) => jar.delete(name)),
    },
  };
});

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({ cookies: async () => mocks.cookieStore, headers: async () => mocks.headers }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth/recovery", () => ({ clearRecovery: mocks.clearRecovery }));
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), isSupabaseConfigured: () => true }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { logout } = await import("@/lib/auth/actions");
const { SESSION_UNVERIFIED_HEADER } = await import("@/lib/auth/stored-session");

async function runLogout(): Promise<string> {
  try {
    await logout();
  } catch (error) {
    return (error as { url?: string }).url ?? "";
  }
  throw new Error("logout() should redirect");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers = new Headers();
  mocks.createClient.mockImplementation(async () => ({ auth: { signOut: mocks.signOut } }));
  mocks.jar.clear();
  for (const name of [
    "sb-127-auth-token",
    "sb-127-auth-token.0",
    "sb-127-auth-token.1",
    "sb-127-auth-token-code-verifier",
    "sb-127-auth-token-flow-3f2a-code-verifier",
    "sb-127-auth-token-flows-code-verifier",
    "theme",
    "sb-other-thing",
  ]) {
    mocks.jar.set(name, "x");
  }
});

describe("logout", () => {
  it("signs out globally and leaves cookie handling to Supabase when it works", async () => {
    mocks.signOut.mockResolvedValue({ error: null });

    expect(await runLogout()).toBe("/login");

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledWith();
    expect(mocks.cookieStore.delete).not.toHaveBeenCalled();
    expect(mocks.clearRecovery).toHaveBeenCalledTimes(1);
  });

  it("deletes this browser's Supabase session cookies when the auth server can't be reached", async () => {
    mocks.signOut.mockResolvedValue({ error: { code: "unexpected_failure", message: "fetch failed" } });

    expect(await runLogout()).toBe("/login");

    // No second network-bound signOut call (scope "local" would refresh first too).
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect([...mocks.jar.keys()].sort()).toEqual(["sb-other-thing", "theme"]);
    expect(mocks.clearRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it.each(["malformed", "throttled", "timeout"])(
    "deletes the session cookies without asking Supabase when the proxy couldn't verify the session (%s)",
    async (reason) => {
      // Signing out would load the session — and refresh one the proxy held back from a refresh.
      mocks.headers = new Headers({ [SESSION_UNVERIFIED_HEADER]: reason });

      expect(await runLogout()).toBe("/login");

      expect(mocks.createClient).not.toHaveBeenCalled();
      expect(mocks.signOut).not.toHaveBeenCalled();
      expect([...mocks.jar.keys()].sort()).toEqual(["sb-other-thing", "theme"]);
      expect(mocks.clearRecovery).toHaveBeenCalledTimes(1);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/", "layout");
    },
  );
});
