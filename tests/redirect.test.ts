import { describe, expect, it } from "vitest";

import {
  isAuthPage,
  isProtectedPath,
  safeRedirectPath,
  sameOriginUrl,
} from "@/lib/auth/redirect";

import { HOSTILE_REDIRECTS, SAFE_REDIRECTS } from "./support/auth-redirects";

describe("safeRedirectPath", () => {
  it.each(SAFE_REDIRECTS)("allows same-origin path %j as %j", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });

  it.each(HOSTILE_REDIRECTS)("rejects unsafe target %j", (input) => {
    expect(safeRedirectPath(input)).toBe("/dashboard");
  });

  it("rejects non-string values", () => {
    expect(safeRedirectPath(null)).toBe("/dashboard");
    expect(safeRedirectPath(undefined)).toBe("/dashboard");
    expect(safeRedirectPath(["/dashboard"])).toBe("/dashboard");
    expect(safeRedirectPath(new URL("https://evil.com"))).toBe("/dashboard");
  });

  it("uses the provided fallback", () => {
    expect(safeRedirectPath("//evil.com", "/login")).toBe("/login");
    expect(safeRedirectPath("/.//evil.com", "/login")).toBe("/login");
  });

  it("normalizes dot segments without escaping the origin", () => {
    expect(safeRedirectPath("/dashboard/../settings")).toBe("/settings");
  });

  it("is idempotent: a sanitized path sanitizes to itself", () => {
    for (const [input] of SAFE_REDIRECTS) {
      const once = safeRedirectPath(input);
      expect(safeRedirectPath(once)).toBe(once);
    }
  });

  it("never returns anything a browser would resolve to another origin", () => {
    const origin = "https://app.example.com";
    for (const input of [...HOSTILE_REDIRECTS, ...SAFE_REDIRECTS.map(([value]) => value)]) {
      const path = safeRedirectPath(input);
      expect(path.startsWith("/")).toBe(true);
      expect(path).not.toMatch(/^[\\/]{2}/);
      expect(new URL(path, origin).origin).toBe(origin);
    }
  });
});

describe("sameOriginUrl", () => {
  const request = "https://app.example.com/auth/callback?code=abc";

  it("resolves a path on the request's origin", () => {
    expect(sameOriginUrl("/dashboard?tab=x", request).href).toBe("https://app.example.com/dashboard?tab=x");
  });

  it.each(["//evil.com", "https://evil.com/x", "/\\evil.com", "\\\\evil.com"])(
    "falls back on the request's origin for %j",
    (path) => {
      expect(sameOriginUrl(path, request).href).toBe("https://app.example.com/dashboard");
      expect(sameOriginUrl(path, request, "/login").href).toBe("https://app.example.com/login");
    },
  );
});

describe("route matching", () => {
  it("protects the dashboard and its sub-routes only", () => {
    expect(isProtectedPath("/dashboard")).toBe(true);
    expect(isProtectedPath("/dashboard/projects/123")).toBe(true);
    expect(isProtectedPath("/dashboards")).toBe(false);
    expect(isProtectedPath("/")).toBe(false);
    expect(isProtectedPath("/login")).toBe(false);
  });

  it("identifies auth pages", () => {
    expect(isAuthPage("/login")).toBe(true);
    expect(isAuthPage("/signup")).toBe(true);
    expect(isAuthPage("/login/extra")).toBe(false);
  });
});
