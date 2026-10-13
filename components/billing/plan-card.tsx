import { Check } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { planAllowance, planDescription, planName, planPrice } from "@/lib/billing/display";
import type { Plan } from "@/lib/config/plans";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { cn } from "@/lib/utils";

type PlanCardProps = {
  plan: Plan;
  /** Badge in the top-right, e.g. "Current plan" or "Coming soon". */
  badge?: string;
  footer?: React.ReactNode;
  /** The app's strings in the page's language; English by default. */
  i18n?: AppI18n;
};

type FeatureKey = keyof AppI18n["m"]["billing"]["planCard"]["features"];

/**
 * A feature from lib/config/plans.ts (English, the config's own text) in the
 * page's language: the English dictionary holds the same text under a stable
 * key; a feature it doesn't know shows as configured.
 */
function featureLabel(feature: string, i18n: AppI18n): string {
  const key = (Object.keys(EN_APP.m.billing.planCard.features) as FeatureKey[]).find(
    (candidate) => EN_APP.m.billing.planCard.features[candidate] === feature,
  );
  return key ? i18n.m.billing.planCard.features[key] : feature;
}

/** Plan summary used by the pricing section and the billing page. */
export function PlanCard({ plan, badge, footer, i18n = EN_APP }: PlanCardProps) {
  return (
    <li
      className={cn(
        "flex flex-col rounded-xl border bg-card p-6 shadow-xs",
        plan.highlighted && "border-brand/40 ring-1 ring-brand/20",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{planName(plan.id, i18n)}</h3>
        {badge ? <Badge variant="secondary">{badge}</Badge> : null}
      </div>
      <p className="mt-4">
        <span className="text-3xl font-semibold tracking-tight">{planPrice(plan, i18n)}</span>
        <span className="text-sm text-muted-foreground">{` ${i18n.m.plans.perMonth}`}</span>
      </p>
      <p className="mt-2 text-sm text-muted-foreground">{planDescription(plan.id, i18n)}</p>
      <p className="mt-4 rounded-lg bg-muted/60 px-3 py-2 text-sm">
        <span className="block text-xs text-muted-foreground">{i18n.m.billing.planCard.allowance}</span>
        <span className="font-medium">{planAllowance(plan.id, i18n)}</span>
      </p>
      <ul className="mt-5 flex-1 space-y-2 text-sm">
        {plan.features.map((feature) => (
          <li key={feature} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
            {featureLabel(feature, i18n)}
          </li>
        ))}
      </ul>
      {footer ? <div className="mt-6">{footer}</div> : null}
    </li>
  );
}
