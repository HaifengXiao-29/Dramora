import "server-only";

import { createAnthropicProvider } from "@/lib/ai/anthropic";
import { getAIConfig } from "@/lib/ai/config";
import type { AIProvider } from "@/lib/ai/provider";

let cached: { key: string; provider: AIProvider } | null = null;

/** The configured AI provider, or null when AI isn't configured. */
export function getAIProvider(): AIProvider | null {
  const config = getAIConfig();
  if (!config) return null;
  const key = `${config.provider}:${config.model}:${config.apiKey}`;
  if (cached?.key !== key) {
    // Only "anthropic" exists today; add adapters here behind the same interface.
    cached = { key, provider: createAnthropicProvider(config) };
  }
  return cached.provider;
}
