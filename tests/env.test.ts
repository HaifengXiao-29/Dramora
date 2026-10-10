import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MissingConfigError,
  getAppUrl,
  getSupabaseConfig,
  parseRequirePublicAppUrl,
  requireSupabaseConfig,
} from "@/lib/env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Supabase config", () => {
  it("returns null when variables are missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect(getSupabaseConfig()).toBeNull();
    expect(() => requireSupabaseConfig()).toThrow(MissingConfigError);
  });

  it("returns null for a malformed URL", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "not a url");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-key");
    expect(getSupabaseConfig()).toBeNull();
  });

  it("returns trimmed config when set", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", " https://example.supabase.co ");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", " public-key ");
    expect(getSupabaseConfig()).toEqual({
      url: "https://example.supabase.co",
      anonKey: "public-key",
    });
  });
});

describe("getAppUrl", () => {
  it("falls back to localhost", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(getAppUrl()).toBe("http://localhost:3000");
  });

  it("strips trailing slashes", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com/");
    expect(getAppUrl()).toBe("https://app.example.com");
  });
});

describe("parseRequirePublicAppUrl", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["  ", false],
    ["0", false],
    ["false", false],
    [" FALSE ", false],
    ["1", true],
    ["true", true],
    [" True ", true],
    // Anything else is a typo of "on": fail closed.
    ["yes", true],
    ["ture", true],
    ["2", true],
  ])("parses %j as %s", (value, on) => {
    expect(parseRequirePublicAppUrl(value)).toBe(on);
  });
});
