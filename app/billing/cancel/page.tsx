import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = {
  title: "Checkout canceled",
};

export default async function CheckoutCancelPage() {
  await requireUser();

  return (
    <div className="mx-auto max-w-xl py-6">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">Checkout canceled</h1>
          </CardTitle>
          <CardDescription>No subscription was started and you haven&apos;t been charged.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link href="/dashboard/billing">Back to billing</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
