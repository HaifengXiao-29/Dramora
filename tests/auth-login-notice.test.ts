import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/*
 * The sign-in page after /auth/callback confirmed an email (it never signs
 * the browser in): the fixed "email confirmed" notice, with `next` still
 * carried into the form. Only codes the page knows are shown, as fixed text.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/actions", () => ({ login: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));

import LoginPage from "@/app/(app)/(auth)/login/page";
import { ERROR_MESSAGES } from "@/lib/errors";
import { NOTICES } from "@/lib/notices";

async function render(searchParams: Record<string, string | string[]>): Promise<string> {
  const page = await LoginPage({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(searchParams),
  } as Parameters<typeof LoginPage>[0]);
  return renderToStaticMarkup(page).replace(/&#x27;/g, "'");
}

const CONFIRMED = NOTICES["email-confirmed"];

describe("sign-in page notices", () => {
  it("says the email is confirmed and keeps next for the form", async () => {
    const html = await render({ next: "/dashboard/credits?x=1", notice: "email-confirmed" });
    expect(html).toContain(CONFIRMED);
    expect(html).not.toContain(ERROR_MESSAGES.UNAUTHORIZED);
    expect(html).toContain('<input type="hidden" name="next" value="/dashboard/credits?x=1"/>');
  });

  it("shows the notice without a next too", async () => {
    expect(await render({ notice: "email-confirmed" })).toContain(CONFIRMED);
  });

  it("says a cancelled password reset signed the browser out", async () => {
    const html = await render({ notice: "password-reset-cancelled" });
    expect(html).toContain(NOTICES["password-reset-cancelled"]);
    expect(html).not.toContain(CONFIRMED);
  });

  it("ignores notice codes it doesn't show, and unknown ones", async () => {
    for (const notice of ["project-deleted", "already-signed-in", "<script>alert(1)</script>", "toString"]) {
      const html = await render({ next: "/dashboard", notice });
      expect(html).not.toContain(CONFIRMED);
      expect(html).not.toContain("alert(1)");
      expect(html).not.toContain(NOTICES["project-deleted"]);
      expect(html).toContain(ERROR_MESSAGES.UNAUTHORIZED);
    }
  });

  it("uses only the first of repeated notice parameters", async () => {
    expect(await render({ notice: ["project-deleted", "email-confirmed"] })).not.toContain(CONFIRMED);
    expect(await render({ notice: ["email-confirmed", "project-deleted"] })).toContain(CONFIRMED);
  });

  it("lets a failed confirmation's warning win", async () => {
    const html = await render({ error: "confirmation_failed", notice: "email-confirmed" });
    expect(html).toContain("That confirmation link is invalid or has expired.");
    expect(html).not.toContain(CONFIRMED);
  });
});
