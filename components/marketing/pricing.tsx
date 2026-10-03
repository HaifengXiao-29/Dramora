import Link from "next/link";

import { PlanCard } from "@/components/billing/plan-card";
import { Container } from "@/components/layout/container";
import { Button } from "@/components/ui/button";
import { PLANS } from "@/lib/config/plans";

export function Pricing() {
  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="scroll-mt-16 border-b bg-muted/30">
      <Container className="py-16 sm:py-20">
        <div className="max-w-2xl space-y-2">
          <h2 id="pricing-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Simple, credit-based pricing
          </h2>
          <p className="text-muted-foreground">
            Start free. Paid plans with monthly credits for AI analysis and generation are launching
            soon — nothing is charged today.
          </p>
        </div>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((plan) => (
            <PlanCard
              key={plan.id}
              plan={plan}
              badge={plan.monthlyPriceUsd === 0 ? "Available" : "Coming soon"}
              footer={
                plan.monthlyPriceUsd === 0 ? (
                  <Button asChild className="w-full">
                    <Link href="/signup">Start for free</Link>
                  </Button>
                ) : (
                  <Button variant="secondary" className="w-full" disabled>
                    Coming soon
                  </Button>
                )
              }
            />
          ))}
        </ul>
      </Container>
    </section>
  );
}
