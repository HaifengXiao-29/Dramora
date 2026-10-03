"use client";

import { History, Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { CreditAmount } from "@/components/credits/credit-amount";
import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { formatCredits } from "@/lib/config/credits";
import { loadMoreCreditTransactions } from "@/lib/credits/actions";
import type { CreditTransaction, CreditTransactionPage } from "@/lib/credits/types";

/** Ledger table with cursor-based "Load more". The first page is server-rendered. */
export function CreditHistory({ initialPage }: { initialPage: CreditTransactionPage }) {
  const [transactions, setTransactions] = useState<CreditTransaction[]>(initialPage.transactions);
  const [cursor, setCursor] = useState(initialPage.nextCursor);
  const [pending, startTransition] = useTransition();

  function loadMore() {
    if (!cursor) return;
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof loadMoreCreditTransactions>>;
      try {
        result = await loadMoreCreditTransactions(cursor);
      } catch {
        // Network failure: keep the page, let the user retry.
        toast.error("Couldn't load more history. Please try again.");
        return;
      }
      if (result.status === "error") {
        toast.error(result.message);
        return;
      }
      setTransactions((current) => {
        const seen = new Set(current.map((t) => t.id));
        return [...current, ...result.page.transactions.filter((t) => !seen.has(t.id))];
      });
      setCursor(result.page.nextCursor);
    });
  }

  if (transactions.length === 0) {
    return (
      <EmptyState
        headingLevel="h3"
        icon={History}
        title="No credit activity yet"
        description="Credits you receive and use will appear here."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="-mx-4 overflow-x-auto sm:mx-0">
        <table className="w-full text-sm">
          <caption className="sr-only">Credit history, newest first</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="hidden py-2 pr-4 pl-4 font-medium sm:table-cell sm:pl-0">
                Date
              </th>
              <th scope="col" className="py-2 pr-4 pl-4 font-medium sm:pl-0">
                Activity
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Amount
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium sm:pr-0">
                Balance
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {transactions.map((transaction) => (
              <tr key={transaction.id} className="align-top">
                <td className="hidden py-3 pr-4 whitespace-nowrap text-muted-foreground sm:table-cell">
                  <time dateTime={transaction.createdAt}>{transaction.createdAtLabel}</time>
                </td>
                <td className="py-3 pr-4 pl-4 sm:pl-0">
                  <p className="font-medium">{transaction.label}</p>
                  {transaction.description && transaction.description !== transaction.label ? (
                    <p className="text-muted-foreground break-words">{transaction.description}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground sm:hidden">
                    <time dateTime={transaction.createdAt}>{transaction.createdAtLabel}</time>
                  </p>
                </td>
                <td className="py-3 pr-4 text-right whitespace-nowrap">
                  <CreditAmount amount={transaction.amount} />
                </td>
                <td className="py-3 pr-4 text-right whitespace-nowrap tabular-nums sm:pr-0">
                  {formatCredits(transaction.balanceAfter)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {cursor ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={loadMore} disabled={pending} aria-disabled={pending}>
            {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {pending ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : (
        <p className="text-center text-xs text-muted-foreground" aria-live="polite">
          That&apos;s everything.
        </p>
      )}
    </div>
  );
}
