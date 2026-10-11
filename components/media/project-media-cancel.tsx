"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { toast } from "sonner";

import { CANCEL_HINT } from "@/components/media/labels";
import { Button } from "@/components/ui/button";
import { cancelMediaJobAction, type MediaActionResult } from "@/lib/media/actions";

/**
 * Cancel for the project Media tab's read-only mode (M11 P1.4): offered only
 * for a job that is queued and was never sent to the provider, through the
 * existing cancelMediaJobAction (the media service checks again and refunds;
 * anything else is NOT_CANCELLABLE). The action revalidates the dashboard,
 * so the page then shows the job as cancelled with its refund. The button
 * goes away with the queued job, so keyboard focus moves to its item's
 * heading (`focusId`, present before and after) instead of dropping to the
 * page.
 */

export const CANCELLED_TOAST = "Generation cancelled.";
export const CANCEL_CONNECTION_ERROR = "We couldn't confirm that change — the connection may have dropped. Please try again.";

export function ProjectMediaCancel({ jobId, label, focusId }: { jobId: string; label: string; focusId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const hintId = `cancel-hint-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  const focusItem = () => {
    if (typeof document === "undefined") return;
    document.getElementById(focusId)?.focus();
  };

  function cancel() {
    if (pending) return;
    startTransition(async () => {
      let result: MediaActionResult;
      try {
        result = await cancelMediaJobAction({ jobId });
      } catch {
        toast.error(CANCEL_CONNECTION_ERROR);
        router.refresh();
        focusItem();
        return;
      }
      if (result.status === "ok") {
        toast.success(CANCELLED_TOAST);
      } else {
        // e.g. a worker sent it meanwhile: show what it is doing now.
        toast.error(result.message);
        router.refresh();
      }
      focusItem();
    });
  }

  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="outline"
        className="h-11 px-4 lg:h-8 lg:px-2.5"
        disabled={pending}
        aria-disabled={pending}
        aria-describedby={hintId}
        onClick={cancel}
      >
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
        {pending ? "Cancelling…" : "Cancel generation"}
        <span className="sr-only"> {label}</span>
      </Button>
      <p id={hintId} className="text-xs text-muted-foreground">
        {CANCEL_HINT}
      </p>
    </div>
  );
}
