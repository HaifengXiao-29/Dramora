import { Coins, Info, Sparkles } from "lucide-react";
import type { Metadata } from "next";

import { PlanCard } from "@/components/billing/plan-card";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { CURRENT_PLAN_ID, PLANS } from "@/lib/config/plans";

export const metadata: Metadata = {
  title: "Billing",
};

export default async function BillingPage() {
  await requireUser();
  const currentPlan = PLANS.find((plan) => plan.id === CURRENT_PLAN_ID);

  return (
    <div className="space-y-8">
      <PageHeader title="Billing" description="Your plan, usage and subscription." />

      <Alert>
        <Info />
        <AlertTitle>Billing is coming soon</AlertTitle>
        <AlertDescription>
          Paid plans and credits are not available yet. Every account is on the Free plan, and
          nothing will be charged.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard
          label="Current plan"
          value={currentPlan?.name ?? "Free"}
          icon={Sparkles}
          footer="You're on the Free plan during early access."
        />
        <StatCard
          label="Usage"
          value="Credits coming soon"
          icon={Coins}
          footer="Credits will be used for AI analysis and generation."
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
