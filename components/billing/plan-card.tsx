import { Check } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { formatPlanAllowance } from "@/lib/config/credits";
import { formatPlanPrice, type Plan } from "@/lib/config/plans";
import { cn } from "@/lib/utils";

type PlanCardProps = {
  plan: Plan;
  /** Badge in the top-right, e.g. "Current plan" or "Coming soon". */
  badge?: string;
  footer?: React.ReactNode;
};

/** Plan summary used by the pricing section and the billing page. */
export function PlanCard({ plan, badge, footer }: PlanCardProps) {
  return (
    <li
      className={cn(
        "flex flex-col rounded-xl border bg-card p-6 shadow-xs",
        plan.highlighted && "border-brand/40 ring-1 ring-brand/20",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{plan.name}</h3>
        {badge ? <Badge variant="secondary">{badge}</Badge> : null}
      </div>
      <p className="mt-4">
        <span className="text-3xl font-semibold tracking-tight">{formatPlanPrice(plan)}</span>
        <span className="text-sm text-muted-foreground"> / month</span>
      </p>
      <p className="mt-2 text-sm text-muted-foreground">{plan.description}</p>
      <p className="mt-4 rounded-lg bg-muted/60 px-3 py-2 text-sm">
        <span className="block text-xs text-muted-foreground">Plan allowance</span>
        <span className="font-medium">{formatPlanAllowance(plan.id)}</span>
      </p>
      <ul className="mt-5 flex-1 space-y-2 text-sm">
        {plan.features.map((feature) => (
          <li key={feature} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
            {feature}
          </li>
        ))}
      </ul>
      {footer ? <div className="mt-6">{footer}</div> : null}
    </li>
  );
}
