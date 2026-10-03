import type { Metadata } from "next";

import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = {
  title: "Billing",
};

export default async function BillingPage() {
  await requireUser();

  return (
    <div className="space-y-6">
      <PageHeader title="Billing" description="Your plan and credit balance." />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardDescription>Current plan</CardDescription>
            <CardTitle className="text-2xl font-semibold">Free</CardTitle>
            <CardAction>
              <Badge variant="secondary">Active</Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Every account is on the Free plan during early access.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Credit balance</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">0 credits</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Credits will be used for AI analysis and generation.
            </p>
          </CardContent>
        </Card>
      </div>

      <ComingSoon
        title="Plans & subscriptions"
        description="Paid plans with monthly credit allowances."
        plannedItems={[
          "Creator, Pro and Studio plans",
          "Secure checkout and invoices",
          "Credit history for every charge and refund",
        ]}
      />
    </div>
  );
}
