import { describe, expect, it, vi } from "vitest";

import { PAGE_VIEW_ENDPOINT, isTrackingAllowed, sendPageView } from "@/lib/analytics/beacon";
import { countedPagePath } from "@/lib/analytics/pages";
import { isCountedPagePath, normalizePageViewPath } from "@/lib/analytics/paths";

describe("page-view path pre-filter (browser)", () => {
  it.each([
    ["/", "/"],
    ["/tools", "/tools"],
    ["/tools/", "/tools"],
    ["/tools/drama-analyzer", "/tools/drama-analyzer"],
    ["/tools/episode-generator/", "/tools/episode-generator"],
  ])("sends %s as %s", (input, expected) => {
    expect(normalizePageViewPath(input)).toBe(expected);
    expect(isCountedPagePath(input)).toBe(true);
    // ...and the server's exact list counts it.
    expect(countedPagePath(input)).toBe(expected);
  });

  it("checks the shape only: the server's exact list drops slug-shaped pages that don't exist", () => {
    for (const input of ["/tools/hook-generator", "/tools/episode-length-calculator/"]) {
      expect(isCountedPagePath(input)).toBe(true);
      expect(countedPagePath(input)).toBeNull();
    }
  });

  it.each([
    "/dashboard",
    "/dashboard/projects/5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d",
    "/login",
    "/signup",
    "/forgot-password",
    "/auth/callback",
    "/billing/success",
    "/api/analytics",
    "/?utm_source=x",
    "/#section",
    "/tools/hook-generator?email=someone@example.com",
    "/tools/Hook",
    "/tools/hook_generator",
    "/tools/-hook",
    "/tools/a/b",
    "tools",
    "",
    `/tools/${"a".repeat(120)}`,
  ])("does not count %s", (input) => {
    expect(normalizePageViewPath(input)).toBeNull();
  });

  it("rejects non-strings", () => {
    for (const input of [undefined, null, 1, {}, ["/"]]) expect(normalizePageViewPath(input)).toBeNull();
  });
});

describe("isTrackingAllowed", () => {
  it("respects Global Privacy Control and Do Not Track", () => {
    expect(isTrackingAllowed({})).toBe(true);
    expect(isTrackingAllowed({ globalPrivacyControl: false, doNotTrack: "0" })).toBe(true);
    expect(isTrackingAllowed({ globalPrivacyControl: true })).toBe(false);
    expect(isTrackingAllowed({ doNotTrack: "1" })).toBe(false);
    expect(isTrackingAllowed({ doNotTrack: "yes" })).toBe(false);
    expect(isTrackingAllowed({ doNotTrack: null }, { doNotTrack: "1" })).toBe(false);
    expect(isTrackingAllowed(undefined)).toBe(false);
  });
});

describe("sendPageView", () => {
  it("posts only the path, without cookies or referrer", () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    expect(sendPageView("/tools/story-generator/", { fetch })).toBe(true);
    expect(fetch).toHaveBeenCalledWith(PAGE_VIEW_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ path: "/tools/story-generator" }),
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      keepalive: true,
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  });

  it("falls back to sendBeacon", () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    expect(sendPageView("/", { sendBeacon })).toBe(true);
    expect(sendBeacon).toHaveBeenCalledWith(PAGE_VIEW_ENDPOINT, expect.any(Blob));
  });

  it("sends nothing for paths that aren't counted", () => {
    const fetch = vi.fn();
    expect(sendPageView("/dashboard", { fetch })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never throws", () => {
    const fetch = vi.fn(() => {
      throw new TypeError("blocked");
    });
    expect(sendPageView("/", { fetch: fetch as unknown as typeof globalThis.fetch })).toBe(false);
    const rejecting = vi.fn().mockRejectedValue(new TypeError("offline"));
    expect(sendPageView("/", { fetch: rejecting })).toBe(true);
    expect(sendPageView("/", {})).toBe(false);
  });
});
