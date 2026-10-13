import { beforeEach, describe, expect, it, vi } from "vitest";

import { SupabaseRecorder } from "@/tests/support/supabase-recorder";

/*
 * profiles.locale through lib/db/profiles (review item R-14): written only by
 * the signed-in owner, with the user's RLS client, and only that column;
 * read back only as a supported value.
 */

const mocks = vi.hoisted(() => ({ getAuthContext: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getCurrentProfile, readLocaleAfterSignIn, saveLocaleAfterSignIn, updateLocale } from "@/lib/db/profiles";
import { AppError } from "@/lib/errors";

const USER = "11111111-1111-4111-8111-111111111111";
let recorder: SupabaseRecorder;

beforeEach(() => {
  recorder = new SupabaseRecorder();
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER }, supabase: recorder.client() });
});

describe("updateLocale", () => {
  it("writes only the locale, on the signed-in user's own row", async () => {
    recorder.respond({ data: { id: USER }, error: null });
    await updateLocale("zh-CN");
    const calls = recorder.last("profiles");
    expect(SupabaseRecorder.has(calls, "update", { locale: "zh-CN" })).toBe(true);
    expect(SupabaseRecorder.has(calls, "eq", "id", USER)).toBe(true);
  });

  it("refuses when signed out, and reports a failed or missing write", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    await expect(updateLocale("en")).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    mocks.getAuthContext.mockResolvedValue({ user: { id: USER }, supabase: recorder.client() });
    recorder.respond({ data: null, error: { code: "23514", message: "check" } });
    await expect(updateLocale("en")).rejects.toBeInstanceOf(AppError);
    recorder.respond({ data: null, error: null });
    await expect(updateLocale("en")).rejects.toMatchObject({ code: "DATABASE" });
  });

  it("uses the client a sign-in just created when called right after one", async () => {
    recorder.respond({ data: { id: USER }, error: null });
    await saveLocaleAfterSignIn(recorder.client(), USER, "zh-CN");
    const calls = recorder.last("profiles");
    expect(SupabaseRecorder.has(calls, "update", { locale: "zh-CN" })).toBe(true);
    expect(SupabaseRecorder.has(calls, "eq", "id", USER)).toBe(true);
    expect(mocks.getAuthContext).not.toHaveBeenCalled();
  });
});

describe("reading the locale", () => {
  it("is part of the current profile, as a supported value or null", async () => {
    const row = { id: USER, email: "a@example.com", display_name: null, avatar_url: null, created_at: "2026-01-01T00:00:00Z" };
    recorder.respond({ data: { ...row, locale: "zh-CN" }, error: null });
    expect(await getCurrentProfile()).toMatchObject({ locale: "zh-CN" });
    expect(SupabaseRecorder.has(recorder.last("profiles"), "select", "id, email, display_name, avatar_url, locale, created_at")).toBe(true);
  });

  it("after a sign-in: the saved value, or null when unset, unsupported or unreadable", async () => {
    recorder.respond({ data: { locale: "en" }, error: null });
    expect(await readLocaleAfterSignIn(recorder.client(), USER)).toBe("en");
    recorder.respond({ data: { locale: "fr" }, error: null });
    expect(await readLocaleAfterSignIn(recorder.client(), USER)).toBeNull();
    recorder.respond({ data: { locale: null }, error: null });
    expect(await readLocaleAfterSignIn(recorder.client(), USER)).toBeNull();
    recorder.respond({ data: null, error: { code: "PGRST000", message: "down" } });
    expect(await readLocaleAfterSignIn(recorder.client(), USER)).toBeNull();
    expect(SupabaseRecorder.has(recorder.last("profiles"), "eq", "id", USER)).toBe(true);
  });
});
