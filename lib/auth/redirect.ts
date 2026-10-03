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

/**
 * Sanitizes a user-supplied post-login redirect target.
 *
 * Only same-origin, absolute paths are allowed. Anything that could navigate
 * to another origin ("//evil.com", "/\\evil.com", "https://…", encoded
 * variants, control characters) falls back to the dashboard. This prevents
 * open-redirect attacks via the `next` query parameter.
 */
export function safeRedirectPath(
  value: unknown,
  fallback: string = ROUTES.dashboard,
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return fallback;
  }

  // Must be a single-slash absolute path.
  if (!value.startsWith("/") || value.startsWith("//")) {
    return fallback;
  }

  // Backslashes are normalized to slashes by browsers ("/\evil.com").
  // Control characters (tabs/newlines) are stripped by URL parsers.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) {
    return fallback;
  }

  // Resolve against a dummy origin; reject anything that escapes it.
  try {
    const base = "http://localhost";
    const url = new URL(value, base);
    if (url.origin !== base) {
      return fallback;
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
