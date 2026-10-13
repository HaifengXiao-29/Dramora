import { CalendarClock, CircleAlert, Coins, Info, Sparkles, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { BillingActionButton } from "@/components/billing/billing-action-button";
import { ConfirmBillingAction } from "@/components/billing/confirm-billing-action";
import { PlanCard } from "@/components/billing/plan-card";
import { PlanChangeDialog } from "@/components/billing/plan-change-dialog";
import { RefreshBillingButton } from "@/components/billing/refresh-billing-button";
import { SubscriptionStatusBadge } from "@/components/billing/subscription-status-badge";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import {
  cancelScheduledChange,
  cancelSubscription,
  openBillingPortal,
  resumeSubscription,
  startCheckout,
} from "@/lib/billing/actions";
import { isBillingConfigured } from "@/lib/billing/config";
import { describeSubscription, isCanceling, planAllowance, planName, planPricePerMonth } from "@/lib/billing/display";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import {
  BLOCKING_STATUSES,
  CHANGEABLE_STATUSES,
  ENTITLED_STATUSES,
  PAYMENT_PROBLEM_STATUSES,
} from "@/lib/billing/types";
import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import { PLANS, getPlan, isPaidPlanId, planRank, type PlanId } from "@/lib/config/plans";
import { getBillingState } from "@/lib/db/billing";
import { getCreditSummary } from "@/lib/db/credits";
import { formatDate } from "@/lib/format";
import type { AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.billing.page.title };
}

/** What a plan card's button does, decided entirely on the server. */
type PlanActionKind =
  | { kind: "current" }
  | { kind: "scheduled" }
  | { kind: "unavailable" }
  | { kind: "checkout" }
  | { kind: "change"; direction: "upgrade" | "downgrade" }
  | { kind: "none" };

export default async function BillingPage() {
  await requireUser();
  const locale = await getRequestLocale();
  const i18n = getAppI18n(locale);
  const m = i18n.m.billing.page;
  const free = planName("free", i18n);
  const [billing, credits] = await Promise.all([getBillingState(), getCreditSummary()]);

  const configured = isBillingConfigured();
  const purchasable = new Set(purchasablePlanKeys());
  const { subscription, available } = billing;

  const blocking = subscription !== null && BLOCKING_STATUSES.includes(subscription.status);
  const paymentProblem = subscription !== null && PAYMENT_PROBLEM_STATUSES.includes(subscription.status);
  const canceling = subscription !== null && isCanceling(subscription);
  const subscribedPlanKey = blocking ? subscription.planKey : null;
  const unknownPlan = blocking && subscribedPlanKey === null;
  const scheduledPlanKey = blocking && !canceling ? subscription.scheduledPlanKey : null;
  // Plan changes need a healthy, recognized subscription that isn't ending.
  const canChange =
    configured &&
    available &&
    blocking &&
    subscribedPlanKey !== null &&
    CHANGEABLE_STATUSES.includes(subscription.status) &&
    !canceling;

  // The plan the user is on: their subscription's plan while it is running
  // (even if a payment failed or it's paused), otherwise the plan whose
  // benefits apply. Benefits may be on hold while unpaid or paused.
  const currentPlanKey: PlanId | null = blocking ? subscribedPlanKey : billing.effectivePlanId;
  const currentPlan = getPlan(currentPlanKey ?? billing.effectivePlanId);
  const benefitsOnHold = blocking && subscription !== null && !ENTITLED_STATUSES.includes(subscription.status);
  const scheduledPlanName = scheduledPlanKey ? planName(scheduledPlanKey, i18n) : null;
  const periodEnd = subscription?.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd, locale) : null;

  function planAction(planId: PlanId): PlanActionKind {
    if (!available) return { kind: "unavailable" };
    if (planId === currentPlanKey) return { kind: "current" };
    if (planId === scheduledPlanKey) return { kind: "scheduled" };
    if (!isPaidPlanId(planId)) return { kind: "none" }; // Moving to Free = canceling.
    if (!configured || !purchasable.has(planId)) return { kind: "unavailable" };
    if (!blocking) return { kind: "checkout" };
    if (!canChange || !subscribedPlanKey) return { kind: "none" };
    return { kind: "change", direction: planRank(planId) > planRank(subscribedPlanKey) ? "upgrade" : "downgrade" };
  }

  /** The cancel dialog's text: one whole sentence per case (plan and period end known or not). */
  function cancelDescription(): string {
    const c = i18n.m.billing.cancel;
    const plan = subscribedPlanKey ? planName(subscribedPlanKey, i18n) : null;
    const until = plan
      ? periodEnd
        ? t(c.planUntilDate, { plan, date: periodEnd, free })
        : t(c.planUntilPeriodEnd, { plan, free })
      : periodEnd
        ? t(c.untilDate, { date: periodEnd, free })
        : t(c.untilPeriodEnd, { free });
    return scheduledPlanName
      ? t(i18n.m.billing.sentences, { first: until, second: t(c.removesScheduledChange, { plan: scheduledPlanName }) })
      : until;
  }

  return (
    <div className="space-y-8">
      <PageHeader title={m.title} description={m.description} actions={configured ? <RefreshBillingButton /> : null} />

      {!available ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{m.loadFailedTitle}</AlertTitle>
          <AlertDescription>{m.loadFailedBody}</AlertDescription>
        </Alert>
      ) : null}

      {paymentProblem ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{m.paymentProblemTitle}</AlertTitle>
          <AlertDescription>
            <p>{t(m.paymentProblemBody, { status: subscription ? describeSubscription(subscription, i18n) : "" })}</p>
            {configured ? (
              <BillingActionButton
                action={openBillingPortal}
                fields={{}}
                variant="outline"
                className="mt-3 w-fit"
              >
                {m.updatePaymentMethod}
              </BillingActionButton>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {unknownPlan ? (
        <Alert>
          <Info />
          <AlertTitle>{m.unknownPlanTitle}</AlertTitle>
          <AlertDescription>{m.unknownPlanBody}</AlertDescription>
        </Alert>
      ) : null}

      {!configured && !blocking ? (
        <Alert>
          <Info />
          <AlertTitle>{m.notConfiguredTitle}</AlertTitle>
          <AlertDescription>{t(m.notConfiguredBody, { free })}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard
          label={m.currentPlan}
          value={
            !available ? (
              m.unavailable
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                {unknownPlan ? m.unrecognizedPlan : planName(currentPlan.id, i18n)}
                {unknownPlan ? null : (
                  <span className="text-sm font-normal text-muted-foreground">{planPricePerMonth(currentPlan, i18n)}</span>
                )}
                {subscription && blocking ? <SubscriptionStatusBadge status={subscription.status} i18n={i18n} /> : null}
              </span>
            )
          }
          icon={Sparkles}
          footer={
            !available || unknownPlan
              ? undefined
              : benefitsOnHold
                ? subscription?.status === "paused"
                  ? m.creditsResumeOnResume
                  : m.creditsResumeOnPayment
                : t(m.allowance, { allowance: planAllowance(currentPlan.id, i18n) })
          }
        />
        <StatCard
          label={m.credits}
          value={
            credits.status === "ready" ? (
              <>
                {formatNumber(credits.balance, locale)}{" "}
                <span className="text-sm font-normal text-muted-foreground">{m.available}</span>
              </>
            ) : (
              m.unavailable
            )
          }
          icon={Coins}
          footer={
            <Link href="/dashboard/credits" className="font-medium text-foreground underline-offset-4 hover:underline">
              {m.viewHistory}
            </Link>
          }
        />
      </div>

      {subscription && (blocking || subscription.planKey) ? (
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2 className="flex flex-wrap items-center gap-2">
                {subscription.planKey ? t(m.subscriptionTitle, { plan: planName(subscription.planKey, i18n) }) : m.yourSubscription}
                <SubscriptionStatusBadge status={subscription.status} i18n={i18n} />
              </h2>
            </CardTitle>
            <CardDescription className="flex items-center gap-1.5">
              <CalendarClock className="size-4" aria-hidden="true" />
              {describeSubscription(subscription, i18n)}
            </CardDescription>
          </CardHeader>
          {canceling && subscribedPlanKey ? (
            <CardContent>
              <p className="text-sm text-muted-foreground">
                {t(m.keepUntilCanceled, { plan: planName(subscribedPlanKey, i18n), free })}
              </p>
            </CardContent>
          ) : null}
          {scheduledPlanKey && subscribedPlanKey ? (
            <CardContent>
              <p className="text-sm text-muted-foreground">{t(m.keepUntilChange, { plan: planName(subscribedPlanKey, i18n) })}</p>
            </CardContent>
          ) : null}
          {blocking && configured && available ? (
            <CardContent className="flex flex-col gap-2 sm:flex-row">
              <BillingActionButton action={openBillingPortal} fields={{}} variant="outline">
                {m.manageBilling}
              </BillingActionButton>
              {scheduledPlanKey && subscribedPlanKey && canChange ? (
                <BillingActionButton
                  action={cancelScheduledChange}
                  fields={{}}
                  variant="outline"
                  pendingLabel={m.saving}
                >
                  {t(m.keepPlan, { plan: planName(subscribedPlanKey, i18n) })}
                </BillingActionButton>
              ) : null}
              {canceling && CHANGEABLE_STATUSES.includes(subscription.status) ? (
                <BillingActionButton
                  action={resumeSubscription}
                  fields={{}}
                  variant="outline"
                  pendingLabel={m.saving}
                >
                  {m.keepSubscription}
                </BillingActionButton>
              ) : null}
              {!paymentProblem && !canceling ? (
                <div>
                  <ConfirmBillingAction
                    action={cancelSubscription}
                    triggerLabel={i18n.m.billing.cancel.trigger}
                    triggerVariant="ghost"
                    title={i18n.m.billing.cancel.title}
                    description={cancelDescription()}
                    confirmLabel={i18n.m.billing.cancel.confirm}
                    pendingLabel={i18n.m.billing.cancel.pending}
                    dismissLabel={i18n.m.billing.cancel.dismiss}
                    destructive
                  />
                </div>
              ) : null}
            </CardContent>
          ) : null}
        </Card>
      ) : null}

      <section aria-labelledby="plans-heading" className="space-y-4">
        <div className="space-y-1">
          <h2 id="plans-heading" className="text-base font-semibold">
            {m.plansTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{i18n.m.plans.policy}</p>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => {
            const action = planAction(plan.id);
            return (
              <PlanCard
                key={plan.id}
                plan={plan}
                badge={action.kind === "current" ? i18n.m.billing.planAction.current : undefined}
                i18n={i18n}
                footer={
                  <PlanActionButton
                    planId={plan.id}
                    action={action}
                    currentPlanName={planName(subscribedPlanKey ?? currentPlan.id, i18n)}
                    periodEnd={periodEnd}
                    scheduledPlanName={scheduledPlanName}
                    i18n={i18n}
                  />
                }
              />
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function PlanActionButton({
  planId,
  action,
  currentPlanName,
  periodEnd,
  scheduledPlanName,
  i18n,
}: {
  planId: PlanId;
  action: PlanActionKind;
  currentPlanName: string;
  periodEnd: string | null;
  scheduledPlanName: string | null;
  i18n: AppI18n;
}) {
  const plan = getPlan(planId);
  const m = i18n.m.billing.planAction;
  const name = planName(planId, i18n);

  switch (action.kind) {
    case "current":
      return (
        <Button variant="outline" className="w-full" disabled>
          {m.current}
        </Button>
      );
    case "scheduled":
      return (
        <Button variant="outline" className="w-full" disabled>
          {periodEnd ? t(m.startsOn, { date: periodEnd }) : m.startsNextPeriod}
        </Button>
      );
    case "unavailable":
      return (
        <Button variant="secondary" className="w-full" disabled>
          {m.unavailable}
        </Button>
      );
    case "checkout":
      return (
        <BillingActionButton action={startCheckout} fields={{ plan: planId }}>
          {t(m.upgrade, { plan: name })}
        </BillingActionButton>
      );
    case "change":
      return (
        <PlanChangeDialog
          planId={planId}
          planName={name}
          priceLabel={planPricePerMonth(plan, i18n)}
          creditsLabel={t(i18n.m.billing.creditsEachMonth, {
            count: formatNumber(PLAN_CREDIT_ALLOWANCES[planId].credits, i18n.locale),
          })}
          currentPlanName={currentPlanName}
          periodEnd={periodEnd}
          direction={action.direction}
          replacesScheduledPlanName={scheduledPlanName}
          i18n={i18n}
        />
      );
    case "none":
      return null;
  }
}
