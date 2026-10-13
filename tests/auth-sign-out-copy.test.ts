import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ logout: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/actions", () => ({ logout: mocks.logout }));
vi.mock("@/lib/auth/session", () => ({
  requireUser: async () => ({ user: { id: "u1", email: "a@example.com" } }),
}));
vi.mock("@/lib/db/profiles", () => ({
  getCurrentProfile: async () => ({
    id: "u1",
    email: "a@example.com",
    displayName: "Ada",
    avatarUrl: null,
    createdAt: "2026-01-02T00:00:00Z",
  }),
}));
vi.mock("@/lib/profile/actions", () => ({ updateProfileAction: vi.fn() }));
// Render the menu's items inline: the real content only mounts when opened.
vi.mock("@/components/ui/dropdown-menu", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const item = ({ children }: { children?: ReactNode }) => createElement("div", { role: "menuitem" }, children);
  return {
    DropdownMenu: passThrough,
    DropdownMenuTrigger: passThrough,
    DropdownMenuContent: passThrough,
    DropdownMenuLabel: passThrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: item,
  };
});

import SettingsPage from "@/app/(app)/dashboard/settings/page";
import { LogoutButton } from "@/components/auth/logout-button";
import { UserMenu } from "@/components/dashboard/user-menu";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");

describe("sign-out copy", () => {
  it("settings says what logout() does: a global sign-out, not just this device", async () => {
    const html = text(renderToStaticMarkup(await SettingsPage()));
    expect(html).toContain("Sign out of a@example.com on all your devices.");
    expect(html).not.toContain("on this device");
  });

  it("uses 'Sign out' (matching 'Sign in') on the button and in the user menu", () => {
    const button = text(renderToStaticMarkup(createElement(LogoutButton)));
    const menu = text(
      renderToStaticMarkup(
        createElement(UserMenu, { user: { email: "a@example.com", displayName: "Ada", avatarUrl: null } }),
      ),
    );
    for (const html of [button, menu]) {
      expect(html).toContain("Sign out");
      expect(html).not.toMatch(/log ?out|log ?in/i);
    }
  });
});
