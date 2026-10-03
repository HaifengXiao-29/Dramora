import { formatCreditDelta, formatCredits } from "@/lib/config/credits";
import { cn } from "@/lib/utils";

/** Signed ledger amount: "+100" (added) / "−20" (used), with spoken wording. */
export function CreditAmount({ amount, className }: { amount: number; className?: string }) {
  const added = amount > 0;
  return (
    <span className={cn("font-medium tabular-nums", added && "text-emerald-700", className)}>
      <span aria-hidden="true">{formatCreditDelta(amount)}</span>
      <span className="sr-only">
        {added ? "Added" : "Used"} {formatCredits(Math.abs(amount))}{" "}
        {Math.abs(amount) === 1 ? "credit" : "credits"}
      </span>
    </span>
  );
}
