import "server-only";

/**
 * AI provider configuration. Server-only: the API key never reaches the
 * browser, and clients can't choose the provider or model.
 *
 *   AI_PROVIDER        "anthropic" (default; the only adapter so far)
 *   AI_MODEL           model id (default below)
 *   ANTHROPIC_API_KEY  required for the anthropic provider
 */

export const SUPPORTED_PROVIDERS = ["anthropic"] as const;
export type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export const DEFAULT_MODEL = "claude-sonnet-5-5";

export type AIConfig = { provider: ProviderName; model: string; apiKey: string };

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** The configured provider, or null when AI features are not configured. */
export function getAIConfig(): AIConfig | null {
  const provider = env("AI_PROVIDER") ?? "anthropic";
  if (!(SUPPORTED_PROVIDERS as readonly string[]).includes(provider)) return null;

  const apiKey = env("ANTHROPIC_API_KEY");
  if (!apiKey) return null;

  const model = env("AI_MODEL") ?? DEFAULT_MODEL;
  if (!/^[A-Za-z0-9._:-]{1,100}$/.test(model)) return null;

  return { provider: provider as ProviderName, model, apiKey };
}

export function isAIConfigured(): boolean {
  return getAIConfig() !== null;
}
