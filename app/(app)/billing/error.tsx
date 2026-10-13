"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Error boundary for the checkout return pages (inside the app shell). Shows
 * friendly copy and the error reference (digest) only — never the message or
 * stack trace; the details are in the server log line with the same digest
 * (instrumentation.ts). Payment state lives on the Billing page, which the
 * Stripe webhooks keep up to date, so that's where the user goes next.
 */
export default function BillingReturnError({ error }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <EmptyState
      headingLevel="h1"
      icon={CircleAlert}
      title="We couldn't load this page"
      description="If you just finished checkout, there's no need to pay again: your subscription shows on the Billing page as soon as Stripe confirms the payment."
      action={
        <div className="flex flex-col items-center gap-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button asChild>
              <Link href="/dashboard/billing">Go to billing</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/dashboard">Back to dashboard</Link>
            </Button>
          </div>
          {error.digest ? (
            <p className="text-xs text-muted-foreground">
              Reference: <span className="font-mono">{error.digest}</span>
            </p>
          ) : null}
        </div>
      }
    />
  );
}
