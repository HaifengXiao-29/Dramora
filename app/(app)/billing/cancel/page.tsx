import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.billing.checkout.canceledTitle };
}

export default async function CheckoutCancelPage() {
  await requireUser();
  const m = getAppI18n(await getRequestLocale()).m.billing.checkout;

  return (
    <div className="mx-auto max-w-xl py-6">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">{m.canceledTitle}</h1>
          </CardTitle>
          <CardDescription>{m.notCharged}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link href="/dashboard/billing">{m.backToBilling}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
