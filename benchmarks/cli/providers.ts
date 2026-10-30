import { createAnthropicProvider } from "@/lib/ai/anthropic";
import { getAIConfig, type SupportedModel } from "@/lib/ai/config";
import type { AIProvider } from "@/lib/ai/provider";

/**
 * The real Claude adapter per model, with the key from the app's own AI
 * configuration (ANTHROPIC_API_KEY, read only in lib/ai/config.ts). Throws
 * when no key is configured: a live run never falls back to anything.
 */
export function liveProviders(): (model: SupportedModel) => AIProvider {
  const config = getAIConfig();
  if (!config) throw new Error("ANTHROPIC_API_KEY is not set (or AI_PROVIDER / AI_MODEL is invalid): no live run.");
  const providers = new Map<SupportedModel, AIProvider>();
  return (model) => {
    let provider = providers.get(model);
    if (!provider) {
      provider = createAnthropicProvider({ ...config, model });
      providers.set(model, provider);
    }
    return provider;
  };
}
