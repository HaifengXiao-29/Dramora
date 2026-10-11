"use client";

import { Clock, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { refreshMediaAction } from "@/lib/media/actions";

/**
 * Rendered only while one of the shown shots has a keyframe or clip queued
 * or generating (the page decides from the jobs it read). There is no real
 * progress to report, so it says what is happening and re-renders the page
 * on a bounded schedule — often at first, then less often (clips, which take
 * minutes at the provider, are checked on for longer) — and stops when the
 * page no longer renders it (nothing is running) or after the last attempt,
 * then offers a manual check. At most every SHOTS_POLL.kickEveryMs it also
 * asks the server to run the media worker (refreshMediaAction: only while a
 * job is running, rate-limited per user) — without a cron (local
 * development) that is what moves a clip along. It changes nothing itself.
 */

export const SHOTS_POLL = {
  fastIntervalMs: 5_000,
  /** Keyframes only: like the character references' polling (~7 minutes in total). */
  imageFastAttempts: 36,
  imageSlowIntervalMs: 15_000,
  imageMaxAttempts: 52,
  /** With a clip: 2 minutes fast, then every 30 s, ~30 minutes in total. */
  clipFastAttempts: 24,
  clipSlowIntervalMs: 30_000,
  clipMaxAttempts: 80,
  /** How often the polling asks the server to run the worker (the server limits it too). */
  kickEveryMs: 15_000,
} as const;

/** The schedule for the jobs shown: clips get the longer one. */
export function shotsPollSchedule(clip: boolean) {
  return clip
    ? { fastAttempts: SHOTS_POLL.clipFastAttempts, slowIntervalMs: SHOTS_POLL.clipSlowIntervalMs, maxAttempts: SHOTS_POLL.clipMaxAttempts }
    : { fastAttempts: SHOTS_POLL.imageFastAttempts, slowIntervalMs: SHOTS_POLL.imageSlowIntervalMs, maxAttempts: SHOTS_POLL.imageMaxAttempts };
}

/** Asks the server to run the worker; a failure only means this check didn't help (the next one may). */
async function kick(): Promise<void> {
  try {
    await refreshMediaAction();
  } catch {
    // Dropped connection or a deployment change: polling goes on.
  }
}

export type ShotsPollingOptions = {
  clip: boolean;
  now: () => number;
  /** The tab is visible (hidden tabs neither refresh nor kick; they refresh when shown again). */
  visible: () => boolean;
  /** Asks the server to run the worker (never rejects). */
  kick: () => Promise<void>;
  refresh: () => void;
  setTimer: (callback: () => void, ms: number) => number;
  clearTimer: (timer: number) => void;
  /** The last scheduled check ran: the component offers "Check again". */
  onExhausted: () => void;
};

/**
 * The polling schedule (pure, timers injected): each check refreshes the
 * page and — when at least SHOTS_POLL.kickEveryMs passed since the last ask
 * (or since polling started: the start already kicked the worker) — first
 * asks the server to run the worker. Returns the function that stops it.
 */
export function startShotsPolling(options: ShotsPollingOptions): () => void {
  const schedule = shotsPollSchedule(options.clip);
  let attempts = 0;
  let timer: number | null = null;
  let stopped = false;
  let lastKick = options.now();

  function next() {
    if (stopped) return;
    timer = options.setTimer(() => void tick(), attempts < schedule.fastAttempts ? SHOTS_POLL.fastIntervalMs : schedule.slowIntervalMs);
  }
  async function tick() {
    timer = null;
    attempts += 1;
    if (options.visible()) {
      if (options.now() - lastKick >= SHOTS_POLL.kickEveryMs) {
        lastKick = options.now();
        await options.kick();
      }
      if (stopped) return;
      options.refresh();
    }
    if (attempts >= schedule.maxAttempts) options.onExhausted();
    else next();
  }

  next();
  return () => {
    stopped = true;
    if (timer !== null) options.clearTimer(timer);
  };
}

export function ShotsProcessing({ clip }: { /** A clip is among the running jobs (they take much longer). */ clip: boolean }) {
  const router = useRouter();
  const [exhausted, setExhausted] = useState(false);
  const [checking, startTransition] = useTransition();

  useEffect(() => {
    const stop = startShotsPolling({
      clip,
      now: () => Date.now(),
      visible: () => document.visibilityState === "visible",
      kick,
      refresh: () => router.refresh(),
      setTimer: (callback, ms) => window.setTimeout(callback, ms),
      clearTimer: (timer) => window.clearTimeout(timer),
      onExhausted: () => setExhausted(true),
    });
    function onVisible() {
      if (document.visibilityState === "visible") router.refresh();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router, clip]);

  function checkAgain() {
    startTransition(async () => {
      await kick();
      router.refresh();
    });
  }

  return (
    <div role="status" className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      {exhausted ? (
        <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
      )}
      <div className="min-w-0 space-y-2">
        <p className="font-medium">{exhausted ? "This is taking longer than usual" : "Checking on your shots"}</p>
        <p className="text-muted-foreground">
          {exhausted
            ? clip
              ? "Clips can take a long time at the provider. If one doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice."
              : "If a generation doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice."
            : clip
              ? "A clip is being made. Clips usually take a few minutes at the provider and sometimes much longer — this section keeps checking on its own, and you can leave and come back."
              : "A keyframe is queued or generating. This section updates on its own — you can also leave and come back."}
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
