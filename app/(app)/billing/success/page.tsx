import { CircleAlert, CircleCheck, Clock, Loader2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { SyncPoller } from "@/components/billing/sync-poller";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getBillingService } from "@/lib/billing/service";
import { ENTITLED_STATUSES } from "@/lib/billing/types";
import { getPlan } from "@/lib/config/plans";
import { getBillingState } from "@/lib/db/billing";
import { logger } from "@/lib/logger";

export const metadata: Metadata = {
  title: "Checkout complete",
};

/**
 * Stripe Checkout return page. It does NOT treat the redirect as proof of
 * payment and never grants credits: it only asks the billing service to sync
 * this user's own checkout session (state only, rate-limited, skipped once
 * synchronized), then shows the synchronized state. Credits arrive via the
 * invoice.paid webhook.
 */
export default async function CheckoutSuccessPage(props: PageProps<"/billing/success">) {
  const { user } = await requireUser();
  const { session_id: sessionParam } = await props.searchParams;
  const sessionId = typeof sessionParam === "string" ? sessionParam : null;

  let sessionStatus: string | null = null;
  if (sessionId) {
    try {
      sessionStatus = await getBillingService().syncCheckoutSession({ id: user.id, email: user.email }, sessionId);
    } catch (error) {
      // Non-fatal: the webhook remains the source of truth.
      logger.warn("billing.success_sync_failed", { userId: user.id, error });
    }
  }

  const { subscription } = await getBillingState();
  const readyPlan =
    subscription && ENTITLED_STATUSES.includes(subscription.status) && subscription.planKey
      ? getPlan(subscription.planKey)
      : null;

  if (readyPlan) {
    return (
      <ResultCard
        icon={<CircleCheck className="size-5" aria-hidden="true" />}
        title={`You're on the ${readyPlan.name} plan`}
        description="Your subscription is active. Your monthly credits are added as soon as the payment is confirmed."
      />
    );
  }

  if (sessionStatus === "open" || sessionStatus === "expired") {
    return (
      <ResultCard
        tone="muted"
        icon={<CircleAlert className="size-5" aria-hidden="true" />}
        title={sessionStatus === "open" ? "Checkout isn't finished" : "This checkout expired"}
        description="No subscription was started and you haven't been charged. You can choose a plan again from Billing."
      />
    );
  }

  return (
    <SyncPoller
      pending={
        <ResultCard
          icon={<Loader2 className="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          title="Confirming your subscription"
          description="We're waiting for Stripe to confirm your payment. This usually takes a few seconds."
        />
      }
      exhausted={
        <ResultCard
          tone="muted"
          icon={<Clock className="size-5" aria-hidden="true" />}
          title="This is taking longer than usual"
          description="Your subscription will appear on the Billing page as soon as Stripe confirms the payment. You won't be charged twice."
        />
      }
    />
  );
}

function ResultCard({
  icon,
  title,
  description,
  tone = "success",
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  tone?: "success" | "muted";
}) {
  return (
    <div className="mx-auto max-w-xl py-6">
      <Card className="shadow-xs">
        <CardHeader>
          <div
            className={
              tone === "success"
                ? "mb-2 flex size-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-700"
                : "mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"
            }
          >
            {icon}
          </div>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          </CardTitle>
          <CardDescription aria-live="polite">{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 sm:flex-row">
          <Button asChild>
            <Link href="/dashboard/billing">Go to billing</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/credits">View credits</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
