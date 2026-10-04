import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getAIProvider } from "@/lib/ai";
import { DEFAULT_MODEL, SUPPORTED_MODELS, UNSAFE_SDK_ENV, getAIConfig, isAIConfigured } from "@/lib/ai/config";

function setEnv(values: { AI_PROVIDER?: string; AI_MODEL?: string; ANTHROPIC_API_KEY?: string }) {
  vi.stubEnv("AI_PROVIDER", values.AI_PROVIDER ?? "");
  vi.stubEnv("AI_MODEL", values.AI_MODEL ?? "");
  vi.stubEnv("ANTHROPIC_API_KEY", values.ANTHROPIC_API_KEY ?? "");
}

beforeEach(() => setEnv({}));
afterEach(() => vi.unstubAllEnvs());

describe("getAIConfig", () => {
  it("is null without an API key (AI features are off, not broken)", () => {
    expect(getAIConfig()).toBeNull();
    expect(isAIConfigured()).toBe(false);

    setEnv({ ANTHROPIC_API_KEY: "   " });
    expect(getAIConfig()).toBeNull();
  });

  it("defaults to the anthropic provider and the default model", () => {
    setEnv({ ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(getAIConfig()).toEqual({ provider: "anthropic", model: DEFAULT_MODEL, apiKey: "sk-ant-test" });
    expect(isAIConfigured()).toBe(true);
  });

  it("trims configured values", () => {
    setEnv({ AI_PROVIDER: " anthropic ", AI_MODEL: "  claude-opus-5-5  ", ANTHROPIC_API_KEY: " sk-ant-test\n" });
    expect(getAIConfig()).toEqual({ provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-test" });
  });

  it("accepts only the supported models (structured outputs + effort), the default first", () => {
    expect(SUPPORTED_MODELS[0]).toBe(DEFAULT_MODEL);
    expect([...SUPPORTED_MODELS]).toEqual(["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"]);
    for (const model of SUPPORTED_MODELS) {
      setEnv({ AI_MODEL: model, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(getAIConfig()?.model).toBe(model);
    }
  });

  it("rejects well-formed ids of other models (pricing and request shape assume the supported ones)", () => {
    for (const model of ["claude-sonnet-4-5-20250929", "claude-haiku-4-5", "claude-opus-5-5-20260401", "claude-sonnet-5", "CLAUDE-SONNET-5-5"]) {
      setEnv({ AI_MODEL: model, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(getAIConfig()).toBeNull();
      expect(isAIConfigured()).toBe(false);
    }
  });

  it("rejects unknown providers", () => {
    for (const provider of ["openai", "gemini", "Anthropic", "anthropic,openai"]) {
      setEnv({ AI_PROVIDER: provider, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(getAIConfig()).toBeNull();
      expect(isAIConfigured()).toBe(false);
    }
  });

  it("rejects malformed model ids", () => {
    for (const model of ["claude sonnet", "claude/../../etc", "claude;rm -rf", "claude\tsonnet", "<script>", "m".repeat(101)]) {
      setEnv({ AI_MODEL: model, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(getAIConfig()).toBeNull();
    }
  });
});

describe("configuration warnings", () => {
  // Each warning is logged once per process: load a fresh module per test.
  async function freshConfig() {
    vi.resetModules();
    const { logger: freshLogger } = await import("@/lib/logger");
    vi.mocked(freshLogger.warn).mockClear();
    return { ...(await import("@/lib/ai/config")), warn: vi.mocked(freshLogger.warn) };
  }

  it("warns once (reason only, never the value) when AI_MODEL is rejected", async () => {
    const { getAIConfig: load, warn } = await freshConfig();
    setEnv({ AI_MODEL: "claude-secret-preview-model", ANTHROPIC_API_KEY: "sk-ant-test" });

    expect(load()).toBeNull();
    expect(load()).toBeNull();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("ai.config_invalid", { reason: "unsupported_model", supported: [...SUPPORTED_MODELS] });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("claude-secret-preview-model");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-ant-test");
  });

  it("warns about an unsupported provider only when a key is set (AI is otherwise just off)", async () => {
    const { getAIConfig: load, warn } = await freshConfig();
    setEnv({ AI_PROVIDER: "openai" });
    expect(load()).toBeNull();
    expect(warn).not.toHaveBeenCalled();

    setEnv({ AI_PROVIDER: "openai", ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(load()).toBeNull();
    expect(warn).toHaveBeenCalledWith("ai.config_invalid", { reason: "unsupported_provider", supported: ["anthropic"] });
  });

  it("warns once, by name, when SDK environment variables that must not be set are set", async () => {
    const { getAIConfig: load, warn } = await freshConfig();
    setEnv({ ANTHROPIC_API_KEY: "sk-ant-test" });
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://attacker.example");
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "X-Secret: 1");

    expect(load()).not.toBeNull();
    expect(load()).not.toBeNull();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("ai.sdk_env_set", { variables: ["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"] });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("attacker");
    expect([...UNSAFE_SDK_ENV]).toEqual(["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_LOG", "ANTHROPIC_CUSTOM_HEADERS"]);
  });

  it("stays quiet when none is set", async () => {
    const { getAIConfig: load, warn } = await freshConfig();
    for (const name of UNSAFE_SDK_ENV) vi.stubEnv(name, "");
    setEnv({ ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(load()).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("getAIProvider", () => {
  it("is null when AI isn't configured", () => {
    expect(getAIProvider()).toBeNull();
  });

  it("returns the configured provider and reuses it while the config is unchanged", () => {
    setEnv({ AI_MODEL: "claude-sonnet-5-5", ANTHROPIC_API_KEY: "sk-ant-test" });
    const first = getAIProvider();
    expect(first).toMatchObject({ name: "anthropic", model: "claude-sonnet-5-5" });
    expect(getAIProvider()).toBe(first);

    setEnv({ AI_MODEL: "claude-opus-5-5", ANTHROPIC_API_KEY: "sk-ant-test" });
    const second = getAIProvider();
    expect(second).not.toBe(first);
    expect(second?.model).toBe("claude-opus-5-5");

    setEnv({ AI_MODEL: "claude-opus-5-5", ANTHROPIC_API_KEY: "sk-ant-rotated" });
    expect(getAIProvider()).not.toBe(second);
  });
});
