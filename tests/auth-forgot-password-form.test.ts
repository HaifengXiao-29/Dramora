import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ForgotPasswordState } from "@/lib/auth/password-actions";

const mocks = vi.hoisted(() => ({
  actionState: { status: "idle" } as ForgotPasswordState,
  /** When set, ForgotPasswordForm's attempt state, so it can be called as a plain function. */
  attempt: null as null | { count: number; email?: string },
  setAttempt: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: () => [mocks.actionState, vi.fn(), false],
    useState: ((initial: unknown) =>
      mocks.attempt ? [mocks.attempt, mocks.setAttempt] : actual.useState(initial)) as typeof actual.useState,
  };
});
vi.mock("@/lib/auth/password-actions", () => ({ requestPasswordReset: vi.fn() }));

import { ForgotPasswordForm } from "@/app/(app)/(auth)/forgot-password/forgot-password-form";
import { resetEmailSentMessage } from "@/lib/auth/password-errors";

const EXPIRED = "That password reset link is invalid or has expired";
const sent: ForgotPasswordState = {
  status: "success",
  message: resetEmailSentMessage("a@example.com"),
  values: { email: "a@example.com" },
};

const render = (props: { defaultEmail?: string; linkExpired?: boolean }) =>
  renderToStaticMarkup(createElement(ForgotPasswordForm, props));

/** The single child ForgotPasswordForm renders, with its key and props. */
type Request = ReactElement<{
  defaultEmail?: string;
  linkExpired: boolean;
  focusOnMount: boolean;
  onSendAnother: (email: string | undefined) => void;
}>;
const requestFor = (props: { defaultEmail?: string; linkExpired?: boolean }): Request => {
  const element = ForgotPasswordForm(props);
  if (!isValidElement(element)) throw new Error("expected an element");
  return element as Request;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actionState = { status: "idle" };
  mocks.attempt = null;
});

describe("ForgotPasswordForm", () => {
  it("shows the expired-link notice with the form", () => {
    const html = render({ linkExpired: true });
    expect(html).toContain(EXPIRED);
    expect(html).toContain('name="email"');
    expect(render({ linkExpired: false })).not.toContain(EXPIRED);
  });

  it("hides the expired-link notice once a new link was sent, and offers to send another", () => {
    mocks.actionState = sent;
    const html = render({ linkExpired: true });
    expect(html).not.toContain(EXPIRED);
    expect(html).toContain("If an account exists for a@example.com");
    expect(html).toContain('role="status"');
    // A real control for "send another link", which doesn't submit anything by itself.
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Send another link<\/button>/);
    expect(html).not.toContain('name="email"');
  });

  it("'Send another link' remounts a fresh, focused form prefilled with the address just used", () => {
    mocks.attempt = { count: 0 };
    const first = requestFor({ linkExpired: true, defaultEmail: "session@example.com" });
    expect(first.key).toBe("0");
    expect(first.props).toMatchObject({ linkExpired: true, focusOnMount: false, defaultEmail: "session@example.com" });

    first.props.onSendAnother("a@example.com");
    const update = mocks.setAttempt.mock.calls[0]?.[0] as (prev: { count: number; email?: string }) => unknown;
    const next = update({ count: 0 });
    expect(next).toEqual({ count: 1, email: "a@example.com" });

    mocks.attempt = next as { count: number; email?: string };
    const second = requestFor({ linkExpired: true, defaultEmail: "session@example.com" });
    // A new key means a new action state: the form is back to idle.
    expect(second.key).toBe("1");
    expect(second.props).toMatchObject({ linkExpired: false, focusOnMount: true, defaultEmail: "a@example.com" });
  });

  it("keeps the last address when a confirmation carries none", () => {
    mocks.attempt = { count: 1, email: "a@example.com" };
    requestFor({}).props.onSendAnother(undefined);
    const update = mocks.setAttempt.mock.calls[0]?.[0] as (prev: { count: number; email?: string }) => unknown;
    expect(update({ count: 1, email: "a@example.com" })).toEqual({ count: 2, email: "a@example.com" });
  });

  it("prefills the form again with the address from the previous request", () => {
    mocks.attempt = { count: 1, email: "a@example.com" };
    // Render the remounted request as React would (useState mocked only for the outer form).
    const request = requestFor({ defaultEmail: "session@example.com" });
    mocks.attempt = null;
    const html = renderToStaticMarkup(request);
    expect(html).toContain('value="a@example.com"');
    expect(html).not.toContain(EXPIRED);
  });
});
