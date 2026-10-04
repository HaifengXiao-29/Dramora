"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getAuthContext } from "@/lib/auth/session";
import { BILLING_ERROR_MESSAGES, isBillingError } from "@/lib/billing/errors";
import { getBillingService } from "@/lib/billing/service";
import { getPlan } from "@/lib/config/plans";
import { formatDate } from "@/lib/format";
import { getFormString } from "@/lib/forms";
import { logger } from "@/lib/logger";

/**
 * Billing server actions. The browser sends at most a plan key; the user is
 * always the verified session user, and prices, customers and amounts are
 * decided on the server.
 */

export type BillingActionState = { status: "idle" | "error" | "success"; message?: string };

async function currentUser() {
  const context = await getAuthContext();
  return context ? { id: context.user.id, email: context.user.email } : null;
}

function errorState(error: unknown, event: string, userId: string): BillingActionState {
  if (isBillingError(error)) return { status: "error", message: error.message };
  logger.error(event, { userId, error });
  return { status: "error", message: BILLING_ERROR_MESSAGES.BILLING_OPERATION_FAILED };
}

/** Starts Stripe Checkout for a paid plan, then redirects to Stripe. */
export async function startCheckout(
  _prev: BillingActionState,
  formData: FormData,
): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  let url: string;
  try {
    url = await getBillingService().createCheckoutSession(user, getFormString(formData, "plan"));
  } catch (error) {
    return errorState(error, "billing.checkout_action_failed", user.id);
  }
  redirect(url);
}

/** Opens the Stripe Billing Portal (payment methods, billing details, invoices). */
export async function openBillingPortal(): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  let url: string;
  try {
    url = await getBillingService().createBillingPortalSession(user);
  } catch (error) {
    return errorState(error, "billing.portal_action_failed", user.id);
  }
  redirect(url);
}

/**
 * Changes the subscription to another paid plan: an upgrade applies now, a
 * downgrade at the end of the period. If the upgrade's prorated invoice
 * needs payment or authentication, redirects to Stripe's hosted invoice page.
 */
export async function changePlan(_prev: BillingActionState, formData: FormData): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  let paymentUrl: string | null = null;
  let message: string;
  try {
    const result = await getBillingService().changePlan(user, getFormString(formData, "plan"));
    revalidatePath("/dashboard", "layout");
    if (result.kind === "upgraded") {
      message = `You're now on ${result.plan.name}. Extra credits for this period arrive once the payment is confirmed.`;
    } else if (result.kind === "scheduled") {
      message = result.effectiveAt
        ? `Your plan will change to ${result.plan.name} on ${formatDate(result.effectiveAt.toISOString())}.`
        : `Your plan will change to ${result.plan.name} at the end of this billing period.`;
    } else {
      paymentUrl = result.invoiceUrl;
      message = `Complete the payment to finish upgrading to ${result.plan.name}.`;
    }
    if (result.replacedScheduledPlan && result.kind !== "scheduled") {
      message += ` Your scheduled change to ${getPlan(result.replacedScheduledPlan).name} was removed.`;
    }
  } catch (error) {
    return errorState(error, "billing.plan_change_action_failed", user.id);
  }
  if (paymentUrl) redirect(paymentUrl);
  return { status: "success", message };
}

/** Keeps the current plan by dropping a scheduled downgrade. */
export async function cancelScheduledChange(): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  try {
    await getBillingService().cancelScheduledChange(user);
    revalidatePath("/dashboard", "layout");
    return { status: "success", message: "Scheduled change canceled. Your plan stays the same." };
  } catch (error) {
    return errorState(error, "billing.cancel_scheduled_change_failed", user.id);
  }
}

/** Re-syncs the user's subscription from Stripe (rate-limited; idempotent). */
export async function refreshBillingStatus(): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  try {
    const result = await getBillingService().refreshFromStripe(user);
    revalidatePath("/dashboard", "layout");
    if (result === "too_soon") return { status: "success", message: "Billing status is up to date." };
    if (result === "no_account") return { status: "success", message: "No billing account yet." };
    return { status: "success", message: "Billing status refreshed." };
  } catch (error) {
    return errorState(error, "billing.refresh_action_failed", user.id);
  }
}

/** Cancels the subscription at the end of the period (after the user confirmed). */
export async function cancelSubscription(): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  try {
    const { endsAt } = await getBillingService().cancelSubscription(user);
    revalidatePath("/dashboard", "layout");
    return {
      status: "success",
      message: endsAt
        ? `Your subscription will cancel on ${formatDate(endsAt.toISOString())}.`
        : "Your subscription will cancel at the end of this billing period.",
    };
  } catch (error) {
    return errorState(error, "billing.cancel_action_failed", user.id);
  }
}

/** Keeps a subscription that was set to cancel at the end of the period. */
export async function resumeSubscription(): Promise<BillingActionState> {
  const user = await currentUser();
  if (!user) return { status: "error", message: BILLING_ERROR_MESSAGES.UNAUTHORIZED };

  try {
    await getBillingService().resumeSubscription(user);
    revalidatePath("/dashboard", "layout");
    return { status: "success", message: "Your subscription will continue." };
  } catch (error) {
    return errorState(error, "billing.resume_action_failed", user.id);
  }
}
