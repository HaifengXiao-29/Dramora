import { describe, expect, it } from "vitest";

import {
  isAuthPage,
  isProtectedPath,
  safeRedirectPath,
} from "@/lib/auth/redirect";

describe("safeRedirectPath", () => {
  it.each([
    ["/dashboard", "/dashboard"],
    ["/dashboard/projects/abc?tab=overview", "/dashboard/projects/abc?tab=overview"],
    ["/dashboard#section", "/dashboard#section"],
  ])("allows same-origin path %s", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });

  it.each([
    "//evil.com",
    "//evil.com/dashboard",
    "/\\evil.com",
    "\\\\evil.com",
    "https://evil.com",
    "http://evil.com/dashboard",
    "javascript:alert(1)",
    "dashboard",
    "/\tevil.com",
    "/\n/evil.com",
    "",
    "/" + "a".repeat(3000),
  ])("rejects unsafe target %j", (input) => {
    expect(safeRedirectPath(input)).toBe("/dashboard");
  });

  it("rejects non-string values", () => {
    expect(safeRedirectPath(null)).toBe("/dashboard");
    expect(safeRedirectPath(undefined)).toBe("/dashboard");
    expect(safeRedirectPath(["/dashboard"])).toBe("/dashboard");
  });

  it("uses the provided fallback", () => {
    expect(safeRedirectPath("//evil.com", "/login")).toBe("/login");
  });

  it("normalizes dot segments without escaping the origin", () => {
    expect(safeRedirectPath("/dashboard/../settings")).toBe("/settings");
  });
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
