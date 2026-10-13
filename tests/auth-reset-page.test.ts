import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The reset page (/reset-password) ends with a new password or signed out.
 * A reset link signs the browser in and confirms an address that wasn't
 * confirmed yet — whose password may have been chosen by whoever registered
 * it first — so the page offers no way into the app with the old password:
 * its only other exit is Cancel, which signs this browser out
 * (cancelPasswordReset, tests/password-reset.test.ts).
 */

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  marker: null as string | null,
  cancelPasswordReset: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "password_recovery" && mocks.marker ? { name, value: mocks.marker } : undefined),
  }),
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/auth/password-actions", () => ({ cancelPasswordReset: mocks.cancelPasswordReset, resetPassword: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));

import ResetPasswordPage from "@/app/(app)/(auth)/reset-password/page";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });
  mocks.marker = USER;
});

/** Every element of a server-rendered tree (function components are called). */
function elements(node: unknown, found: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found);
    return found;
  }
  if (!isValidElement(node)) return found;
  found.push(node);
  const props = node.props as Record<string, unknown>;
  for (const value of Object.values(props)) elements(value, found);
  // Server components here are plain functions without hooks: expand them.
  if (typeof node.type === "function" && !/Form$/.test(node.type.name)) {
    elements((node.type as (props: unknown) => unknown)(props), found);
  }
  return found;
}

describe("reset page", () => {
  it("has no link into the app that keeps the current password", async () => {
    const html = renderToStaticMarkup(await ResetPasswordPage());
    expect(html).toContain("Choose a new password");
    expect(html).not.toContain('href="/dashboard');
    expect(html).not.toMatch(/Go to your dashboard|Changed your mind/);
  });

  it("offers Cancel, which signs this browser out", async () => {
    const tree = elements(await ResetPasswordPage());
    const forms = tree.filter((element) => element.type === "form");
    const cancel = forms.find((form) => (form.props as { action?: unknown }).action === mocks.cancelPasswordReset);
    expect(cancel, "a form posting to cancelPasswordReset").toBeDefined();
    const html = renderToStaticMarkup(cancel as ReactElement);
    expect(html).toMatch(/<button type="submit"[^>]*>Cancel and sign out<\/button>/);
    // Rendering never runs the action.
    expect(mocks.cancelPasswordReset).not.toHaveBeenCalled();
  });

  it("still sends a browser without a recovery marker to request a new link", async () => {
    mocks.marker = null;
    await expect(ResetPasswordPage()).rejects.toMatchObject({ url: "/forgot-password?error=link_expired" });
  });
});
