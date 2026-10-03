"use client";

import { Clock, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Shown while a generation of this story is still running (e.g. the user
 * reloaded, or started it from another tab). It re-renders the page on a
 * bounded schedule — often at first, then less often — until the server
 * reports a result, then stops and offers a manual check. It never writes
 * anything; a generation that was interrupted is settled (failed + refunded)
 * by the page's server render.
 */

const FAST_INTERVAL_MS = 4_000;
const FAST_ATTEMPTS = 30; // ~2 minutes
const SLOW_INTERVAL_MS = 15_000;
const MAX_ATTEMPTS = 52; // ~7.5 minutes in total, past the point where a stuck generation is settled

export function GenerationProcessing({ label }: { label: string }) {
  const router = useRouter();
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
          <h2 className="text-lg font-semibold">{exhausted ? "This is taking longer than usual" : `${label}…`}</h2>
        </CardTitle>
        <CardDescription>
          {exhausted
            ? "If the generation doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice."
            : "This usually takes under a minute. This page updates on its own — you can also leave and come back. Other generations on this story are paused until it finishes."}
        </CardDescription>
      </CardHeader>
      {exhausted ? (
        <CardContent>
          <Button variant="outline" className="h-11 px-4" onClick={checkAgain} disabled={checking} aria-disabled={checking}>
            {checking ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RefreshCw aria-hidden="true" />
            )}
            {checking ? "Checking…" : "Check again"}
          </Button>
        </CardContent>
      ) : null}
    </Card>
  );
}
