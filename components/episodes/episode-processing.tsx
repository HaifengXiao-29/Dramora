"use client";

import { Clock, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";

/**
 * Shown while a script change of this episode is still running (e.g. the user
 * reloaded, or started it from another tab). There is no real progress to
 * report, so it says what is happening and re-renders the page on a bounded
 * schedule — often at first, then less often — until the server reports a
 * result, then stops and offers a manual check. It never writes anything; a
 * change that was interrupted is settled (failed + refunded) by the page's
 * server render.
 */

const FAST_INTERVAL_MS = 5_000;
const FAST_ATTEMPTS = 36; // ~3 minutes
const SLOW_INTERVAL_MS = 15_000;
const MAX_ATTEMPTS = 52; // ~7 minutes in total, past the point where a stuck change is settled

/** `label`: what is happening, in the page's language (episodeWorkingLabel). */
export function EpisodeProcessing({ label }: { label: string }) {
  const router = useRouter();
  const copy = useAppI18n().m.episodes.processing;
  const [exhausted, setExhausted] = useState(false);
  const [checking, startTransition] = useTransition();

  useEffect(() => {
    let attempts = 0;
    let timer: number | undefined;

    function schedule() {
      timer = window.setTimeout(tick, attempts < FAST_ATTEMPTS ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS);
    }
    function tick() {
      attempts += 1;
      // Hidden tabs don't need fresh data; they refresh when shown again.
      if (document.visibilityState === "visible") router.refresh();
      if (attempts >= MAX_ATTEMPTS) setExhausted(true);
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
    <Card className="shadow-xs">
      <CardHeader>
        <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {exhausted ? (
            <Clock className="size-5" aria-hidden="true" />
          ) : (
            <Loader2 className="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          )}
        </div>
        <CardTitle>
          <h2 className="text-lg font-semibold">{exhausted ? copy.slowHeading : t(copy.heading, { label })}</h2>
        </CardTitle>
        <CardDescription>{exhausted ? copy.slowDescription : copy.description}</CardDescription>
      </CardHeader>
      {exhausted ? (
        <CardContent>
          <Button variant="outline" className="h-11 px-4" onClick={checkAgain} disabled={checking} aria-disabled={checking}>
            {checking ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            {checking ? copy.checking : copy.checkAgain}
          </Button>
        </CardContent>
      ) : null}
    </Card>
  );
}
