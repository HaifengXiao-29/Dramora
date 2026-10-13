"use client";

import { History, Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { CreditAmount } from "@/components/credits/credit-amount";
import { creditEntryDetail } from "@/components/credits/entry-labels";
import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { loadMoreCreditTransactions } from "@/lib/credits/actions";
import type { CreditTransaction, CreditTransactionPage } from "@/lib/credits/types";
import { formatDateTime } from "@/lib/format";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber } from "@/lib/i18n/format";

/** Ledger table with cursor-based "Load more". The first page is server-rendered. */
export function CreditHistory({ initialPage }: { initialPage: CreditTransactionPage }) {
  const i18n = useAppI18n();
  const m = i18n.m.credits.history;
  const [transactions, setTransactions] = useState<CreditTransaction[]>(initialPage.transactions);
  const [cursor, setCursor] = useState(initialPage.nextCursor);
  const [pending, startTransition] = useTransition();

  // English keeps the label formatted on the server (createdAtLabel); other
  // languages format the ISO date here, in UTC like it (lib/format.ts).
  const dateLabel = (transaction: CreditTransaction) =>
    i18n.locale === "en" ? transaction.createdAtLabel : formatDateTime(transaction.createdAt, i18n.locale);

  function loadMore() {
    if (!cursor) return;
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof loadMoreCreditTransactions>>;
      try {
        result = await loadMoreCreditTransactions(cursor);
      } catch {
        // Network failure: keep the page, let the user retry.
        toast.error(m.loadMoreFailed);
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
    return <EmptyState headingLevel="h3" icon={History} title={m.emptyTitle} description={m.emptyDescription} />;
  }

  return (
    <div className="space-y-4">
      <div className="-mx-4 overflow-x-auto sm:mx-0">
        <table className="w-full text-sm">
          <caption className="sr-only">{m.caption}</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="hidden py-2 pr-4 pl-4 font-medium sm:table-cell sm:pl-0">
                {m.columns.date}
              </th>
              <th scope="col" className="py-2 pr-4 pl-4 font-medium sm:pl-0">
                {m.columns.activity}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                {m.columns.amount}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium sm:pr-0">
                {m.columns.balance}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {transactions.map((transaction) => {
              const label = m.types[transaction.type];
              const detail = creditEntryDetail(transaction, i18n);
              const when = dateLabel(transaction);
              return (
                <tr key={transaction.id} className="align-top">
                  <td className="hidden py-3 pr-4 whitespace-nowrap text-muted-foreground sm:table-cell">
                    <time dateTime={transaction.createdAt}>{when}</time>
                  </td>
                  <td className="py-3 pr-4 pl-4 sm:pl-0">
                    <p className="font-medium">{label}</p>
                    {detail && detail !== label ? <p className="text-muted-foreground break-words">{detail}</p> : null}
                    <p className="text-xs text-muted-foreground sm:hidden">
                      <time dateTime={transaction.createdAt}>{when}</time>
                    </p>
                  </td>
                  <td className="py-3 pr-4 text-right whitespace-nowrap">
                    <CreditAmount amount={transaction.amount} i18n={i18n} />
                  </td>
                  <td className="py-3 pr-4 text-right whitespace-nowrap tabular-nums sm:pr-0">
                    {formatNumber(transaction.balanceAfter, i18n.locale)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {cursor ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={loadMore} disabled={pending} aria-disabled={pending}>
            {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            {pending ? m.loading : m.loadMore}
          </Button>
        </div>
      ) : (
        <p className="text-center text-xs text-muted-foreground" aria-live="polite">
          {m.end}
        </p>
      )}
    </div>
  );
}
