"use client";

import { Clock, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";

/**
 * Rendered only while one of the shown characters has a reference image
 * queued or generating (the page decides from the jobs it read). There is no
 * real progress to report, so it says what is happening and re-renders the
 * page on a bounded schedule — often at first, then less often — and stops
 * when the page no longer renders it (the job finished) or after the last
 * attempt, then offers a manual check. It never writes anything.
 */

export const MEDIA_POLL = {
  fastIntervalMs: 5_000,
  fastAttempts: 36, // ~3 minutes
  slowIntervalMs: 15_000,
  maxAttempts: 52, // ~7 minutes in total
} as const;

export function MediaProcessing() {
  const router = useRouter();
  const [exhausted, setExhausted] = useState(false);
  const [checking, startTransition] = useTransition();

  useEffect(() => {
    let attempts = 0;
    let timer: number | undefined;

    function schedule() {
      timer = window.setTimeout(tick, attempts < MEDIA_POLL.fastAttempts ? MEDIA_POLL.fastIntervalMs : MEDIA_POLL.slowIntervalMs);
    }
    function tick() {
      attempts += 1;
      // Hidden tabs don't need fresh data; they refresh when shown again.
      if (document.visibilityState === "visible") router.refresh();
      if (attempts >= MEDIA_POLL.maxAttempts) setExhausted(true);
      else schedule();
    }
    function onVisible() {
      if (document.visibilityState === "visible") router.refresh();
    }

    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  function checkAgain() {
    startTransition(() => router.refresh());
  }

  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      {exhausted ? (
        <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
      )}
      <div className="min-w-0 space-y-2">
        <p className="font-medium">{exhausted ? "This is taking longer than usual" : "Checking for new reference images"}</p>
        <p className="text-muted-foreground">
          {exhausted
            ? "If a generation doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice."
            : "A reference image is queued or generating. This section updates on its own — you can also leave and come back."}
        </p>
        {exhausted ? (
          <Button variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5" onClick={checkAgain} disabled={checking} aria-disabled={checking}>
            {checking ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            {checking ? "Checking…" : "Check again"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
