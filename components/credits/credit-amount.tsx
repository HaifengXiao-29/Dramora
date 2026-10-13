import { formatCreditDelta } from "@/lib/config/credits";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, plural } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

/** Signed ledger amount: "+100" (added) / "−20" (used), with spoken wording. */
export function CreditAmount({ amount, className, i18n = EN_APP }: { amount: number; className?: string; i18n?: AppI18n }) {
  const added = amount > 0;
  const magnitude = Math.abs(amount);
  const m = i18n.m.credits.amount;
  return (
    <span className={cn("font-medium tabular-nums", added && "text-emerald-700", className)}>
      <span aria-hidden="true">{formatCreditDelta(amount)}</span>
      <span className="sr-only">
        {plural(added ? m.added : m.used, magnitude, i18n.locale, { count: formatNumber(magnitude, i18n.locale) })}
      </span>
    </span>
  );
}
