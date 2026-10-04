/**
 * Redirect targets (`next`) shared by the tests of every place that honours
 * one: safeRedirectPath (tests/redirect.test.ts), the sign-in action and page
 * (tests/auth-redirect-callers.test.ts), /auth/callback
 * (tests/auth-callback.test.ts) and the proxy (tests/proxy-session.test.ts).
 */

/** Must never be followed: each one falls back to the default (/dashboard). */
export const HOSTILE_REDIRECTS: readonly string[] = [
  // Protocol-relative, absolute and scheme URLs (any case).
  "//evil.com",
  "//evil.com/dashboard",
  "///evil.com",
  "////evil.com",
  "https://evil.com",
  "HTTPS://evil.com",
  "hTtP://evil.com/dashboard",
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "mailto:a@evil.com",
  "/HTTPS://evil.com",
  // Not absolute paths.
  "evil.com",
  "dashboard",
  ".//evil.com",
  "./dashboard",
  "",
  " ",
  " //evil.com",
  // Backslashes (browsers read them as "/").
  "/\\evil.com",
  "\\\\evil.com",
  "\\/evil.com",
  "/\\/evil.com",
  "/./\\evil.com",
  "/dashboard\\..\\..\\evil.com",
  // Dot segments that collapse into "//host".
  "/.//evil.com",
  "/a/..//evil.com",
  "/dashboard/..//evil.com/x",
  "/..//evil.com",
  "/../..//evil.com",
  "/./..//evil.com",
  "/%2e//evil.com",
  "/%2E%2E//evil.com",
  "/.%2e//evil.com",
  "/%2e%2e/%2e%2e//evil.com",
  "/dashboard//evil.com",
  // Encoded slashes and backslashes, once or several times.
  "/%2f/evil.com",
  "/%2F%2Fevil.com",
  "/%2fevil.com",
  "/.%2F/evil.com",
  "/%2e%2e%2f/evil.com",
  "/%5c/evil.com",
  "/%5Cevil.com",
  "/%5c%5cevil.com",
  "/%252f%252fevil.com",
  "/%252e%252e//evil.com",
  "/%25252f/evil.com",
  "/%2525252f",
  // Control characters, raw or encoded (parsers drop tabs and newlines).
  "/\tevil.com",
  "/\t/evil.com",
  "\t//evil.com",
  "/\n/evil.com",
  "/\r\n/evil.com",
  "/\u0000/evil.com",
  "/x\u007f",
  "/%09/evil.com",
  "/%0a/evil.com",
  "/%0d%0a/evil.com",
  "/x%00",
  "/%7f",
  // Malformed escapes.
  "/%ff",
  "/%",
  "/100%",
  "/%E0%A4%A",
  // Too long.
  `/${"a".repeat(3000)}`,
];

/** Safe targets and what they normalize to. */
export const SAFE_REDIRECTS: readonly (readonly [string, string])[] = [
  ["/dashboard", "/dashboard"],
  ["/dashboard/projects/abc?tab=overview", "/dashboard/projects/abc?tab=overview"],
  ["/dashboard#section", "/dashboard#section"],
  ["/dashboard/../settings", "/settings"],
  ["/dashboard/./projects", "/dashboard/projects"],
  ["/%2e%2e/dashboard", "/dashboard"],
  ["/billing/success?session_id=cs_test_123", "/billing/success?session_id=cs_test_123"],
  // A query or fragment can't change the origin.
  ["/dashboard?next=//evil.com", "/dashboard?next=//evil.com"],
  ["/dashboard#//evil.com", "/dashboard#//evil.com"],
  // Unicode stays a path (percent-encoded), even look-alike slashes and dots.
  ["/café", "/caf%C3%A9"],
  ["/／evil.com", "/%EF%BC%8Fevil.com"],
  ["/。evil.com", "/%E3%80%82evil.com"],
  ["/∕evil.com", "/%E2%88%95evil.com"],
  ["/@evil.com", "/@evil.com"],
];
