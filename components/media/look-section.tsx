"use client";

import { Clock, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { CastLooksDialog } from "@/components/media/look-dialogs";
import { lookFailureCopy } from "@/components/media/look-labels";
import { useLookRun } from "@/components/media/look-run";
import { MEDIA_POLL } from "@/components/media/media-processing";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";
import type { FailedLookRun } from "@/lib/visual-bible/types";

/**
 * The "Character references" section's AI row (review item R-15, phase 1):
 * what drafting does, "Draft looks for all N characters · 10 credits", what
 * is running and how the last whole-cast draft ended.
 *
 * - A draft started in this tab: a polite status while it runs (its action
 *   answers when it is done; the page then shows the suggestions).
 * - A draft running elsewhere (another tab, or before a reload): a notice
 *   that re-renders the page on a bounded schedule until it settles
 *   (`poll`; off while the section's image poller already refreshes the
 *   page), then offers a manual check. It never writes anything.
 */

export type LookSectionBarProps = {
  /** Characters in the story's current bible. */
  castCount: number;
  /** The draft running on the server, in words (lookProcessingTitle), or null. */
  processingTitle: string | null;
  /** Whether this notice refreshes the page itself (false: another poller of the section does). */
  poll: boolean;
  /** The last draft, when it failed and isn't shown on a card. */
  failure: FailedLookRun | null;
};

export function LookSectionBar({ castCount, processingTitle, poll, failure }: LookSectionBarProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const run = useLookRun();
  const failed = failure && !run.pending ? lookFailureCopy(failure, i18n, "section") : null;

  return (
    <div className="space-y-3 rounded-lg border p-3 sm:p-4">
      <p className="text-sm text-muted-foreground">{m.intro}</p>
      <CastLooksDialog count={castCount} />
      {/* Same element across renders, so a draft starting here is announced. */}
      <div role="status" aria-live="polite">
        {run.pending ? (
          <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{m.runningTitle}</p>
              <p className="text-muted-foreground">{m.sectionBusy}</p>
            </div>
          </div>
        ) : null}
      </div>
      {processingTitle && !run.pending ? <LookProcessing title={processingTitle} poll={poll} /> : null}
      {failed ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{failed.title}</AlertTitle>
          <AlertDescription>
            <p>{failed.description}</p>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * A draft of this story is running elsewhere. There is no progress to
 * report, so it says what is happening and — when `poll` — re-renders the
 * page often at first, then less often (MEDIA_POLL), and stops when the
 * page no longer renders it (the draft settled) or after the last attempt.
 */
export function LookProcessing({ title, poll }: { title: string; poll: boolean }) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks.processing;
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
        <p className="font-medium">{exhausted ? shared.exhausted.title : title}</p>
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
