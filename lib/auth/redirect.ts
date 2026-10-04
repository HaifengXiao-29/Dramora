/** Route constants and redirect helpers shared by the proxy and auth code. */

export const ROUTES = {
  home: "/",
  login: "/login",
  signup: "/signup",
  dashboard: "/dashboard",
  projects: "/dashboard/projects",
} as const;

/** Path prefixes that require an authenticated user. */
export const PROTECTED_PREFIXES = ["/dashboard", "/billing"] as const;

/** Pages that signed-in users should not see. */
export const AUTH_PAGES = [ROUTES.login, ROUTES.signup] as const;

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix));
}

export function isAuthPage(pathname: string): boolean {
  return (AUTH_PAGES as readonly string[]).includes(pathname);
}

const MAX_REDIRECT_LENGTH = 2048;

/** A fixed origin that is never served (RFC 2606 `.invalid`), used only to resolve candidates. */
const RESOLVE_BASE = "http://redirect.invalid";

/** Backslashes (browsers read them as "/") and C0/DEL control characters (URL parsers drop tabs/newlines). */
const UNSAFE_CHARACTERS = /[\\\u0000-\u001f\u007f]/;

/** A percent-encoded "/" or "\". */
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;

/** How many layers of percent-encoding are undone before a path counts as unsafe anyway. */
const MAX_DECODE_LAYERS = 3;

/** "//host", "/\host", "\\host", "\/host": all of them name another origin to a browser. */
function isProtocolRelative(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/**
 * True unless the normalized pathname is a plain app path — as it is and
 * after each layer of percent-decoding (for any consumer that decodes again):
 *
 * - no empty segment ("//") anywhere: no app route has one, and it is what
 *   dot segments collapse into a host ("/.//evil.com" → "//evil.com"). A path
 *   without one can't collapse into "//" however its dot segments resolve;
 * - no backslash or control character, and no encoded "/" or "\" (%2f, %5c);
 * - malformed escapes, or still encoded after a few layers.
 */
function isUnsafePathname(pathname: string): boolean {
  let current = pathname;
  for (let layer = 0; layer <= MAX_DECODE_LAYERS; layer += 1) {
    if (current.includes("//") || UNSAFE_CHARACTERS.test(current) || ENCODED_SEPARATOR.test(current)) {
      return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return true;
    }
    if (decoded === current) return false;
    current = decoded;
  }
  return true;
}

/**
 * Sanitizes a user-supplied post-login redirect target (`next`).
 *
 * The candidate must be an absolute path. It is resolved against a fixed
 * dummy origin with the URL parser (which collapses dot segments, also
 * percent-encoded ones), must stay on that origin, and the *normalized*
 * result is checked again: "/.//evil.com" or "/a/..//evil.com" normalize to
 * "//evil.com", which a browser treats as another site. Anything unsafe —
 * protocol-relative or absolute URLs, backslashes, control characters, empty
 * path segments, encoded slashes/backslashes/controls, malformed escapes,
 * over-long values, non-strings — falls back. Returns the normalized path,
 * search and hash, so sanitizing twice gives the same answer.
 */
export function safeRedirectPath(
  value: unknown,
  fallback: string = ROUTES.dashboard,
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REDIRECT_LENGTH) {
    return fallback;
  }

  // Must be a single-slash absolute path, with nothing a parser would rewrite.
  if (!value.startsWith("/") || isProtocolRelative(value) || UNSAFE_CHARACTERS.test(value)) {
    return fallback;
  }

  let url: URL;
  try {
    url = new URL(value, RESOLVE_BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== RESOLVE_BASE || isUnsafePathname(url.pathname)) {
    return fallback;
  }

  const path = `${url.pathname}${url.search}${url.hash}`;
  // Belt and braces: what is returned must itself be a single-slash path.
  if (!path.startsWith("/") || isProtocolRelative(path) || path.length > MAX_REDIRECT_LENGTH) {
    return fallback;
  }
  return path;
}

/**
 * Second layer for redirects built from a sanitized path: resolves it against
 * the request URL and falls back to `fallback` (on the request's origin)
 * unless the result is on the request's own origin.
 */
export function sameOriginUrl(
  path: string,
  requestUrl: string | URL,
  fallback: string = ROUTES.dashboard,
): URL {
  const base = new URL(requestUrl);
  try {
    const target = new URL(path, base);
    if (target.origin === base.origin) return target;
  } catch {
    // Unparseable: use the fallback below.
  }
  return new URL(fallback, base.origin);
}
