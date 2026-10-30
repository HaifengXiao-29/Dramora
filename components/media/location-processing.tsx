"use client";

import { Clock, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { MEDIA_POLL } from "@/components/media/media-processing";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";

/**
 * A location extraction of this story is running elsewhere (another tab,
 * or before a reload; review item R-15, phase 2). There is no progress to
 * report, so it says what is happening and — when `poll` — re-renders the
 * page often at first, then less often (MEDIA_POLL, the media notices'
 * schedule), and stops when the page no longer renders it (the extraction
 * settled) or after the last attempt, then offers a manual check. It never
 * writes anything. `poll` is false while another notice of the section
 * already refreshes the page.
 */
export function LocationProcessing({ poll }: { poll: boolean }) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations.processing;
  const shared = i18n.m.media.processing;
  const router = useRouter();
  const [exhausted, setExhausted] = useState(false);
  const [checking, startTransition] = useTransition();

  useEffect(() => {
    if (!poll) return;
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
  }, [router, poll]);

  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      {exhausted ? (
        <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
      )}
      <div className="min-w-0 space-y-2">
        <p className="font-medium">{exhausted ? shared.exhausted.title : m.title}</p>
        <p className="text-muted-foreground">{exhausted ? m.exhausted : m.body}</p>
        {exhausted ? (
          <Button
            variant="outline"
            className="h-11 px-4 lg:h-8 lg:px-2.5"
            onClick={() => startTransition(() => router.refresh())}
            disabled={checking}
            aria-disabled={checking}
          >
            {checking ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            {checking ? shared.checking : shared.checkAgain}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
