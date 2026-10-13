import { ConfirmBillingAction } from "@/components/billing/confirm-billing-action";
import { changePlan } from "@/lib/billing/actions";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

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
  /** The app's strings in the page's language (the labels above come in it too); English by default. */
  i18n?: AppI18n;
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
  i18n = EN_APP,
}: PlanChangeDialogProps) {
  const m = i18n.m.billing.planChange;
  const upgrade = direction === "upgrade";
  const plan = { plan: planName };

  const switching = { current: currentPlanName, price: priceLabel, credits: creditsLabel };
  const change = upgrade
    ? t(m.upgradeBody, { plan: planName, price: priceLabel })
    : periodEnd
      ? t(m.switchBodyDate, { ...switching, date: periodEnd })
      : t(m.switchBodyPeriodEnd, switching);
  const description = replacesScheduledPlanName
    ? t(i18n.m.billing.sentences, { first: change, second: t(m.replacesScheduledChange, { plan: replacesScheduledPlanName }) })
    : change;

  return (
    <ConfirmBillingAction
      action={changePlan}
      fields={{ plan: planId }}
      triggerLabel={t(upgrade ? m.upgradeTrigger : m.switchTrigger, plan)}
      triggerVariant={upgrade ? "default" : "outline"}
      title={t(upgrade ? m.upgradeTitle : m.switchTitle, plan)}
      description={description}
      confirmLabel={upgrade ? m.upgradeConfirm : periodEnd ? t(m.switchConfirmDate, { date: periodEnd }) : m.switchConfirmRenewal}
      pendingLabel={upgrade ? m.upgradePending : m.switchPending}
    />
  );
}
