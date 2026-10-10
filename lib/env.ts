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

/**
 * Reserved / special-use names that never resolve to a public site: RFC 6761
 * (.localhost, .test, .invalid, .example), mDNS .local, ICANN's .internal,
 * the conventional .localdomain (e.g. localhost.localdomain), .arpa
 * infrastructure (RFC 8375's home.arpa, in-addr.arpa), .onion (RFC 7686) and
 * .alt (RFC 9476).
 */
const NON_PUBLIC_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".test",
  ".invalid",
  ".example",
  ".arpa",
  ".onion",
  ".alt",
];

/**
 * True when `value` is exactly a canonical https origin (one trailing "/"
 * allowed) on a public host name: not localhost, an IP literal, a
 * single-label name, a reserved suffix or a name with an empty label (e.g. a
 * trailing dot, "https://localhost."). Users are sent to links built from the
 * raw value (e.g. Stripe Checkout return URLs), so anything that parses to a
 * different origin is refused: an empty query or fragment ("https://x.app?"
 * would turn "/billing/success" into a query string), credentials, a path,
 * an explicit default port, upper-case or non-punycode host names.
 * Production requires one.
 */
export function isPublicHttpsUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value.replace(/\/$/, "")) return false;
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    return false;
  }
  const host = url.hostname;
  if (host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  // Empty labels ("localhost.", "app..test", ".app") would slip past the suffix checks.
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((label) => label === "")) return false;
  return !NON_PUBLIC_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Parses REQUIRE_PUBLIC_APP_URL (a deploy switch, not secret): whether the
 * public-URL checks apply outside Vercel production — the build fails unless
 * NEXT_PUBLIC_APP_URL is a public https origin (lib/seo.ts), paid plans
 * require one (lib/billing/config.ts) and production builds send HSTS
 * (next.config.ts). Trimmed and case-insensitive: "1" / "true" → on;
 * unset, "0" / "false" → off; any other value → on, so a typo fails closed.
 * Pure (the caller reads the variable): next.config.ts can't import app
 * modules and repeats this parse; tests/security-headers.test.ts keeps the
 * two in step.
 */
export function parseRequirePublicAppUrl(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

/** The app URL if it is a public https origin (see isPublicHttpsUrl), otherwise null. */
export function getPublicAppUrl(): string | null {
  const url = getAppUrl();
  return isPublicHttpsUrl(url) ? url : null;
}
