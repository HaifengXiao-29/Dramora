"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { isTrackingAllowed, sendPageView } from "@/lib/analytics/beacon";
import { isCountedPagePath } from "@/lib/analytics/paths";

/** Paths already counted during this page load (also absorbs Strict Mode's double effects). */
const sentPaths = new Set<string>();

/**
 * Counts one anonymous visit per public page (aggregate daily count per path,
 * see app/api/analytics/route.ts). Sends no cookies or identifiers, and
 * nothing when the visitor has Global Privacy Control or Do Not Track on.
 * Renders nothing. Place it once in the public marketing layout.
 */
export function PageViewBeacon() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || sentPaths.has(pathname) || !isCountedPagePath(pathname)) return;
    if (!isTrackingAllowed(navigator, window as { doNotTrack?: unknown })) return;
    sentPaths.add(pathname);
    sendPageView(pathname, {
      fetch: typeof fetch === "function" ? fetch.bind(window) : undefined,
      sendBeacon: typeof navigator.sendBeacon === "function" ? navigator.sendBeacon.bind(navigator) : undefined,
    });
  }, [pathname]);

  return null;
}
