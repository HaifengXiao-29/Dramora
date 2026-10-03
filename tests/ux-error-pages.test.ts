import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import RootError from "@/app/error";
import BillingReturnError from "@/app/billing/error";
import BillingReturnLoading from "@/app/billing/loading";
import DashboardError from "@/app/dashboard/error";
import GlobalError from "@/app/global-error";

type ErrorProps = { error: Error & { digest?: string }; retry: () => void };

const SECRET = "relation \"credit_balances\" violates policy for user 00000000-0000-4000-8000-000000000000";
const STACK_LINE = "at handler (/srv/app/lib/db/credits.ts:42:7)";

function failure(digest?: string): Error & { digest?: string } {
  const error = new Error(SECRET) as Error & { digest?: string };
  error.stack = `Error: ${SECRET}\n    ${STACK_LINE}`;
  if (digest) error.digest = digest;
  return error;
}

const render = (Page: ComponentType<ErrorProps>, error: Error & { digest?: string }) =>
  renderToStaticMarkup(createElement(Page, { error, retry: () => {} }));

const PAGES: [string, ComponentType<ErrorProps>][] = [
  ["app/error.tsx", RootError],
  ["app/dashboard/error.tsx", DashboardError],
  ["app/billing/error.tsx", BillingReturnError],
  ["app/global-error.tsx", GlobalError],
];

describe.each(PAGES)("%s", (_name, Page) => {
  it("shows the error reference (digest) so support can find the log line", () => {
    const html = render(Page, failure("2093416789"));
    expect(html).toMatch(/Reference: <span class="font-mono">2093416789<\/span>/);
  });

  it("never shows the error message or stack", () => {
    const html = render(Page, failure("2093416789"));
    expect(html).not.toContain("credit_balances");
    expect(html).not.toContain("00000000-0000-4000-8000-000000000000");
    expect(html).not.toContain("credits.ts");
  });

  it("leaves the reference out when there is no digest", () => {
    expect(render(Page, failure())).not.toContain("Reference:");
  });

  it("has a single h1", () => {
    expect(render(Page, failure()).match(/<h1\b/g)).toHaveLength(1);
  });
});

describe("app/billing/error.tsx", () => {
  it("links to Billing (where payment state lives) and back to the dashboard", () => {
    const html = render(BillingReturnError, failure("1"));
    expect(html).toMatch(/<a [^>]*href="\/dashboard\/billing"[^>]*>Go to billing<\/a>/);
    expect(html).toMatch(/<a [^>]*href="\/dashboard"[^>]*>Back to dashboard<\/a>/);
    expect(html).toContain("no need to pay again");
  });
});

describe("app/billing/loading.tsx", () => {
  it("shows a busy skeleton with a screen-reader status while the checkout result loads", () => {
    const html = renderToStaticMarkup(createElement(BillingReturnLoading));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('<span class="sr-only">Loading…</span>');
    expect(html).toContain('data-slot="skeleton"');
  });
});
