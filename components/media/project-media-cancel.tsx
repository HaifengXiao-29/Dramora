"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { toast } from "sonner";

import { cancelHint, joined } from "@/components/media/labels";
import { Button } from "@/components/ui/button";
import { EN_APP } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { cancelMediaJobAction, type MediaActionResult } from "@/lib/media/actions";

/**
 * Cancel for the project Media tab's read-only mode (M11 P1.4): offered only
 * for a job that is queued and was never sent to the provider, through the
 * existing cancelMediaJobAction (the media service checks again and refunds;
 * anything else is NOT_CANCELLABLE). The action revalidates the dashboard,
 * so the page then shows the job as cancelled with its refund. The button
 * goes away with the queued job, so keyboard focus moves to its item's
 * heading (`focusId`, present before and after) instead of dropping to the
 * page. `label` is the screen-reader suffix after "Cancel generation", in
 * the page's language (the overview builds it).
 */

// In English (kept for older imports; the component shows the page's language).
export const CANCELLED_TOAST = EN_APP.m.media.project.cancelled;
export const CANCEL_CONNECTION_ERROR = EN_APP.m.media.shared.connectionError;

export function ProjectMediaCancel({ jobId, label, focusId }: { jobId: string; label: string; focusId: string }) {
  const i18n = useAppI18n();
  const m = i18n.m.media;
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
        toast.error(m.shared.connectionError);
        router.refresh();
        focusItem();
        return;
      }
      if (result.status === "ok") {
        toast.success(m.project.cancelled);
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
        {pending ? m.shared.cancelling : m.shared.cancelGeneration}
        <span className="sr-only">{joined("", label, i18n)}</span>
      </Button>
      <p id={hintId} className="text-xs text-muted-foreground">
        {cancelHint(i18n)}
      </p>
    </div>
  );
}
