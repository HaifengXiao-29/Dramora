import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAIProvider } from "@/lib/ai";
import { DEFAULT_MODEL, getAIConfig, isAIConfigured } from "@/lib/ai/config";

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
    setEnv({ AI_PROVIDER: " anthropic ", AI_MODEL: "  claude-opus-4-1  ", ANTHROPIC_API_KEY: " sk-ant-test\n" });
    expect(getAIConfig()).toEqual({ provider: "anthropic", model: "claude-opus-4-1", apiKey: "sk-ant-test" });
  });

  it("accepts model ids with dots, colons and dates", () => {
    for (const model of ["claude-sonnet-4-5-20250929", "claude-3.7-sonnet", "us.anthropic.claude-x:1"]) {
      setEnv({ AI_MODEL: model, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(getAIConfig()?.model).toBe(model);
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
    setEnv({ AI_MODEL: "m".repeat(100), ANTHROPIC_API_KEY: "sk-ant-test" });
    expect(getAIConfig()?.model).toBe("m".repeat(100));
  });
});

describe("getAIProvider", () => {
  it("is null when AI isn't configured", () => {
    expect(getAIProvider()).toBeNull();
  });

  it("returns the configured provider and reuses it while the config is unchanged", () => {
    setEnv({ AI_MODEL: "claude-model-a", ANTHROPIC_API_KEY: "sk-ant-test" });
    const first = getAIProvider();
    expect(first).toMatchObject({ name: "anthropic", model: "claude-model-a" });
    expect(getAIProvider()).toBe(first);

    setEnv({ AI_MODEL: "claude-model-b", ANTHROPIC_API_KEY: "sk-ant-test" });
    const second = getAIProvider();
    expect(second).not.toBe(first);
    expect(second?.model).toBe("claude-model-b");

    setEnv({ AI_MODEL: "claude-model-b", ANTHROPIC_API_KEY: "sk-ant-rotated" });
    expect(getAIProvider()).not.toBe(second);
  });
});
