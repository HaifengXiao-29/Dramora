import { Coins, Gift, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { CreditHistory } from "@/components/credits/credit-history";
import { creditCostsSentence } from "@/components/dashboard/credit-costs";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { planAllowance, planName } from "@/lib/billing/display";
import { getBillingState } from "@/lib/db/billing";
import { CREDIT_ERROR_MESSAGES } from "@/lib/credits/errors";
import { getCreditSummary, listCreditTransactions } from "@/lib/db/credits";
import { formatNumber, t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { rich } from "@/lib/i18n/rich";
import { logger } from "@/lib/logger";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.credits.page.title };
}

async function loadFirstPage() {
  try {
    return await listCreditTransactions();
  } catch (error) {
    logger.error("credits.history_page_failed", { error });
    return null;
  }
}

const LINK = "font-medium text-foreground underline-offset-4 hover:underline";

export default async function CreditsPage() {
  await requireUser();
  const locale = await getRequestLocale();
  const i18n = getAppI18n(locale);
  const m = i18n.m.credits.page;
  // Summary first: it initializes credits for brand-new users, so the history
  // below already includes the welcome grant.
  const summary = await getCreditSummary();
  const [firstPage, { effectivePlanId, available, unknownPlan }] = await Promise.all([
    loadFirstPage(),
    getBillingState(),
  ]);
  const planAvailable = available && !unknownPlan;
  const viewPlans = (text: string) => (
    <Link href="/dashboard/billing" className={LINK}>
      {text}
    </Link>
  );

  return (
    <div className="space-y-8">
      <PageHeader title={m.title} description={m.description} />

      {summary.status === "unavailable" ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{m.unavailableTitle}</AlertTitle>
          {/* The server's message (lib/credits/errors.ts) — translated with the other server messages. */}
          <AlertDescription>{CREDIT_ERROR_MESSAGES.CREDITS_UNAVAILABLE}</AlertDescription>
        </Alert>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <StatCard
            label={m.balance}
            value={
              <>
                {formatNumber(summary.balance, locale)}{" "}
                <span className="text-sm font-normal text-muted-foreground">{m.available}</span>
              </>
            }
            icon={Coins}
            footer={t(m.balanceFooter, { costs: creditCostsSentence(i18n) })}
          />
          <StatCard
            label={m.received}
            value={formatNumber(summary.lifetimeCredits, locale)}
            icon={Gift}
            footer={
              planAvailable
                ? rich(
                    m.planAllowance,
                    { link: viewPlans },
                    { plan: planName(effectivePlanId, i18n), allowance: planAllowance(effectivePlanId, i18n) },
                  )
                : viewPlans(m.viewPlans)
            }
          />
        </div>
      )}

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>{m.historyTitle}</h2>
          </CardTitle>
          <CardDescription>{m.historyDescription}</CardDescription>
        </CardHeader>
        <CardContent>
          {firstPage ? (
            <CreditHistory initialPage={firstPage} />
          ) : (
            <p className="text-sm text-muted-foreground" role="alert">
              {m.historyFailed}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
