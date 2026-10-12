import "server-only";

import { logger } from "@/lib/logger";

/**
 * AI provider configuration. Server-only: the API key never reaches the
 * browser, and clients can't choose the provider or model.
 *
 *   AI_PROVIDER        "anthropic" (default; the only adapter so far)
 *   AI_MODEL           one of SUPPORTED_MODELS (default below)
 *   ANTHROPIC_API_KEY  required for the anthropic provider
 *
 * Nothing else configures the provider: the Anthropic adapter pins its API
 * host, auth and log level, so the SDK's own ANTHROPIC_* environment
 * variables can't redirect the key or log prompts (lib/ai/anthropic.ts).
 */

export const SUPPORTED_PROVIDERS = ["anthropic"] as const;
export type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * Models the operations are built for: structured outputs
 * (output_config.format json_schema), output_config.effort "low" and default
 * sampling (temperature is omitted). Credit prices assume claude-sonnet-5-5
 * ($2 / $10 per million input / output tokens); claude-opus-5-5 costs twice
 * as much per token and claude-fable-5-1 five times as much (and needs an org
 * with 30-day data retention) — switching needs a pricing review. Any other id
 * disables the AI tools (and logs a warning); adding one needs a compile check
 * of every provider schema on it first (lib/ai/schemas/provider.ts).
 */
export const SUPPORTED_MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"] as const;
export type SupportedModel = (typeof SUPPORTED_MODELS)[number];

/** The Anthropic API host. Fixed in code: ANTHROPIC_BASE_URL is ignored. */
export const ANTHROPIC_API_BASE_URL = "https://api.anthropic.com";

export type AIConfig = { provider: ProviderName; model: string; apiKey: string };

function env(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/** Warn once per rejected setting (getAIConfig runs on every page render). Never logs the value itself. */
const warned = new Set<string>();
function rejectConfig(reason: "unsupported_provider" | "unsupported_model"): null {
  if (!warned.has(reason)) {
    warned.add(reason);
    logger.warn("ai.config_invalid", {
      reason,
      supported: reason === "unsupported_model" ? [...SUPPORTED_MODELS] : [...SUPPORTED_PROVIDERS],
    });
  }
  return null;
}

/**
 * SDK environment variables that must not be set in any deployment. The
 * adapter pins the first three (they're ignored); ANTHROPIC_CUSTOM_HEADERS
 * can't be switched off (the SDK adds its headers to every request).
 */
export const UNSAFE_SDK_ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_LOG", "ANTHROPIC_CUSTOM_HEADERS"] as const;

/** Warns once (names only, never values) when any of UNSAFE_SDK_ENV is set. */
function warnUnsafeSdkEnv() {
  if (warned.has("sdk_env")) return;
  warned.add("sdk_env");
  const variables = UNSAFE_SDK_ENV.filter((name) => env(name) !== null);
  if (variables.length > 0) logger.warn("ai.sdk_env_set", { variables });
}

/** The configured provider, or null when AI features are not configured. */
export function getAIConfig(): AIConfig | null {
  const provider = env("AI_PROVIDER") ?? "anthropic";
  const apiKey = env("ANTHROPIC_API_KEY");
  if (!(SUPPORTED_PROVIDERS as readonly string[]).includes(provider)) return apiKey ? rejectConfig("unsupported_provider") : null;
  if (!apiKey) return null;

  const model = env("AI_MODEL") ?? DEFAULT_MODEL;
  if (!(SUPPORTED_MODELS as readonly string[]).includes(model)) return rejectConfig("unsupported_model");

  warnUnsafeSdkEnv();
  return { provider: provider as ProviderName, model, apiKey };
}

export function isAIConfigured(): boolean {
  return getAIConfig() !== null;
}
