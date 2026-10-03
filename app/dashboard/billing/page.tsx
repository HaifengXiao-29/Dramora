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
import { describeSubscription, isCanceling } from "@/lib/billing/display";
import { purchasablePlanKeys } from "@/lib/billing/plans";
import {
  BLOCKING_STATUSES,
  CHANGEABLE_STATUSES,
  ENTITLED_STATUSES,
  PAYMENT_PROBLEM_STATUSES,
} from "@/lib/billing/types";
import { PLAN_CREDIT_ALLOWANCES, formatCredits, formatPlanAllowance } from "@/lib/config/credits";
import { PLANS, formatPlanPrice, getPlan, isPaidPlanId, planRank, type PlanId } from "@/lib/config/plans";
import { getBillingState } from "@/lib/db/billing";
import { getCreditSummary } from "@/lib/db/credits";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = {
  title: "Billing",
};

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
  const scheduledPlanName = scheduledPlanKey ? getPlan(scheduledPlanKey).name : null;
  const periodEnd = subscription?.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : null;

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

  return (
    <div className="space-y-8">
      <PageHeader
        title="Billing"
        description="Your plan, credits and subscription."
        actions={configured ? <RefreshBillingButton /> : null}
      />

      {!available ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>We couldn&apos;t load your subscription</AlertTitle>
          <AlertDescription>
            Plan changes are unavailable until it loads. Please refresh the page in a moment.
          </AlertDescription>
        </Alert>
      ) : null}

      {paymentProblem ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>There&apos;s a problem with your payment</AlertTitle>
          <AlertDescription>
            <p>{subscription ? describeSubscription(subscription) : null} Your credits stay available.</p>
            {configured ? (
              <BillingActionButton
                action={openBillingPortal}
                fields={{}}
                variant="outline"
                className="mt-3 w-fit"
              >
                Update payment method
              </BillingActionButton>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {unknownPlan ? (
        <Alert>
          <Info />
          <AlertTitle>We couldn&apos;t match your subscription to a plan</AlertTitle>
          <AlertDescription>
            Your subscription is still active and billed as usual, but its price isn&apos;t one of the
            current plans. Please contact support so we can fix it.
          </AlertDescription>
        </Alert>
      ) : null}

      {!configured && !blocking ? (
        <Alert>
          <Info />
          <AlertTitle>Paid plans aren&apos;t available yet</AlertTitle>
          <AlertDescription>
            Billing hasn&apos;t been set up for this environment. Every account can keep using the Free
            plan; nothing will be charged.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard
          label="Current plan"
          value={
            !available ? (
              "Unavailable"
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                {unknownPlan ? "Unrecognized plan" : currentPlan.name}
                {unknownPlan ? null : (
                  <span className="text-sm font-normal text-muted-foreground">
                    {formatPlanPrice(currentPlan)}/month
                  </span>
                )}
                {subscription && blocking ? <SubscriptionStatusBadge status={subscription.status} /> : null}
              </span>
            )
          }
          icon={Sparkles}
          footer={
            !available || unknownPlan
              ? undefined
              : benefitsOnHold
                ? subscription?.status === "paused"
                  ? "Plan credits resume when the subscription resumes."
                  : "Plan credits resume once the payment is resolved."
                : `Plan allowance: ${formatPlanAllowance(currentPlan.id)}.`
          }
        />
        <StatCard
          label="Credits"
          value={
            credits.status === "ready" ? (
              <>
                {formatCredits(credits.balance)}{" "}
                <span className="text-sm font-normal text-muted-foreground">available</span>
              </>
            ) : (
              "Unavailable"
            )
          }
          icon={Coins}
          footer={
            <Link href="/dashboard/credits" className="font-medium text-foreground underline-offset-4 hover:underline">
              View credit history →
            </Link>
          }
        />
      </div>

      {subscription && (blocking || subscription.planKey) ? (
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle>
              <h2 className="flex flex-wrap items-center gap-2">
                {subscription.planKey ? `${getPlan(subscription.planKey).name} subscription` : "Your subscription"}
                <SubscriptionStatusBadge status={subscription.status} />
              </h2>
            </CardTitle>
            <CardDescription className="flex items-center gap-1.5">
              <CalendarClock className="size-4" aria-hidden="true" />
              {describeSubscription(subscription)}
            </CardDescription>
          </CardHeader>
          {canceling && subscribedPlanKey ? (
            <CardContent>
              <p className="text-sm text-muted-foreground">
                You keep {getPlan(subscribedPlanKey).name} and your credits until then, then move to Free.
              </p>
            </CardContent>
          ) : null}
          {scheduledPlanKey && subscribedPlanKey ? (
            <CardContent>
              <p className="text-sm text-muted-foreground">
                You keep {getPlan(subscribedPlanKey).name} and all your credits until then.
              </p>
            </CardContent>
          ) : null}
          {blocking && configured && available ? (
            <CardContent className="flex flex-col gap-2 sm:flex-row">
              <BillingActionButton action={openBillingPortal} fields={{}} variant="outline">
                Manage billing
              </BillingActionButton>
              {scheduledPlanKey && subscribedPlanKey && canChange ? (
                <BillingActionButton
                  action={cancelScheduledChange}
                  fields={{}}
                  variant="outline"
                  pendingLabel="Saving…"
                >
                  Keep {getPlan(subscribedPlanKey).name}
                </BillingActionButton>
              ) : null}
              {canceling && CHANGEABLE_STATUSES.includes(subscription.status) ? (
                <BillingActionButton
                  action={resumeSubscription}
                  fields={{}}
                  variant="outline"
                  pendingLabel="Saving…"
                >
                  Keep subscription
                </BillingActionButton>
              ) : null}
              {!paymentProblem && !canceling ? (
                <div>
                  <ConfirmBillingAction
                    action={cancelSubscription}
                    triggerLabel="Cancel subscription"
                    triggerVariant="ghost"
                    title="Cancel your subscription?"
                    description={`You keep ${
                      subscribedPlanKey ? getPlan(subscribedPlanKey).name : "your plan"
                    } and all your credits until ${periodEnd ?? "the end of this billing period"}, then move to the Free plan. You won't be charged again.${
                      scheduledPlanName ? ` Your scheduled change to ${scheduledPlanName} will be removed.` : ""
                    }`}
                    confirmLabel="Cancel subscription"
                    pendingLabel="Canceling…"
                    dismissLabel="Go back"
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
            Plans
          </h2>
          <p className="text-sm text-muted-foreground">
            Upgrades start right away: you pay the prorated difference and get the extra credits for the rest of the
            period. Downgrades and cancellations take effect at the end of the billing period, and credits you
            already have are never removed.
          </p>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => {
            const action = planAction(plan.id);
            return (
              <PlanCard
                key={plan.id}
                plan={plan}
                badge={action.kind === "current" ? "Current plan" : undefined}
                footer={
                  <PlanActionButton
                    planId={plan.id}
                    action={action}
                    currentPlanName={subscribedPlanKey ? getPlan(subscribedPlanKey).name : currentPlan.name}
                    periodEnd={periodEnd}
                    scheduledPlanName={scheduledPlanName}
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
}: {
  planId: PlanId;
  action: PlanActionKind;
  currentPlanName: string;
  periodEnd: string | null;
  scheduledPlanName: string | null;
}) {
  const plan = getPlan(planId);

  switch (action.kind) {
    case "current":
      return (
        <Button variant="outline" className="w-full" disabled>
          Current plan
        </Button>
      );
    case "scheduled":
      return (
        <Button variant="outline" className="w-full" disabled>
          Starts {periodEnd ?? "next period"}
        </Button>
      );
    case "unavailable":
      return (
        <Button variant="secondary" className="w-full" disabled>
          Unavailable
        </Button>
      );
    case "checkout":
      return (
        <BillingActionButton action={startCheckout} fields={{ plan: planId }}>
          Upgrade to {plan.name}
        </BillingActionButton>
      );
    case "change":
      return (
        <PlanChangeDialog
          planId={planId}
          planName={plan.name}
          priceLabel={`${formatPlanPrice(plan)}/month`}
          creditsLabel={`${formatCredits(PLAN_CREDIT_ALLOWANCES[planId].credits)} credits each month`}
          currentPlanName={currentPlanName}
          periodEnd={periodEnd}
          direction={action.direction}
          replacesScheduledPlanName={scheduledPlanName}
        />
      );
    case "none":
      return null;
  }
}
