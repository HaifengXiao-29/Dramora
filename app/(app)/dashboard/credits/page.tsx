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
import { formatCredits, formatPlanAllowance } from "@/lib/config/credits";
import { getPlan } from "@/lib/config/plans";
import { getBillingState } from "@/lib/db/billing";
import { CREDIT_ERROR_MESSAGES } from "@/lib/credits/errors";
import { getCreditSummary, listCreditTransactions } from "@/lib/db/credits";
import { logger } from "@/lib/logger";

export const metadata: Metadata = {
  title: "Credits",
};

async function loadFirstPage() {
  try {
    return await listCreditTransactions();
  } catch (error) {
    logger.error("credits.history_page_failed", { error });
    return null;
  }
}

export default async function CreditsPage() {
  await requireUser();
  // Summary first: it initializes credits for brand-new users, so the history
  // below already includes the welcome grant.
  const summary = await getCreditSummary();
  const [firstPage, { effectivePlanId, available, unknownPlan }] = await Promise.all([
    loadFirstPage(),
    getBillingState(),
  ]);
  const planAvailable = available && !unknownPlan;
  const plan = getPlan(effectivePlanId);

  return (
    <div className="space-y-8">
      <PageHeader title="Credits" description="Your balance and every change to it." />

      {summary.status === "unavailable" ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>Credits unavailable</AlertTitle>
          <AlertDescription>{CREDIT_ERROR_MESSAGES.CREDITS_UNAVAILABLE}</AlertDescription>
        </Alert>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <StatCard
            label="Current balance"
            value={
              <>
                {formatCredits(summary.balance)}{" "}
                <span className="text-sm font-normal text-muted-foreground">available</span>
              </>
            }
            icon={Coins}
            footer={`${creditCostsSentence()} Failed runs are refunded automatically.`}
          />
          <StatCard
            label="Total received"
            value={formatCredits(summary.lifetimeCredits)}
            icon={Gift}
            footer={
              <>
                {planAvailable ? <>{plan.name} plan: {formatPlanAllowance(effectivePlanId)}. </> : null}
                <Link href="/dashboard/billing" className="font-medium text-foreground underline-offset-4 hover:underline">
                  View plans
                </Link>
              </>
            }
          />
        </div>
      )}

      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2>History</h2>
          </CardTitle>
          <CardDescription>Every credit added or used, newest first.</CardDescription>
        </CardHeader>
        <CardContent>
          {firstPage ? (
            <CreditHistory initialPage={firstPage} />
          ) : (
            <p className="text-sm text-muted-foreground" role="alert">
              We couldn&apos;t load your credit history. Please refresh to try again.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
