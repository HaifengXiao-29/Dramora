import { describe, expect, it } from "vitest";

import { DASHBOARD_NAV, getBreadcrumbs, isNavItemActive } from "@/lib/config/navigation";

const item = (href: string) => DASHBOARD_NAV.find((nav) => nav.href === href)!;

describe("isNavItemActive", () => {
  it("matches the dashboard root exactly", () => {
    expect(isNavItemActive("/dashboard", item("/dashboard"))).toBe(true);
    expect(isNavItemActive("/dashboard/projects", item("/dashboard"))).toBe(false);
  });

  it("matches sections and their sub-pages", () => {
    expect(isNavItemActive("/dashboard/projects", item("/dashboard/projects"))).toBe(true);
    expect(isNavItemActive("/dashboard/projects/abc", item("/dashboard/projects"))).toBe(true);
    expect(isNavItemActive("/dashboard/projectsx", item("/dashboard/projects"))).toBe(false);
  });
});

describe("DASHBOARD_NAV", () => {
  it("shows Stories as a released section", () => {
    expect(item("/dashboard/stories").comingSoon).toBeFalsy();
  });
});

describe("getBreadcrumbs", () => {
  it.each([
    ["/dashboard", [{ label: "Dashboard" }]],
    ["/dashboard/settings", [{ label: "Settings" }]],
    [
      "/dashboard/projects/new",
      [{ label: "Projects", href: "/dashboard/projects" }, { label: "New project" }],
    ],
    [
      "/dashboard/analyzer/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b",
      [{ label: "Analyzer", href: "/dashboard/analyzer" }, { label: "Analysis" }],
    ],
    [
      "/dashboard/stories/new",
      [{ label: "Stories", href: "/dashboard/stories" }, { label: "New story" }],
    ],
    [
      "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b",
      [{ label: "Stories", href: "/dashboard/stories" }, { label: "Story" }],
    ],
    ["/dashboard/stories", [{ label: "Stories" }]],
    [
      "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/4",
      [
        { label: "Stories", href: "/dashboard/stories" },
        { label: "Story", href: "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b" },
        { label: "Episode 4" },
      ],
    ],
    [
      "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/12",
      [
        { label: "Stories", href: "/dashboard/stories" },
        { label: "Story", href: "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b" },
        { label: "Episode 12" },
      ],
    ],
    [
      "/dashboard/projects/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b",
      [{ label: "Projects", href: "/dashboard/projects" }, { label: "Project details" }],
    ],
  ])("builds breadcrumbs for %s", (path, expected) => {
    expect(getBreadcrumbs(path)).toEqual(expected);
  });

  it.each([
    "/dashboard/stories/not-a-uuid/episodes/1",
    "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/0",
    "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/01",
    "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/abc",
    "/dashboard/stories/3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b/episodes/1/extra",
  ])("falls back to Stories › Story for a malformed episode path (%s)", (path) => {
    expect(getBreadcrumbs(path)).toEqual([{ label: "Stories", href: "/dashboard/stories" }, { label: "Story" }]);
  });
});
