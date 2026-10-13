import { LoadingStatus } from "@/components/dashboard/loading-status";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Checkout return pages: the success page asks Stripe about the checkout
 * session before it renders, so show the shape of its result card right away
 * (inside the app shell from the layout) instead of a blank wait.
 */
export default function BillingReturnLoading() {
  return (
    <div className="mx-auto max-w-xl py-6" aria-busy="true" aria-live="polite">
      <LoadingStatus />
      <Card className="shadow-xs">
        <CardHeader>
          <Skeleton className="mb-2 size-10 rounded-full" />
          <Skeleton className="h-7 w-64 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </CardHeader>
        <CardContent className="flex flex-col gap-2 sm:flex-row">
          <Skeleton className="h-8 w-full sm:w-28" />
          <Skeleton className="h-8 w-full sm:w-28" />
        </CardContent>
      </Card>
    </div>
  );
}
