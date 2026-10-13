import { CircleAlert, CircleCheck, Clock, Loader2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { SyncPoller } from "@/components/billing/sync-poller";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { planName } from "@/lib/billing/display";
import { getBillingService } from "@/lib/billing/service";
import { ENTITLED_STATUSES } from "@/lib/billing/types";
import { getBillingState } from "@/lib/db/billing";
import type { AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { logger } from "@/lib/logger";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.billing.checkout.successTitle };
}

/**
 * Stripe Checkout return page. It does NOT treat the redirect as proof of
 * payment and never grants credits: it only asks the billing service to sync
 * this user's own checkout session (state only, rate-limited, skipped once
 * synchronized), then shows the synchronized state. Credits arrive via the
 * invoice.paid webhook.
 */
export default async function CheckoutSuccessPage(props: PageProps<"/billing/success">) {
  const { user } = await requireUser();
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.billing.checkout;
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
    subscription && ENTITLED_STATUSES.includes(subscription.status) && subscription.planKey ? subscription.planKey : null;

  if (readyPlan) {
    return (
      <ResultCard
        icon={<CircleCheck className="size-5" aria-hidden="true" />}
        title={t(m.readyTitle, { plan: planName(readyPlan, i18n) })}
        description={m.readyBody}
        i18n={i18n}
      />
    );
  }

  if (sessionStatus === "open" || sessionStatus === "expired") {
    return (
      <ResultCard
        tone="muted"
        icon={<CircleAlert className="size-5" aria-hidden="true" />}
        title={sessionStatus === "open" ? m.openTitle : m.expiredTitle}
        description={m.notChargedChooseAgain}
        i18n={i18n}
      />
    );
  }

  return (
    <SyncPoller
      pending={
        <ResultCard
          icon={<Loader2 className="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          title={m.pendingTitle}
          description={m.pendingBody}
          i18n={i18n}
        />
      }
      exhausted={
        <ResultCard
          tone="muted"
          icon={<Clock className="size-5" aria-hidden="true" />}
          title={m.slowTitle}
          description={m.slowBody}
          i18n={i18n}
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
  i18n,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  tone?: "success" | "muted";
  i18n: AppI18n;
}) {
  const m = i18n.m.billing.checkout;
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
            <Link href="/dashboard/billing">{m.goToBilling}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/credits">{m.viewCredits}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
