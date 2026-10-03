import { ConfirmBillingAction } from "@/components/billing/confirm-billing-action";
import { changePlan } from "@/lib/billing/actions";

type PlanChangeDialogProps = {
  planId: string;
  planName: string;
  /** e.g. "$99/month" */
  priceLabel: string;
  creditsLabel: string;
  currentPlanName: string;
  /** Formatted end of the current period, if known. */
  periodEnd: string | null;
  direction: "upgrade" | "downgrade";
  /** Name of a plan change already scheduled, which this change replaces. */
  replacesScheduledPlanName: string | null;
};

/** Confirms a plan change (upgrades charge immediately) before submitting it. */
export function PlanChangeDialog({
  planId,
  planName,
  priceLabel,
  creditsLabel,
  currentPlanName,
  periodEnd,
  direction,
  replacesScheduledPlanName,
}: PlanChangeDialogProps) {
  const upgrade = direction === "upgrade";
  const until = periodEnd ?? "the end of this billing period";
  const replaces = replacesScheduledPlanName
    ? ` This replaces your scheduled change to ${replacesScheduledPlanName}.`
    : "";

  return (
    <ConfirmBillingAction
      action={changePlan}
      fields={{ plan: planId }}
      triggerLabel={upgrade ? `Upgrade to ${planName}` : `Switch to ${planName}`}
      triggerVariant={upgrade ? "default" : "outline"}
      title={upgrade ? `Upgrade to ${planName}?` : `Switch to ${planName}?`}
      description={
        (upgrade
          ? `${planName} starts now. You'll be charged today for the rest of this billing period (prorated), then ${priceLabel}. Extra credits for this period are added once the payment is confirmed.`
          : `You keep ${currentPlanName} and all your credits until ${until}. From then on you'll pay ${priceLabel} and get ${creditsLabel}.`) +
        replaces
      }
      confirmLabel={upgrade ? "Upgrade and pay" : `Switch on ${periodEnd ?? "renewal"}`}
      pendingLabel={upgrade ? "Upgrading…" : "Scheduling…"}
    />
  );
}
