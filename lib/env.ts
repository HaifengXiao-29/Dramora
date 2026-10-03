/**
 * Public (browser-safe) environment configuration.
 *
 * Only NEXT_PUBLIC_* variables may be read here — this module is imported by
 * client code. The variables are referenced literally so Next.js can inline
 * them into the browser bundle at build time.
 *
 * Server-only secrets (e.g. SUPABASE_SERVICE_ROLE_KEY) must never be read in
 * this file.
 */

export type SupabasePublicConfig = {
  url: string;
  anonKey: string;
};

export class MissingConfigError extends Error {
  constructor(message = "Supabase environment variables are not configured.") {
    super(message);
    this.name = "MissingConfigError";
  }
}

function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** Returns the Supabase config, or null when it is missing or malformed. */
export function getSupabaseConfig(): SupabasePublicConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey || !isValidUrl(url)) {
    return null;
  }

  return { url, anonKey };
}

/** Returns the Supabase config or throws MissingConfigError. */
export function requireSupabaseConfig(): SupabasePublicConfig {
  const config = getSupabaseConfig();
  if (!config) {
    throw new MissingConfigError();
  }
  return config;
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

const DEFAULT_APP_URL = "http://localhost:3000";

/**
 * Canonical public URL of the app (no trailing slash). Used to build links in
 * auth emails. Falls back to localhost for local development.
 */
export function getAppUrl(): string {
  const value = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!value || !isValidUrl(value)) {
    return DEFAULT_APP_URL;
  }
  return value.replace(/\/+$/, "");
}
