import type { SubscriptionStatus } from "@/lib/billing/types";

/**
 * English copy: `app.billing` — the Billing page, checkout return pages and billing components (review item R-14, phase 2).
 * Plan names, descriptions, prices and the plan-change policy come from the shared `plans` namespace.
 */
export const billing = {
  /** Two sentences side by side (English puts a space between them). */
  sentences: "{first} {second}",
  /** A subscription's status (equals SUBSCRIPTION_STATUS_LABELS, lib/billing/types.ts). */
  statuses: {
    trialing: "Trial",
    active: "Active",
    past_due: "Past due",
    canceled: "Canceled",
    unpaid: "Unpaid",
    incomplete: "Payment incomplete",
    incomplete_expired: "Expired",
    paused: "Paused",
  } satisfies Record<SubscriptionStatus, string>,
  /** describeSubscription (lib/billing/display.ts): what happens next. {date}: a date; {plan}: a plan's name. */
  describe: {
    endedOn: "Ended on {date}",
    ended: "Ended",
    firstPaymentPending: "The first payment hasn't completed yet.",
    paymentFailed: "A payment failed. Update your payment method to keep your plan.",
    paused: "Paused — add a payment method to resume.",
    cancelsOn: "Your subscription will cancel on {date}.",
    changesOn: "Changes to {plan} on {date}",
    renewsOn: "Renews on {date}",
    active: "Active",
  },
  /** A plan's price per month on Billing, e.g. "$49/month" ({price}: the plans namespace's price). */
  pricePerMonth: "{price}/month",
  /** A paid plan's credits in a plan change, e.g. "1,000 credits each month". */
  creditsEachMonth: "{count} credits each month",
  /** app/(app)/dashboard/billing/page.tsx. {plan}: a plan's name; {free}: the Free plan's name. */
  page: {
    title: "Billing",
    description: "Your plan, credits and subscription.",
    loadFailedTitle: "We couldn't load your subscription",
    loadFailedBody: "Plan changes are unavailable until it loads. Please refresh the page in a moment.",
    paymentProblemTitle: "There's a problem with your payment",
    /** {status}: describeSubscription's sentence. */
    paymentProblemBody: "{status} Your credits stay available.",
    updatePaymentMethod: "Update payment method",
    unknownPlanTitle: "We couldn't match your subscription to a plan",
    unknownPlanBody:
      "Your subscription is still active and billed as usual, but its price isn't one of the current plans. Please contact support so we can fix it.",
    notConfiguredTitle: "Paid plans aren't available yet",
    notConfiguredBody:
      "Billing hasn't been set up for this environment. Every account can keep using the {free} plan; nothing will be charged.",
    currentPlan: "Current plan",
    unavailable: "Unavailable",
    unrecognizedPlan: "Unrecognized plan",
    creditsResumeOnResume: "Plan credits resume when the subscription resumes.",
    creditsResumeOnPayment: "Plan credits resume once the payment is resolved.",
    /** {allowance}: e.g. "3,000 credits / month". */
    allowance: "Plan allowance: {allowance}.",
    credits: "Credits",
    /** After the balance, e.g. "1,240 available". */
    available: "available",
    viewHistory: "View credit history",
    subscriptionTitle: "{plan} subscription",
    yourSubscription: "Your subscription",
    keepUntilCanceled: "You keep {plan} and your credits until then, then move to {free}.",
    keepUntilChange: "You keep {plan} and all your credits until then.",
    manageBilling: "Manage billing",
    keepPlan: "Keep {plan}",
    keepSubscription: "Keep subscription",
    saving: "Saving…",
    plansTitle: "Plans",
  },
  /** The cancel-subscription dialog on Billing. {plan}: a plan's name; {date}: the period's end; {free}: the Free plan's name. */
  cancel: {
    trigger: "Cancel subscription",
    title: "Cancel your subscription?",
    planUntilDate: "You keep {plan} and all your credits until {date}, then move to the {free} plan. You won't be charged again.",
    planUntilPeriodEnd:
      "You keep {plan} and all your credits until the end of this billing period, then move to the {free} plan. You won't be charged again.",
    untilDate: "You keep your plan and all your credits until {date}, then move to the {free} plan. You won't be charged again.",
    untilPeriodEnd:
      "You keep your plan and all your credits until the end of this billing period, then move to the {free} plan. You won't be charged again.",
    removesScheduledChange: "Your scheduled change to {plan} will be removed.",
    confirm: "Cancel subscription",
    pending: "Canceling…",
    dismiss: "Go back",
  },
  /** A plan card's button on Billing. {plan}: a plan's name; {date}: when it starts. */
  planAction: {
    current: "Current plan",
    startsOn: "Starts {date}",
    startsNextPeriod: "Starts next period",
    unavailable: "Unavailable",
    upgrade: "Upgrade to {plan}",
  },
  /** components/billing/plan-card.tsx. */
  planCard: {
    allowance: "Plan allowance",
    /** A plan's features (lib/config/plans.ts `features`, keyed in components/billing/plan-card.tsx). */
    features: {
      workspace: "Project workspace",
      welcomeCredits: "Welcome credits to try AI features",
      allFeatures: "All features",
      monthlyCredits: "Credits renew every month",
    },
  },
  /** components/billing/plan-change-dialog.tsx. {plan}: the new plan; {current}: the current plan; {price}: e.g. "$99/month"; {credits}: e.g. "7,500 credits each month"; {date}: the period's end. */
  planChange: {
    upgradeTrigger: "Upgrade to {plan}",
    switchTrigger: "Switch to {plan}",
    upgradeTitle: "Upgrade to {plan}?",
    switchTitle: "Switch to {plan}?",
    upgradeBody:
      "{plan} starts now. You'll be charged today for the rest of this billing period (prorated), then {price}. Extra credits for this period are added once the payment is confirmed.",
    switchBodyDate: "You keep {current} and all your credits until {date}. From then on you'll pay {price} and get {credits}.",
    switchBodyPeriodEnd:
      "You keep {current} and all your credits until the end of this billing period. From then on you'll pay {price} and get {credits}.",
    replacesScheduledChange: "This replaces your scheduled change to {plan}.",
    upgradeConfirm: "Upgrade and pay",
    switchConfirmDate: "Switch on {date}",
    switchConfirmRenewal: "Switch on renewal",
    upgradePending: "Upgrading…",
    switchPending: "Scheduling…",
  },
  /** components/billing/confirm-billing-action.tsx: the dialog's default dismiss button. */
  confirmDismiss: "Cancel",
  /** components/billing/billing-action-button.tsx: the default pending label (most actions redirect to Stripe). */
  redirecting: "Redirecting…",
  /** components/billing/refresh-billing-button.tsx. */
  refresh: {
    label: "Refresh status",
    pending: "Refreshing…",
    done: "Billing status refreshed.",
    failed: "Couldn't refresh billing status. Please try again.",
  },
  /** app/(app)/billing/success/page.tsx and cancel/page.tsx: the checkout return pages. */
  checkout: {
    successTitle: "Checkout complete",
    canceledTitle: "Checkout canceled",
    notCharged: "No subscription was started and you haven't been charged.",
    backToBilling: "Back to billing",
    readyTitle: "You're on the {plan} plan",
    readyBody: "Your subscription is active. Your monthly credits are added as soon as the payment is confirmed.",
    openTitle: "Checkout isn't finished",
    expiredTitle: "This checkout expired",
    notChargedChooseAgain: "No subscription was started and you haven't been charged. You can choose a plan again from Billing.",
    pendingTitle: "Confirming your subscription",
    pendingBody: "We're waiting for Stripe to confirm your payment. This usually takes a few seconds.",
    slowTitle: "This is taking longer than usual",
    slowBody: "Your subscription will appear on the Billing page as soon as Stripe confirms the payment. You won't be charged twice.",
    goToBilling: "Go to billing",
    viewCredits: "View credits",
  },
};
