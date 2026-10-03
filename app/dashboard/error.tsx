"use client";

import { CircleAlert } from "lucide-react";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { ERROR_MESSAGES } from "@/lib/errors";

/**
 * Error boundary for dashboard pages. Shows a generic message only — the
 * underlying error is logged on the server and never displayed to users.
 */
export default function DashboardError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <EmptyState
      icon={CircleAlert}
      title={ERROR_MESSAGES.DATABASE}
      description="We couldn't load this page. If the problem continues, please sign out and back in."
      action={<Button onClick={() => retry()}>Try again</Button>}
    />
  );
}
