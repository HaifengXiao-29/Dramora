import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AnalysisHistory } from "@/components/analyzer/analysis-history";
import { CreditHistory } from "@/components/credits/credit-history";

// Server actions are never called while rendering the first (empty) page.
vi.mock("@/lib/analyzer/history-actions", () => ({ loadMoreAnalyses: vi.fn() }));
vi.mock("@/lib/credits/actions", () => ({ loadMoreCreditTransactions: vi.fn() }));

/** Both lists sit in a card under an h2 "History", so their empty states use an h3. */
describe("history empty states keep the heading outline", () => {
  it("analysis history", () => {
    const html = renderToStaticMarkup(
      createElement(AnalysisHistory, { initialPage: { items: [], nextCursor: null }, projectNames: {} }),
    );
    expect(html).toMatch(/<h3[^>]*>No analyses yet<\/h3>/);
    expect(html).not.toMatch(/<h[12]\b/);
  });

  it("credit history", () => {
    const html = renderToStaticMarkup(
      createElement(CreditHistory, { initialPage: { transactions: [], nextCursor: null } }),
    );
    expect(html).toMatch(/<h3[^>]*>No credit activity yet<\/h3>/);
    expect(html).not.toMatch(/<h[12]\b/);
  });
});
