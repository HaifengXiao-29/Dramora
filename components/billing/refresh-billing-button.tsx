"use client";

import { Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { refreshBillingStatus } from "@/lib/billing/actions";
import { useAppI18n } from "@/lib/i18n/app-client";

/** Re-syncs this user's subscription from Stripe (rate-limited on the server). */
export function RefreshBillingButton() {
  const m = useAppI18n().m.billing.refresh;
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function refresh() {
    startTransition(async () => {
      try {
        const result = await refreshBillingStatus();
        if (result.status === "error") toast.error(result.message);
        else toast.success(result.message ?? m.done);
        router.refresh();
      } catch {
        toast.error(m.failed);
      }
    });
  }

  return (
    <Button variant="ghost" size="sm" onClick={refresh} disabled={pending} aria-disabled={pending}>
      {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
      {pending ? m.pending : m.label}
    </Button>
  );
}
