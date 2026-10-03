import { Coins, Info, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PlanCard } from "@/components/billing/plan-card";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { formatCredits, formatPlanAllowance } from "@/lib/config/credits";
import { CURRENT_PLAN_ID, PLANS } from "@/lib/config/plans";
import { getCreditSummary } from "@/lib/db/credits";

export const metadata: Metadata = {
  title: "Billing",
};

export default async function BillingPage() {
  await requireUser();
  const credits = await getCreditSummary();
  const currentPlan = PLANS.find((plan) => plan.id === CURRENT_PLAN_ID);

  return (
    <div className="space-y-8">
      <PageHeader title="Billing" description="Your plan, credits and subscription." />

      <Alert>
        <Info />
        <AlertTitle>Paid plans are coming soon</AlertTitle>
        <AlertDescription>
          Subscriptions and credit purchases are not available yet. Every account is on the Free
          plan, and nothing will be charged.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard
          label="Current balance"
          value={
            credits.status === "ready" ? (
              <>
                {formatCredits(credits.balance)}{" "}
                <span className="text-sm font-normal text-muted-foreground">credits</span>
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
        <StatCard
          label="Current plan"
          value={currentPlan?.name ?? "Free"}
          icon={Sparkles}
          footer={`Plan allowance: ${formatPlanAllowance(CURRENT_PLAN_ID)}.`}
        />
      </div>

      <section aria-labelledby="plans-heading" className="space-y-4">
        <h2 id="plans-heading" className="text-base font-semibold">
          Plans
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => {
            const isCurrent = plan.id === CURRENT_PLAN_ID;
            return (
              <PlanCard
                key={plan.id}
                plan={plan}
                badge={isCurrent ? "Current plan" : "Coming soon"}
                footer={
                  <Button variant={isCurrent ? "outline" : "secondary"} className="w-full" disabled>
                    {isCurrent ? "Current plan" : "Coming soon"}
                  </Button>
                }
              />
            );
          })}
        </ul>
      </section>
    </div>
  );
}
