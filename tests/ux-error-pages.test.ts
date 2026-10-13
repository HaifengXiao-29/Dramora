import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import AppRootError from "@/app/(app)/error";
import RootError from "@/app/(site)/error";
import RootErrorZh from "@/app/(site-zh)/error";
import BillingReturnError from "@/app/(app)/billing/error";
import BillingReturnLoading from "@/app/(app)/billing/loading";
import DashboardError from "@/app/(app)/dashboard/error";
import GlobalError from "@/app/global-error";
import { MessagesProvider } from "@/lib/i18n/client";
import { zhCN } from "@/lib/i18n/messages/zh-CN";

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
  ["app/(site)/error.tsx", RootError],
  ["app/(app)/error.tsx", AppRootError],
  ["app/(app)/dashboard/error.tsx", DashboardError],
  ["app/(app)/billing/error.tsx", BillingReturnError],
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

describe("app/(app)/billing/error.tsx", () => {
  it("links to Billing (where payment state lives) and back to the dashboard", () => {
    const html = render(BillingReturnError, failure("1"));
    expect(html).toMatch(/<a [^>]*href="\/dashboard\/billing"[^>]*>Go to billing<\/a>/);
    expect(html).toMatch(/<a [^>]*href="\/dashboard"[^>]*>Back to dashboard<\/a>/);
    expect(html).toContain("no need to pay again");
  });
});

describe("app/(app)/billing/loading.tsx", () => {
  it("shows a busy skeleton with a screen-reader status while the checkout result loads", () => {
    const html = renderToStaticMarkup(createElement(BillingReturnLoading));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('<span class="sr-only">Loading…</span>');
    expect(html).toContain('data-slot="skeleton"');
  });
});

describe("app/(site-zh)/error.tsx (Chinese public pages)", () => {
  const renderZh = (error: Error & { digest?: string }) =>
    renderToStaticMarkup(
      createElement(
        MessagesProvider,
        { locale: "zh-CN", messages: zhCN.client } as Parameters<typeof MessagesProvider>[0],
        createElement(RootErrorZh, { error, retry: () => {} }),
      ),
    );

  it("shows only the error reference, in Chinese, and links home to /zh", () => {
    const html = renderZh(failure("2093416789"));
    expect(html).toContain('<span class="font-mono">2093416789</span>');
    expect(html).toContain("错误编号：");
    expect(html).not.toContain("credit_balances");
    expect(html).not.toContain("credits.ts");
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<a [^>]*href="\/zh"/);
    expect(renderZh(failure())).not.toContain("错误编号");
  });
});
