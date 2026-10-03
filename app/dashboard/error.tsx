"use client";

import { CircleAlert } from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { ERROR_MESSAGES } from "@/lib/errors";

/**
 * Error boundary for dashboard pages. Shows a generic message and the error
 * reference (digest) only — the underlying error is logged on the server
 * under the same digest (instrumentation.ts) and never displayed to users.
 */
export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <EmptyState
      headingLevel="h1"
      icon={CircleAlert}
      title={ERROR_MESSAGES.DATABASE}
      description="We couldn't load this page. If the problem continues, please sign out and back in."
      action={
        <div className="flex flex-col items-center gap-4">
          <Button onClick={() => retry()}>Try again</Button>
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
