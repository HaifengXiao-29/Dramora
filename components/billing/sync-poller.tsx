"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * Re-renders the page every few seconds (bounded) while waiting for Stripe's
 * webhook to update the local subscription, showing `pending` meanwhile and
 * `exhausted` once it stops. Never writes anything itself.
 */
export function SyncPoller({
  pending,
  exhausted,
  intervalMs = 3000,
  maxAttempts = 10,
}: {
  pending: React.ReactNode;
  exhausted: React.ReactNode;
  intervalMs?: number;
  maxAttempts?: number;
}) {
  const router = useRouter();
  const [done, setDone] = useState(false);

  useEffect(() => {
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      router.refresh();
      if (attempts >= maxAttempts) {
        window.clearInterval(timer);
        setDone(true);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, maxAttempts, router]);

  return <>{done ? exhausted : pending}</>;
}
