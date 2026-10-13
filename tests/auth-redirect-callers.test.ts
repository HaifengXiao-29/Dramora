import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HOSTILE_REDIRECTS, SAFE_REDIRECTS } from "./support/auth-redirects";

/*
 * The sign-in page carries `next` into its form (a hidden field the login
 * action sanitizes again). It must only ever carry a safe, normalized path.
 * The action, /auth/callback and the proxy have their own tables
 * (tests/auth-actions.test.ts, tests/auth-callback.test.ts,
 * tests/proxy-session.test.ts).
 */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/actions", () => ({ login: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
}));

import LoginPage from "@/app/(app)/(auth)/login/page";

async function hiddenNext(next: string | string[] | undefined): Promise<string | null> {
  const page = await LoginPage({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(next === undefined ? {} : { next }),
  } as Parameters<typeof LoginPage>[0]);
  const html = renderToStaticMarkup(page);
  const match = /<input type="hidden" name="next" value="([^"]*)"\/>/.exec(html);
  return match ? match[1].replace(/&amp;/g, "&") : null;
}

describe("sign-in page next field", () => {
  it.each(HOSTILE_REDIRECTS.filter((next) => next !== ""))("carries the dashboard for next=%j", async (next) => {
    expect(await hiddenNext(next)).toBe("/dashboard");
  });

  it.each(SAFE_REDIRECTS)("carries %j as %j", async (next, expected) => {
    expect(await hiddenNext(next)).toBe(expected);
  });

  it("uses only the first of repeated next parameters", async () => {
    expect(await hiddenNext(["/.//evil.com", "/dashboard/credits"])).toBe("/dashboard");
    expect(await hiddenNext(["/dashboard/credits", "//evil.com"])).toBe("/dashboard/credits");
  });

  it("has no next field without one", async () => {
    expect(await hiddenNext(undefined)).toBeNull();
    expect(await hiddenNext("")).toBeNull();
  });
});
